/**
 * Background check of who produced each delivered document: one document per
 * scheduled step, so a slow or rate-limited provider never delays a delivery.
 * These mutations decide and save; the request itself runs in
 * `producerCheckActions.ts`. Every request is backed by a recovery step at the
 * end of its receipt lease, so an action that dies never stops the chain.
 * Nothing saved here reaches a model, a permitted use or a delivery outcome.
 */

import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { internalMutation, type MutationCtx } from "@convex/_generated/server";
import { workspaceForVisitor } from "@convex/domain/browserFixtureAccess";
import { mergeRunCompanyMetadata } from "@convex/domain/companyMetadata";
import {
    PRODUCER_SITE_LOOKUP_OPERATION,
    PRODUCER_TITLE_SEARCH_OPERATION,
} from "@convex/domain/producerCheckOperations";
import {
    confirmProducer,
    findSameTitleOnSite,
    hasSearchableTitle,
    normalizedHost,
    type ProducerConfirmation,
    type SearchNotRunCause,
} from "@convex/domain/producerConfirmation";
import {
    preparationFailureClass,
    providerRetryAfterAt,
} from "@convex/domain/sourcePreparationAuthority";
import { executionFailureCode } from "@convex/execution/errors";
import {
    providerLeaseDurationMs,
    settleAbandonedProviderAttempt,
} from "@convex/execution/providerCallReceipts";
import { providerCallsTable } from "@convex/execution/providerReceiptValidators";
import { exaDiscoveryDisposition } from "@convex/integrations/exa";
import { isExaConfigured } from "@convex/integrations/exaConfiguration";
import { registrableIdentity } from "@convex/integrations/websiteResolver";
import { normalizedProducerName } from "@convex/integrations/wikidata";
import {
    COMPANY_WEBSITE_CACHE_TTL_MS,
    MAX_EXA_DISCOVERY_ATTEMPTS,
    PRODUCER_SITE_LOOKUP_POLICY,
} from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";

const siteValidator = v.object({ itemId: v.string(), url: v.string() });
type Site = Infer<typeof siteValidator>;

const outcomeValidator = v.union(
    v.object({ kind: v.literal("found"), sites: v.array(siteValidator) }),
    v.object({ kind: v.literal("none") }),
    v.object({
        kind: v.literal("failed"),
        errorCode: v.string(),
        retryAfter: v.optional(v.string()),
    }),
    v.object({
        kind: v.literal("searched"),
        results: v.array(v.object({ url: v.string(), title: v.string() })),
        rejected: v.number(),
        reportedCost: v.optional(v.number()),
    }),
    v.object({
        kind: v.literal("search_failed"),
        errorCode: v.string(),
        retryable: v.boolean(),
        retryAfterAt: v.optional(v.number()),
        httpStatus: v.optional(v.number()),
        dispatchOutcome: providerCallsTable.validator.fields.dispatchOutcome,
    }),
);

const stepFields = {
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    /** Position in the delivered documents. */
    index: v.number(),
    /** Lookup attempt for this document within this delivery, from 1. */
    attempt: v.number(),
};
type Step = {
    preparationId: Id<"sourceSelectionProposalRebuilds">;
    index: number;
    attempt: number;
};

const reservationFields = {
    qualificationTaskId: v.id("aiTaskResults"),
    operationKey: v.string(),
    receiptAttempt: v.number(),
    recoveryId: v.id("_scheduled_functions"),
};
const requestValidator = v.union(
    v.object({
        ...reservationFields,
        kind: v.literal("site_lookup"),
        name: v.string(),
        documentHost: v.string(),
    }),
    v.object({
        ...reservationFields,
        kind: v.literal("title_search"),
        query: v.string(),
        officialSites: v.array(v.string()),
    }),
);
type ProducerRequest = Infer<typeof requestValidator>;

function scheduleStep(ctx: MutationCtx, step: Step, delayMs = 0) {
    return ctx.scheduler.runAfter(
        delayMs,
        internal.producerCheckActions.step,
        step,
    );
}

