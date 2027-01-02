import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import { sha256Hex, stableStringify } from "@convex/domain/hashing";
import { SPENDING_LIMIT_REACHED } from "@convex/domain/spendingLimit";
import { supportsResearchControl } from "@convex/domain/transitions";
import { retainedReplyKey } from "@convex/execution/conversationBodies";
import { RETAINED_TEXT_INLINE_BYTES } from "@convex/resourcePolicy";
import type {
    AgentProgressMission,
    AgentResult,
    AgentScope,
    AgentState,
    OperationOutcome,
    OperationPin,
} from "./agentDefinition";
import { executionError } from "./errors";
import { adoptRetainedTextKey, completeRetainedText } from "./retainedText";

/** Stable persisted identity for a mission's objective across attempts and definition versions. */
export function missionObjectiveKey(
    scope: AgentScope,
    conversationTurnId?: Id<"agentConversationTurns">,
): string {
    const suffix = conversationTurnId ? `:${conversationTurnId}` : "";
    switch (scope.kind) {
        case "workbench_v1":
            return `workbench${suffix}`;
        case "conversation_validation_v1":
            return `conversation${suffix}`;
        case "sources_v1":
            return `sources:${scope.preparationId}${suffix}`;
        case "saved_material_inspection_v1":
            return `saved-material:${scope.corpusRevisionId}${suffix}`;
        case "execution_validation_v1":
            return `validation:${JSON.stringify(scope.values)}${suffix}`;
    }
}

/** Both retained success formats contribute to the same mission progress. */
export function operationProgressKeys(outcome: OperationOutcome): string[] {
    return outcome.kind === "success"
        ? [
              ...("progressKeys" in outcome
                  ? (outcome.progressKeys ?? [])
                  : []),
              ...("progressKey" in outcome && outcome.progressKey
                  ? [outcome.progressKey]
                  : []),
          ]
        : [];
}

/** Classifies generation failures without treating a transport uncertainty as safe to replay. */
export function generationInterruption(code: string | undefined) {
    return code === "invalid_output"
        ? ("invalid_response" as const)
        : code === "repetition_stop"
          ? ("repeated_failure" as const)
          : undefined;
}

/** Stops whose cause does not outlast them, so the same mission can continue once the analyst resumes. The stale-reference stop predates returning that refusal to the agent. */
export function isResumableStop(code: string | undefined) {
    return (
        generationInterruption(code) !== undefined ||
        code === "framing_observation_stale" ||
        code === SPENDING_LIMIT_REACHED
    );
}

/** Execution and generation interruptions retain their mission; a blocked executor is not a terminal business result. Resume still enforces receipt, authority and capacity checks. */
export function isRecoverableInterruption(
    mission: Doc<"agentMissions">,
    run: Doc<"researchRuns">,
) {
    return (
        mission.status === "blocked" &&
        (mission.blockCode === "execution_interrupted" ||
            mission.blockCode === "execution_time_limit" ||
            (isResumableStop(mission.blockCode) &&
                (mission.executionScope === "conversation" ||
                    (run.startMode === "framed" &&
                        supportsResearchControl(run)))))
    );
}

export function missionScope(mission: AgentProgressMission): AgentScope {
    return mission.scope;
}

export function missionState(mission: AgentProgressMission): AgentState {
    return mission.state;
}

/** Invocation receipts carry the corpus revision only when the mission scope names one. */
export function invocationScopeFields(mission: Doc<"agentMissions">) {
    const scope = missionScope(mission);
    return "corpusRevisionId" in scope
        ? { corpusRevisionId: scope.corpusRevisionId }
        : {};
}

export function operationIdentityScope(
    mission: Doc<"agentMissions">,
    pin: OperationPin | undefined,
) {
    return { scope: mission.scope, pin: pin ?? {} };
}

/** Stable reuse identity: mission objective, scope and pin, operation version and input. */
export function operationReuseIdentity(
    context: Parameters<
        import("./executionProtocol").AgentOperationDefinition["identity"]
    >[0],
) {
    const { mission, version, input, pin } = context;
    return {
        objective: mission.objectiveKey,
        version,
        ...operationIdentityScope(mission, pin),
        input,
    };
}

export function textualMissionOutcomePatch(
    kind: "workbench_v1" | "conversation_validation_v1",
    textId: Id<"retainedTexts">,
    contentHash: string,
) {
    return {
        result: undefined,
        resultTextId: undefined,
        textualOutcome: { version: 1 as const, kind, textId, contentHash },
    };
}

export async function missionResultPatch(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
    result: AgentResult,
    publication?: Pick<
        Doc<"agentMessageDeliveries">,
        "bodyTextId" | "contentHash"
    >,
    preparedResult?: Doc<"retainedTexts">,
) {
    if (
        publication?.bodyTextId &&
        (result.kind === "workbench_v1" ||
            result.kind === "conversation_validation_v1")
    )
        return textualMissionOutcomePatch(
            result.kind,
            publication.bodyTextId,
            publication.contentHash,
        );
    if (preparedResult) {
        if (preparedResult.contentHash !== sha256Hex(stableStringify(result)))
            throw executionError("invocation_result_conflict");
        await adoptRetainedTextKey(
            ctx,
            preparedResult._id,
            `${mission._id}:result`,
        );
        return { result: undefined, resultTextId: preparedResult._id };
    }
    const json = JSON.stringify(result);
    if (new TextEncoder().encode(json).length <= RETAINED_TEXT_INLINE_BYTES)
        return { result };
    throw executionError("invocation_result_not_prepared");
}

/** Resolves the immutable JSON result owned by a non-conversation mission. */
export async function retainedMissionResult(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    textId: Id<"retainedTexts">,
) {
    const text = await completeRetainedText(ctx, textId);
    if (text.key !== `${mission._id}:result`)
        throw executionError("invocation_result_invalid");
    return text;
}

/** Retained text key of a conversation mission's textual outcome; missions without a conversation turn have none. */
export function textualOutcomeKey(mission: Doc<"agentMissions">) {
    if (mission.conversationTurnId)
        return retainedReplyKey(mission.conversationTurnId);
    throw executionError("invocation_result_invalid");
}
