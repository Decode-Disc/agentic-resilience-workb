import type { Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import {
    FIRST_REPLY_OPERATION,
    firstReplyInputHash,
    firstReplyOperationKey,
} from "@convex/domain/firstReply";
import { sourcePreparationError } from "@convex/domain/sourcePreparationAuthority";
import {
    publicationControl,
    requireMissionAuthority,
} from "@convex/execution/authority";
import { readConversationWording } from "@convex/execution/conversationBodies";
import { executionError } from "@convex/execution/errors";
import {
    missionModel,
    revisionRoute,
} from "@convex/execution/modelConfigurationCore";
import {
    assertProviderQualificationAllowance,
    existingProviderAttempt,
    insertProviderReceipt,
    requireQualifiedBrowserMission,
    reserveModelAttempt,
} from "@convex/execution/providerCallReceipts";
import type { providerAttemptValidator } from "@convex/execution/providerReceiptValidators";
import { preparationModelOutputLimit } from "@convex/integrations/modelCapacity";
import {
    approvedModelPrices,
    qualificationModelReservationUsd,
} from "@convex/modelRequestPolicy";
import type { Infer } from "convex/values";

type ProviderAttempt = Infer<typeof providerAttemptValidator>;

/**
 * Rebuilds the first reply request from stored state. Throws once the mission or its turn can no
 * longer receive one; null when the mission's model cannot serve the structured request.
 */
export async function readFirstReplyRequest(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
    expectedGeneration: number,
) {
    const { mission, run } = await requireMissionAuthority(
        ctx,
        missionId,
        expectedGeneration,
    );
    const turn = mission.conversationTurnId
        ? await ctx.db.get(mission.conversationTurnId)
        : null;
    const conversation = turn ? await ctx.db.get(turn.conversationId) : null;
    if (
        mission.definitionId !== "workbench_v1" ||
        mission.provenance !== "live" ||
        turn?.status !== "active" ||
        turn.runId !== run._id ||
        turn.missionId !== mission._id ||
        conversation?.activeTurnId !== turn._id
    )
        throw executionError("active_turn_required");
    const model = await missionModel(ctx, mission);
    if (!model?.descriptor.structuredOutputs) return null;
    const messages = [];
    for (const messageId of turn.nativeInitialMessageIds ?? []) {
        const message = await ctx.db.get(messageId);
        if (message?.turnId !== turn._id)
            throw executionError("conversation_message_unavailable");
        messages.push(message);
    }
    if (!messages.length) return null;
    const prompt = (await readConversationWording(ctx, messages)).join("\n\n");
    const route = revisionRoute(model);
    return {
        mission,
        run,
        turn,
        route,
        prompt,
        inputHash: firstReplyInputHash(route, prompt),
    };
}

/** Admits the one model call of a turn that no agent invocation owns; every argument is checked against stored state. */
export async function reserveFirstReplyAttempt(
    ctx: MutationCtx,
    args: ProviderAttempt,
) {
    const now = Date.now();
    if ((await publicationControl(ctx))?.held)
        throw sourcePreparationError("provider_publication_held");
    if (
        args.service !== "model" ||
        args.stepKey !== FIRST_REPLY_OPERATION ||
        args.attempt !== 1 ||
        !args.missionId ||
        args.executionGeneration === undefined ||
        args.invocationId ||
        args.operationRequestId ||
        args.preparationId ||
        args.sourceId ||
        args.acceptedDecisionId ||
        args.corpusRevisionId ||
        args.termination
    )
        throw sourcePreparationError("attempt_identity_conflict");
    const source = await readFirstReplyRequest(
        ctx,
        args.missionId,
        args.executionGeneration,
    );
    if (
        !source ||
        args.runId !== source.run._id ||
        args.workflowVersion !== source.mission.definitionVersion ||
        args.operationKey !== firstReplyOperationKey(source.turn._id) ||
        args.inputHash !== source.inputHash
    )
        throw sourcePreparationError("attempt_identity_conflict");
    const paidWork = await ctx.db
        .query("paidWorkControls")
        .withIndex("by_key", (q) => q.eq("key", "global"))
        .unique();
    if (paidWork?.enabled === false)
        throw sourcePreparationError("paid_work_disabled");
    const existing = await ctx.db
        .query("providerCalls")
        .withIndex("by_operation_key", (q) =>
            q.eq("operationKey", args.operationKey),
        )
        .first();
    if (existing) return existingProviderAttempt(ctx, args, existing, now);
    const { mission, run, route } = source;
    const qualification = await requireQualifiedBrowserMission(
        ctx,
        run,
        mission,
    );
    await reserveModelAttempt(ctx, run, mission, null);
    let qualificationReservationUsd: number | undefined;
    if (qualification) {
        qualificationReservationUsd = qualificationModelReservationUsd({
            contextWindow: route.descriptor.contextWindow,
            maxTokens: preparationModelOutputLimit(route),
            prices: approvedModelPrices(route.descriptor),
        });
        await assertProviderQualificationAllowance(
            ctx,
            args,
            qualification,
            qualificationReservationUsd,
            qualificationReservationUsd,
            now,
        );
    }
    return insertProviderReceipt(ctx, args, {
        now,
        qualification,
        qualificationReservationUsd,
        remainingModelAuthorityMs:
            Math.min(
                mission.deadlineAt,
                qualification?.deadlineAt ?? Infinity,
            ) - now,
    });
}

/** A settlement keeps the admitted identity; it grants no new dispatch and needs no live turn. */
export async function assertFirstReplySettlement(
    ctx: QueryCtx,
    args: ProviderAttempt,
) {
    const receipt = await ctx.db
        .query("providerCalls")
        .withIndex("by_operation_key", (q) =>
            q.eq("operationKey", args.operationKey),
        )
        .first();
    if (
        receipt?.operation !== FIRST_REPLY_OPERATION ||
        !args.missionId ||
        receipt.missionId !== args.missionId ||
        receipt.runId !== args.runId ||
        receipt.inputHash !== args.inputHash ||
        receipt.executionGeneration !== args.executionGeneration ||
        receipt.workflowVersion !== args.workflowVersion ||
        args.invocationId ||
        args.operationRequestId ||
        args.preparationId
    )
        throw sourcePreparationError("attempt_identity_conflict");
}
