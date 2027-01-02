import {
    missionModel,
    modelPrepared,
    readResponseControlPolicy,
    requireAgentCompatibility,
    requireReasoningEffort,
    resolveAgentModel,
} from "./execution/modelConfigurationCore";

export {
    missionModel,
    modelPrepared,
    pinMissionModel,
    readResponseControlPolicy,
    requireReasoningEffort,
    resolveAgentModel,
    revisionRoute,
} from "./execution/modelConfigurationCore";

import {
    responseControlConfiguration,
    responseControlPolicy,
    validResponseControlConfiguration,
} from "@convex/domain/workbenchResponseControlContracts";
import {
    MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS,
    MIN_MODEL_CONTEXT_WINDOW_TOKENS,
    NATIVE_PROFILE_BATCH_SIZE,
    PERSISTENCE_PAGE_SIZE,
} from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
    internalMutation,
    internalQuery,
    type MutationCtx,
    mutation,
    type QueryCtx,
    query,
} from "./_generated/server";
import { requireAdmin } from "./administrationAuthority";
import { sha256Hex, stableStringify } from "./domain/sourcePassages";
import { assertPreparationExecutionFence } from "./domain/sourcePreparationAuthority";
import { requireDossierAuthority } from "./execution/authority";
import { executionError } from "./execution/errors";
import { highestSummaryThreshold } from "./integrations/modelCapacity";
import {
    modelConfigurationKey,
    NATIVE_MODEL_SERIALIZER,
    NATIVE_PROFILE_CATALOG,
    reasoningChoices,
    recommendedReasoningEffort,
    resolveReasoningPreference,
} from "./integrations/modelRouting";
import {
    effectiveModelConfiguration,
    modelAgent,
    modelDescriptor,
    modelPreparationInput,
    modelPriceCeiling,
    nativeProfile,
    reasoningEffort,
    reasoningPreference,
} from "./modelConfigurationSchema";
import { approvedModelPrices, pricesApproved } from "./modelRequestPolicy";
import schema from "./schema";

export const MODEL_AGENTS: Record<
    Infer<typeof modelAgent>,
    { label: string; implemented: boolean }
> = {
    workbench: { label: "Research partner", implemented: true },
    sources: {
        label: "Source researcher",
        implemented: true,
    },
    investigation: { label: "Investigation", implemented: false },
    synthesis: { label: "Synthesis", implemented: false },
    saved_material_inspection: {
        label: "Saved material inspection",
        implemented: true,
    },
};
const preparationResult = v.object({
    catalogId: v.id("modelCatalog"),
    revision: v.number(),
    ready: v.boolean(),
});
const claimedPreparationResult = preparationResult.extend({
    claimed: v.boolean(),
    previousApproval: v.optional(modelPriceCeiling),
    previousSummaryThreshold: v.optional(v.number()),
    previouslyPrepared: v.boolean(),
    failure: v.optional(v.string()),
});
const modelView = schema.doc("modelCatalog");
const modelHistoryView = v.object({
    summarizeAbove: v.union(v.number(), v.null()),
    maximum: v.union(v.number(), v.null()),
    longRequestsAbove: v.union(v.number(), v.null()),
});
const preparedModelView = v.object({
    ...schema.tables.modelCatalog.validator.fields,
    _id: v.id("modelCatalog"),
    _creationTime: v.number(),
    compatible: v.boolean(),
    history: modelHistoryView,
    reasoning: v.object({
        preference: v.union(reasoningPreference, v.null()),
        recommended: v.union(reasoningEffort, v.null()),
        effective: v.union(reasoningEffort, v.null()),
        choices: v.array(reasoningEffort),
    }),
});
export const list = query({
    args: {},
    returns: v.object({
        responseControl: responseControlPolicy,
        models: v.array(preparedModelView),
        assignments: v.array(schema.doc("agentModelSettings")),
        agents: v.array(
            v.object({
                agent: modelAgent,
                label: v.string(),
                implemented: v.boolean(),
            }),
        ),
    }),
    handler: async (ctx) => {
        await requireAdmin(ctx);
        return {
            responseControl: await readResponseControlPolicy(ctx),
            models: await Promise.all(
                (await ctx.db.query("modelCatalog").take(101)).map(
                    async (model) => {
                        const revision = model.currentRevisionId
                            ? await ctx.db.get(model.currentRevisionId)
                            : null;
                        const descriptor = revision?.descriptor;
                        const maximum = descriptor
                            ? highestSummaryThreshold(descriptor.contextWindow)
                            : 0;
                        return {
                            ...model,
                            compatible: modelPrepared(model),
                            history: {
                                summarizeAbove:
                                    descriptor?.summarizeHistoryAbove ?? null,
                                maximum:
                                    maximum >=
                                    MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS
                                        ? maximum
                                        : null,
                                longRequestsAbove: descriptor?.longRequestPrices
                                    ?.length
                                    ? Math.min(
                                          ...descriptor.longRequestPrices.map(
                                              (tier) => tier.inputTokensAbove,
                                          ),
                                      )
                                    : null,
                            },
                            reasoning: {
                                preference:
                                    revision?.reasoningPreference ??
                                    revision?.reasoningEffort ??
                                    null,
                                effective: revision?.reasoningEffort ?? null,
                                recommended: revision
                                    ? (recommendedReasoningEffort(
                                          revision.descriptor,
                                      ) ?? null)
                                    : null,
                                choices: revision
                                    ? reasoningChoices(revision.descriptor)
                                    : [],
                            },
                        };
                    },
                ),
            ),
            assignments: await ctx.db
                .query("agentModelSettings")
                .withIndex("by_agent")
                .take(10),
            agents: Object.entries(MODEL_AGENTS).map(([agent, info]) => ({
                agent: agent as Infer<typeof modelAgent>,
                ...info,
            })),
        };
    },
});
export const authorize = internalQuery({
    args: {},
    returns: v.null(),
    handler: async (ctx) => {
        await requireAdmin(ctx);
        return null;
    },
});
export const findCatalog = internalQuery({
    args: { model: v.string(), provider: v.optional(v.string()) },
    returns: v.union(modelView, v.null()),
    handler: async (ctx, args) => {
        await requireAdmin(ctx);
        const models = await ctx.db
            .query("modelCatalog")
            .withIndex("by_model_and_provider", (q) =>
                q.eq("model", args.model),
            )
            .take(101);
        return (
            models.find((model) => model.provider === args.provider) ??
            (args.provider === undefined ? (models[0] ?? null) : null)
        );
    },
});

