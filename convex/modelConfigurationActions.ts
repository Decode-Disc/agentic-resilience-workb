"use node";

import { executionError } from "@convex/execution/errors";
import {
    modelPrepared,
    revisionRoute,
} from "@convex/execution/modelConfigurationCore";
import { browserModelMetadata } from "@convex/fixtures/browserModelMetadata";
import { offerPriceApproval } from "@convex/integrations/modelOffers";
import {
    readModelPrices,
    requiredHost,
} from "@convex/integrations/openRouterAccounting";
import { verifyResponseControlModel as verifyDecisionsModel } from "@convex/integrations/responseCoherence";
import {
    highestModelPrices,
    modelCost,
    pricesApproved,
} from "@convex/modelRequestPolicy";
import {
    BASE_APPROVED_MODEL_PRICES,
    MIN_MODEL_CONTEXT_WINDOW_TOKENS,
    MODEL_CATALOG_MAX_ENDPOINTS,
    MODEL_CATALOG_MAX_RESPONSE_BYTES,
    MODEL_CATALOG_MAX_ROWS,
    MODEL_CATALOG_REFRESH_TIMEOUT_MS,
    MODEL_METADATA_REQUEST_TIMEOUT_MS,
    NATIVE_PROFILE_AUTO_REFRESH_LEASE_MS,
    NATIVE_PROFILE_AUTO_REFRESH_RETRY_MS,
    NATIVE_PROFILE_BATCH_SIZE,
    NATIVE_PROFILE_PREPARATION_TIMEOUT_MS,
} from "@convex/resourcePolicy";
import type { FunctionReturnType } from "convex/server";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { type ActionCtx, action, internalAction } from "./_generated/server";
import { readBoundedBody } from "./integrations/boundedBody";
import { highestSummaryThreshold } from "./integrations/modelCapacity";
import {
    INITIAL_MODEL_CATALOG,
    NATIVE_PROFILE_CATALOG,
    recommendedReasoningEffort,
} from "./integrations/modelRouting";
import { readOpenRouterApiKey } from "./integrations/openRouterConfiguration";
import { prepareNativeProfiles } from "./integrations/piModelProfiles";
import {
    modelDescriptor,
    modelPreparationInput,
    modelPriceCeiling,
    type nativeProfile,
    reasoningEffortValues,
} from "./modelConfigurationSchema";

const FILTERED_MODELS_URL = "https://openrouter.ai/api/v1/models/user";
const MODEL_ID_PATTERN = /^[\w.-]+\/[\w.:-]+$/;
const QUOTE_KNOWN_ERRORS = [
    "missing_configuration",
    "model_not_compatible",
    "model_unavailable",
    "provider_unavailable",
] as const;

function knownConfigurationError(error: unknown) {
    const known =
        error instanceof Error
            ? QUOTE_KNOWN_ERRORS.find((code) => code === error.message)
            : undefined;
    return executionError(known ?? "configuration_unavailable");
}

const result = v.object({
    catalogId: v.id("modelCatalog"),
    revision: v.number(),
    ready: v.boolean(),
    failure: v.optional(v.string()),
});

async function readMetadata(
    url: string,
    signal: AbortSignal,
): Promise<unknown> {
    const fixture = browserModelMetadata(url);
    if (fixture !== undefined) return fixture;
    const apiKey = readOpenRouterApiKey()?.trim();
    if (!apiKey) throw new Error("missing_configuration");
    const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(MODEL_METADATA_REQUEST_TIMEOUT_MS),
        ]),
        headers: {
            accept: "application/json",
            Authorization: `Bearer ${apiKey}`,
        },
    });
    if (!response.ok) throw new Error("catalog_unavailable");
    const body = await readBoundedBody(
        response,
        MODEL_CATALOG_MAX_RESPONSE_BYTES,
    );
    if (body.kind === "too_large") throw new Error("catalog_capacity");
    if (body.kind === "missing") throw new Error("catalog_unavailable");
    return JSON.parse(body.text);
}
function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("catalog_invalid");
    return value as Record<string, unknown>;
}

