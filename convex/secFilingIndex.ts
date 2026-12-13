import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import {
    internalMutation,
    internalQuery,
    type MutationCtx,
    type QueryCtx,
} from "@convex/_generated/server";
import { mergeRunCompanyMetadata } from "@convex/domain/companyMetadata";
import { requireSourcesReadingCapture } from "@convex/domain/documentaryAccess";
import { parseProviderDate } from "@convex/domain/documentDates";
import {
    filingIndexRequestIdentity,
    filingIndexOperation as operation,
    readingLedgerMatches,
    readingPlan,
    readingStepIdentity,
} from "@convex/domain/documentReadingPlan";
import {
    secSubmissionsFileUrl,
    secSubmissionsUrl,
} from "@convex/domain/secUrls";
import { stableStringify } from "@convex/domain/sourcePassages";
import {
    earliestRetryAt,
    preparationFailureClass,
    requireSecRetryAdmission,
    reservedSourcesCaptures,
    sourcePreparationError,
} from "@convex/domain/sourcePreparationAuthority";
import { hasTransactionRoom } from "@convex/domain/sourceRevisionHistory";
import { publicationControl } from "@convex/execution/authority";
import { requirePiDispatchLease } from "@convex/execution/piSession";
import {
    assertProviderQualificationAllowance,
    existingProviderAttempt,
    insertProviderReceipt,
    requireBrowserQualification,
    requireQualifiedBrowserMission,
} from "@convex/execution/providerCallReceipts";
import type {
    providerAttemptValidator,
    recordAttemptResultValidator,
} from "@convex/execution/providerReceiptValidators";
import {
    canonicalSecAccession,
    secSubmissionsFileIdentity,
} from "@convex/integrations/sec";
import { patchQualificationReceipt } from "@convex/qualificationUsage";
import {
    CONVEX_MAX_DOCUMENT_BYTES,
    MAX_SEC_ATTEMPTS,
} from "@convex/resourcePolicy";
import { readWorkspace } from "@convex/runWorkspace";
import {
    requireFramingProviderAllowance,
    requirePublicContextRequest,
} from "@convex/workbenchPublicContext";
import { getAuthUserId } from "@convex-dev/auth/server";
import { type Infer, v } from "convex/values";

export { filingIndexRequestIdentity };

function filingIndexSource(url: string) {
    const name = url.slice(url.lastIndexOf("/") + 1);
    const file = secSubmissionsFileIdentity(name);
    return file && secSubmissionsFileUrl(name) === url
        ? { ...file, name, url }
        : undefined;
}

type FilingIndexAuthority =
    | {
          kind: "preflight";
          authUserId: Id<"users">;
          cik: string;
          startedAt: string;
      }
    | { kind: "dossier_creation"; runId: Id<"researchRuns"> }
    | {
          kind: "revalidation";
          runId: Id<"researchRuns">;
          executionGeneration: number;
      };

/** Names the authority that owns all receipts from one filing index walk. */
export function filingIndexScope(authority: FilingIndexAuthority): string {
    switch (authority.kind) {
        case "preflight":
            return `preflight:${authority.authUserId}:${authority.cik}:${authority.startedAt}`;
        case "dossier_creation":
            return `run:${authority.runId}:dossier-creation`;
        case "revalidation":
            return `run:${authority.runId}:workflow:2:generation:${authority.executionGeneration}:revalidate`;
    }
}

function filingIndexRequest(
    operationKey: string,
    inputHash: string | undefined,
) {
    const delimiter = `:${operation}:`;
    const boundary = operationKey.indexOf(delimiter);
    if (boundary < 1) throw sourcePreparationError("attempt_identity_conflict");
    const scope = operationKey.slice(0, boundary);
    const file = filingIndexSource(
        operationKey.slice(boundary + delimiter.length),
    );
    if (
        !file ||
        filingIndexRequestIdentity(scope, file.cik, file.url).inputHash !==
            inputHash
    )
        throw sourcePreparationError("attempt_identity_conflict");
    return { ...file, scope };
}

type FilingIndexRequest = ReturnType<typeof filingIndexRequest>;

