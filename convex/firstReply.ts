import { internal } from "@convex/_generated/api";
import { internalMutation, internalQuery } from "@convex/_generated/server";
import {
    composeFirstReply,
    firstReplyOperationKey,
} from "@convex/domain/firstReply";
import { generationAuthorityValidator } from "@convex/execution/executionProtocol";
import { providerAttemptValidator } from "@convex/execution/providerReceiptValidators";
import { retainProvisionalAnswer } from "@convex/execution/turnNotes";
import { readFirstReplyRequest } from "@convex/firstReplyAuthority";
import {
    modelDescriptor,
    reasoningEffort,
} from "@convex/modelConfigurationSchema";
import { v } from "convex/values";

const firstReplyJob = v.object({
    authority: generationAuthorityValidator,
    route: v.object({
        model: v.string(),
        provider: v.optional(v.string()),
        reasoningEffort: v.optional(reasoningEffort),
        descriptor: modelDescriptor,
        profileKey: v.string(),
        authorizedForAgent: v.literal(true),
    }),
    prompt: v.string(),
    runId: v.id("researchRuns"),
    workflowVersion: v.number(),
    inputHash: v.string(),
    operationKey: v.string(),
});

/** Resolves the request from stored state; callers cannot submit their own text or route. */
export const forExecution = internalQuery({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
    },
    returns: v.union(firstReplyJob, v.null()),
    handler: async (ctx, args) => {
        const source = await readFirstReplyRequest(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        if (!source) return null;
        const { mission, run, turn, route, prompt, inputHash } = source;
        return {
            authority: {
                resourcePolicy: mission.resourcePolicy,
                deadlineAt: mission.deadlineAt,
            },
            route,
            prompt,
            runId: run._id,
            workflowVersion: mission.definitionVersion,
            inputHash,
            operationKey: firstReplyOperationKey(turn._id),
        };
    },
});

/** The receipt and the answer settle atomically; an answer the turn can no longer show is discarded after its cost is recorded. */
export const settle = internalMutation({
    args: {
        attempt: providerAttemptValidator,
        generationId: v.optional(v.string()),
        reply: v.optional(
            v.object({
                answer: v.string(),
                uncertainty: v.string(),
                firstCheck: v.string(),
            }),
        ),
    },
    returns: v.null(),
    handler: async (ctx, { attempt, generationId, reply }) => {
        const settled = await ctx.runMutation(
            internal.providerCalls.recordAttempt,
            attempt,
        );
        // Qualification reconciles each dispatch by this identity; no invocation carries it here.
        if (generationId)
            await ctx.db.patch(settled.providerCallId, {
                providerObservation: { generationId, observedAt: Date.now() },
            });
        const text = reply && composeFirstReply(reply);
        if (!text || !attempt.missionId) return null;
        const mission = await ctx.db.get(attempt.missionId);
        const turn = mission?.conversationTurnId
            ? await ctx.db.get(mission.conversationTurnId)
            : null;
        const conversation = turn
            ? await ctx.db.get(turn.conversationId)
            : null;
        if (
            mission?.status === "cancelled" ||
            mission?.generation !== attempt.executionGeneration ||
            turn?.status !== "active" ||
            conversation?.activeTurnId !== turn._id
        )
            return null;
        await retainProvisionalAnswer(ctx, turn, text);
        return null;
    },
});