/** The delivery under check, unless its run is gone, cancelled or being deleted. */
async function currentDelivery(
    ctx: MutationCtx,
    preparationId: Id<"sourceSelectionProposalRebuilds">,
) {
    const preparation = await ctx.db.get(preparationId);
    const documents = preparation?.sourcesMission?.result?.documents;
    if (!preparation || !documents) return null;
    const run = await ctx.db.get(preparation.runId);
    if (
        !run ||
        run.executionStatus === "cancelled" ||
        run.withdrawnAt !== undefined
    )
        return null;
    return { run, documents };
}

/** Test data and simulated runs never reach an external service. */
async function externalLookupAllowed(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
) {
    if (run.purpose === "browser_test") return false;
    const owner = run.ownerVisitorId
        ? await ctx.db.get(run.ownerVisitorId)
        : null;
    return !owner || !(await workspaceForVisitor(ctx, owner)).isTestData;
}

/** What the confirmation rules read for one delivered document. */
async function documentFacts(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
    qualificationTaskId: Id<"aiTaskResults">,
) {
    const task = await ctx.db.get(qualificationTaskId);
    if (task?.output.kind !== "documentary_qualification") return null;
    const capture = await ctx.db.get(task.output.captureId);
    const source = capture && (await ctx.db.get(capture.sourceId));
    if (!capture || !source) return null;
    return {
        sourceId: source._id,
        title: source.title,
        input: {
            documentUrl:
                capture.resolvedUrl ??
                capture.requestedUrl ??
                source.canonicalUrl,
            company: mergeRunCompanyMetadata(
                run.companySnapshot,
                run.companyId ? await ctx.db.get(run.companyId) : null,
            ),
            producer: task.output.producer,
            declarations: capture.pageDeclarations?.items ?? [],
        },
    };
}

function savedOutcome(
    ctx: MutationCtx,
    qualificationTaskId: Id<"aiTaskResults">,
) {
    return ctx.db
        .query("producerConfirmations")
        .withIndex("by_qualification_task", (q) =>
            q.eq("qualificationTaskId", qualificationTaskId),
        )
        .unique();
}

function isDefinitive(row: Doc<"producerConfirmations"> | null) {
    return (
        !!row &&
        !(
            row.outcome.state === "not_confirmed" &&
            (row.outcome.reason === "lookup_unavailable" ||
                row.outcome.reason === "search_not_run")
        )
    );
}

/** A definitive outcome is never overwritten; a lookup or search that did not end is. */
async function saveOutcome(
    ctx: MutationCtx,
    target: {
        runId: Id<"researchRuns">;
        preparationId: Id<"sourceSelectionProposalRebuilds">;
        sourceId: Id<"sources">;
        qualificationTaskId: Id<"aiTaskResults">;
    },
    outcome: ProducerConfirmation,
) {
    const existing = await savedOutcome(ctx, target.qualificationTaskId);
    if (isDefinitive(existing)) return;
    const row = { ...target, outcome, checkedAt: Date.now() };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("producerConfirmations", row);
}

/** The cache key: the name as looked up and the document's registrable domain. */
function siteCacheKey(name: string, documentHost: string) {
    return {
        name: normalizedProducerName(name).toLocaleLowerCase("en"),
        domain: registrableIdentity(documentHost)?.domain ?? documentHost,
    };
}

function cachedSites(ctx: MutationCtx, key: ReturnType<typeof siteCacheKey>) {
    return ctx.db
        .query("producerSiteCache")
        .withIndex("by_name_and_domain", (q) =>
            q.eq("name", key.name).eq("domain", key.domain),
        )
        .unique();
}

type Target = Parameters<typeof saveOutcome>[1];
type Facts = NonNullable<Awaited<ReturnType<typeof documentFacts>>>;

/**
 * The receipts of one lookup or search, after settling those whose action can no longer
 * complete them: an expired lease means the request may have been sent.
 */
async function receiptsFor(ctx: MutationCtx, operationKey: string) {
    const read = () =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_operation_key", (q) =>
                q.eq("operationKey", operationKey),
            )
            .collect();
    for (const call of await read())
        await settleAbandonedProviderAttempt(ctx, call, Date.now());
    return read();
}

/**
 * Reserves the receipt of one lookup or search and the recovery step that backs it, or
 * nothing while publication is held: the one refusal a later delivery retries.
 */