async function authorizedAnnexParent(
    ctx: MutationCtx,
    request: FilingIndexRequest,
) {
    const { operationKey } = filingIndexRequestIdentity(
        request.scope,
        request.cik,
        secSubmissionsUrl(request.cik),
    );
    const calls = await ctx.db
        .query("providerCalls")
        .withIndex("by_operation_key", (q) =>
            q.eq("operationKey", operationKey),
        )
        .take(MAX_SEC_ATTEMPTS);
    for (const call of calls) {
        if (
            call.operation !== operation ||
            call.service !== "sec" ||
            call.status !== "succeeded"
        )
            continue;
        const fetch = await ctx.db
            .query("secFilingIndexFetches")
            .withIndex("by_provider_call", (q) =>
                q.eq("providerCallId", call._id),
            )
            .unique();
        if (
            fetch?.source === "recent" &&
            fetch.cik === request.cik &&
            fetch.annexNames?.includes(request.name)
        )
            return fetch;
    }
    throw sourcePreparationError("sec_annex_not_authorized");
}

function sameReceiptIdentity(
    existing: Doc<"providerCalls">,
    args: Infer<typeof providerAttemptValidator>,
) {
    return (
        existing.service === "sec" &&
        existing.operation === operation &&
        existing.stepKey === args.stepKey &&
        existing.inputHash === args.inputHash &&
        existing.runId === args.runId &&
        existing.executionGeneration === args.executionGeneration &&
        existing.workflowVersion === args.workflowVersion &&
        existing.corpusRevisionId === args.corpusRevisionId &&
        existing.missionId === args.missionId &&
        existing.preparationId === args.preparationId &&
        existing.sourceId === args.sourceId &&
        existing.operationRequestId === args.operationRequestId
    );
}

async function dossierCompanyMatches(
    ctx: QueryCtx,
    args: { runId: Id<"researchRuns">; cik: string },
) {
    const run = await ctx.db.get(args.runId);
    return run?.purpose === "research" && run.companySnapshot?.cik === args.cik;
}

export const dossierCompanyIsCurrent = internalQuery({
    args: { runId: v.id("researchRuns"), cik: v.string() },
    returns: v.boolean(),
    handler: dossierCompanyMatches,
});