export const initializePrepared = internalMutation({
    args: { catalogId: v.id("modelCatalog"), primary: v.boolean() },
    returns: v.null(),
    handler: async (ctx, args) => {
        const admin = await requireAdmin(ctx);
        const model = await ctx.db.get(args.catalogId);
        if (!model || !modelPrepared(model) || !model.currentRevisionId)
            throw executionError("model_unavailable");
        if (args.primary)
            requireAgentCompatibility(
                "sources",
                await ctx.db.get(model.currentRevisionId),
            );
        if (!model.defaultsInitialized) {
            if (args.primary) {
                const conversations = await ctx.db
                    .query("agentConversations")
                    .take(501);
                if (conversations.length > 500)
                    throw executionError("model_initialization_capacity");
                for (const conversation of conversations)
                    if (
                        conversation.definitionId === "workbench_v1" &&
                        !conversation.modelCatalogId
                    )
                        await ctx.db.patch(conversation._id, {
                            modelCatalogId: model._id,
                        });
            }
            await ctx.db.patch(model._id, {
                defaultsInitialized: true,
                ...(!model.lastUpdateKey
                    ? {
                          enabled: true,
                          workbenchSelectable: true,
                          revision: model.revision + 1,
                      }
                    : {}),
            });
            await ctx.db.insert("auditEvents", {
                actor: { type: "visitor", visitorId: admin._id },
                action: "model_configuration_changed",
                targetType: "model_catalog",
                targetId: model._id,
                reason: "Initial model settings established without replacing saved selections.",
                occurredAt: Date.now(),
            });
        }
        if (args.primary && (!model.lastUpdateKey || model.enabled))
            for (const agent of Object.keys(MODEL_AGENTS) as Infer<
                typeof modelAgent
            >[]) {
                const existing = await ctx.db
                    .query("agentModelSettings")
                    .withIndex("by_agent", (q) => q.eq("agent", agent))
                    .unique();
                if (!existing)
                    await ctx.db.insert("agentModelSettings", {
                        agent,
                        catalogId: model._id,
                        revision: 1,
                        requestKey: `initial:${agent}`,
                        requestHash: sha256Hex(model._id),
                        updatedAt: Date.now(),
                    });
            }
        return null;
    },
});