/** Reads and parses the catalogue row and endpoint answer for one model and its required host. */
async function readModelMetadata(
    model: string,
    provider: string | undefined,
    signal: AbortSignal,
): Promise<{
    model: Record<string, unknown>;
    endpoints: Record<string, unknown>[];
}> {
    const catalog = object(await readMetadata(FILTERED_MODELS_URL, signal));
    if (
        !Array.isArray(catalog.data) ||
        catalog.data.length > MODEL_CATALOG_MAX_ROWS
    )
        throw new Error("catalog_invalid");
    let entry = catalog.data.map(object).find((row) => row.id === model);
    if (!entry) throw new Error("model_unavailable");
    const metadata = object(
        await readMetadata(
            `https://openrouter.ai/api/v1/models/${model.split("/").map(encodeURIComponent).join("/")}/endpoints`,
            signal,
        ),
    );
    const data = object(metadata.data);
    if (
        data.id !== model ||
        !Array.isArray(data.endpoints) ||
        data.endpoints.length > MODEL_CATALOG_MAX_ENDPOINTS
    )
        throw new Error("catalog_invalid");
    const endpoints = data.endpoints.map(object);
    if (provider) {
        const endpoint = endpoints.find((row) => row.tag === provider);
        if (endpoint?.status !== 0) throw new Error("provider_unavailable");
        entry = {
            ...entry,
            ...endpoint,
            top_provider: {
                max_completion_tokens: endpoint.max_completion_tokens,
            },
        };
    }
    return { model: entry, endpoints };
}

async function readProfileBatches(
    ctx: ActionCtx,
    keys: string[],
    system = false,
): Promise<Infer<typeof nativeProfile>[]> {
    const profiles: Infer<typeof nativeProfile>[] = [];
    for (
        let offset = 0;
        offset < keys.length;
        offset += NATIVE_PROFILE_BATCH_SIZE
    ) {
        profiles.push(
            ...(await ctx.runQuery(
                system
                    ? internal.modelConfiguration.profilesSystem
                    : internal.modelConfiguration.profiles,
                {
                    keys: keys.slice(
                        offset,
                        offset + NATIVE_PROFILE_BATCH_SIZE,
                    ),
                },
            )),
        );
    }
    return profiles;
}
async function stageProfilePrefixBatches(
    ctx: ActionCtx,
    profiles: Infer<typeof nativeProfile>[],
    system = false,
): Promise<Infer<typeof nativeProfile>[]> {
    let offset = 0;
    for (
        ;
        offset + NATIVE_PROFILE_BATCH_SIZE < profiles.length;
        offset += NATIVE_PROFILE_BATCH_SIZE
    ) {
        await ctx.runMutation(
            system
                ? internal.modelConfiguration.retainNativeProfileBatchSystem
                : internal.modelConfiguration.retainNativeProfileBatch,
            {
                profileCatalog: NATIVE_PROFILE_CATALOG,
                profiles: profiles.slice(
                    offset,
                    offset + NATIVE_PROFILE_BATCH_SIZE,
                ),
            },
        );
    }
    return profiles.slice(offset);
}

/** An entry prepared before approvals existed keeps the base ceiling; a new one has no approval. */
function baseApproval(previouslyPrepared: boolean) {
    return previouslyPrepared ? BASE_APPROVED_MODEL_PRICES : undefined;
}