async function requireIndexAuthority(
    ctx: MutationCtx,
    args: Infer<typeof providerAttemptValidator>,
    request: FilingIndexRequest,
) {
    switch (args.stepKey) {
        case "filing_index_sources_miss": {
            if (
                !args.preparationId ||
                !args.sourceId ||
                args.missionId ||
                args.piLease
            )
                throw sourcePreparationError("attempt_identity_conflict");
            const captures = await reservedSourcesCaptures(ctx.db, {
                preparationId: args.preparationId,
                sourceId: args.sourceId,
            });
            const capture = captures.find(({ _id }) =>
                readingLedgerMatches(
                    args,
                    readingStepIdentity(
                        { captureId: _id },
                        "index_download_on_miss",
                        request.url,
                    ),
                ),
            );
            if (!capture)
                throw sourcePreparationError("attempt_identity_conflict");
            const { run, target } = await requireSourcesReadingCapture(
                ctx,
                capture._id,
                args,
            );
            if (
                target.sec?.cik !== request.cik ||
                !readingPlan(target).includes("index_download_on_miss")
            )
                throw sourcePreparationError("attempt_identity_conflict");
            const qualification = await requireBrowserQualification(ctx, run);
            if (qualification && !qualification.sourcesLot)
                throw sourcePreparationError("paid_work_disabled");
            return { qualification };
        }
        case "filing_index_preflight": {
            if (
                args.runId ||
                args.missionId ||
                args.operationRequestId ||
                args.corpusRevisionId ||
                args.executionGeneration !== undefined ||
                args.workflowVersion !== undefined ||
                args.piLease ||
                request.source !== "recent"
            )
                throw sourcePreparationError("attempt_identity_conflict");
            const userId = await getAuthUserId(ctx);
            if (!userId) throw new Error("Not authenticated");
            const startedAt = request.scope.slice(
                request.scope.lastIndexOf(":") + 1,
            );
            if (
                !/^\d+$/.test(startedAt) ||
                request.scope !==
                    filingIndexScope({
                        kind: "preflight",
                        authUserId: userId,
                        cik: request.cik,
                        startedAt,
                    })
            )
                throw sourcePreparationError("attempt_identity_conflict");
            const { workspace } = await readWorkspace(
                ctx,
                sourcePreparationError,
            );
            if (workspace.isTestData)
                throw sourcePreparationError("paid_work_disabled");
            return { qualification: null };
        }
        case "filing_index_dossier_creation": {
            if (
                !args.runId ||
                args.missionId ||
                args.operationRequestId ||
                args.corpusRevisionId ||
                args.executionGeneration !== undefined ||
                args.workflowVersion !== undefined ||
                args.piLease ||
                request.source !== "recent" ||
                request.scope !==
                    filingIndexScope({
                        kind: "dossier_creation",
                        runId: args.runId,
                    })
            )
                throw sourcePreparationError("attempt_identity_conflict");
            if (
                !(await dossierCompanyMatches(ctx, {
                    runId: args.runId,
                    cik: request.cik,
                }))
            )
                throw sourcePreparationError("stale_execution");
            return { qualification: null };
        }
        case "filing_index_revalidation": {
            if (
                !args.runId ||
                args.executionGeneration === undefined ||
                args.workflowVersion !== 2 ||
                args.missionId ||
                args.operationRequestId ||
                args.piLease ||
                request.source !== "recent" ||
                request.scope !==
                    filingIndexScope({
                        kind: "revalidation",
                        runId: args.runId,
                        executionGeneration: args.executionGeneration,
                    })
            )
                throw sourcePreparationError("attempt_identity_conflict");
            const run = await ctx.db.get(args.runId);
            if (
                run?.executionStatus !== "running" ||
                run.executionGeneration !== args.executionGeneration
            )
                throw sourcePreparationError("stale_execution");
            const company = mergeRunCompanyMetadata(
                run.companySnapshot,
                run.companyId ? await ctx.db.get(run.companyId) : null,
            );
            if (company?.cik !== request.cik)
                throw sourcePreparationError("attempt_identity_conflict");
            const qualification = await requireBrowserQualification(ctx, run);
            if (qualification && !qualification.sourcesLot)
                throw sourcePreparationError("paid_work_disabled");
            return { qualification };
        }
        case "filing_index_framing_miss": {
            if (
                !args.runId ||
                !args.missionId ||
                !args.operationRequestId ||
                !args.corpusRevisionId ||
                args.executionGeneration === undefined ||
                args.workflowVersion === undefined ||
                !readingLedgerMatches(
                    args,
                    readingStepIdentity(
                        { requestId: args.operationRequestId },
                        "index_download_on_miss",
                        request.url,
                    ),
                )
            )
                throw sourcePreparationError("attempt_identity_conflict");
            const authority = await requirePublicContextRequest(
                ctx,
                args.operationRequestId,
                args.executionGeneration,
            );
            if (
                (authority.operation !== "read_public_context" &&
                    authority.operation !== "verify_public_context" &&
                    authority.operation !== "acquire_document") ||
                authority.retainedRead ||
                !readingPlan({
                    entry: "sec_filing",
                    frozen: authority.replay
                        ? {
                              kind: "replay",
                              materialHash: authority.replay.materialHash,
                          }
                        : undefined,
                }).includes("index_download_on_miss") ||
                authority.suppliedReference?.confirmedSec?.cik !==
                    request.cik ||
                authority.mission._id !== args.missionId ||
                authority.run._id !== args.runId ||
                authority.run.activeCorpusRevisionId !==
                    args.corpusRevisionId ||
                authority.mission.definitionVersion !== args.workflowVersion
            )
                throw sourcePreparationError("attempt_identity_conflict");
            if (authority.operation !== "acquire_document")
                await requirePiDispatchLease(
                    ctx,
                    authority.mission,
                    args.executionGeneration,
                    args.piLease,
                );
            const qualification = await requireQualifiedBrowserMission(
                ctx,
                authority.run,
                authority.mission,
            );
            if (qualification && !qualification.scenarios)
                throw sourcePreparationError("paid_work_disabled");
            return { qualification, framing: authority };
        }
        default:
            throw sourcePreparationError("attempt_identity_conflict");
    }
}

