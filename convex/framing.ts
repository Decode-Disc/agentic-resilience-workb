import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
    internalMutation,
    type MutationCtx,
    mutation,
    query,
} from "@convex/_generated/server";
import {
    dropPredicateForChoice,
    isCandidateOpenEvent,
    questionCandidateIds,
} from "@convex/domain/framingCondition";
import { framingContentValidator } from "@convex/domain/framingContracts";
import {
    applyFromWorkbenchInTx,
    saveFraming,
    validateFramingRequestKey,
} from "@convex/domain/framingCore";
import { researchStartBlock } from "@convex/domain/framingEditAuthority";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { readPreparationLimits } from "@convex/domain/sourcePreparationAuthority";
import { activatedSourcesEnvelope } from "@convex/domain/sources";
import { SOURCES_COVERAGE_VERSION } from "@convex/domain/sourcesContracts";
import { coveragePresetValidator } from "@convex/domain/validators";
import { INITIAL_FRAMING_MESSAGE_KEY } from "@convex/domain/workbenchContracts";
import { requireDossierAuthority } from "@convex/execution/authority";
import {
    submitAuthorizedMessage,
    submitFramedMessage,
} from "@convex/execution/conversations";
import { executionError } from "@convex/execution/errors";
import { advisoryValidator } from "@convex/execution/operationContracts";
import { recordResearchObservation } from "@convex/execution/researchControlCore";
import { initialModelSelection } from "@convex/modelConfigurationSchema";
import { sourcePreparationEnabled } from "@convex/resourceLimits";
import { requireWorkspaceRun } from "@convex/runWorkspace";
import schema from "@convex/schema";
import { sourcesQualificationEnvelope } from "@convex/sourcesSimulation";
import { configuredPublicContextAllowance } from "@convex/workbenchPublicContext";
import { workflow } from "@convex/workflow";
import { type Infer, v } from "convex/values";

export const confirmCompany = mutation({
    args: {
        preflightId: v.id("companyPreflights"),
        modelSelection: v.optional(initialModelSelection),
        idempotencyKey: v.string(),
        coveragePreset: coveragePresetValidator,
        researchAngle: v.optional(v.string()),
        manualSourcePreparationIds: v.optional(
            v.array(v.id("manualSourcePreparations")),
        ),
    },
    returns: v.object({
        runId: v.id("researchRuns"),
        remainingAnalyses: v.number(),
    }),
    handler: async (
        ctx,
        args,
    ): Promise<{ runId: Id<"researchRuns">; remainingAnalyses: number }> => {
        const { modelSelection, ...launchArgs } = args;
        const result = await ctx.runMutation(
            internal.researchLaunch.createFramingDossier,
            launchArgs,
        );
        await initializeFraming(ctx, result.runId, modelSelection);
        return result;
    },
});

/** Initializes the shared framing and analyst thread for an already-authorized dossier. */
export async function initializeFraming(
    ctx: MutationCtx,
    runId: Id<"researchRuns">,
    modelSelection?: Infer<typeof initialModelSelection>,
) {
    const { run } = await requireDossierAuthority(ctx, runId);
    if (!run.currentFramingRevisionId) {
        const content = { scope: "", questions: [] };
        const revisionId = await ctx.db.insert("framingRevisions", {
            runId: run._id,
            revision: 1,
            content,
            requestKey: "initial",
            contentHash: sha256Hex(stableStringify(content)),
            origin: "initial",
            createdAt: Date.now(),
        });
        await ctx.db.patch(run._id, {
            currentFramingRevisionId: revisionId,
            ...(run.purpose !== "browser_test"
                ? { publicContextAllowance: configuredPublicContextAllowance() }
                : {}),
        });
    }
    await submitAuthorizedMessage(ctx, {
        runId: run._id,
        requestKey: INITIAL_FRAMING_MESSAGE_KEY,
        ...(modelSelection ? { initialModel: modelSelection } : {}),
        text:
            run.researchAngle ??
            `Study ${run.companySnapshot?.legalName ?? "the selected company"}.`,
        delivery: "queue",
    });
    await ctx.scheduler.runAfter(
        0,
        internal.execution.conversations.pumpWorkbench,
        { runId: run._id },
    );
}