export const beginPreparation = internalMutation({
    args: modelPreparationInput.fields,
    returns: claimedPreparationResult,
    handler: async (
        ctx,
        args,
    ): Promise<Infer<typeof claimedPreparationResult>> => {
        await requireAdmin(ctx);
        if (
            !/^[\w.-]+\/[\w.:-]+$/.test(args.model) ||
            args.model.length > 200 ||
            (args.provider !== undefined &&
                (!/^[\w./-]+$/.test(args.provider) ||
                    args.provider.length > 100)) ||
            !args.label.trim() ||
            args.label.length > 100 ||
            !args.requestKey ||
            args.requestKey.length > 200 ||
            (args.declaredContextWindow !== undefined &&
                (!Number.isSafeInteger(args.declaredContextWindow) ||
                    args.declaredContextWindow <
                        MIN_MODEL_CONTEXT_WINDOW_TOKENS)) ||
            (args.approvedPrices !== undefined &&
                (!Number.isFinite(args.approvedPrices.input) ||
                    !Number.isFinite(args.approvedPrices.output) ||
                    args.approvedPrices.input < 0 ||
                    args.approvedPrices.output < 0)) ||
            (args.summarizeHistoryAbove !== undefined &&
                args.summarizeHistoryAbove !== null &&
                (!Number.isSafeInteger(args.summarizeHistoryAbove) ||
                    args.summarizeHistoryAbove <
                        MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS))
        )
            throw executionError("invalid_model_configuration");
        const hash = sha256Hex(stableStringify(args));
        const previous = await ctx.db
            .query("modelCatalog")
            .withIndex("by_preparation_key", (q) =>
                q.eq("preparationKey", args.requestKey),
            )
            .unique();
        if (previous) {
            if (previous.preparationHash !== hash)
                throw executionError("model_configuration_conflict");
            return {
                catalogId: previous._id,
                revision: previous.revision,
                ready: modelPrepared(previous),
                claimed: false,
                previouslyPrepared: previous.currentRevisionId !== undefined,
                ...(previous.failure ? { failure: previous.failure } : {}),
            };
        }
        const current = args.catalogId
            ? await ctx.db.get(args.catalogId)
            : await ctx.db
                  .query("modelCatalog")
                  .withIndex("by_model_and_provider", (q) =>
                      q.eq("model", args.model).eq("provider", args.provider),
                  )
                  .unique();
        if (args.catalogId && (!current || current.model !== args.model))
            throw executionError("model_configuration_conflict");
        if (current && args.expectedRevision !== current.revision)
            throw executionError("model_configuration_conflict");
        if (
            !current &&
            (await ctx.db.query("modelCatalog").take(100)).length >= 100
        )
            throw executionError("model_catalog_capacity");
        const currentRevision = current?.currentRevisionId
            ? await ctx.db.get(current.currentRevisionId)
            : null;
        const previousApproval = currentRevision?.descriptor.approvedPrices;
        const previousSummaryThreshold =
            currentRevision?.descriptor.summarizeHistoryAbove;
        const previouslyPrepared = currentRevision !== null;
        const fields = {
            model: args.model,
            provider: args.provider,
            label: args.label.trim(),
            revision: (current?.revision ?? 0) + 1,
            status: "preparing" as const,
            enabled: false,
            workbenchSelectable: false,
            preparationKey: args.requestKey,
            preparationHash: hash,
            updatedAt: Date.now(),
        };
        const claimed = {
            revision: fields.revision,
            ready: false,
            claimed: true,
            previouslyPrepared,
            ...(previousApproval ? { previousApproval } : {}),
            ...(previousSummaryThreshold !== undefined
                ? { previousSummaryThreshold }
                : {}),
        };
        if (current) {
            await ctx.db.patch(current._id, { ...fields, failure: undefined });
            return { catalogId: current._id, ...claimed };
        }
        return {
            catalogId: await ctx.db.insert("modelCatalog", fields),
            ...claimed,
        };
    },
});

/** Profile rows are additive and shared by immutable model revisions. */
async function retainNativeProfiles(
    ctx: MutationCtx,
    profiles: Infer<typeof nativeProfile>[],
) {
    if (!profiles.length || profiles.length > NATIVE_PROFILE_BATCH_SIZE)
        throw executionError("model_not_compatible");
    for (const profile of profiles) {
        if (
            !profile.key ||
            !Number.isSafeInteger(profile.bytes) ||
            profile.bytes < 1 ||
            profile.bytes > 1000000 ||
            (profile.effectiveMaxOutputTokens !== undefined &&
                (!Number.isSafeInteger(profile.effectiveMaxOutputTokens) ||
                    profile.effectiveMaxOutputTokens < 1))
        )
            throw executionError("model_not_compatible");
        const old = await ctx.db
            .query("nativeInputProfiles")
            .withIndex("by_key", (q) => q.eq("key", profile.key))
            .unique();
        if (old) {
            if (
                old.bytes !== profile.bytes ||
                (old.effectiveMaxOutputTokens !== undefined &&
                    profile.effectiveMaxOutputTokens !== undefined &&
                    old.effectiveMaxOutputTokens !==
                        profile.effectiveMaxOutputTokens)
            )
                throw executionError("model_profile_conflict");
            if (
                old.effectiveMaxOutputTokens === undefined &&
                profile.effectiveMaxOutputTokens !== undefined
            )
                await ctx.db.patch(old._id, {
                    effectiveMaxOutputTokens: profile.effectiveMaxOutputTokens,
                });
        } else await ctx.db.insert("nativeInputProfiles", profile);
    }
}

/** Revisions with identical route, descriptor and covered effort produce identical nativeInputProfiles keys. */
function revisionCalibrationSignature(revision: Doc<"modelRevisions">): string {
    const covered = new Set([
        recommendedReasoningEffort(revision.descriptor),
        ...reasoningChoices(revision.descriptor),
    ]);
    const extraEffort =
        revision.reasoningEffort !== undefined &&
        !covered.has(revision.reasoningEffort)
            ? revision.reasoningEffort
            : null;
    return sha256Hex(
        stableStringify({
            model: revision.model,
            provider: revision.provider ?? null,
            profileKey: modelConfigurationKey(revision.descriptor),
            extraEffort,
        }),
    );
}

function parseRevisionCursor(cursor: string | null | undefined): number | null {
    if (cursor === undefined || cursor === null) return null;
    const match = /^rev:(-?\d+)$/.exec(cursor);
    if (!match) throw executionError("invalid_model_configuration");
    const value = Number(match[1]);
    if (!Number.isSafeInteger(value))
        throw executionError("invalid_model_configuration");
    return value;
}