export async function recordFilingIndexAttempt(
    ctx: MutationCtx,
    args: Infer<typeof providerAttemptValidator>,
): Promise<Infer<typeof recordAttemptResultValidator>> {
    if (
        args.service !== "sec" ||
        (args.stepKey !== "filing_index_sources_miss" &&
            (args.preparationId || args.sourceId)) ||
        args.invocationId ||
        args.acceptedDecisionId ||
        args.termination ||
        !Number.isSafeInteger(args.attempt) ||
        args.attempt < 1 ||
        ((args.stepKey === "filing_index_framing_miss" ||
            args.stepKey === "filing_index_sources_miss") &&
            args.attempt !== 1)
    )
        throw sourcePreparationError("attempt_identity_conflict");
    const request = filingIndexRequest(args.operationKey, args.inputHash);
    const now = Date.now();
    if (args.status === "started" && (await publicationControl(ctx))?.held)
        throw sourcePreparationError("provider_publication_held");

    const calls = await ctx.db
        .query("providerCalls")
        .withIndex("by_operation_key", (q) =>
            q.eq("operationKey", args.operationKey),
        )
        .take(MAX_SEC_ATTEMPTS);
    const existing = calls.find((call) => call.attempt === args.attempt);
    if (existing && !sameReceiptIdentity(existing, args))
        throw sourcePreparationError("attempt_identity_conflict");

    if (args.status === "started") {
        const { qualification, framing } = await requireIndexAuthority(
            ctx,
            args,
            request,
        );
        if (request.source === "annex")
            await authorizedAnnexParent(ctx, request);
        if (existing) return existingProviderAttempt(ctx, args, existing, now);
        if (framing) {
            await requireFramingProviderAllowance(
                ctx,
                framing,
                "framing_context_read",
                true,
            );
        }
        if (args.attempt !== 1) {
            const previous = calls.find(
                (call) => call.attempt === 1 && sameReceiptIdentity(call, args),
            );
            requireSecRetryAdmission(args.attempt, previous, now);
        }
        if (qualification)
            await assertProviderQualificationAllowance(
                ctx,
                args,
                qualification,
                0,
                0,
                now,
            );
        return insertProviderReceipt(ctx, args, {
            now,
            qualification,
            qualificationReservationUsd: 0,
        });
    }

    if (
        !existing ||
        (args.httpStatus !== undefined &&
            (!Number.isInteger(args.httpStatus) ||
                args.httpStatus < 100 ||
                args.httpStatus > 599)) ||
        (args.status !== "succeeded" && args.status !== "failed") ||
        (args.status === "succeeded" &&
            (args.dispatchOutcome !== "response_received" ||
                args.httpStatus === undefined ||
                args.httpStatus < 200 ||
                args.httpStatus >= 300))
    )
        throw sourcePreparationError("attempt_identity_conflict");
    const outcome = {
        status: args.status,
        errorCode: args.errorCode,
        httpStatus: args.httpStatus,
        retryAfterAt: args.retryAfterAt,
        dispatchOutcome: args.dispatchOutcome,
    };
    if (existing.status !== "started") {
        if (
            existing.status !== outcome.status ||
            existing.errorCode !== outcome.errorCode ||
            existing.httpStatus !== outcome.httpStatus ||
            existing.retryAfterAt !== outcome.retryAfterAt ||
            existing.dispatchOutcome !== outcome.dispatchOutcome
        )
            throw sourcePreparationError("attempt_identity_conflict");
    } else {
        await patchQualificationReceipt(ctx, existing, {
            ...outcome,
            latencyMs: args.latencyMs,
            completedAt: now,
        });
    }
    const receipt = {
        ...existing,
        ...outcome,
        completedAt: existing.completedAt ?? now,
    };
    return {
        providerCallId: existing._id,
        shouldExecute: false,
        status: outcome.status,
        ...(outcome.status === "failed" &&
        preparationFailureClass(receipt) === "transient"
            ? { retryAt: earliestRetryAt(receipt) }
            : {}),
    };
}

