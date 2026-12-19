import { internal } from "@convex/_generated/api";
import { domainSnapshot } from "@convex/execution/agentDefinition";
import { commonRefusals } from "@convex/execution/commonRefusals";
import type {
    AgentOperationDefinition,
    NamedAgentOperation,
} from "@convex/execution/executionProtocol";
import { defineOperation } from "@convex/execution/executionProtocol";
import {
    missionScope,
    operationReuseIdentity,
} from "@convex/execution/missionData";
import { CHECK_FIXTURE_VALUE } from "@convex/execution/operationNames";
import { operationResultValidator } from "@convex/execution/operationResults";
import { guideToolParameters } from "@convex/execution/toolParameterGuidance";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import { validate } from "convex-helpers/validators";
import {
    checkValueInputValidator,
    validationOperationSuccessValidator,
} from "./executionValidationContracts";
import { validationRefusals } from "./validationRefusals";

const validationOperationBehavior: Pick<
    Extract<AgentOperationDefinition, { effectKind: "read" }>,
    "effectKind" | "pin" | "execute" | "validateOutcome" | "identity"
> = {
    effectKind: "read",
    identity: operationReuseIdentity,
    async pin(_ctx, mission, input) {
        const scope = missionScope(mission);
        if (
            scope.kind !== "execution_validation_v1" ||
            input.kind !== "check_fixture_value" ||
            !Number.isInteger(input.index) ||
            input.index < 0 ||
            input.index >= scope.values.length
        )
            return validationRefusals.unavailable("validation_index_invalid");
        const value = scope.values[input.index];
        if (value === undefined)
            return validationRefusals.unavailable("validation_index_invalid");
        return {
            kind: "available",
            pin: { kind: "execution_validation_v1", value },
        };
    },
    async execute(ctx, args) {
        // Dispatch has already claimed the authorized request; read immutable scope again at the boundary.
        const context = await ctx.runQuery(internal.execution.context.build, {
            missionId: args.missionId,
            expectedGeneration: args.expectedGeneration,
        });
        if (context.kind !== "ready")
            return {
                outcome: commonRefusals.has(context.code)
                    ? commonRefusals.unavailable(context.code)
                    : commonRefusals.unavailable("mission_blocked"),
            };
        const input = domainSnapshot(JSON.parse(context.inputJson));
        if (
            args.input.kind !== "check_fixture_value" ||
            !input ||
            typeof input !== "object" ||
            !("validationValues" in input) ||
            !Array.isArray(input.validationValues)
        )
            return {
                outcome: validationRefusals.refused("validation_index_invalid"),
            };
        const value: unknown = input.validationValues[args.input.index];
        if (typeof value !== "number")
            return {
                outcome: validationRefusals.refused("validation_index_invalid"),
            };
        return {
            outcome: {
                kind: "success",
                value: { index: args.input.index, value },
                progressKey: `checked:${args.input.index}`,
            },
        };
    },
    validateOutcome(request, outcome) {
        if (outcome.kind !== "success") return outcome;
        if (!validate(validationOperationSuccessValidator, outcome))
            return validationRefusals.refused("validation_result_invalid");
        let value: unknown;
        try {
            value = JSON.parse(outcome.valueJson);
        } catch {
            return validationRefusals.refused("validation_result_invalid");
        }
        if (
            request.input.kind !== "check_fixture_value" ||
            request.pin?.kind !== "execution_validation_v1" ||
            !value ||
            typeof value !== "object" ||
            !("index" in value) ||
            !("value" in value) ||
            value.index !== request.input.index ||
            value.value !== request.pin.value
        )
            return validationRefusals.refused("validation_result_invalid");
        return {
            kind: "success",
            valueJson: outcome.valueJson,
            progressKey: `checked:${request.input.index}`,
        };
    },
};

const checkFixtureValueOperation: NamedAgentOperation<
    typeof CHECK_FIXTURE_VALUE
> = defineOperation(CHECK_FIXTURE_VALUE, {
    ...validationOperationBehavior,
    version: 1,
    description: "Inspect one deterministic fixture value.",
    inputValidator: checkValueInputValidator,
    inputZodSchema: guideToolParameters(convexToZod(checkValueInputValidator), {
        index: { evident: "deterministic fixture position" },
    }),
    resultValidator: operationResultValidator(
        v.object({ index: v.number(), value: v.number() }),
    ),
});

export const validationOperations: Record<string, AgentOperationDefinition> = {
    [CHECK_FIXTURE_VALUE]: checkFixtureValueOperation,
};
