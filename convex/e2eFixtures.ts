import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
    internalAction,
    internalMutation,
    internalQuery,
} from "./_generated/server";
import { SOURCE_COMPARISON_DISPOSITIONS } from "./domain/sourceComparison";
import {
    evidenceMatrixScenarioValidator,
    sourceReviewFixtureResultValidator,
} from "./e2eFixtureSeeding";
import {
    inspectDocumentaryRevision,
    inspectDocumentaryRevisionScenarioArgs,
    seedDocumentaryRevision,
    seedDocumentaryRevisionScenarioArgs,
} from "./e2eFixturesDocumentary";
import {
    commitEvidenceMatrixSeedArgs,
    commitEvidenceMatrixSeedHandler,
    commitRecordedSourceReviewArgs,
    commitRecordedSourceReviewHandler,
    inspectEvidenceMatrix,
    inspectEvidenceMatrixScenarioArgs,
    inspectRecordedSourceReviewArgs,
    inspectRecordedSourceReviewHandler,
    seedEvidenceMatrix,
    seedEvidenceMatrixScenarioArgs,
    seedRecordedSourceReviewArgs,
    seedRecordedSourceReviewHandler,
} from "./e2eFixturesEvidenceMatrix";
import {
    advanceSourcePreparation,
    advanceSourcePreparationFixtureArgs,
    seedAdministrationPagination,
    seedAdministrationPaginationScenarioArgs,
    stageSourcePreparationRecovery,
    stageSourcePreparationRecoveryFixtureArgs,
} from "./e2eFixturesPreparation";
import {
    commitSourceReading,
    commitSourceReadingFixtureArgs,
    completeSourceReview,
    completeSourceReviewScenarioArgs,
    inspectSourceReview,
    inspectSourceReviewScenarioArgs,
    scaleSourceReview,
    scaleSourceReviewFixtureArgs,
    seedInspectedSourceReview,
    seedInspectedSourceReviewScenarioArgs,
    seedSourceReview,
    seedSourceReviewScenarioArgs,
} from "./e2eFixturesSourceReview";
import schema from "./schema";
import { readerValidator } from "./sourcesWorkspace";
import { corpusRevisionApproved, workflow } from "./workflow";
export const sourceReviewWorkflow = workflow
    .define({
        args: {
            runId: v.id("researchRuns"),
        },
        returns: v.null(),
    })
    .handler(async (step, args): Promise<null> => {
        const approval = await step.awaitEvent(corpusRevisionApproved);
        await step.runMutation(
            internal.e2eFixtures.completeSourceReviewScenario,
            {
                runId: args.runId,
                corpusRevisionId: approval.corpusRevisionId,
                decisionId: approval.decisionId,
                expectedExecutionGeneration: approval.executionGeneration,
            },
        );
        return null;
    });

export const completeSourceReviewScenario = internalMutation({
    args: completeSourceReviewScenarioArgs,
    returns: v.null(),
    handler: completeSourceReview,
});

export const seedSourceReviewScenario = internalMutation({
    args: seedSourceReviewScenarioArgs,
    returns: sourceReviewFixtureResultValidator,
    handler: seedSourceReview,
});

export const inspectSourceReviewScenario = internalQuery({
    args: inspectSourceReviewScenarioArgs,
    returns: v.object({
        preparationEnabled: v.boolean(),
        lifecycleState: v.string(),
        executionStatus: v.string(),
        revisionStatus: v.string(),
        decisions: v.array(
            v.object({
                title: v.string(),
                decision: v.union(
                    v.literal("accepted"),
                    v.literal("pending"),
                    v.literal("rejected"),
                ),
            }),
        ),
        providerCallCount: v.number(),
        preparation: v.optional(
            v.object({
                preparationId: v.id("sourceSelectionProposalRebuilds"),
                executionGeneration: v.number(),
                deadlineAt: v.optional(v.number()),
            }),
        ),
        sourceReading: v.optional(
            v.object({
                sourceId: v.id("sources"),
                sourceCaptureId: v.id("sourceCaptures"),
                qualificationTaskId: v.id("aiTaskResults"),
                comparisonOutcome: v.optional(
                    v.union(
                        ...SOURCE_COMPARISON_DISPOSITIONS.map((value) =>
                            v.literal(value),
                        ),
                    ),
                ),
                contentHash: v.optional(v.string()),
                storageId: v.optional(v.id("_storage")),
                materializedVersion: v.optional(
                    v.object({
                        sourceVersionId: v.id("sourceVersions"),
                        contentHash: v.string(),
                        storageId: v.id("_storage"),
                        passageCount: v.number(),
                    }),
                ),
            }),
        ),
    }),
    handler: inspectSourceReview,
});

/** Seeds a labelled reading in the existing protected source-review fixture. */
export const seedInspectedSourceReviewScenario = internalAction({
    args: seedInspectedSourceReviewScenarioArgs,
    returns: sourceReviewFixtureResultValidator,
    handler: seedInspectedSourceReview,
});

export const commitSourceReadingFixture = internalMutation({
    args: commitSourceReadingFixtureArgs,
    returns: v.object({
        ...sourceReviewFixtureResultValidator.fields,
        reused: v.boolean(),
    }),
    handler: commitSourceReading,
});

/** Expands an admitted illustrative draft for bounded local review-performance checks. */
export const scaleSourceReviewFixture = internalMutation({
    args: scaleSourceReviewFixtureArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
        sourceCount: v.number(),
    }),
    handler: scaleSourceReview,
});