async function prepareModel(
    ctx: ActionCtx,
    args: Infer<typeof modelPreparationInput>,
): Promise<Infer<typeof result>> {
    const provider = requiredHost(args.model) ?? args.provider;
    await ctx.runQuery(internal.modelConfiguration.authorize, {});
    const pending = await ctx.runMutation(
        internal.modelConfiguration.beginPreparation,
        { ...args, provider },
    );
    const outcome: Infer<typeof result> = {
        catalogId: pending.catalogId,
        revision: pending.revision,
        ready: pending.ready,
        ...(!pending.ready && pending.failure
            ? { failure: pending.failure }
            : {}),
    };
    if (!pending.claimed) return outcome;
    try {
        const signal = AbortSignal.timeout(MODEL_CATALOG_REFRESH_TIMEOUT_MS);
        const { model, endpoints } = await readModelMetadata(
            args.model,
            provider,
            signal,
        );
        const parameters = model.supported_parameters;
        if (
            !Array.isArray(parameters) ||
            parameters.length > 128 ||
            parameters.some(
                (value) => typeof value !== "string" || value.length > 100,
            ) ||
            !parameters.includes("tools") ||
            !parameters.includes("max_tokens")
        )
            throw new Error("model_not_compatible");
        const prices = readModelPrices(object(model.pricing));
        const top = model.top_provider ? object(model.top_provider) : {};
        const reasoning = model.reasoning ? object(model.reasoning) : {};
        const advertised = reasoning.supported_efforts;
        if (
            advertised !== undefined &&
            advertised !== null &&
            (!Array.isArray(advertised) ||
                advertised.some(
                    (value) =>
                        !reasoningEffortValues.some(
                            (effort) => effort === value,
                        ),
                ))
        )
            throw new Error("model_not_compatible");
        const reasoningMandatory =
            parameters.includes("reasoning") && reasoning.mandatory === true;
        const reasoningEfforts = parameters.includes("reasoning")
            ? reasoningEffortValues.filter(
                  (effort) =>
                      (advertised === null ||
                          (Array.isArray(advertised) &&
                              advertised.includes(effort))) &&
                      !(reasoningMandatory && effort === "none"),
              )
            : [];
        const reasoningDefault = reasoningEffortValues.find(
            (effort) =>
                effort === reasoning.default_effort &&
                reasoningEfforts.includes(effort),
        );
        const descriptor: Infer<typeof modelDescriptor> = {
            contextWindow: Number(model.context_length),
            maxTokens: Number(top.max_completion_tokens),
            reasoning: parameters.includes("reasoning"),
            reasoningEfforts,
            reasoningMandatory,
            ...(reasoningDefault ? { reasoningDefault } : {}),
            ...prices,
            structuredOutputs: parameters.includes("structured_outputs"),
            supportedParameters: parameters,
        };
        if (
            !Number.isSafeInteger(descriptor.contextWindow) ||
            descriptor.contextWindow < MIN_MODEL_CONTEXT_WINDOW_TOKENS ||
            !Number.isSafeInteger(descriptor.maxTokens) ||
            descriptor.maxTokens < 1
        )
            throw new Error("model_not_compatible");
        if (args.declaredContextWindow !== undefined) {
            if (args.declaredContextWindow > descriptor.contextWindow)
                throw new Error("model_not_compatible");
            descriptor.contextWindow = args.declaredContextWindow;
        }
        const summaryThreshold =
            args.summarizeHistoryAbove === undefined
                ? pending.previousSummaryThreshold
                : (args.summarizeHistoryAbove ?? undefined);
        if (summaryThreshold !== undefined) {
            if (
                summaryThreshold >
                highestSummaryThreshold(descriptor.contextWindow)
            )
                throw new Error("summary_threshold_too_high");
            descriptor.summarizeHistoryAbove = summaryThreshold;
        }
        if (!provider) {
            const active = endpoints.filter(
                (endpoint) => endpoint.status === 0,
            );
            const bounds = active.map((endpoint) => {
                const context = endpoint.context_length;
                const maximum = endpoint.max_completion_tokens ?? context;
                return typeof context === "number" &&
                    Number.isSafeInteger(context) &&
                    context >= 1 &&
                    typeof maximum === "number" &&
                    Number.isSafeInteger(maximum) &&
                    maximum >= 1
                    ? Math.min(context, maximum)
                    : undefined;
            });
            if (
                bounds.length > 0 &&
                bounds.every((bound): bound is number => bound !== undefined)
            )
                descriptor.verifiedRouteMaxOutputTokens = Math.min(
                    Math.max(
                        Math.min(
                            descriptor.maxTokens,
                            descriptor.contextWindow,
                        ),
                        ...bounds,
                    ),
                    args.declaredContextWindow ?? Number.POSITIVE_INFINITY,
                );
        }
        const approval = args.approvedPrices ?? pending.previousApproval;
        if (
            !pricesApproved(
                descriptor,
                approval ?? baseApproval(pending.previouslyPrepared),
            )
        )
            throw new Error("price_approval_required");
        // Only an administrator's own approval is stored: profile keys hash the whole descriptor.
        if (approval) descriptor.approvedPrices = approval;
        const profiles = await prepareNativeProfiles(
            {
                model: args.model,
                provider,
                reasoningEffort: recommendedReasoningEffort(descriptor),
            },
            descriptor,
            signal,
            (keys) => readProfileBatches(ctx, keys),
        );
        return await ctx.runMutation(
            internal.modelConfiguration.finishPreparation,
            {
                catalogId: pending.catalogId,
                revision: pending.revision,
                descriptor,
                profiles: await stageProfilePrefixBatches(ctx, profiles),
                profileCatalog: NATIVE_PROFILE_CATALOG,
            },
        );
    } catch (error) {
        const known =
            error instanceof Error &&
            [
                "catalog_unavailable",
                "catalog_capacity",
                "catalog_invalid",
                "missing_configuration",
                "model_unavailable",
                "provider_unavailable",
                "model_not_compatible",
                "price_approval_required",
                "summary_threshold_too_high",
            ].includes(error.message)
                ? error.message
                : "model_preparation_failed";
        // The stored failure keeps only a known code; the log keeps the original cause for diagnosis.
        console.warn("model_preparation_failed", {
            model: args.model,
            failure: known,
            cause: error instanceof Error ? error.message : String(error),
        });
        await ctx.runMutation(internal.modelConfiguration.failPreparation, {
            catalogId: pending.catalogId,
            revision: pending.revision,
            failure: known,
        });
        return { ...outcome, ready: false, failure: known };
    }
}