const profileRevisionsArgs = v.object({
    catalogId: v.id("modelCatalog"),
    cursor: v.optional(v.union(v.string(), v.null())),
});
const profileRevisionsResult = v.object({
    page: v.array(schema.doc("modelRevisions")),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    currentRevisionId: v.union(v.id("modelRevisions"), v.null()),
    catalogPrepared: v.boolean(),
});

/**
 * Bounded offline refresh yields one distinct calibration revision per page, skipping contiguous
 * identical descriptors. The system variant skips the administrator check for cron-driven refresh
 * and is reachable only through internal references.
 */
async function profileRevisionsImpl(
    ctx: QueryCtx,
    args: Infer<typeof profileRevisionsArgs>,
    system: boolean,
) {
    if (!system) await requireAdmin(ctx);
    const catalog = await ctx.db.get(args.catalogId);
    if (!catalog) throw executionError("model_unavailable");
    const beforeRevision = parseRevisionCursor(args.cursor);
    const scanLimit = PERSISTENCE_PAGE_SIZE.modelRevisionRefreshScan;
    const rows = await ctx.db
        .query("modelRevisions")
        .withIndex("by_catalog_and_revision", (q) =>
            beforeRevision === null
                ? q.eq("catalogId", args.catalogId)
                : q
                      .eq("catalogId", args.catalogId)
                      .lt("revision", beforeRevision),
        )
        .order("desc")
        .take(scanLimit + 1);
    const target = rows[0];
    if (!target)
        return {
            page: [],
            isDone: true,
            continueCursor: null,
            currentRevisionId: catalog.currentRevisionId ?? null,
            catalogPrepared: modelPrepared(catalog),
        };
    const targetSignature = revisionCalibrationSignature(target);
    let nextRevision: number | null = null;
    for (let i = 1; i < Math.min(rows.length, scanLimit); i++) {
        const candidate = rows[i];
        if (
            candidate &&
            revisionCalibrationSignature(candidate) !== targetSignature
        ) {
            nextRevision = candidate.revision;
            break;
        }
    }
    if (nextRevision === null && rows.length > scanLimit)
        nextRevision = rows[scanLimit]?.revision ?? null;
    return {
        page: [target],
        isDone: nextRevision === null,
        continueCursor:
            nextRevision === null ? null : `rev:${nextRevision + 1}`,
        currentRevisionId: catalog.currentRevisionId ?? null,
        catalogPrepared: modelPrepared(catalog),
    };
}

export const profileRevisions = internalQuery({
    args: profileRevisionsArgs.fields,
    returns: profileRevisionsResult,
    handler: (ctx, args) => profileRevisionsImpl(ctx, args, false),
});
export const profileRevisionsSystem = internalQuery({
    args: profileRevisionsArgs.fields,
    returns: profileRevisionsResult,
    handler: (ctx, args) => profileRevisionsImpl(ctx, args, true),
});

const revisionSystemResult = v.union(
    v.null(),
    v.object({
        revisionId: v.id("modelRevisions"),
        catalogId: v.id("modelCatalog"),
        model: v.string(),
        provider: v.optional(v.string()),
        reasoningEffort: v.optional(reasoningEffort),
        descriptor: modelDescriptor,
    }),
);

/** Returns one retained revision by id, including revisions grouped away by profile refresh. */
export const revisionSystem = internalQuery({
    args: { revisionId: v.id("modelRevisions") },
    returns: revisionSystemResult,
    handler: async (ctx, args) => {
        const revision = await ctx.db.get(args.revisionId);
        if (!revision) return null;
        return {
            revisionId: revision._id,
            catalogId: revision.catalogId,
            model: revision.model,
            ...(revision.provider ? { provider: revision.provider } : {}),
            ...(revision.reasoningEffort
                ? { reasoningEffort: revision.reasoningEffort }
                : {}),
            descriptor: revision.descriptor,
        };
    },
});

/** Exact profile keys include route, descriptor, tools and installed serializer identity. */
const profilesArgs = v.object({ keys: v.array(v.string()) });

async function profilesImpl(
    ctx: QueryCtx,
    args: Infer<typeof profilesArgs>,
    system: boolean,
) {
    if (!system) await requireAdmin(ctx);
    if (args.keys.length > NATIVE_PROFILE_BATCH_SIZE)
        throw executionError("model_not_compatible");
    const rows = await Promise.all(
        args.keys.map((key) =>
            ctx.db
                .query("nativeInputProfiles")
                .withIndex("by_key", (q) => q.eq("key", key))
                .unique(),
        ),
    );
    return rows.flatMap((row) =>
        row
            ? [
                  {
                      key: row.key,
                      bytes: row.bytes,
                      effectiveMaxOutputTokens: row.effectiveMaxOutputTokens,
                  },
              ]
            : [],
    );
}

export const profiles = internalQuery({
    args: profilesArgs.fields,
    returns: v.array(nativeProfile),
    handler: (ctx, args) => profilesImpl(ctx, args, false),
});
export const profilesSystem = internalQuery({
    args: profilesArgs.fields,
    returns: v.array(nativeProfile),
    handler: (ctx, args) => profilesImpl(ctx, args, true),
});
const retainNativeProfileBatchArgs = v.object({
    profileCatalog: v.string(),
    profiles: v.array(nativeProfile),
});