async function reserve(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
    step: Step,
    request: {
        service: "wikidata" | "exa";
        operation: string;
        operationKey: string;
        searchQuery?: string;
    },
) {
    const receiptAttempt: number = await ctx.runQuery(
        internal.providerCalls.nextAttemptForOperationKey,
        { operationKey: request.operationKey },
    );
    let receipt: { shouldExecute: boolean; status: string };
    try {
        receipt = await ctx.runMutation(internal.providerCalls.recordAttempt, {
            ...request,
            status: "started",
            attempt: receiptAttempt,
            runId: run._id,
            executionGeneration: run.executionGeneration,
        });
    } catch (error) {
        if (executionFailureCode(error) !== "provider_publication_held")
            throw error;
        return null;
    }
    if (!receipt.shouldExecute) return { receipt, receiptAttempt };
    const recoveryId = await scheduleStep(
        ctx,
        { ...step, attempt: step.attempt + 1 },
        providerLeaseDurationMs(request.service, request.operation),
    );
    return { receipt, receiptAttempt, recoveryId };
}

/**
 * Reserves the one paid search of a document no free check confirmed. A request
 * is sent again only after the provider refused the earlier one with an error
 * status: anything else may have been charged.
 */
async function openTitleSearch(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
    step: Step,
    target: Target,
    facts: Facts,
    officialSites: string[],
): Promise<ProducerRequest | "held" | SearchNotRunCause> {
    const { documentUrl, producer } = facts.input;
    if (
        producer?.state !== "stated" ||
        !hasSearchableTitle({
            title: facts.title,
            documentUrl,
            producerName: producer.name,
            officialSites,
        })
    )
        return "no_usable_title";
    if (!isExaConfigured()) return "exa_not_configured";
    const operationKey = `producer-title:${target.qualificationTaskId}`;
    const sent = (await receiptsFor(ctx, operationKey)).filter(
        (call) => preparationFailureClass(call) !== "not_dispatched",
    );
    // Another job holds this search and will save its outcome.
    if (sent.some((call) => call.status === "started")) return "held";
    if (
        sent.some(
            (call) => call.status !== "failed" || (call.httpStatus ?? 0) < 400,
        )
    )
        return "provider_unavailable";
    const request = {
        service: "exa" as const,
        operation: PRODUCER_TITLE_SEARCH_OPERATION,
        operationKey,
        searchQuery: facts.title,
    };
    const reserved = await reserve(ctx, run, step, request);
    if (!reserved) return "provider_unavailable";
    const { receipt, receiptAttempt, recoveryId } = reserved;
    if (!recoveryId)
        return receipt.status === "failed" ? "paid_work_disabled" : "held";
    return {
        kind: "title_search",
        query: facts.title,
        officialSites,
        qualificationTaskId: target.qualificationTaskId,
        operationKey,
        receiptAttempt,
        recoveryId,
    };
}

/**
 * Settles the document from recorded facts, or reserves the receipt of the one
 * request it needs. Whenever no request is returned the next step is scheduled
 * here, atomically with what was saved.
 */