/**
 * Local-only E2E seed. Ownership derives exclusively from a claimed invitation
 * slot + bounded fixture key; visitor/auth IDs are never accepted. Showcase
 * seeds a real-looking artifact with exact passage hashes, registers the
 * deterministic durable CCC manifest, and starts the REAL evidence workflow
 * with terminal source statuses so retrieval dispatches zero I/O. Unavailable
 * seeds the same committed corpus but registers no manifest, so the workflow
 * pauses at claim_generation_unavailable with zero claims. No claim, policy,
 * lifecycle, or evidence_ready row is ever hand-inserted: those come only from
 * the production workflow.
 *
 * This is an internalAction only because Convex File Storage writes are
 * actions-only; all database seeding and the guarded workflow start run inside
 * the commitEvidenceMatrixSeed mutation in one transaction.
 */
export const seedEvidenceMatrixScenario = internalAction({
    args: seedEvidenceMatrixScenarioArgs,
    returns: evidenceMatrixScenarioValidator,
    handler: seedEvidenceMatrix,
});

/**
 * Guarded mutation that seeds all evidence-matrix fixture rows and starts the
 * real Phase 5 workflow. Never accepts visitor/auth IDs; ownership is derived
 * exclusively from the claimed invitation slot + bounded fixture key.
 */
export const commitEvidenceMatrixSeed = internalMutation({
    args: commitEvidenceMatrixSeedArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
        sourceIds: v.array(v.id("sources")),
        scenarioKind: v.union(v.literal("showcase"), v.literal("unavailable")),
        executionGeneration: v.number(),
        reused: v.boolean(),
    }),
    handler: commitEvidenceMatrixSeedHandler,
});

/**
 * Bounded inspector. Only lifecycle/execution/runId/counts/showcase flag,
 * claim identity/statements, providerCallCount, workflowId presence. Never
 * returns secrets, raw bodies, or internal hashes. Requires an exact
 * reservationKey match and the local-only gate.
 */
export const inspectEvidenceMatrixScenario = internalQuery({
    args: inspectEvidenceMatrixScenarioArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        fixtureKey: v.string(),
        lifecycleState: v.string(),
        executionStatus: v.string(),
        pauseReason: v.optional(v.string()),
        showcase: v.boolean(),
        providerCallCount: v.number(),
        workflowIdPresent: v.boolean(),
        sourceCount: v.number(),
        passageCount: v.number(),
        claimCount: v.number(),
        claimIds: v.array(v.id("claims")),
        claimStatements: v.array(v.string()),
        policyEvaluationCount: v.number(),
    }),
    handler: inspectEvidenceMatrix,
});

/** Reconstructs recorded qualifications against their exact original inputs, never against the new dossier angle. */
export const seedRecordedSourceReview = internalAction({
    args: seedRecordedSourceReviewArgs,
    returns: sourceReviewFixtureResultValidator,
    handler: seedRecordedSourceReviewHandler,
});

export const commitRecordedSourceReview = internalMutation({
    args: commitRecordedSourceReviewArgs,
    returns: v.object({
        ...sourceReviewFixtureResultValidator.fields,
        reused: v.boolean(),
    }),
    handler: commitRecordedSourceReviewHandler,
});

/** Bounded inspection of recorded review fixtures, including omissions rather than only selected sources. */
export const inspectRecordedSourceReview = internalQuery({
    args: inspectRecordedSourceReviewArgs,
    returns: v.object({
        sources: v.array(schema.doc("sources")),
        items: v.array(schema.doc("sourceSelectionProposalItems")),
        tasks: v.array(schema.doc("aiTaskResults")),
        providerCalls: v.number(),
        revisionStatus: v.string(),
    }),
    handler: inspectRecordedSourceReviewHandler,
});

/** Stages a local-only interrupted manual reading that cannot reach any external provider. */
export const stageSourcePreparationRecoveryFixture = internalMutation({
    args: stageSourcePreparationRecoveryFixtureArgs,
    returns: sourceReviewFixtureResultValidator,
    handler: stageSourcePreparationRecovery,
});

/** Stages illustrative workflow boundaries through the real projections and completion fence, without external I/O. */
export const advanceSourcePreparationFixture = internalMutation({
    args: advanceSourcePreparationFixtureArgs,
    returns: v.literal(true),
    handler: advanceSourcePreparation,
});

/** Supplies pagination data on a fresh deployment without starting work or reserving research. */
export const seedAdministrationPaginationScenario = internalMutation({
    args: seedAdministrationPaginationScenarioArgs,
    returns: v.object({
        evaluationRunIds: v.array(v.id("researchRuns")),
        browserRunIds: v.array(v.id("researchRuns")),
    }),
    handler: seedAdministrationPagination,
});

/** Seeds a claimed-slot-owned dossier with three retained documentary revisions for the local reader check. */
export const seedDocumentaryRevisionScenario = internalMutation({
    args: seedDocumentaryRevisionScenarioArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        sourceId: v.id("sources"),
        captureId: v.id("sourceCaptures"),
        qualificationIds: v.array(v.id("aiTaskResults")),
    }),
    handler: seedDocumentaryRevision,
});

/** Bounded, slot-owned inspection of the real reader projection for the local check. */
export const inspectDocumentaryRevisionScenario = internalQuery({
    args: inspectDocumentaryRevisionScenarioArgs,
    returns: v.union(v.null(), readerValidator),
    handler: inspectDocumentaryRevision,
});
