import { internal } from "@convex/_generated/api";
import { executionError } from "@convex/execution/errors";
import type {
    AgentOperationDefinition,
    NamedAgentOperation,
} from "@convex/execution/executionProtocol";
import { defineOperation } from "@convex/execution/executionProtocol";
import { operationReuseIdentity } from "@convex/execution/missionData";
import {
    REQUEST_FIXTURE_VALIDATION,
    WAIT_FIXTURE_RESULT,
} from "@convex/execution/operationNames";
import {
    observeOperationOutcome,
    operationResultValidator,
} from "@convex/execution/operationResults";
import { guideToolParameters } from "@convex/execution/toolParameterGuidance";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import { requireFixtureScope } from "./conversationFixtureAuthority";
import { validationRefusals } from "./validationRefusals";

export function fixtureResult(value: number) {
    if (!Number.isSafeInteger(value) || !Number.isSafeInteger(value * 2))
        throw executionError("fixture_value_invalid");
    return JSON.stringify({ value: value * 2 });
}

const fixtureValidationInput = v.object({ values: v.array(v.number()) });
const fixtureResultInput = v.object({ value: v.number() });

const requestFixtureValidationOperation: NamedAgentOperation<
    typeof REQUEST_FIXTURE_VALIDATION
> = defineOperation(REQUEST_FIXTURE_VALIDATION, {
    effectKind: "delegation",
    identity: operationReuseIdentity,
    version: 1,
    description: "Request one bounded local validation mission.",
    inputValidator: fixtureValidationInput,
    inputZodSchema: guideToolParameters(convexToZod(fixtureValidationInput), {
        values: { evident: "deterministic fixture values" },
    }),
    resultValidator: operationResultValidator(
        v.object({
            missionId: v.id("agentMissions"),
            result: v.literal("retained_mission_result"),
        }),
    ),
    async pin(ctx, mission, input, runId) {
        const scopedRunId = mission?.runId ?? runId;
        if (!scopedRunId) throw executionError("simulation_not_authorized");
        await requireFixtureScope(ctx, scopedRunId);
        return input.kind === "request_fixture_validation"
            ? {
                  kind: "available",
                  pin: { kind: "fixture_child", values: input.values },
              }
            : validationRefusals.unavailable("invalid_fixture");
    },
    childMission(request) {
        if (request.input.kind !== "request_fixture_validation")
            throw executionError("invalid_fixture");
        return {
            definitionId: "execution_validation_v1",
            scope: {
                kind: "execution_validation_v1",
                values: request.input.values,
            },
            maxRequests: 1,
        };
    },
    async execute(ctx, args) {
        if (!args.requestId) throw executionError("request_unavailable");
        return {
            outcome: observeOperationOutcome(
                await ctx.runMutation(internal.execution.handoffs.startChild, {
                    requestId: args.requestId,
                    expectedGeneration: args.expectedGeneration,
                }),
            ),
        };
    },
    validateOutcome(_request, outcome) {
        return outcome;
    },
});

const waitFixtureResultOperation: NamedAgentOperation<
    typeof WAIT_FIXTURE_RESULT
> = defineOperation(WAIT_FIXTURE_RESULT, {
    effectKind: "durable_effect",
    identity: operationReuseIdentity,
    version: 1,
    description: "Local deterministic deferred fixture.",
    inputValidator: fixtureResultInput,
    inputZodSchema: guideToolParameters(convexToZod(fixtureResultInput), {
        value: { evident: "deterministic fixture value" },
    }),
    resultValidator: operationResultValidator(v.object({ value: v.number() })),
    async pin(ctx, mission, input, runId) {
        const scopedRunId = mission?.runId ?? runId;
        if (!scopedRunId) throw executionError("simulation_not_authorized");
        await requireFixtureScope(ctx, scopedRunId);
        if (input.kind === "wait_fixture_result") fixtureResult(input.value);
        return input.kind === "wait_fixture_result"
            ? {
                  kind: "available",
                  pin: { kind: "fixture_wait", value: input.value },
              }
            : validationRefusals.unavailable("invalid_fixture");
    },
    async execute(_ctx, args) {
        if (!args.requestId) throw executionError("request_unavailable");
        return { outcome: { kind: "waiting", reference: args.requestId } };
    },
    validateOutcome(request, outcome) {
        if (outcome.kind !== "success") return outcome;
        return request.input.kind === "wait_fixture_result" &&
            outcome.valueJson === fixtureResult(request.input.value)
            ? outcome
            : validationRefusals.refused("fixture_result_invalid");
    },
});

export const conversationValidationOperations: Record<
    string,
    AgentOperationDefinition
> = {
    [REQUEST_FIXTURE_VALIDATION]: requestFixtureValidationOperation,
    [WAIT_FIXTURE_RESULT]: waitFixtureResultOperation,
};
