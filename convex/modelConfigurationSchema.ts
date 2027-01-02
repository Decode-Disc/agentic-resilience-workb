import {
    reasoningEffortValues,
    reasoningPreferenceValues,
} from "./modelConfigurationValues";

export { reasoningEffortValues } from "./modelConfigurationValues";

import { responseControlConfiguration } from "@convex/domain/workbenchResponseControlContracts";
import { defineTable } from "convex/server";
import { type Infer, v } from "convex/values";

export const modelPriceCeiling = v.object({
    input: v.number(),
    output: v.number(),
});
export type ModelPriceCeiling = Infer<typeof modelPriceCeiling>;

export const modelAgent = v.union(
    v.literal("workbench"),
    v.literal("sources"),
    v.literal("investigation"),
    v.literal("synthesis"),
    v.literal("saved_material_inspection"),
);
export const reasoningEffort = v.union(
    ...reasoningEffortValues.map((value) => v.literal(value)),
);
export const reasoningPreference = v.union(
    ...reasoningPreferenceValues.map((value) => v.literal(value)),
);
export const qualificationReasoningSelection = v.object({
    workbench: reasoningPreference,
    sources: reasoningPreference,
});
export const initialModelSelection = v.object({
    catalogId: v.id("modelCatalog"),
    reasoningEffort: v.optional(reasoningEffort),
});
/** Shared preparation identity for administrator admission and its action. */
export const modelPreparationInput = v.object({
    model: v.string(),
    provider: v.optional(v.string()),
    catalogId: v.optional(v.id("modelCatalog")),
    label: v.string(),
    requestKey: v.string(),
    expectedRevision: v.optional(v.number()),
    /** Smaller window than the provider's, so a local qualification can exercise compaction on a large-window model. */
    declaredContextWindow: v.optional(v.number()),
    approvedPrices: v.optional(modelPriceCeiling),
    summarizeHistoryAbove: v.optional(v.union(v.number(), v.null())),
});
export const modelDescriptor = v.object({
    contextWindow: v.number(),
    maxTokens: v.number(),
    verifiedRouteMaxOutputTokens: v.optional(v.number()),
    reasoning: v.boolean(),
    reasoningEfforts: v.optional(v.array(reasoningEffort)),
    reasoningMandatory: v.optional(v.boolean()),
    reasoningDefault: v.optional(reasoningEffort),
    supportedParameters: v.optional(v.array(v.string())),
    inputPrice: v.number(),
    outputPrice: v.number(),
    cacheReadPrice: v.number(),
    cacheWritePrice: v.optional(v.number()),
    longRequestPrices: v.optional(
        v.array(
            v.object({
                inputTokensAbove: v.number(),
                inputPrice: v.number(),
                outputPrice: v.number(),
                cacheReadPrice: v.number(),
                cacheWritePrice: v.number(),
            }),
        ),
    ),
    approvedPrices: v.optional(modelPriceCeiling),
    summarizeHistoryAbove: v.optional(v.number()),
    structuredOutputs: v.boolean(),
});
export const effectiveModelConfiguration = v.object({
    model: v.string(),
    provider: v.optional(v.string()),
    descriptor: modelDescriptor,
    reasoningEffort: v.optional(reasoningEffort),
});
export const nativeProfile = v.object({
    key: v.string(),
    bytes: v.number(),
    effectiveMaxOutputTokens: v.optional(v.number()),
});
export const modelConfigurationTables = {
    responseControlSettings: defineTable({
        key: v.literal("global"),
        ...responseControlConfiguration.fields,
        revision: v.number(),
        updatedAt: v.number(),
    }).index("by_key", ["key"]),
    modelCatalog: defineTable({
        model: v.string(),
        provider: v.optional(v.string()),
        label: v.string(),
        revision: v.number(),
        enabled: v.boolean(),
        workbenchSelectable: v.boolean(),
        status: v.union(
            v.literal("preparing"),
            v.literal("ready"),
            v.literal("failed"),
        ),
        failure: v.optional(v.string()),
        currentRevisionId: v.optional(v.id("modelRevisions")),
        defaultsInitialized: v.optional(v.boolean()),
        preparedSerializer: v.optional(v.string()),
        preparedProfileCatalog: v.optional(v.string()),
        /** Recorded automatic profile-refresh failure code; cleared by the next successful refresh. */
        autoProfileRefreshFailure: v.optional(v.string()),
        /** Automatic refresh claim/blocked-until timestamp (ms); a future value suppresses re-entry. */
        autoProfileRefreshClaimedUntil: v.optional(v.number()),
        /** Fencing token for the live automatic refresh claim; cleared when the claim ends. */
        autoProfileRefreshClaim: v.optional(v.string()),
        preparationKey: v.string(),
        preparationHash: v.string(),
        lastUpdateKey: v.optional(v.string()),
        lastUpdateHash: v.optional(v.string()),
        updatedAt: v.number(),
    })
        .index("by_model_and_provider", ["model", "provider"])
        .index("by_preparation_key", ["preparationKey"])
        .index("by_enabled_and_workbench_selectable", [
            "enabled",
            "workbenchSelectable",
        ]),
    modelRevisions: defineTable({
        catalogId: v.id("modelCatalog"),
        revision: v.number(),
        ...effectiveModelConfiguration.fields,
        reasoningPreference: v.optional(reasoningPreference),
        preparationHash: v.string(),
        createdAt: v.number(),
    }).index("by_catalog_and_revision", ["catalogId", "revision"]),
    nativeInputProfiles: defineTable(nativeProfile).index("by_key", ["key"]),
    agentModelSettings: defineTable({
        agent: modelAgent,
        catalogId: v.id("modelCatalog"),
        revision: v.number(),
        requestKey: v.string(),
        requestHash: v.string(),
        updatedAt: v.number(),
    }).index("by_agent", ["agent"]),
};
