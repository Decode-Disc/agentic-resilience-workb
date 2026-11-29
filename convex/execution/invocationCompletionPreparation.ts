import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import {
    type AnalystTurnWording,
    preparedAnalystWording,
} from "@convex/domain/preparedAnalystWording";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { preparedResponseReviewDraft } from "@convex/domain/workbenchResponseControlContracts";
import { type Infer, v } from "convex/values";
import { getAgentDefinition } from "./agentCatalog";
import { agentCompletionValidator } from "./agentSchemas";
import { executionError } from "./authority";
import { readPreparedTurnWording } from "./conversationCore";
import { preparedCompletionValidator } from "./executionProtocol";
import {
    admittedInputHash,
    preparedReplyBasisHash,
    preparedReplyPrefix,
    preparedResultPrefix,
} from "./journal";
import { completeRetainedText } from "./retainedText";

export function preparedReplyKey(
    invocationId: Id<"agentInvocations">,
    basisHash: string,
    contentHash: string,
) {
    return `${preparedReplyPrefix(invocationId)}:${basisHash}:${contentHash}`;
}

export async function replyPreparationBasis(
    ctx: QueryCtx,
    invocation: Doc<"agentInvocations">,
    mission: Doc<"agentMissions">,
    responseHash: string,
    instructionTexts = new Map<Id<"agentMessageDeliveries">, string>(),
    wording?: AnalystTurnWording,
) {
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    if (!mission.conversationTurnId || !definition.preparedCompletion)
        return null;
    for (const message of wording
        ? [...wording.messages, ...wording.transmitted]
        : []) {
        if (message.text !== undefined)
            instructionTexts.set(message.messageId, message.text);
    }
    const rendering = await definition.preparedCompletion.basis(
        ctx,
        mission,
        instructionTexts,
        wording,
    );
    if (!rendering) return null;
    return {
        confirmationOnly: rendering.confirmationOnly,
        factsRevisionTemplate: rendering.factsRevisionTemplate,
        confirmations: [...rendering.confirmations],
        adopt: rendering.adopt,
        basisHash: sha256Hex(
            stableStringify({
                invocation: invocation._id,
                generation: mission.generation,
                mission: mission._id,
                definition: mission.definitionId,
                version: mission.definitionVersion,
                instructions: invocation.instructionVersion,
                inputHash: admittedInputHash(invocation),
                responseHash,
                factsHash: rendering.factsHash,
            }),
        ),
    };
}

export function preparedResultKey(
    invocationId: Id<"agentInvocations">,
    inputHash: string,
    responseHash: string,
    proposalHash: string,
    resultHash: string,
) {
    return `${preparedResultPrefix(invocationId)}:${inputHash}:${responseHash}:${proposalHash}:${resultHash}`;
}

export const preparedResultValidator = v.object({
    textId: v.id("retainedTexts"),
    inputHash: v.string(),
    proposal: agentCompletionValidator,
    completion: preparedCompletionValidator,
});

export const preparedReplyValidator = v.object({
    basisHash: v.string(),
    textId: v.id("retainedTexts"),
    reviewDraft: v.optional(preparedResponseReviewDraft),
    completion: preparedCompletionValidator,
    wording: v.optional(preparedAnalystWording),
    exactFactsRevision: v.optional(v.string()),
});

export async function resolvePreparedReply(
    ctx: QueryCtx,
    invocation: Doc<"agentInvocations">,
    mission: Doc<"agentMissions">,
    prepared: Infer<typeof preparedReplyValidator>,
    responseHash: string,
    instructionTexts?: Map<Id<"agentMessageDeliveries">, string>,
) {
    const text = await completeRetainedText(ctx, prepared.textId);
    const wording = prepared.wording
        ? await readPreparedTurnWording(ctx, mission, prepared.wording)
        : undefined;
    if (wording === null) return null;
    const basis = await replyPreparationBasis(
        ctx,
        invocation,
        mission,
        responseHash,
        instructionTexts,
        wording,
    );
    if (basis?.basisHash !== prepared.basisHash) return null;
    if (
        (basis.factsRevisionTemplate !== undefined) !==
            (prepared.exactFactsRevision !== undefined) ||
        (prepared.exactFactsRevision !== undefined &&
            !/^[0-9a-f]{64}$/.test(prepared.exactFactsRevision))
    )
        throw executionError("invocation_result_invalid");
    if (
        text.key !==
        preparedReplyKey(
            invocation._id,
            preparedReplyBasisHash(
                prepared.basisHash,
                prepared.reviewDraft,
                prepared.completion,
                prepared.wording,
                prepared.exactFactsRevision,
            ),
            text.contentHash,
        )
    )
        throw executionError("invocation_result_invalid");
    return { text, adopt: basis.adopt };
}

export const replyPreparationArgs = {
    invocationId: v.id("agentInvocations"),
    expectedGeneration: v.number(),
    responseHash: v.string(),
};