export const prepare = action({
    args: modelPreparationInput.fields,
    returns: result,
    handler: prepareModel,
});

const quoteResult = v.object({
    ...modelDescriptor.pick(
        "inputPrice",
        "outputPrice",
        "cacheReadPrice",
        "cacheWritePrice",
        "longRequestPrices",
    ).fields,
    provider: v.optional(v.string()),
    approvalRequired: v.boolean(),
    approval: modelPriceCeiling,
    offerCount: v.number(),
});

/** Read-only price quote and approval check for one model, with no inference or writes. */
export const quote = action({
    args: { model: v.string() },
    returns: quoteResult,
    handler: async (ctx, { model }): Promise<Infer<typeof quoteResult>> => {
        await ctx.runQuery(internal.modelConfiguration.authorize, {});
        if (!MODEL_ID_PATTERN.test(model) || model.length > 200)
            throw executionError("invalid_model_configuration");
        const provider = requiredHost(model);
        const existing: FunctionReturnType<
            typeof internal.modelConfiguration.findCatalog
        > = await ctx.runQuery(internal.modelConfiguration.findCatalog, {
            model,
            ...(provider ? { provider } : {}),
        });
        const revision: FunctionReturnType<
            typeof internal.modelConfiguration.revisionSystem
        > = existing?.currentRevisionId
            ? await ctx.runQuery(internal.modelConfiguration.revisionSystem, {
                  revisionId: existing.currentRevisionId,
              })
            : null;
        const signal = AbortSignal.timeout(MODEL_CATALOG_REFRESH_TIMEOUT_MS);
        try {
            const { model: entry, endpoints } = await readModelMetadata(
                model,
                provider,
                signal,
            );
            const prices = readModelPrices(object(entry.pricing));
            const reachable = provider
                ? endpoints.filter((endpoint) => endpoint.tag === provider)
                : endpoints;
            const { approval: offerApproval, offerCount } =
                offerPriceApproval(reachable);
            const rowApproval = highestModelPrices(modelCost(prices));
            return {
                ...(provider ? { provider } : {}),
                ...prices,
                approvalRequired: !pricesApproved(
                    prices,
                    revision?.descriptor.approvedPrices ??
                        baseApproval(revision !== null),
                ),
                approval: {
                    input: Math.max(offerApproval.input, rowApproval.input),
                    output: Math.max(offerApproval.output, rowApproval.output),
                },
                offerCount,
            };
        } catch (error) {
            throw knownConfigurationError(error);
        }
    },
});

