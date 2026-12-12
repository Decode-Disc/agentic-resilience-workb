import { SOURCE_COMPARISON_VERSION } from "@convex/domain/sourceComparison";
import { SOURCE_PREPARATION_EXECUTION_PLAN_VERSION } from "@convex/domain/sourcePreparationAuthority";
import { qualificationExecutionVersion } from "@convex/domain/sourceQualification";
import {
    SOURCE_RETRIEVAL_RANKING_POLICY,
    SOURCE_RETRIEVAL_VERSION,
} from "@convex/domain/sourceRetrievalPolicy";
import { isAdmitted } from "@convex/domain/visitorAdmission";
import { sourcePreparationWindowMs } from "@convex/resourceLimits";
import {
    RESOURCE_POLICY_VERSION,
    STRUCTURED_OUTPUT_POLICY,
} from "@convex/resourcePolicy";
import { readCampaignResearchDeadline } from "@convex/runWorkspace";
import { v } from "convex/values";
import { env, internalMutation, internalQuery } from "./_generated/server";
import {
    assertPreparationExecutionFence,
    readPreparationBudget,
    readPreparationConcurrency,
    readPreparationLimits,
    sourcePreparationError,
} from "./domain/sourcePreparationAuthority";
import schema from "./schema";

export const getForExecution = internalQuery({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        sourceId: v.optional(v.id("sources")),
        now: v.number(),
    },
    returns: schema.doc("sourceSelectionProposalRebuilds"),
    handler: async (ctx, args) =>
        (await assertPreparationExecutionFence(ctx.db, args)).preparation,
});

export const claimForDiscovery = internalMutation({
    args: {
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
        expectedExecutionGeneration: v.number(),
    },
    returns: v.id("sourceSelectionProposalRebuilds"),
    handler: async (ctx, args) => {
        const run = await ctx.db.get(args.runId);
        const revision = await ctx.db.get(args.corpusRevisionId);
        const visitor = run?.ownerVisitorId
            ? await ctx.db.get(run.ownerVisitorId)
            : null;
        const invitation = visitor
            ? await ctx.db.get(visitor.invitationId)
            : null;
        if (
            !run ||
            !revision ||
            !isAdmitted(visitor, invitation) ||
            run.executionStatus !== "running" ||
            run.lifecycleState !== "discovering_sources" ||
            run.executionGeneration !== args.expectedExecutionGeneration ||
            run.activeCorpusRevisionId !== revision._id ||
            revision.runId !== run._id ||
            revision.status !== "draft"
        )
            throw new Error("Source preparation execution is not active");
        const previous = run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null;
        if (
            previous?.kind === "preparation" &&
            previous.resourcePolicy !== RESOURCE_POLICY_VERSION
        )
            throw sourcePreparationError("resource_policy_unsupported");
        const qualificationVersion = qualificationExecutionVersion(
            previous?.kind === "preparation"
                ? previous.qualificationVersion
                : undefined,
        );
        const operationKey = `run:${run._id}:corpus:${revision._id}:generation:${run.executionGeneration}:preparation:${qualificationVersion}:comparison:${SOURCE_COMPARISON_VERSION}${env.SOURCE_RETRIEVAL_MODE ? `:retrieval:${SOURCE_RETRIEVAL_VERSION}:${env.SOURCE_RETRIEVAL_MODE}` : ""}`;
        const existing = await ctx.db
            .query("sourceSelectionProposalRebuilds")
            .withIndex("by_operation_key", (q) =>
                q.eq("operationKey", operationKey),
            )
            .unique();
        if (existing) return existing._id;
        const now = Date.now();
        const deadlineAt =
            previous?.kind === "preparation"
                ? (previous.deadlineAt ??
                  previous.createdAt + sourcePreparationWindowMs())
                : ((await readCampaignResearchDeadline(ctx, run)) ??
                  now + sourcePreparationWindowMs());
        const preparationId = await ctx.db.insert(
            "sourceSelectionProposalRebuilds",
            {
                runId: run._id,
                corpusRevisionId: revision._id,
                kind: "preparation",
                resourcePolicy: RESOURCE_POLICY_VERSION,
                structuredOutputPolicy: STRUCTURED_OUTPUT_POLICY,
                entryPoint: "initial_discovery",
                workflowVersion: run.workflowVersion ?? 1,
                executionGeneration: run.executionGeneration,
                policyVersion: qualificationVersion,
                qualificationVersion,
                executionPlanVersion:
                    previous?.kind === "preparation"
                        ? previous.executionPlanVersion
                        : SOURCE_PREPARATION_EXECUTION_PLAN_VERSION,
                modelRevisionId:
                    previous?.kind === "preparation"
                        ? previous.modelRevisionId
                        : undefined,
                comparisonVersion: SOURCE_COMPARISON_VERSION,
                ...(env.SOURCE_RETRIEVAL_MODE
                    ? {
                          retrievalVersion: SOURCE_RETRIEVAL_VERSION,
                          ...(previous?.kind === "preparation"
                              ? previous.retrievalRankingPolicy
                                  ? {
                                        retrievalRankingPolicy:
                                            previous.retrievalRankingPolicy,
                                    }
                                  : {}
                              : {
                                    retrievalRankingPolicy:
                                        SOURCE_RETRIEVAL_RANKING_POLICY,
                                }),
                          retrievalMode: env.SOURCE_RETRIEVAL_MODE,
                      }
                    : {}),
                operationKey,
                status: "started",
                progress: { phase: "reading", updatedAt: now },
                deadlineAt,
                leaseExpiresAt: deadlineAt,
                asOfTime:
                    previous?.kind === "preparation"
                        ? (previous.asOfTime ?? previous.createdAt)
                        : now,
                modelAttemptCount: 0,
                modelLimits: readPreparationLimits(),
                maxConcurrentSources: readPreparationConcurrency(),
                createdAt: now,
            },
        );
        await ctx.db.patch(run._id, {
            sourcePreparationId: preparationId,
            sourcePreparationBudget: await readPreparationBudget(
                ctx.db,
                run,
                previous?.kind === "preparation" ? previous : undefined,
            ),
        });
        return preparationId;
    },
});