async function retainNativeProfileBatchImpl(
    ctx: MutationCtx,
    args: Infer<typeof retainNativeProfileBatchArgs>,
    system: boolean,
) {
    if (!system) await requireAdmin(ctx);
    if (args.profileCatalog !== NATIVE_PROFILE_CATALOG)
        throw executionError("model_profile_version_conflict");
    await retainNativeProfiles(ctx, args.profiles);
    return null;
}

export const retainNativeProfileBatch = internalMutation({
    args: retainNativeProfileBatchArgs.fields,
    returns: v.null(),
    handler: (ctx, args) => retainNativeProfileBatchImpl(ctx, args, false),
});
export const retainNativeProfileBatchSystem = internalMutation({
    args: retainNativeProfileBatchArgs.fields,
    returns: v.null(),
    handler: (ctx, args) => retainNativeProfileBatchImpl(ctx, args, true),
});
const retainRefreshedProfilesArgs = v.object({
    revisionId: v.id("modelRevisions"),
    profileCatalog: v.string(),
    profiles: v.array(nativeProfile),
});

async function retainRefreshedProfilesImpl(
    ctx: MutationCtx,
    args: Infer<typeof retainRefreshedProfilesArgs>,
    system: boolean,
) {
    if (!system) await requireAdmin(ctx);
    if (args.profileCatalog !== NATIVE_PROFILE_CATALOG)
        throw executionError("model_profile_version_conflict");
    const revision = await ctx.db.get(args.revisionId);
    const catalog = revision ? await ctx.db.get(revision.catalogId) : null;
    if (!revision || !catalog) throw executionError("model_unavailable");
    if (args.profiles.length > 0)
        await retainNativeProfiles(ctx, args.profiles);
    if (
        catalog.currentRevisionId === revision._id &&
        catalog.status === "ready"
    )
        await ctx.db.patch(catalog._id, {
            preparedSerializer: NATIVE_MODEL_SERIALIZER,
            preparedProfileCatalog: NATIVE_PROFILE_CATALOG,
            // A manual stamp deliberately transfers state and fences out any automatic
            // finisher; a system stamp mid-run leaves the live claim for its fenced finish.
            ...(!system
                ? {
                      autoProfileRefreshFailure: undefined,
                      autoProfileRefreshClaimedUntil: undefined,
                      autoProfileRefreshClaim: undefined,
                  }
                : {}),
        });
    return null;
}

export const retainRefreshedProfiles = internalMutation({
    args: retainRefreshedProfilesArgs.fields,
    returns: v.null(),
    handler: (ctx, args) => retainRefreshedProfilesImpl(ctx, args, false),
});
export const retainRefreshedProfilesSystem = internalMutation({
    args: retainRefreshedProfilesArgs.fields,
    returns: v.null(),
    handler: (ctx, args) => retainRefreshedProfilesImpl(ctx, args, true),
});

/** Ready catalogs needing automatic profile refresh and not currently claimed or backed off. */
export const staleProfileCatalogs = internalQuery({
    args: { now: v.number() },
    returns: v.array(v.id("modelCatalog")),
    handler: async (ctx, { now }): Promise<Array<Id<"modelCatalog">>> => {
        const rows = await ctx.db.query("modelCatalog").take(101);
        return rows
            .filter(
                (model) =>
                    model.status === "ready" &&
                    model.currentRevisionId &&
                    (!modelPrepared(model) ||
                        model.autoProfileRefreshFailure !== undefined) &&
                    !(
                        model.autoProfileRefreshClaimedUntil !== undefined &&
                        model.autoProfileRefreshClaimedUntil > now
                    ),
            )
            .map((model) => model._id);
    },
});

/** Claims one stale catalog for automatic refresh unless a live claim already covers it. */
export const claimAutoProfileRefresh = internalMutation({
    args: {
        catalogId: v.id("modelCatalog"),
        now: v.number(),
        claimedUntil: v.number(),
        claimToken: v.string(),
    },
    returns: v.union(v.string(), v.null()),
    handler: async (ctx, args): Promise<string | null> => {
        const model = await ctx.db.get(args.catalogId);
        if (!model?.currentRevisionId || model.status !== "ready") return null;
        if (
            modelPrepared(model) &&
            model.autoProfileRefreshFailure === undefined
        )
            return null;
        if (
            model.autoProfileRefreshClaimedUntil !== undefined &&
            model.autoProfileRefreshClaimedUntil > args.now
        )
            return null;
        await ctx.db.patch(model._id, {
            autoProfileRefreshClaimedUntil: args.claimedUntil,
            autoProfileRefreshClaim: args.claimToken,
        });
        return args.claimToken;
    },
});

/** Renews one fenced automatic refresh claim after a pagination page; a rotated token refuses. */
export const renewAutoProfileRefresh = internalMutation({
    args: {
        catalogId: v.id("modelCatalog"),
        claimToken: v.string(),
        claimedUntil: v.number(),
    },
    returns: v.boolean(),
    handler: async (ctx, args): Promise<boolean> => {
        const model = await ctx.db.get(args.catalogId);
        if (!model || model.autoProfileRefreshClaim !== args.claimToken)
            return false;
        await ctx.db.patch(model._id, {
            autoProfileRefreshClaimedUntil: args.claimedUntil,
        });
        return true;
    },
});

