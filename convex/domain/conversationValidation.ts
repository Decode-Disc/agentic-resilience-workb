import { internal } from "@convex/_generated/api";
import { internalMutation } from "@convex/_generated/server";
import { getAgentAuthority } from "@convex/execution/agentAuthorityCatalog";
import {
    type AgentDefinition,
    hasCompletionText,
} from "@convex/execution/agentDefinition";
import { executionError } from "@convex/execution/errors";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/operationNames";
import {
    guideToolParameters,
    WORKING_NOTES_GUIDANCE,
} from "@convex/execution/toolParameterGuidance";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import { localBrowserFixturesEnabled } from "./browserFixtureAccess";
import { conversationValidationSchemas as schemas } from "./conversationValidationContracts";
import {
    conversationValidationOperations,
    fixtureResult,
} from "./conversationValidationOperations";
import { validationRefusals } from "./validationRefusals";

/** The single active conversation-validation binding. */
export const conversationValidationDefinition: AgentDefinition & {
    id: "conversation_validation_v1";
} = {
    id: "conversation_validation_v1",
    identity: "workbench",
    version: 6,
    completionTransport: "native_tool",
    contextRendering: "separated_v1",
    executionScope: "conversation",
    authority: "local_fixture_conversation_only",
    analystReading: { kind: "technical" },
    instructions: `Simulation only. Reply to the explicitly supplied active messages by calling ${SUBMIT_COMPLETION_TOOL} alone; queued messages are excluded.`,
    scopeValidator: schemas.scope,
    stateValidator: schemas.state,
    resultValidator: schemas.result,
    completionValidator: schemas.completion,
    completionInputZodSchema: guideToolParameters(
        convexToZod(schemas.completion),
        {
            text: { evident: "deterministic fixture reply text" },
            workingNotes: WORKING_NOTES_GUIDANCE,
        },
    ),
    operations: conversationValidationOperations,
    operationDiagnostic: validationRefusals.diagnostic,
    initialState() {
        return {
            state: { kind: "conversation_validation_v1" },
            obligations: [],
        };
    },
    requireAuthority: getAgentAuthority("conversation_validation_v1")
        .requireAuthority,
    async context() {
        return { kind: "ready", context: { activeWork: {} } };
    },
    progress() {
        return {};
    },
    preparedCompletion: {
        outcomeKind: "conversation_validation_v1",
        async basis() {
            return {
                confirmationOnly: false,
                confirmations: [],
                factsHash: null,
                async adopt() {
                    return { kind: "completed" };
                },
            };
        },
        render(proposal) {
            return {
                result: {
                    kind: "conversation_validation_v1",
                    text: proposal.text,
                },
            };
        },
    },
    async complete(_ctx, _mission, response) {
        if (!hasCompletionText(response))
            return { kind: "blocked", code: "invalid_completion" };
        return {
            kind: "completed",
            result: { kind: "conversation_validation_v1", text: response.text },
        };
    },
    conversationReply(result) {
        if (result.kind !== "conversation_validation_v1")
            throw executionError("invalid_completion");
        return result.text;
    },
    simulate() {
        return {
            kind: "complete",
            text: "Simulation reply to the active request.",
        };
    },
};

export const completeDeferred = internalMutation({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, args): Promise<null> => {
        if (!localBrowserFixturesEnabled())
            throw executionError("simulation_not_authorized");
        const request = await ctx.db.get(args.requestId);
        const mission = request?.missionId
            ? await ctx.db.get(request.missionId)
            : null;
        const runId = mission?.runId ?? request?.runId;
        const run = runId ? await ctx.db.get(runId) : null;
        if (
            run?.purpose !== "browser_test" ||
            request?.input.kind !== "wait_fixture_result"
        )
            throw executionError("simulation_not_authorized");
        await ctx.runMutation(internal.execution.operations.recordResult, {
            ...args,
            outcome: {
                kind: "success",
                valueJson: fixtureResult(request.input.value),
            },
        });
        return null;
    },
});
