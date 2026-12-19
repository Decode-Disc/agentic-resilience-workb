import { internal } from "@convex/_generated/api";
import { readResearchState } from "@convex/domain/researchState";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import { z } from "zod";
import {
    consultConversationInputValidator,
    consultMissionStateInputValidator,
    consultRunStateInputValidator,
} from "./agentSchemas";
import { commonRefusals } from "./commonRefusals";
import type { AgentOperationDefinition } from "./executionProtocol";
import { defineOperation } from "./executionProtocol";
import { pinHistoryRead } from "./history";
import { operationReuseIdentity } from "./missionData";
import {
    conversationHistoryEntryValidator,
    historyPageValidator,
    runStateResultValidator,
} from "./operationContracts";
import {
    CONSULT_CONVERSATION,
    CONSULT_MISSION_STATE,
    CONSULT_RUN_STATE,
    type OperationName,
} from "./operationNames";
import {
    observeOperationOutcome,
    operationResultValidator,
} from "./operationResults";
import { guideToolParameters } from "./toolParameterGuidance";

/** A read operation bound to its canonical name, keeping the read executor narrowing. */
type NamedReadOperation<Name extends OperationName> = Extract<
    AgentOperationDefinition,
    { effectKind: "read" }
> & { readonly name: Name };

const executeHistoryRead: Extract<
    AgentOperationDefinition,
    { effectKind: "read" }
>["execute"] = async (ctx, args) => {
    if (!args.requestId)
        return {
            outcome: commonRefusals.refused("request_unavailable"),
        };
    const result = await ctx.runQuery(internal.execution.history.read, {
        requestId: args.requestId,
        expectedGeneration: args.expectedGeneration,
    });
    return { ...result, outcome: observeOperationOutcome(result.outcome) };
};

/** Read policies and execution are the same for native callers and generated tools. */
const consultMissionStateOperation: NamedReadOperation<
    typeof CONSULT_MISSION_STATE
> = defineOperation(CONSULT_MISSION_STATE, {
    effectKind: "read",
    version: 3,
    description: `Read immutable retained mission observations, including refused proposals. Current required state is supplied automatically in the prompt section; the returned state field identifies that supplied state rather than repeating the full working inventory. Supply reference to inspect one observed journal event, or omit reference to browse history chronologically.`,
    inputValidator: consultMissionStateInputValidator,
    inputZodSchema: guideToolParameters(
        convexToZod(consultMissionStateInputValidator),
        {
            cursor: `Omit initially. To continue, copy the previous ${CONSULT_MISSION_STATE} result's continueCursor unchanged and omit reference.`,
        },
    ),
    resultValidator: z.strictObject({
        kind: z.literal(CONSULT_MISSION_STATE),
        state: z.record(z.string(), z.json()),
        history: z.strictObject({
            entries: z.array(
                z.strictObject({
                    sequence: z.number(),
                    offset: z.number(),
                    totalCharacters: z.number(),
                    content: z.string(),
                }),
            ),
            continueCursor: z.string().nullable(),
        }),
    }),
    identity(context) {
        return {
            ...operationReuseIdentity(context),
            stateVersion: context.mission.nextEventSequence,
        };
    },
    pin: pinHistoryRead,
    execute: executeHistoryRead,
    executeInTransaction: executeHistoryRead,
    validateOutcome(_request, outcome) {
        return outcome;
    },
}) as NamedReadOperation<typeof CONSULT_MISSION_STATE>;
const executeRunStateRead: Extract<
    AgentOperationDefinition,
    { effectKind: "read" }
>["execute"] = async (ctx, args) => {
    if (!args.runId)
        return { outcome: commonRefusals.refused("not_authorized") };
    const value = await ctx.runQuery(
        internal.execution.operations.readRunState,
        {
            runId: args.runId,
            expectedGeneration: args.expectedGeneration,
            missionId: args.missionId,
        },
    );
    return {
        outcome: { kind: "success", value },
    };
};

const consultRunStateOperation: NamedReadOperation<typeof CONSULT_RUN_STATE> =
    defineOperation(CONSULT_RUN_STATE, {
        effectKind: "read",
        version: 3,
        description:
            "Consult the authorized dossier's persisted research progress, stops and available actions without starting work.",
        inputValidator: consultRunStateInputValidator,
        resultValidator: operationResultValidator(runStateResultValidator),
        identity: operationReuseIdentity,
        async pin(ctx, mission, _input) {
            const run = await ctx.db.get(mission.runId);
            return run
                ? {
                      kind: "available",
                      pin: {
                          kind: "run_state",
                          stateHash: sha256Hex(
                              stableStringify({
                                  lifecycle: run.lifecycleState,
                                  status: run.executionStatus,
                                  generation: run.executionGeneration,
                                  research: await readResearchState(ctx, run),
                              }),
                          ),
                      },
                  }
                : commonRefusals.unavailable("not_authorized");
        },
        execute: executeRunStateRead,
        executeInTransaction: executeRunStateRead,
        validateOutcome(_request, outcome) {
            return outcome;
        },
    }) as NamedReadOperation<typeof CONSULT_RUN_STATE>;

const consultConversation: NamedReadOperation<typeof CONSULT_CONVERSATION> =
    defineOperation(CONSULT_CONVERSATION, {
        ...consultMissionStateOperation,
        version: 2,
        description: `Read exact prior processed conversation messages in canonical fragments. Queued instructions and messages published after this read's snapshot are excluded.`,
        inputValidator: consultConversationInputValidator,
        inputZodSchema: guideToolParameters(
            convexToZod(consultConversationInputValidator),
            {
                cursor: `Omit initially. To continue, copy the previous ${CONSULT_CONVERSATION} result's continueCursor unchanged.`,
            },
        ),
        resultValidator: operationResultValidator(
            v.object({
                entries: v.array(conversationHistoryEntryValidator),
                continueCursor: historyPageValidator.fields.continueCursor,
            }),
        ),
    }) as NamedReadOperation<typeof CONSULT_CONVERSATION>;
export const commonOperations = {
    [CONSULT_CONVERSATION]: consultConversation,
    [CONSULT_MISSION_STATE]: consultMissionStateOperation,
    [CONSULT_RUN_STATE]: consultRunStateOperation,
};

/** Native empty start markers are explicit first-page requests, never continuation recovery. */
export function normalizeNativeHistoryInput(
    name: string,
    input: unknown,
): unknown {
    if (
        (name !== CONSULT_CONVERSATION && name !== CONSULT_MISSION_STATE) ||
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        !("cursor" in input) ||
        input.cursor !== ""
    )
        return input;
    const { cursor: _start, ...rest } = input;
    return rest;
}