export const open = internalMutation({
    args: stepFields,
    returns: v.union(requestValidator, v.null()),
    handler: async (ctx, args): Promise<ProducerRequest | null> => {
        const delivery = await currentDelivery(ctx, args.preparationId);
        const document = delivery?.documents[args.index];
        if (!delivery || !document) return null;
        const { run } = delivery;
        const { qualificationTaskId } = document;
        const advance = async () => {
            await scheduleStep(ctx, {
                preparationId: args.preparationId,
                index: args.index + 1,
                attempt: 1,
            });
            return null;
        };
        if (isDefinitive(await savedOutcome(ctx, qualificationTaskId)))
            return advance();
        const facts = await documentFacts(ctx, run, qualificationTaskId);
        if (!facts) return advance();
        const target = {
            runId: run._id,
            preparationId: args.preparationId,
            sourceId: facts.sourceId,
            qualificationTaskId,
        };
        const give = async (outcome: ProducerConfirmation) => {
            await saveOutcome(ctx, target, outcome);
            return advance();
        };
        const settle = async (sites: ReadonlyArray<Site>) => {
            const result = confirmProducer({
                ...facts.input,
                officialSites: sites,
            });
            if (
                result.state !== "not_confirmed" ||
                result.reason !== "not_on_official_site"
            )
                return give(result);
            if (!(await externalLookupAllowed(ctx, run))) return advance();
            const search = await openTitleSearch(
                ctx,
                run,
                args,
                target,
                facts,
                result.officialSites,
            );
            if (search === "held") return advance();
            if (typeof search !== "string") return search;
            return give({
                state: "not_confirmed",
                reason: "search_not_run",
                cause: search,
            });
        };
        const unlisted = confirmProducer({
            ...facts.input,
            officialSites: [],
        });
        const { producer, documentUrl } = facts.input;
        if (unlisted.state !== "not_confirmed") {
            // No statement was ever recorded, so there is nothing to report on it.
            if (unlisted.state === "not_established" && !producer)
                return advance();
            return settle([]);
        }
        if (producer?.state !== "stated") return advance();
        const documentHost = normalizedHost(documentUrl);
        const cached = await cachedSites(
            ctx,
            siteCacheKey(producer.name, documentHost),
        );
        if (
            cached &&
            cached.storedAt > Date.now() - COMPANY_WEBSITE_CACHE_TTL_MS
        )
            return settle(cached.sites);
        if (!(await externalLookupAllowed(ctx, run))) return advance();
        const operationKey = `producer-sites:${args.preparationId}:${qualificationTaskId}`;
        await receiptsFor(ctx, operationKey);
        const unavailable = {
            state: "not_confirmed",
            reason: "lookup_unavailable",
        } as const;
        // Only recoveries of interrupted lookups count past the limit.
        if (args.attempt > PRODUCER_SITE_LOOKUP_POLICY.maxAttempts)
            return give(unavailable);
        const reserved = await reserve(ctx, run, args, {
            service: "wikidata",
            operation: PRODUCER_SITE_LOOKUP_OPERATION,
            operationKey,
        });
        if (!reserved) return give(unavailable);
        const { receiptAttempt, recoveryId } = reserved;
        // Another job holds this lookup and will save its outcome.
        if (!recoveryId) return advance();
        return {
            kind: "site_lookup",
            name: producer.name,
            documentHost,
            qualificationTaskId,
            operationKey,
            receiptAttempt,
            recoveryId,
        };
    },
});

/** How one lookup or search ended, as its receipt records it. */
function receiptResult(outcome: Infer<typeof outcomeValidator>) {
    switch (outcome.kind) {
        case "failed":
            return { status: "failed", errorCode: outcome.errorCode } as const;
        case "search_failed": {
            const { kind: _kind, ...failure } = outcome;
            return { status: "failed", ...failure } as const;
        }
        case "searched": {
            const disposition = exaDiscoveryDisposition(
                outcome.results.length,
                outcome.rejected,
            );
            return {
                status: disposition,
                reportedCost: outcome.reportedCost,
                dispatchOutcome: "response_received",
                ...(disposition === "failed"
                    ? { errorCode: "invalid_provider_response" }
                    : {}),
                usage: {
                    accepted: outcome.results.length,
                    rejected: outcome.rejected,
                },
            } as const;
        }
        default:
            return { status: "succeeded" } as const;
    }
}

/** When a failed request may be followed by another, and the outcome if it is not. */
function failurePlan(
    outcome: Extract<
        Infer<typeof outcomeValidator>,
        { kind: "failed" | "search_failed" }
    >,
    attempt: number,
): { retryAt: number; retry: boolean; unsettled: ProducerConfirmation } {
    const now = Date.now();
    if (outcome.kind === "failed")
        return {
            retryAt:
                (outcome.errorCode === "rate_limited"
                    ? providerRetryAfterAt(outcome.retryAfter ?? null, now)
                    : undefined) ??
                now + PRODUCER_SITE_LOOKUP_POLICY.retryDelayMs,
            retry: attempt < PRODUCER_SITE_LOOKUP_POLICY.maxAttempts,
            unsettled: {
                state: "not_confirmed",
                reason: "lookup_unavailable",
            },
        };
    return {
        retryAt: outcome.retryAfterAt ?? now,
        retry: outcome.retryable && attempt < MAX_EXA_DISCOVERY_ATTEMPTS,
        unsettled: {
            state: "not_confirmed",
            reason: "search_not_run",
            cause:
                outcome.httpStatus === 429
                    ? "rate_limited"
                    : "provider_unavailable",
        },
    };
}