/**
 * Clears or records automatic refresh state without changing prepared stamps or status.
 * Only the claim holder may finish: a rotated or transferred claim makes this a no-op.
 * A success finish on a catalog that is still not prepared records a failure instead.
 */
export const finishAutoProfileRefresh = internalMutation({
    args: {
        catalogId: v.id("modelCatalog"),
        claimToken: v.string(),
        failure: v.optional(v.string()),
        blockedUntil: v.optional(v.number()),
    },
    returns: v.object({
        applied: v.boolean(),
        recordedFailure: v.boolean(),
    }),
    handler: async (
        ctx,
        args,
    ): Promise<{ applied: boolean; recordedFailure: boolean }> => {
        const model = await ctx.db.get(args.catalogId);
        if (!model || model.autoProfileRefreshClaim !== args.claimToken)
            return { applied: false, recordedFailure: false };
        const failure =
            args.failure ??
            (modelPrepared(model) ? undefined : "profile_refresh_unprepared");
        await ctx.db.patch(model._id, {
            autoProfileRefreshFailure: failure?.slice(0, 100),
            autoProfileRefreshClaimedUntil:
                failure === undefined ? undefined : args.blockedUntil,
            autoProfileRefreshClaim: undefined,
        });
        return { applied: true, recordedFailure: failure !== undefined };
    },
});

