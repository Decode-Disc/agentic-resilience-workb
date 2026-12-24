import { internal } from "@convex/_generated/api";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import {
    assertOperationContract,
    getAgentDefinition,
    registeredAgentDefinitions,
} from "@convex/execution/agentCatalog";
import { commonOperations } from "@convex/execution/commonOperations";
import {
    type AgentOperationDefinition,
    validateOperationExecutionResult,
} from "@convex/execution/executionProtocol";
import { commonOperationSuccessValidator } from "@convex/execution/operationContracts";
import { validate } from "convex-helpers/validators";
import { afterEach, assert, expect, expectTypeOf, test, vi } from "vitest";
import { seedHistoryMission } from "@/__tests__/setup/execution-history";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

test("every_registered_binding_has_an_effect_contract", () => {
    const bindings = registeredAgentDefinitions();
    expect(bindings.length).toBeGreaterThanOrEqual(5);
    for (const binding of bindings) {
        for (const operation of Object.values(binding.operations)) {
            expect(operation).toHaveProperty("effectKind");
            expect([
                "read",
                "atomic_effect",
                "durable_effect",
                "delegation",
            ]).toContain(Reflect.get(operation, "effectKind"));
        }
    }
});

test("only_delegation_declares_a_child_mission", () => {
    for (const binding of registeredAgentDefinitions()) {
        for (const operation of Object.values(binding.operations)) {
            expect(typeof operation.childMission === "function").toBe(
                operation.effectKind === "delegation",
            );
        }
    }
    const read = commonOperations.consult_run_state;
    expect(() =>
        Reflect.apply(assertOperationContract, undefined, [
            "bad",
            { ...read, childMission: () => ({}) },
        ]),
    ).toThrow("operation_contract_invalid");
    const { effectKind: _effectKind, ...missing } = read;
    // @ts-expect-error Every operation must classify its actual effects.
    const unclassified: AgentOperationDefinition = missing;
    expect(() => assertOperationContract("bad", unclassified)).toThrow(
        "operation_contract_invalid",
    );
});

test("scheduled effects require one valid server-owned action target", () => {
    const scheduled = registeredAgentDefinitions().find(
        (binding) => binding.id === "sources_v1",
    )?.operations.submit_documentary_qualification;
    expect(scheduled?.scheduledAction).toBeDefined();
    for (const invalid of [
        { ...scheduled, scheduledAction: {} },
        { ...scheduled, execute: commonOperations.consult_run_state.execute },
        {
            ...scheduled,
            executeInTransaction: commonOperations.consult_run_state.execute,
        },
        { ...commonOperations.consult_run_state, executeInTransaction: true },
        {
            ...commonOperations.consult_run_state,
            scheduledAction: scheduled?.scheduledAction,
        },
    ]) {
        expect(() =>
            Reflect.apply(assertOperationContract, undefined, [
                "invalid-target",
                invalid,
            ]),
        ).toThrow("operation_contract_invalid");
    }
});

test("a scheduled operation settles the result its process may lose", () => {
    const { operations } = getAgentDefinition("sources_v1");
    for (const name of [
        "submit_documentary_qualification",
        "discover_sources_for_need",
    ]) {
        const operation = operations[name];
        assert(operation?.scheduledAction);
        expect(() => assertOperationContract(name, operation)).not.toThrow();
        const {
            scheduledRecovery: _scheduledRecovery,
            recoverScheduledResult: _recoverScheduledResult,
            unknownOutcome: _unknownOutcome,
            ...silent
        } = operation;
        expect(() =>
            Reflect.apply(assertOperationContract, undefined, [name, silent]),
        ).toThrow("operation_contract_invalid");
    }
});

test("an operation that pays for a model call cannot ask for it again on its own", () => {
    const scheduled = registeredAgentDefinitions()
        .flatMap(({ operations }) => Object.values(operations))
        .flatMap((operation) =>
            "scheduledRecovery" in operation && operation.scheduledRecovery
                ? [operation]
                : [],
        );
    expect(scheduled).not.toEqual([]);
    for (const operation of scheduled) {
        const retryUnavailable = async () => null;
        // @ts-expect-error The system never pays for the same model call again on its own.
        const retried: AgentOperationDefinition = {
            ...operation,
            retryUnavailable,
        };
        expect(() => assertOperationContract("paid", retried)).toThrow(
            "operation_contract_invalid",
        );
    }
    expect(() =>
        Reflect.apply(assertOperationContract, undefined, [
            "local-read",
            {
                ...commonOperations.consult_run_state,
                retryUnavailable: async () => null,
            },
        ]),
    ).toThrow("operation_contract_invalid");
});

test("only an atomic effect may evaluate a refused input again", () => {
    for (const operation of registeredAgentDefinitions().flatMap(
        ({ operations }) => Object.values(operations),
    )) {
        const declare = () =>
            Reflect.apply(assertOperationContract, undefined, [
                "again",
                { ...operation, reevaluateRefusal: true },
            ]);
        if (operation.effectKind === "atomic_effect")
            expect(declare).not.toThrow();
        else expect(declare).toThrow("operation_contract_invalid");
    }
});

test("read_cannot_wait_or_receive_mutation_capabilities", async () => {
    const operation = commonOperations.consult_run_state;
    type Read = typeof operation;
    type LocalRead = NonNullable<Read["executeInTransaction"]>;
    expectTypeOf<Parameters<LocalRead>[0]>().toEqualTypeOf<
        Parameters<Read["execute"]>[0]
    >();
    expectTypeOf<Parameters<LocalRead>[0]>().not.toHaveProperty("runMutation");
    expectTypeOf<
        Extract<
            Awaited<ReturnType<Read["execute"]>>["outcome"],
            { kind: "waiting" }
        >
    >().toEqualTypeOf<never>();
    expect(() =>
        validateOperationExecutionResult(operation, {
            outcome: { kind: "waiting", reference: "fake" },
        }),
    ).toThrow("operation_contract_invalid");
    expect(() =>
        validateOperationExecutionResult(operation, {
            outcome: { kind: "success" },
        }),
    ).toThrow("operation_contract_invalid");
    const original = { ...operation };
    vi.spyOn(operation, "execute").mockImplementation((ctx, args) => {
        expect(Object.keys(ctx)).toEqual(["runQuery"]);
        return original.execute(ctx, args);
    });
    const f = await seedHistoryMission();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "capabilities",
            input: { kind: "consult_run_state" },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "success" });
});

test("common_success_does_not_depend_on_inspection_metadata", () => {
    expect(
        validate(commonOperationSuccessValidator, {
            kind: "success",
            valueJson: "{}",
        }),
    ).toBe(true);
    expect(
        validate(commonOperationSuccessValidator, {
            kind: "success",
            valueJson: "{}",
            captureId: "made-up",
        }),
    ).toBe(false);
});

test("calibration rejects an authority catalogue with a divergent current version", () => {
    const current = currentVersions.workbench_v1;
    Reflect.set(currentVersions, "workbench_v1", current + 1);
    try {
        expect(() => registeredAgentDefinitions()).toThrow(
            "definition_version_conflict",
        );
    } finally {
        Reflect.set(currentVersions, "workbench_v1", current);
    }
    expect(registeredAgentDefinitions()).toContainEqual(
        expect.objectContaining({
            id: "workbench_v1",
            version: current,
        }),
    );
});