/** Settles the receipt, then saves only if the delivery still stands. */
export const close = internalMutation({
    args: {
        ...stepFields,
        request: requestValidator,
        latencyMs: v.number(),
        outcome: outcomeValidator,
    },
    returns: v.null(),
    handler: async (ctx, args): Promise<null> => {
        const { request, outcome } = args;
        // A recovery that already ran owns the rest of the chain.
        const recovery = await ctx.db.system.get(
            "_scheduled_functions",
            request.recoveryId,
        );
        const owns = recovery?.state.kind === "pending";
        if (owns) await ctx.scheduler.cancel(request.recoveryId);
        const next = async (step: Step, delayMs = 0) => {
            if (owns) await scheduleStep(ctx, step, delayMs);
            return null;
        };
        const preparation = await ctx.db.get(args.preparationId);
        if (preparation)
            await ctx.runMutation(internal.providerCalls.recordAttempt, {
                ...(request.kind === "site_lookup"
                    ? {
                          service: "wikidata",
                          operation: PRODUCER_SITE_LOOKUP_OPERATION,
                      }
                    : {
                          service: "exa",
                          operation: PRODUCER_TITLE_SEARCH_OPERATION,
                      }),
                operationKey: request.operationKey,
                attempt: request.receiptAttempt,
                runId: preparation.runId,
                latencyMs: args.latencyMs,
                ...receiptResult(outcome),
            });
        const delivery = await currentDelivery(ctx, args.preparationId);
        if (!delivery) return null;
        const step = { preparationId: args.preparationId, index: args.index };
        const following = { ...step, index: args.index + 1, attempt: 1 };
        const pinned = delivery.documents.some(
            (d) => d.qualificationTaskId === request.qualificationTaskId,
        );
        const facts = pinned
            ? await documentFacts(
                  ctx,
                  delivery.run,
                  request.qualificationTaskId,
              )
            : null;
        const target = facts && {
            runId: delivery.run._id,
            preparationId: args.preparationId,
            sourceId: facts.sourceId,
            qualificationTaskId: request.qualificationTaskId,
        };
        if (outcome.kind === "failed" || outcome.kind === "search_failed") {
            const plan = failurePlan(outcome, args.attempt);
            const retry = !!target && plan.retry;
            if (target && !retry)
                await saveOutcome(ctx, target, plan.unsettled);
            // The next request waits too, whichever document it is for.
            return next(
                retry ? { ...step, attempt: args.attempt + 1 } : following,
                Math.max(0, plan.retryAt - Date.now()),
            );
        }
        if (!facts || !target) return next(following);
        if (request.kind === "site_lookup") {
            const sites = outcome.kind === "found" ? outcome.sites : [];
            const key = siteCacheKey(request.name, request.documentHost);
            const cached = await cachedSites(ctx, key);
            const entry = { ...key, sites, storedAt: Date.now() };
            if (cached) await ctx.db.replace(cached._id, entry);
            else await ctx.db.insert("producerSiteCache", entry);
            const result = confirmProducer({
                ...facts.input,
                officialSites: sites,
            });
            // The same document takes one more step, for its title search.
            if (
                result.state === "not_confirmed" &&
                result.reason === "not_on_official_site"
            )
                return next({ ...step, attempt: 1 });
            await saveOutcome(ctx, target, result);
            return next(following);
        }
        const { producer, documentUrl } = facts.input;
        if (outcome.kind !== "searched" || producer?.state !== "stated")
            return next(following);
        const address = findSameTitleOnSite({
            title: facts.title,
            documentUrl,
            producerName: producer.name,
            officialSites: request.officialSites,
            results: outcome.results,
        });
        await saveOutcome(
            ctx,
            target,
            address
                ? { state: "confirmed", check: "title_search", address }
                : receiptResult(outcome).status === "failed"
                  ? {
                        state: "not_confirmed",
                        reason: "search_not_run",
                        cause: "provider_unavailable",
                    }
                  : {
                        state: "not_confirmed",
                        reason: "not_found_on_official_site",
                    },
        );
        return next(following);
    },
});
