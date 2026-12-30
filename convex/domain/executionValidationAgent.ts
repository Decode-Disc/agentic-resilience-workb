import { getAgentAuthority } from "@convex/execution/agentAuthorityCatalog";
import {
    type AgentDefinition,
    domainSnapshot,
} from "@convex/execution/agentDefinition";
import { executionError } from "@convex/execution/errors";
import { missionScope, missionState } from "@convex/execution/missionData";
import {
    CHECK_FIXTURE_VALUE,
    SUBMIT_COMPLETION_TOOL,
} from "@convex/execution/operationNames";
import {
    guideToolParameters,
    WORKING_NOTES_GUIDANCE,
} from "@convex/execution/toolParameterGuidance";
import { convexToZod } from "convex-helpers/server/zod4";
import { validate } from "convex-helpers/validators";
import {
    validationCompletionValidator,
    validationResultValidator,
    validationScopeValidator,
    validationStateValidator,
} from "./executionValidationContracts";
import { validationOperations } from "./executionValidationOperations";
import { validationRefusals } from "./validationRefusals";

/** The single active execution-validation binding. */
export const executionValidationDefinition: AgentDefinition & {
    id: "execution_validation_v1";
} = {
    id: "execution_validation_v1",
    identity: "workbench",
    version: 6,
    completionTransport: "native_tool",
    contextRendering: "separated_v1",
    executionScope: "research",
    authority: "local_fixture_validation_only",
    analystReading: { kind: "technical" },
    instructions: `Simulation only. Check each supplied fixture value, then call ${SUBMIT_COMPLETION_TOOL} alone with their total.`,
    scopeValidator: validationScopeValidator,
    stateValidator: validationStateValidator,
    resultValidator: validationResultValidator,
    completionValidator: validationCompletionValidator,
    completionInputZodSchema: guideToolParameters(
        convexToZod(validationCompletionValidator),
        {
            total: { evident: "deterministic fixture sum" },
            workingNotes: WORKING_NOTES_GUIDANCE,
        },
    ),
    operations: validationOperations,
    operationDiagnostic: validationRefusals.diagnostic,
    initialState(scope) {
        if (
            scope.kind !== "execution_validation_v1" ||
            scope.values.length < 1 ||
            scope.values.length > 8 ||
            scope.values.some((value) => !Number.isSafeInteger(value)) ||
            !Number.isSafeInteger(
                scope.values.reduce((sum, value) => sum + value, 0),
            )
        )
            throw executionError("validation_scope_invalid");
        return {
            state: { kind: "execution_validation_v1", checkedIndices: [] },
            obligations: ["check_all_values"],
        };
    },
    requireAuthority: getAgentAuthority("execution_validation_v1")
        .requireAuthority,
    async context(_ctx, mission) {
        const scope = missionScope(mission);
        const state = missionState(mission);
        if (
            scope.kind !== "execution_validation_v1" ||
            state.kind !== "execution_validation_v1"
        )
            throw executionError("mission_contract_invalid");
        return {
            kind: "ready",
            context: {
                validationValues: scope.values,
                activeWork: { checkedIndices: state.checkedIndices },
            },
        };
    },
    progress(mission, outcome) {
        if (
            outcome.kind !== "success" ||
            !("progressKey" in outcome) ||
            !outcome.progressKey
        )
            return {};
        const state = missionState(mission);
        const scope = missionScope(mission);
        if (
            state.kind !== "execution_validation_v1" ||
            scope.kind !== "execution_validation_v1"
        )
            throw executionError("mission_contract_invalid");
        const index = Number(outcome.progressKey.slice("checked:".length));
        const checkedIndices = [...new Set([...state.checkedIndices, index])];
        return {
            state: { kind: "execution_validation_v1", checkedIndices },
            facts: [outcome.progressKey],
            obligations:
                checkedIndices.length === scope.values.length
                    ? []
                    : ["check_all_values"],
        };
    },
    async complete(_ctx, mission, response) {
        const scope = missionScope(mission);
        const state = missionState(mission);
        if (
            scope.kind !== "execution_validation_v1" ||
            state.kind !== "execution_validation_v1" ||
            !("total" in response) ||
            state.checkedIndices.length !== scope.values.length ||
            mission.obligations.length ||
            response.total !==
                scope.values.reduce((sum, value) => sum + value, 0)
        )
            return { kind: "blocked", code: "validation_incomplete" };
        return {
            kind: "completed",
            result: { kind: "execution_validation_v1", total: response.total },
        };
    },
    simulate(input) {
        input = domainSnapshot(input);
        if (
            !input ||
            typeof input !== "object" ||
            !("validationValues" in input) ||
            !Array.isArray(input.validationValues) ||
            !("activeWork" in input) ||
            !input.activeWork ||
            typeof input.activeWork !== "object" ||
            !("checkedIndices" in input.activeWork) ||
            !Array.isArray(input.activeWork.checkedIndices)
        )
            return { kind: "blocked", code: "simulation_context_invalid" };
        const index = input.activeWork.checkedIndices.length;
        if (index < input.validationValues.length)
            return {
                kind: "operations",
                requests: [
                    {
                        callId: `check-${index}`,
                        name: CHECK_FIXTURE_VALUE,
                        inputJson: JSON.stringify({ index }),
                    },
                ],
            };
        const scope = {
            kind: "execution_validation_v1",
            values: input.validationValues,
        };
        if (!validate(validationScopeValidator, scope))
            return { kind: "blocked", code: "simulation_context_invalid" };
        return {
            kind: "complete",
            total: scope.values.reduce((sum, value) => sum + value, 0),
        };
    },
};