/** Lists operator-allowed models that satisfy the preparation contract, with no inference or writes. */
export const available = action({
    args: {},
    returns: v.array(v.object({ model: v.string(), name: v.string() })),
    handler: async (ctx): Promise<Array<{ model: string; name: string }>> => {
        await ctx.runQuery(internal.modelConfiguration.authorize, {});
        const signal = AbortSignal.timeout(MODEL_CATALOG_REFRESH_TIMEOUT_MS);
        try {
            const catalog = object(
                await readMetadata(FILTERED_MODELS_URL, signal),
            );
            if (
                !Array.isArray(catalog.data) ||
                catalog.data.length > MODEL_CATALOG_MAX_ROWS
            )
                throw new Error("catalog_invalid");
            const options: Array<{ model: string; name: string }> = [];
            for (const item of catalog.data) {
                const row = object(item);
                if (
                    typeof row.id !== "string" ||
                    row.id.length > 200 ||
                    !MODEL_ID_PATTERN.test(row.id)
                )
                    continue;
                const parameters = row.supported_parameters;
                if (
                    !Array.isArray(parameters) ||
                    !parameters.includes("tools") ||
                    !parameters.includes("max_tokens")
                )
                    continue;
                try {
                    readModelPrices(object(row.pricing));
                } catch {
                    continue;
                }
                const name =
                    typeof row.name === "string"
                        ? row.name.replace(/^[^:]+:\s*/, "").trim()
                        : "";
                options.push({ model: row.id, name: name || row.id });
            }
            return options.sort(
                (a, b) =>
                    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
                    (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
            );
        } catch (error) {
            throw knownConfigurationError(error);
        }
    },
});

/** Verifies a response-controller model against OpenRouter's Decisions catalogue before campaign admission. */
export const verifyResponseControlModel = action({
    args: { model: v.string() },
    returns: v.object({
        model: v.string(),
        contextWindowTokens: v.number(),
    }),
    handler: async (
        ctx,
        { model },
    ): Promise<{ model: string; contextWindowTokens: number }> => {
        await ctx.runQuery(internal.modelConfiguration.authorize, {});
        const verified = await verifyDecisionsModel({ model });
        if (!verified.ok) throw executionError(verified.reason);
        return {
            model: verified.model,
            contextWindowTokens: verified.contextWindowTokens,
        };
    },
});

async function refreshRevision(
    ctx: ActionCtx,
    revision: Doc<"modelRevisions">,
    needsCatalogStamp: boolean,
    system = false,
) {
    const retainedKeys = new Set<string>();
    const profiles = await prepareNativeProfiles(
        revisionRoute(revision),
        revision.descriptor,
        AbortSignal.timeout(NATIVE_PROFILE_PREPARATION_TIMEOUT_MS),
        async (keys) => {
            const existing = await readProfileBatches(ctx, keys, system);
            for (const profile of existing)
                if (profile.effectiveMaxOutputTokens !== undefined)
                    retainedKeys.add(profile.key);
            return existing;
        },
    );
    const missing = profiles.filter(
        (profile) => !retainedKeys.has(profile.key),
    );
    if (missing.length === 0 && !needsCatalogStamp) return;
    await ctx.runMutation(
        system
            ? internal.modelConfiguration.retainRefreshedProfilesSystem
            : internal.modelConfiguration.retainRefreshedProfiles,
        {
            revisionId: revision._id,
            profileCatalog: NATIVE_PROFILE_CATALOG,
            profiles:
                missing.length > 0
                    ? await stageProfilePrefixBatches(ctx, missing, system)
                    : [],
        },
    );
}

async function refreshProfilesPage(
    ctx: ActionCtx,
    args: {
        catalogId: Doc<"modelCatalog">["_id"];
        cursor?: string | null;
    },
    system: boolean,
): Promise<{ isDone: boolean; continueCursor: string | null }> {
    const page = await ctx.runQuery(
        system
            ? internal.modelConfiguration.profileRevisionsSystem
            : internal.modelConfiguration.profileRevisions,
        args,
    );
    for (const revision of page.page)
        await refreshRevision(
            ctx,
            revision,
            revision._id === page.currentRevisionId && !page.catalogPrepared,
            system,
        );
    return {
        isDone: page.isDone,
        continueCursor: page.isDone ? null : page.continueCursor,
    };
}

/** Recalibrates one distinct retained revision per call; the caller follows the bounded continuation to include old pins. */
export const refreshProfiles = action({
    args: {
        catalogId: v.id("modelCatalog"),
        cursor: v.optional(v.union(v.string(), v.null())),
    },
    returns: v.object({
        isDone: v.boolean(),
        continueCursor: v.union(v.string(), v.null()),
    }),
    handler: async (
        ctx,
        args,
    ): Promise<{ isDone: boolean; continueCursor: string | null }> =>
        refreshProfilesPage(ctx, args, false),
});

/**
 * Automatic counterpart of the administrator refresh, driven by the cron in `convex/crons.ts`.
 * Claims each stale catalog once per invocation and follows the same bounded revision pagination;
 * a failed catalog records its failure and backs off instead of being marked prepared.
 */
export const refreshStaleProfiles = internalAction({
    args: {},
    returns: v.object({
        refreshed: v.array(v.id("modelCatalog")),
        failed: v.array(v.id("modelCatalog")),
    }),
    handler: async (
        ctx,
    ): Promise<{
        refreshed: Array<Doc<"modelCatalog">["_id"]>;
        failed: Array<Doc<"modelCatalog">["_id"]>;
    }> => {
        const refreshed: Array<Doc<"modelCatalog">["_id"]> = [];
        const failed: Array<Doc<"modelCatalog">["_id"]> = [];
        const attempted = new Set<Doc<"modelCatalog">["_id"]>();
        for (;;) {
            const now = Date.now();
            const stale = await ctx.runQuery(
                internal.modelConfiguration.staleProfileCatalogs,
                { now },
            );
            const catalogId = stale.find((id) => !attempted.has(id));
            if (!catalogId) break;
            attempted.add(catalogId);
            const claimToken = crypto.randomUUID();
            const claimed = await ctx.runMutation(
                internal.modelConfiguration.claimAutoProfileRefresh,
                {
                    catalogId,
                    now,
                    claimedUntil: now + NATIVE_PROFILE_AUTO_REFRESH_LEASE_MS,
                    claimToken,
                },
            );
            if (!claimed) continue;
            try {
                let cursor: string | null = null;
                let lostClaim = false;
                for (;;) {
                    const page = await refreshProfilesPage(
                        ctx,
                        { catalogId, cursor },
                        true,
                    );
                    const renewed = await ctx.runMutation(
                        internal.modelConfiguration.renewAutoProfileRefresh,
                        {
                            catalogId,
                            claimToken,
                            claimedUntil:
                                Date.now() +
                                NATIVE_PROFILE_AUTO_REFRESH_LEASE_MS,
                        },
                    );
                    if (!renewed) {
                        lostClaim = true;
                        break;
                    }
                    if (page.isDone) break;
                    if (!page.continueCursor || page.continueCursor === cursor)
                        throw new Error("profile_refresh_cursor_stalled");
                    cursor = page.continueCursor;
                }
                if (lostClaim) continue;
                const finished = await ctx.runMutation(
                    internal.modelConfiguration.finishAutoProfileRefresh,
                    {
                        catalogId,
                        claimToken,
                        blockedUntil:
                            Date.now() + NATIVE_PROFILE_AUTO_REFRESH_RETRY_MS,
                    },
                );
                if (finished.recordedFailure) failed.push(catalogId);
                else if (finished.applied) refreshed.push(catalogId);
            } catch (error) {
                const finished = await ctx.runMutation(
                    internal.modelConfiguration.finishAutoProfileRefresh,
                    {
                        catalogId,
                        claimToken,
                        failure:
                            error instanceof Error
                                ? error.message
                                : "profile_refresh_failed",
                        blockedUntil:
                            Date.now() + NATIVE_PROFILE_AUTO_REFRESH_RETRY_MS,
                    },
                );
                if (finished.applied) failed.push(catalogId);
            }
        }
        return { refreshed, failed };
    },
});

/** Creates the approved defaults once; existing administrative choices are never overwritten. */
export const initialize = action({
    args: {},
    returns: v.object({ ready: v.boolean() }),
    handler: async (ctx): Promise<{ ready: boolean }> => {
        await ctx.runQuery(internal.modelConfiguration.authorize, {});
        const initial = INITIAL_MODEL_CATALOG;
        for (const model of initial) {
            const existing: FunctionReturnType<
                typeof internal.modelConfiguration.findCatalog
            > = await ctx.runQuery(internal.modelConfiguration.findCatalog, {
                model: model.model,
            });
            if (existing?.status === "preparing") return { ready: false };
            if (existing?.status === "ready" && !modelPrepared(existing)) {
                const page = await ctx.runQuery(
                    internal.modelConfiguration.profileRevisions,
                    { catalogId: existing._id },
                );
                const revision = page.page[0];
                if (!revision || revision._id !== existing.currentRevisionId)
                    return { ready: false };
                await refreshRevision(ctx, revision, true);
            }
            const outcome =
                existing?.status === "ready"
                    ? {
                          catalogId: existing._id,
                          revision: existing.revision,
                          ready: true,
                      }
                    : await prepareModel(ctx, {
                          ...model,
                          requestKey: `initial:${model.model}:${existing?.revision ?? 0}`,
                          ...(existing?.currentRevisionId
                              ? {}
                              : { approvedPrices: BASE_APPROVED_MODEL_PRICES }),
                          ...(existing
                              ? {
                                    catalogId: existing._id,
                                    expectedRevision: existing.revision,
                                }
                              : {}),
                      });
            if (!outcome.ready) return { ready: false };
            await ctx.runMutation(
                internal.modelConfiguration.initializePrepared,
                { catalogId: outcome.catalogId, primary: model === initial[0] },
            );
        }
        return { ready: true };
    },
});