export const save = mutation({
    args: {
        runId: v.id("researchRuns"),
        expectedRevision: v.number(),
        requestKey: v.string(),
        content: framingContentValidator,
    },
    returns: v.number(),
    handler: async (ctx, args): Promise<number> => {
        await requireWorkspaceRun(ctx, args.runId);
        return saveFraming(ctx, args, "analyst");
    },
});
export const chooseEvent = mutation({
    args: {
        runId: v.id("researchRuns"),
        expectedRevision: v.number(),
        candidateId: v.string(),
        requestKey: v.string(),
        delivery: v.union(v.literal("queue"), v.literal("steer")),
        turnId: v.optional(v.id("agentConversationTurns")),
    },
    returns: v.number(),
    handler: async (ctx, args): Promise<number> => {
        const { run, visitor } = await requireWorkspaceRun(ctx, args.runId);
        const key = `choice:${args.requestKey}`;
        validateFramingRequestKey(key);
        const prior = await ctx.db
            .query("framingRevisions")
            .withIndex("by_run_and_key", (q) =>
                q.eq("runId", run._id).eq("requestKey", key),
            )
            .unique();
        const submitChoice = (label: string) =>
            submitFramedMessage(ctx, {
                instructionOrigin: "event_selection",
                runId: run._id,
                requestKey: args.requestKey,
                delivery: args.delivery,
                turnId: args.turnId,
                text: `I meant the ${label}.`,
            });
        if (prior) {
            const base =
                prior.eventChoice &&
                (await ctx.db.get(prior.eventChoice.baseRevisionId));
            if (
                prior.eventChoice?.candidateId !== args.candidateId ||
                base?.revision !== args.expectedRevision
            )
                throw executionError("framing_identity_conflict");
            await submitChoice(prior.eventChoice.label);
            return prior.revision;
        }
        const existingDelivery = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_key", (q) =>
                q.eq("runId", run._id).eq("requestKey", args.requestKey),
            )
            .unique();
        if (existingDelivery) throw executionError("framing_identity_conflict");
        const current = run.currentFramingRevisionId
            ? await ctx.db.get(run.currentFramingRevisionId)
            : null;
        if (
            !current ||
            current.runId !== run._id ||
            current.revision !== args.expectedRevision
        )
            throw executionError("framing_version_conflict");
        const original = current.eventChoice
            ? await ctx.db.get(current.eventChoice.alternativesRevisionId)
            : current;
        if (
            !original ||
            original.runId !== run._id ||
            !isCandidateOpenEvent(original.eventBasis)
        )
            throw executionError("framing_invalid");
        const candidates = original.eventBasis.candidates;
        const selected = candidates.find((c) => c.id === args.candidateId);
        if (!selected) throw executionError("framing_invalid");
        if (
            run.startMode !== "framed" ||
            run.lifecycleState !== "framing" ||
            run.fixedFramingRevisionId ||
            run.researchStartRequestKey
        )
            throw executionError("framing_fixed");
        if (current.eventChoice?.candidateId === selected.id)
            return current.revision;
        const rejected = new Set(
            original.content.questions
                .filter(
                    dropPredicateForChoice(original.eventBasis, selected.id),
                )
                .map((q) => q.id),
        );
        const questions = current.content.questions.filter(
            (q) => !rejected.has(q.id),
        );
        if (
            current.eventChoice &&
            current.eventChoice.candidateId !== selected.id
        ) {
            const previouslyExcluded = dropPredicateForChoice(
                original.eventBasis,
                current.eventChoice.candidateId,
            );
            questions.push(
                ...original.content.questions.filter(
                    (q) =>
                        previouslyExcluded(q) &&
                        questionCandidateIds(original.eventBasis, q).includes(
                            selected.id,
                        ) &&
                        !questions.some((kept) => kept.id === q.id),
                ),
            );
        }
        const revision = await saveFraming(
            ctx,
            {
                runId: args.runId,
                expectedRevision: args.expectedRevision,
                requestKey: key,
                content: {
                    ...current.content,
                    questions: questions.map(({ candidateIds: _, ...q }) => q),
                },
                eventBasis: { kind: "none" },
                eventChoice: {
                    baseRevisionId: current._id,
                    alternativesRevisionId: original._id,
                    candidateId: selected.id,
                    label: selected.label,
                    visitorId: visitor._id,
                    chosenAt: Date.now(),
                },
            },
            "analyst",
            { type: "visitor", visitorId: visitor._id },
        );
        await submitChoice(selected.label);
        return revision;
    },
});
export const startResearch = mutation({
    args: {
        runId: v.id("researchRuns"),
        expectedRevision: v.number(),
        requestKey: v.string(),
    },
    returns: v.id("researchRuns"),
    handler: async (ctx, args): Promise<Id<"researchRuns">> => {
        const { run, visitor } = await requireWorkspaceRun(ctx, args.runId);
        await requireDossierAuthority(ctx, run._id);
        validateFramingRequestKey(args.requestKey);
        const framing = run.currentFramingRevisionId
            ? await ctx.db.get(run.currentFramingRevisionId)
            : null;
        if (
            !framing ||
            framing.runId !== run._id ||
            framing.revision !== args.expectedRevision
        )
            throw executionError("framing_version_conflict");
        if (run.researchStartRequestKey) {
            if (run.researchStartRequestKey !== args.requestKey)
                throw executionError("framing_fixed");
            return run._id;
        }
        const startBlock = await researchStartBlock(ctx, run, framing, visitor);
        if (startBlock) throw executionError(startBlock);
        const qualifiedEnvelope = await sourcesQualificationEnvelope(ctx, run);
        const sourcesMissionEnvelope =
            qualifiedEnvelope ?? activatedSourcesEnvelope();
        if (!sourcesMissionEnvelope)
            throw executionError("sources_configuration_unavailable");
        // Invalid preparation limits must fail before the workflow starts or the reservation below is consumed.
        readPreparationLimits();
        const prepareSources = sourcePreparationEnabled();
        const workflowId = await workflow.start(
            ctx,
            internal.researchWorkflow.run,
            {
                runId: run._id,
                executionGeneration: run.executionGeneration,
                prepareSources,
                sourcesEnvelope: sourcesMissionEnvelope,
                controlled: true,
            },
            {
                onComplete: internal.researchWorkflow.onComplete,
                context: { runId: run._id },
            },
        );
        await ctx.db.patch(run._id, {
            fixedFramingRevisionId: framing._id,
            sourcesProtocol: "sources_mission_v1",
            sourcesCoveragePolicyVersion: SOURCES_COVERAGE_VERSION,
            sourcesEnvelope: sourcesMissionEnvelope,
            agentExecutionVersion: 3,
            researchStartedAt: Date.now(),
            researchStartRequestKey: args.requestKey,
            reservationStatus: "consumed",
            lifecycleState: "draft",
            executionStatus: "running",
            workflowId,
            nextEventSequence: run.nextEventSequence + 1,
            updatedAt: Date.now(),
        });
        if (!qualifiedEnvelope)
            await ctx.db.patch(visitor._id, {
                analysesReserved: visitor.analysesReserved + 1,
            });
        await ctx.db.insert("runEvents", {
            runId: run._id,
            sequence: run.nextEventSequence + 1,
            type: "run_transitioned",
            lifecycleState: "draft",
            executionStatus: "running",
            occurredAt: Date.now(),
        });
        await ctx.db.insert("auditEvents", {
            actor: { type: "visitor", visitorId: visitor._id },
            action: "analysis_reserved",
            targetType: "research_run",
            targetId: run._id,
            occurredAt: Date.now(),
        });
        await recordResearchObservation(ctx, run._id, "started", {
            type: "visitor",
            visitorId: visitor._id,
        });
        return run._id;
    },
});

export const get = query({
    args: { runId: v.id("researchRuns") },
    returns: v.union(schema.doc("framingRevisions"), v.null()),
    handler: async (ctx, { runId }) => {
        const { run } = await requireWorkspaceRun(ctx, runId);
        return run.currentFramingRevisionId
            ? ctx.db.get(run.currentFramingRevisionId)
            : null;
    },
});

/** V3 dispatch preserves the retained receipt bytes. */
export const applyFromWorkbench = internalMutation({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
    },
    returns: v.union(
        v.string(),
        v.object({
            valueJson: v.string(),
            advisories: v.array(advisoryValidator),
        }),
    ),
    handler: applyFromWorkbenchInTx,
});