export const finishPreparation = internalMutation({
    args: {
        catalogId: v.id("modelCatalog"),
        revision: v.number(),
        descriptor: modelDescriptor,
        profiles: v.array(nativeProfile),
        profileCatalog: v.string(),
    },
    returns: preparationResult,
    handler: async (ctx, args) => {
        const admin = await requireAdmin(ctx);
        if (args.profileCatalog !== NATIVE_PROFILE_CATALOG)
            throw executionError("model_profile_version_conflict");
        const current = await ctx.db.get(args.catalogId);
        const preparationHash = sha256Hex(
            stableStringify({
                descriptor: args.descriptor,
                profiles: args.profiles,
            }),
        );
        if (
            current?.revision === args.revision &&
            current.status === "ready" &&
            current.currentRevisionId
        ) {
            const saved = await ctx.db.get(current.currentRevisionId);
            if (saved?.preparationHash !== preparationHash)
                throw executionError("model_configuration_conflict");
            return {
                catalogId: current._id,
                revision: current.revision,
                ready: true,
            };
        }
        if (
            !current ||
            current.revision !== args.revision ||
            current.status !== "preparing"
        )
            throw executionError("model_configuration_conflict");
        const d = args.descriptor;
        const prices = [
            d.inputPrice,
            d.outputPrice,
            d.cacheReadPrice,
            ...(d.cacheWritePrice !== undefined ? [d.cacheWritePrice] : []),
            ...(d.longRequestPrices ?? []).flatMap((tier) => [
                tier.inputTokensAbove,
                tier.inputPrice,
                tier.outputPrice,
                tier.cacheReadPrice,
                tier.cacheWritePrice,
            ]),
        ];
        if (
            !Number.isSafeInteger(d.contextWindow) ||
            d.contextWindow < MIN_MODEL_CONTEXT_WINDOW_TOKENS ||
            !Number.isSafeInteger(d.maxTokens) ||
            d.maxTokens < 1 ||
            (d.verifiedRouteMaxOutputTokens !== undefined &&
                (current.provider !== undefined ||
                    !Number.isSafeInteger(d.verifiedRouteMaxOutputTokens) ||
                    d.verifiedRouteMaxOutputTokens < 1)) ||
            prices.some((p) => !Number.isFinite(p) || p < 0) ||
            (d.longRequestPrices ?? []).some(
                (tier) => !Number.isSafeInteger(tier.inputTokensAbove),
            ) ||
            (d.summarizeHistoryAbove !== undefined &&
                (!Number.isSafeInteger(d.summarizeHistoryAbove) ||
                    d.summarizeHistoryAbove <
                        MIN_HISTORY_SUMMARY_THRESHOLD_TOKENS))
        )
            throw executionError("model_not_compatible");
        if (
            d.summarizeHistoryAbove !== undefined &&
            d.summarizeHistoryAbove > highestSummaryThreshold(d.contextWindow)
        )
            throw executionError("summary_threshold_too_high");
        const previous = current.currentRevisionId
            ? await ctx.db.get(current.currentRevisionId)
            : null;
        if (!pricesApproved(d, approvedModelPrices(d)))
            throw executionError("price_approval_required");
        await retainNativeProfiles(ctx, args.profiles);
        const preference = previous
            ? previous.reasoningPreference
            : "recommended";
        const effort =
            preference === undefined
                ? previous?.reasoningEffort
                : resolveReasoningPreference(d, preference);
        if (
            effort &&
            (!d.reasoning ||
                !d.reasoningEfforts?.includes(effort) ||
                (effort === "none" && d.reasoningMandatory))
        )
            throw executionError("model_effort_unavailable");
        const revisionId = await ctx.db.insert("modelRevisions", {
            catalogId: current._id,
            revision: current.revision,
            model: current.model,
            provider: current.provider,
            descriptor: d,
            preparationHash,
            reasoningPreference: preference,
            reasoningEffort: effort,
            createdAt: Date.now(),
        });
        await ctx.db.patch(current._id, {
            status: "ready",
            currentRevisionId: revisionId,
            failure: undefined,
            preparedSerializer: NATIVE_MODEL_SERIALIZER,
            preparedProfileCatalog: NATIVE_PROFILE_CATALOG,
            autoProfileRefreshFailure: undefined,
            autoProfileRefreshClaimedUntil: undefined,
            autoProfileRefreshClaim: undefined,
        });
        await ctx.db.insert("auditEvents", {
            actor: { type: "visitor", visitorId: admin._id },
            action: "model_configuration_changed",
            targetType: "model_catalog",
            targetId: current._id,
            reason: "Model preparation completed without inference.",
            occurredAt: Date.now(),
        });
        return {
            catalogId: current._id,
            revision: current.revision,
            ready: true,
        };
    },
});
export const failPreparation = internalMutation({
    args: {
        catalogId: v.id("modelCatalog"),
        revision: v.number(),
        failure: v.string(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        await requireAdmin(ctx);
        const current = await ctx.db.get(args.catalogId);
        if (
            current?.revision === args.revision &&
            current.status === "preparing"
        )
            await ctx.db.patch(current._id, {
                status: "failed",
                failure: args.failure.slice(0, 100),
            });
        return null;
    },
});

export const updateAvailability = mutation({
    args: {
        catalogId: v.id("modelCatalog"),
        expectedRevision: v.number(),
        enabled: v.boolean(),
        workbenchSelectable: v.boolean(),
        requestKey: v.string(),
    },
    returns: v.object({ revision: v.number() }),
    handler: async (ctx, args) => {
        const admin = await requireAdmin(ctx);
        const row = await ctx.db.get(args.catalogId);
        const hash = sha256Hex(stableStringify(args));
        if (row?.lastUpdateKey === args.requestKey) {
            if (row.lastUpdateHash !== hash)
                throw executionError("model_configuration_conflict");
            return { revision: row.revision };
        }
        if (!row || row.revision !== args.expectedRevision)
            throw executionError("model_configuration_conflict");
        if (row.status === "preparing")
            throw executionError("model_preparation_pending");
        if (args.enabled && (!modelPrepared(row) || !row.currentRevisionId))
            throw executionError("model_not_compatible");
        if (!args.requestKey || args.requestKey.length > 200)
            throw executionError("invalid_model_configuration");
        await ctx.db.patch(row._id, {
            enabled: args.enabled,
            workbenchSelectable: args.workbenchSelectable,
            revision: row.revision + 1,
            lastUpdateKey: args.requestKey,
            lastUpdateHash: hash,
            updatedAt: Date.now(),
        });
        await ctx.db.insert("auditEvents", {
            actor: { type: "visitor", visitorId: admin._id },
            action: "model_configuration_changed",
            targetType: "model_catalog",
            targetId: row._id,
            reason: args.enabled ? "Model enabled." : "Model disabled.",
            occurredAt: Date.now(),
        });
        return { revision: row.revision + 1 };
    },
});
/** A preference change creates a new default revision; engaged missions retain their pins. */
export const setReasoningPreference = mutation({
    args: {
        catalogId: v.id("modelCatalog"),
        expectedRevision: v.number(),
        requestKey: v.string(),
        preference: reasoningPreference,
    },
    returns: v.object({ revision: v.number() }),
    handler: async (ctx, args) => {
        const admin = await requireAdmin(ctx);
        const catalog = await ctx.db.get(args.catalogId);
        const hash = sha256Hex(stableStringify(args));
        if (catalog?.lastUpdateKey === args.requestKey) {
            if (catalog.lastUpdateHash !== hash)
                throw executionError("model_configuration_conflict");
            return { revision: catalog.revision };
        }
        if (
            !catalog ||
            catalog.revision !== args.expectedRevision ||
            !catalog.currentRevisionId
        )
            throw executionError("model_configuration_conflict");
        if (catalog.status === "preparing")
            throw executionError("model_preparation_pending");
        if (!args.requestKey || args.requestKey.length > 200)
            throw executionError("invalid_model_configuration");
        const current = await ctx.db.get(catalog.currentRevisionId);
        if (!current) throw executionError("model_unavailable");
        const effort = resolveReasoningPreference(
            current.descriptor,
            args.preference,
        );
        requireReasoningEffort(current, effort);
        const { _id, _creationTime, ...configuration } = current;
        const revision = catalog.revision + 1;
        const revisionId = await ctx.db.insert("modelRevisions", {
            ...configuration,
            revision,
            reasoningPreference: args.preference,
            reasoningEffort: effort,
            createdAt: Date.now(),
        });
        await ctx.db.patch(catalog._id, {
            revision,
            currentRevisionId: revisionId,
            lastUpdateKey: args.requestKey,
            lastUpdateHash: hash,
            updatedAt: Date.now(),
        });
        await ctx.db.insert("auditEvents", {
            actor: { type: "visitor", visitorId: admin._id },
            action: "model_configuration_changed",
            targetType: "model_catalog",
            targetId: catalog._id,
            reason: "Reasoning preference changed; existing mission pins preserved.",
            occurredAt: Date.now(),
        });
        return { revision };
    },
});
export const assign = mutation({
    args: {
        agent: modelAgent,
        catalogId: v.id("modelCatalog"),
        expectedRevision: v.number(),
        requestKey: v.string(),
    },
    returns: v.object({ revision: v.number() }),
    handler: async (ctx, args) => {
        const admin = await requireAdmin(ctx);
        const current = await ctx.db
            .query("agentModelSettings")
            .withIndex("by_agent", (q) => q.eq("agent", args.agent))
            .unique();
        const hash = sha256Hex(stableStringify(args));
        if (current?.requestKey === args.requestKey) {
            if (current.requestHash !== hash)
                throw executionError("model_configuration_conflict");
            return { revision: current.revision };
        }
        if (
            (current?.revision ?? 0) !== args.expectedRevision ||
            !args.requestKey ||
            args.requestKey.length > 200
        )
            throw executionError("model_configuration_conflict");
        const model = await ctx.db.get(args.catalogId);
        if (
            !model?.enabled ||
            !modelPrepared(model) ||
            !model.currentRevisionId ||
            (args.agent === "workbench" && !model.workbenchSelectable)
        )
            throw executionError("model_unavailable");
        requireAgentCompatibility(
            args.agent,
            await ctx.db.get(model.currentRevisionId),
        );
        const data = {
            agent: args.agent,
            catalogId: args.catalogId,
            revision: args.expectedRevision + 1,
            requestKey: args.requestKey,
            requestHash: hash,
            updatedAt: Date.now(),
        };
        if (current) await ctx.db.patch(current._id, data);
        else await ctx.db.insert("agentModelSettings", data);
        await ctx.db.insert("auditEvents", {
            actor: { type: "visitor", visitorId: admin._id },
            action: "model_configuration_changed",
            targetType: "agent_model",
            targetId: args.agent,
            reason: "Agent model assigned.",
            occurredAt: Date.now(),
        });
        return { revision: data.revision };
    },
});

/** The model is resolved once at admission; disabled catalogue entries cannot start new work. */
export const forMission = internalQuery({
    args: { missionId: v.id("agentMissions") },
    returns: v.union(effectiveModelConfiguration, v.null()),
    handler: async (ctx, args) => {
        const mission = await ctx.db.get(args.missionId);
        if (!mission) return null;
        await requireDossierAuthority(ctx, mission.runId);
        return (await missionModel(ctx, mission)) ?? null;
    },
});
export const forPreparation = internalMutation({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        expectedGeneration: v.number(),
    },
    returns: schema.doc("modelRevisions"),
    handler: async (ctx, args) => {
        const { preparation } = await assertPreparationExecutionFence(ctx.db, {
            preparationId: args.preparationId,
            now: Date.now(),
        });
        await requireDossierAuthority(ctx, preparation.runId);
        if (preparation.executionGeneration !== args.expectedGeneration)
            throw executionError("stale_execution");
        if (preparation.modelRevisionId) {
            const pinned = await ctx.db.get(preparation.modelRevisionId);
            if (!pinned) throw executionError("model_unavailable");
            return pinned;
        }
        const revision = await resolveAgentModel(ctx, "sources");
        await ctx.db.patch(preparation._id, { modelRevisionId: revision._id });
        return revision;
    },
});
export const profile = internalQuery({
    args: { key: v.string() },
    returns: v.union(v.number(), v.null()),
    handler: async (ctx, args) => {
        return (
            (
                await ctx.db
                    .query("nativeInputProfiles")
                    .withIndex("by_key", (q) => q.eq("key", args.key))
                    .unique()
            )?.bytes ?? null
        );
    },
});

/** Immutable turn snapshots use the same defaults and validation as administrative changes. */
export const setResponseControl = mutation({
    args: {
        expectedRevision: v.number(),
        ...responseControlConfiguration.fields,
    },
    returns: responseControlPolicy,
    handler: async (ctx, { expectedRevision, ...configuration }) => {
        await requireAdmin(ctx);
        if (
            !Number.isSafeInteger(expectedRevision) ||
            expectedRevision < 0 ||
            !validResponseControlConfiguration(configuration)
        )
            throw executionError("response_control_policy_invalid");
        const row = await ctx.db
            .query("responseControlSettings")
            .withIndex("by_key", (q) => q.eq("key", "global"))
            .unique();
        if ((row?.revision ?? 0) !== expectedRevision)
            throw executionError("version_conflict");
        const policy = { ...configuration, revision: expectedRevision + 1 };
        const value = {
            ...policy,
            key: "global" as const,
            updatedAt: Date.now(),
        };
        if (row) await ctx.db.replace(row._id, value);
        else await ctx.db.insert("responseControlSettings", value);
        return policy;
    },
});