export const recordFilingIndexFetch = internalMutation({
    args: {
        providerCallId: v.id("providerCalls"),
        source: v.union(v.literal("recent"), v.literal("annex")),
        url: v.string(),
        parentFetchId: v.optional(v.id("secFilingIndexFetches")),
        annexNames: v.optional(v.array(v.string())),
        rowCount: v.number(),
    },
    returns: v.id("secFilingIndexFetches"),
    handler: async (ctx, args): Promise<Id<"secFilingIndexFetches">> => {
        const receipt = await ctx.db.get(args.providerCallId);
        if (
            !receipt ||
            receipt.operation !== operation ||
            receipt.service !== "sec" ||
            receipt.status !== "succeeded" ||
            receipt.completedAt === undefined ||
            !Number.isSafeInteger(args.rowCount) ||
            args.rowCount < 0
        )
            throw sourcePreparationError("attempt_identity_conflict");

        const request = filingIndexRequest(
            receipt.operationKey,
            receipt.inputHash,
        );
        if (request.source !== args.source || request.url !== args.url)
            throw sourcePreparationError("attempt_identity_conflict");
        if (args.source === "annex") {
            const parent = await authorizedAnnexParent(ctx, request);
            if (
                parent._id !== args.parentFetchId ||
                args.annexNames !== undefined
            )
                throw sourcePreparationError("attempt_identity_conflict");
        } else if (
            args.parentFetchId ||
            args.annexNames?.some((name) => {
                const file = secSubmissionsFileIdentity(name);
                return file?.cik !== request.cik || file.source !== "annex";
            })
        ) {
            throw sourcePreparationError("attempt_identity_conflict");
        }

        const existing = await ctx.db
            .query("secFilingIndexFetches")
            .withIndex("by_provider_call", (q) =>
                q.eq("providerCallId", receipt._id),
            )
            .unique();
        if (existing) {
            if (
                existing.rowCount !== args.rowCount ||
                existing.parentFetchId !== args.parentFetchId ||
                stableStringify(existing.annexNames ?? []) !==
                    stableStringify(args.annexNames ?? [])
            )
                throw sourcePreparationError("attempt_identity_conflict");
            return existing._id;
        }
        return ctx.db.insert("secFilingIndexFetches", {
            ...args,
            cik: request.cik,
            settledAt: receipt.completedAt,
        });
    },
});

export const fill = internalMutation({
    args: {
        fetchId: v.id("secFilingIndexFetches"),
        rows: v.array(
            v.object({
                accessionNumber: v.string(),
                form: v.string(),
                filingDate: v.string(),
                primaryDocument: v.string(),
            }),
        ),
    },
    returns: v.null(),
    handler: async (ctx, args): Promise<null> => {
        const fetch = await ctx.db.get(args.fetchId);
        if (!fetch) throw sourcePreparationError("sec_index_fill_invalid");
        const { cik, settledAt, url } = fetch;
        const newer = await ctx.db
            .query("secFilingIndexFetches")
            .withIndex("by_cik_and_url_and_settled_at", (q) =>
                q.eq("cik", cik).eq("url", url).gt("settledAt", settledAt),
            )
            .first();
        if (newer) return null;
        for (const [index, row] of args.rows.entries()) {
            if (
                canonicalSecAccession(row.accessionNumber) !==
                    row.accessionNumber ||
                parseProviderDate(row.filingDate)?.precision !== "day" ||
                !row.form.trim() ||
                !row.primaryDocument.trim()
            )
                throw sourcePreparationError("sec_index_fill_invalid");
            if (
                !hasTransactionRoom(
                    await ctx.meta.getTransactionMetrics(),
                    CONVEX_MAX_DOCUMENT_BYTES,
                    1,
                )
            ) {
                await ctx.scheduler.runAfter(0, internal.secFilingIndex.fill, {
                    fetchId: args.fetchId,
                    rows: args.rows.slice(index),
                });
                break;
            }
            const previous = await ctx.db
                .query("secFilingIndexRows")
                .withIndex("by_cik_and_accession", (q) =>
                    q.eq("cik", cik).eq("accessionNumber", row.accessionNumber),
                )
                .unique();
            if (
                previous &&
                (previous.settledAt > settledAt ||
                    (previous.settledAt === settledAt &&
                        previous.fetchId >= args.fetchId) ||
                    (previous.form === row.form &&
                        previous.filingDate === row.filingDate &&
                        previous.primaryDocument === row.primaryDocument))
            )
                continue;

            const values = { ...row, cik, settledAt, fetchId: args.fetchId };
            if (previous) await ctx.db.replace(previous._id, values);
            else await ctx.db.insert("secFilingIndexRows", values);
        }
        return null;
    },
});

export const filingFacts = internalQuery({
    args: { cik: v.string(), accessionNumber: v.string() },
    handler: async (ctx, args) => {
        const accession = canonicalSecAccession(args.accessionNumber);
        if (!accession) return null;
        return ctx.db
            .query("secFilingIndexRows")
            .withIndex("by_cik_and_accession", (q) =>
                q.eq("cik", args.cik).eq("accessionNumber", accession),
            )
            .unique();
    },
});
