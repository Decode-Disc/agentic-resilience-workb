import { type Infer, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { sha256Hex } from "./domain/sourcePassages";
import { sourceQualificationValidator } from "./domain/sourceQualification";

/** Context-scoped identity prevents another browser session from adopting a prior fixture. */
export function fixtureReservationKey(
    fixtureKey: string,
    contextId?: Id<"browserTestContexts">,
) {
    return `e2e:${contextId ? `${contextId}:` : ""}${fixtureKey}`;
}

export const sourceReviewFixtureResultValidator = v.object({
    runId: v.id("researchRuns"),
    corpusRevisionId: v.id("corpusRevisions"),
    proposalId: v.id("sourceSelectionProposals"),
    proposalVersion: v.number(),
    sourceIds: v.array(v.id("sources")),
});
export type SourceReviewFixtureResult = Infer<
    typeof sourceReviewFixtureResultValidator
>;

export const recordedSourceMetadata = {
    canonicalUrl: v.string(),
    title: v.string(),
    origin: v.union(
        v.literal("sec"),
        v.literal("exa"),
        v.literal("analyst_url"),
    ),
    category: v.string(),
    secForm: v.optional(v.string()),
};

// The single committed normalized artifact for the evidence-matrix fixture.
export const FIXTURE_PASSAGES = [
    "CCC connects approximately 30,000 repair facilities and 300+ insurance carriers across its workflow network.",
    "The company processes over 28 million auto physical damage claims annually.",
    "OEM direct vehicle telematics could bypass traditional estimating network intermediaries.",
    "Adoption velocity of third-party multi-modal foundation models versus proprietary estimating logic remains undetermined.",
];
export const FIXTURE_ARTIFACT_TEXT = FIXTURE_PASSAGES.join("\n\n");
export const SOURCE_READING_FIXTURE_TEXT =
    "# Illustrative source\n\nThe author argues that agents could change the economics of workflow software at Reactive Systems Test Company. This is illustrative material for interface verification.";
export const SOURCE_COMPARISON_FIXTURE_TEXT = [
    "# Illustrative source comparison",
    "The author argues that Reactive Systems Test Company has no outstanding borrowing and can therefore fund its strategy without borrowing costs. This is illustrative material for interface verification.",
    "The author argues that agents could change the economics of workflow software at Reactive Systems Test Company. This is a separate illustrative argument for interface verification.",
].join("\n\n");

export function assertSourceReadingFixtureReplay(
    actual: string | undefined,
    requested: string | undefined,
) {
    if (actual !== requested)
        throw new Error("E2E reading scenario replay mismatch");
}

export function sourceComparisonFixturePrimaryText(
    outcome: "no_conflict_observed" | "possible_conflict",
) {
    return [
        outcome === "possible_conflict"
            ? "Reactive Systems Test Company reports outstanding borrowing. This is illustrative evidence for interface verification."
            : "Reactive Systems Test Company reports no outstanding borrowing. This is illustrative evidence for interface verification.",
        "Reactive Systems Test Company describes agents as an opportunity to change the economics of workflow software. This is illustrative evidence for interface verification.",
    ].join("\n\n");
}

export async function findSeededRun(
    ctx: MutationCtx,
    visitorId: Id<"visitors">,
    fixtureKey: string,
    scenarioKind: "showcase" | "unavailable",
    contextId: Id<"browserTestContexts">,
): Promise<{
    runId: Id<"researchRuns">;
    sourceIds: Array<Id<"sources">>;
    executionGeneration: number;
    scenarioKind: "showcase" | "unavailable";
} | null> {
    const oppositeKind =
        scenarioKind === "showcase" ? "unavailable" : "showcase";
    const oppositeReservationKey = fixtureReservationKey(
        `${fixtureKey}:${oppositeKind}`,
        contextId,
    );
    const oppositeRun = await ctx.db
        .query("researchRuns")
        .withIndex("by_owner_and_reservation_key", (query) =>
            query
                .eq("ownerVisitorId", visitorId)
                .eq("reservationKey", oppositeReservationKey),
        )
        .unique();
    if (oppositeRun) {
        throw new Error(
            `Conflicting E2E scenario kind replay mismatch for fixture key "${fixtureKey}"`,
        );
    }

    const sameReservationKey = fixtureReservationKey(
        `${fixtureKey}:${scenarioKind}`,
        contextId,
    );
    const existing = await ctx.db
        .query("researchRuns")
        .withIndex("by_owner_and_reservation_key", (query) =>
            query
                .eq("ownerVisitorId", visitorId)
                .eq("reservationKey", sameReservationKey),
        )
        .unique();
    if (!existing?.activeCorpusRevisionId) {
        return null;
    }
    const statuses = await ctx.db
        .query("evidenceSourceStatuses")
        .withIndex("by_run_and_execution_generation", (query) =>
            query
                .eq("runId", existing._id)
                .eq("executionGeneration", existing.executionGeneration),
        )
        .take(50);
    if (statuses.length === 0) {
        return null;
    }
    return {
        runId: existing._id,
        sourceIds: statuses.map((status) => status.sourceId),
        executionGeneration: existing.executionGeneration,
        scenarioKind,
    };
}

export type EvidenceMatrixSeedPipelineDependencies = {
    storeBlob: (blob: Blob) => Promise<Id<"_storage">>;
    deleteBlob: (storageId: Id<"_storage">) => Promise<void>;
    commitSeed: (args: {
        slotKey: string;
        fixtureKey: string;
        scenarioKind: "showcase" | "unavailable";
        storageId: Id<"_storage">;
        contentHash: string;
        byteCount: number;
    }) => Promise<{
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
        sourceIds: Array<Id<"sources">>;
        scenarioKind: "showcase" | "unavailable";
        executionGeneration: number;
        reused: boolean;
    }>;
};

export async function executeEvidenceMatrixSeedPipeline(
    args: {
        slotKey: string;
        fixtureKey: string;
        scenarioKind: "showcase" | "unavailable";
    },
    deps: EvidenceMatrixSeedPipelineDependencies,
): Promise<{
    runId: Id<"researchRuns">;
    corpusRevisionId: Id<"corpusRevisions">;
    sourceIds: Array<Id<"sources">>;
    scenarioKind: "showcase" | "unavailable";
    executionGeneration: number;
}> {
    const slotKey = args.slotKey.trim();
    const fixtureKey = args.fixtureKey.trim();
    if (!slotKey || !fixtureKey || fixtureKey.length > 80) {
        throw new Error("Invalid E2E fixture identifier");
    }
    const result = await storeFixtureArtifact(FIXTURE_ARTIFACT_TEXT, {
        storeBlob: deps.storeBlob,
        deleteBlob: deps.deleteBlob,
        commitSeed: (artifact) =>
            deps.commitSeed({
                slotKey,
                fixtureKey,
                scenarioKind: args.scenarioKind,
                ...artifact,
            }),
    });
    return {
        runId: result.runId,
        corpusRevisionId: result.corpusRevisionId,
        sourceIds: result.sourceIds,
        scenarioKind: result.scenarioKind,
        executionGeneration: result.executionGeneration,
    };
}

export async function storeFixtureArtifact<Result extends { reused: boolean }>(
    content: string,
    deps: Pick<
        EvidenceMatrixSeedPipelineDependencies,
        "storeBlob" | "deleteBlob"
    > & {
        commitSeed: (
            artifact: Pick<
                Parameters<
                    EvidenceMatrixSeedPipelineDependencies["commitSeed"]
                >[0],
                "storageId" | "contentHash" | "byteCount"
            >,
        ) => Promise<Result>;
    },
): Promise<Result> {
    const contentHash = sha256Hex(content);
    const byteCount = new TextEncoder().encode(content).length;
    const storageId = await deps.storeBlob(
        new Blob([content], { type: "text/plain; charset=utf-8" }),
    );
    try {
        const result = await deps.commitSeed({
            storageId,
            contentHash,
            byteCount,
        });
        if (result.reused) {
            try {
                await deps.deleteBlob(storageId);
            } catch (cleanupError) {
                const message =
                    cleanupError instanceof Error
                        ? cleanupError.message
                        : String(cleanupError);
                throw new Error(
                    `Failed to clean up duplicate storage blob on scenario reuse: ${message}`,
                );
            }
        }
        return result;
    } catch (error) {
        let cleanupFailure: unknown = null;
        try {
            await deps.deleteBlob(storageId);
        } catch (cleanupError) {
            cleanupFailure = cleanupError;
        }
        if (cleanupFailure) {
            const cleanupMessage =
                cleanupFailure instanceof Error
                    ? cleanupFailure.message
                    : String(cleanupFailure);
            if (error instanceof Error) {
                Object.defineProperty(error, "cleanupError", {
                    value: cleanupMessage,
                    enumerable: true,
                    configurable: true,
                });
            }
        }
        throw error;
    }
}

export const evidenceMatrixScenarioValidator = v.object({
    runId: v.id("researchRuns"),
    corpusRevisionId: v.id("corpusRevisions"),
    sourceIds: v.array(v.id("sources")),
    scenarioKind: v.union(v.literal("showcase"), v.literal("unavailable")),
    executionGeneration: v.number(),
});

export const recordedReadingValidator = v.object({
    qualificationVersion: v.optional(v.string()),
    ...recordedSourceMetadata,
    storageId: v.id("_storage"),
    contentHash: v.string(),
    byteCount: v.number(),
    inputHash: v.string(),
    responseHash: v.string(),
    normalizerVersion: v.string(),
    readingCompleteness: v.union(v.literal("complete"), v.literal("partial")),
    omittedPassageCount: v.number(),
    selectedPassages: v.array(
        v.object({
            passageKey: v.string(),
            startOffset: v.number(),
            endOffset: v.number(),
        }),
    ),
    qualification: v.optional(sourceQualificationValidator),
    failureReason: v.optional(v.string()),
});

export const DOCUMENTARY_PASSAGE =
    "Users have access to our network of insurers and their requirements, which can accelerate estimate reviews.";
export const FINANCE_PASSAGE =
    "The filing reports fiscal-year revenue mix and contract length for the workflow platform.";
