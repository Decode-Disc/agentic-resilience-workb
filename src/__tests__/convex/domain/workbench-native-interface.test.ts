import { api, internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import {
    projectWorkbenchOperationAdmission,
    workbenchDefinition,
} from "@convex/domain/workbenchAgent";
import type { WorkbenchOperationAdmission } from "@convex/domain/workbenchContracts";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import {
    agentToolSchemas,
    modelOperationOutcome,
} from "@convex/execution/agentDefinition";
import {
    ACQUIRE_DOCUMENT,
    ADJUST_FRAMING,
    CONSULT_PREPARED_MATERIAL,
    READ_IN_CONTEXT,
    REQUEST_APPROVAL,
    SEARCH_AVAILABLE_MATERIAL,
} from "@convex/execution/operationNames";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";
import {
    saveUsableFramingProgram,
    seedWorkbench,
    workbenchAdmissionInput,
} from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

const run = {
    fixedFramingRevisionId: undefined,
} as unknown as Doc<"researchRuns">;

function framingSnapshot() {
    return {
        framing: { revision: 1, fixed: false, scope: "" },
        research: { controlAvailable: false },
        availableMaterials: [] as unknown[],
        documentaryPreparation: null,
        conversationInstructions: {
            messages: [
                { messageId: "message-1", text: "Investigate control." },
            ],
        },
    };
}

test("reading operations are offered during framing before any saved material exists", () => {
    const admission = projectWorkbenchOperationAdmission(framingSnapshot());
    expect(admission.toolAvailability).not.toBeNull();
    const offered = agentToolSchemas(workbenchDefinition, admission);
    expect(Object.keys(offered)).toEqual(
        expect.arrayContaining([
            READ_IN_CONTEXT,
            SEARCH_AVAILABLE_MATERIAL,
            ACQUIRE_DOCUMENT,
            ADJUST_FRAMING,
        ]),
    );
});

test("premature reading calls refuse with no_saved_material naming acquisition", async () => {
    const f = await seedWorkbench(
        false,
        undefined,
        undefined,
        "Prepare a useful program.",
        undefined,
        null,
    );
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const definition = getAgentDefinition("workbench_v1");
    for (const input of [
        { kind: READ_IN_CONTEXT, reference: "premature-reference" },
        {
            kind: SEARCH_AVAILABLE_MATERIAL,
            reference: "premature-reference",
            query: "control",
        },
    ] as const) {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: active.missionId,
                expectedGeneration: 1,
                cause: `premature-${input.kind}`,
                input,
            },
        );
        const outcome = await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        });
        expect(outcome).toMatchObject({ code: "no_saved_material" });
        const rendered = JSON.parse(
            modelOperationOutcome(
                definition,
                requestId,
                outcome as Parameters<typeof modelOperationOutcome>[2],
            ),
        ) as { diagnostic?: string };
        expect(rendered.diagnostic).toContain(ACQUIRE_DOCUMENT);
    }
});

test("consult_prepared_material is offered after Start before any settled need and persists unavailable without issues", async () => {
    const admission = projectWorkbenchOperationAdmission({
        framing: { revision: 1, fixed: true, scope: "Fixed workflow" },
        research: { controlAvailable: true },
        availableMaterials: [],
        documentaryPreparation: null,
        conversationInstructions: {
            messages: [{ messageId: "message-1", text: "Continue." }],
        },
    });
    expect(admission.settledNeedIds).toEqual([]);
    const offered = agentToolSchemas(workbenchDefinition, admission);
    expect(Object.keys(offered)).toContain(CONSULT_PREPARED_MATERIAL);

    const f = await seedWorkbench(
        false,
        undefined,
        undefined,
        "Prepare a useful program.",
        undefined,
        null,
    );
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "premature-consult-prepared-material",
            input: {
                kind: CONSULT_PREPARED_MATERIAL,
                needId: "need-1",
            },
        },
    );
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toMatchObject({
        kind: "unavailable",
        code: "prepared_material_unavailable",
    });
    expect(outcome).not.toHaveProperty("issues");

    const rendered = JSON.parse(
        modelOperationOutcome(
            getAgentDefinition("workbench_v1"),
            requestId,
            outcome as Parameters<typeof modelOperationOutcome>[2],
        ),
    ) as { diagnostic?: string; issues?: unknown };
    expect(rendered.issues).toBeUndefined();
    expect(rendered.diagnostic).toContain(
        "source preparation has not returned settled needs",
    );
    expect(rendered.diagnostic).not.toContain("needReferences");
});

test("consult_prepared_material refusal through normalizeOperationInput persists unavailable without issues", async () => {
    const f = await seedWorkbench(
        true,
        undefined,
        undefined,
        "Prepare a useful program.",
        undefined,
        null,
    );
    await saveUsableFramingProgram(f);
    await f.t.run(async (ctx) => {
        const runRow = await ctx.db.get(f.runId);
        assert(runRow?.currentFramingRevisionId);
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            fixedFramingRevisionId: runRow.currentFramingRevisionId,
        });
    });
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(active);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: active.missionId,
        expectedGeneration: 1,
        taskKey: "normalization-prepared-material-unavailable",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, active.missionId),
    });
    assert(begun.kind === "ready");
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 1,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "premature-consult-prepared-material-normalization",
                    name: CONSULT_PREPARED_MATERIAL,
                    inputJson: JSON.stringify({ needId: "need-1" }),
                },
            ],
        },
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    const persisted = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(persisted?.input).toMatchObject({
        kind: "invalid",
        name: CONSULT_PREPARED_MATERIAL,
        refusalCode: "prepared_material_unavailable",
    });
    expect(persisted?.input).not.toHaveProperty("issues");
    expect(persisted?.outcome).toEqual({
        kind: "unavailable",
        code: "prepared_material_unavailable",
    });
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "prepared_material_unavailable",
    });
    const rendered = JSON.parse(
        modelOperationOutcome(
            getAgentDefinition("workbench_v1"),
            requestId,
            outcome as Parameters<typeof modelOperationOutcome>[2],
        ),
    ) as { diagnostic?: string; issues?: unknown };
    expect(rendered.issues).toBeUndefined();
    expect(rendered.diagnostic).toContain(
        "source preparation has not returned settled needs",
    );
});

test("sources_prepared withholds request_approval from tools and method", () => {
    const admission: WorkbenchOperationAdmission = {
        toolAvailability: {
            single: false,
            framing: false,
            approvals: false,
            sourceRequest: "modern",
        },
        messageIds: [],
        settledNeedIds: ["need-1"],
    };
    const offered = agentToolSchemas(workbenchDefinition, admission);
    expect(Object.keys(offered)).not.toContain(REQUEST_APPROVAL);
    expect(Object.keys(offered)).toContain(CONSULT_PREPARED_MATERIAL);
    const method = workbenchDefinition.method?.(run, admission) ?? "";
    expect(method).not.toContain(REQUEST_APPROVAL);
});

test("active framing method requires acquiring and reading a supplied document before saving framing", () => {
    const admission = projectWorkbenchOperationAdmission(framingSnapshot());
    const method = workbenchDefinition.method?.(run, admission) ?? "";
    expect(method).toContain(
        `When the analyst supplies a document to read, acquire it with ${ACQUIRE_DOCUMENT} and read it with ${READ_IN_CONTEXT} before saving the framing with ${ADJUST_FRAMING}.`,
    );
});

test("correction-turn context leaks no unoffered operation names from documentary preparation", async () => {
    const f = await seedCapturedSources();
    const begunSources = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "prepared-material",
        provenance: "simulation",
    });
    assert(begunSources.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begunSources.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: "Customer-level switching dependency is not established by the examined material.",
                        unfinished: [
                            "The customer comparison could not be completed; no finding of absence follows.",
                        ],
                        readRequestIds: [f.readRequestId],
                    },
                ],
            },
        }),
    ).toMatchObject({ kind: "completed" });
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            lifecycleState: "sources_prepared",
            executionStatus: "idle",
        }),
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.preparationId, { status: "blocked" }),
    );
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    await f.t.run((ctx) =>
        ctx.db.patch(f.invitationId, { slotKey: "analyst-4" }),
    );
    const contextId = await f.t.mutation(
        internal.runWorkspace.openBrowserTestContext,
        {
            slotKey: "analyst-4",
            contextKey: "correction-turn-context",
            durationMs: 60_000,
        },
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            purpose: "browser_test",
            browserTestContextId: contextId,
        }),
    );
    const client = f.t.withIdentity({ subject: f.userId });
    await client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "explain-limits",
        text: "Explain the documentary limitation and what remains unfinished.",
        delivery: "queue",
    });
    const turn = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(turn);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: turn.missionId,
        expectedGeneration: 1,
        taskKey: "correction-draft",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, turn.missionId),
    });
    assert(begun.kind === "ready");
    await f.t.run(async (ctx) => {
        await ctx.db.patch(begun.invocationId, {
            outputJson: JSON.stringify({
                kind: "complete",
                text: "Research is running.",
            }),
        });
        const turnRow = await ctx.db.get(turn.turnId);
        assert(turnRow);
        await ctx.db.patch(turn.turnId, {
            responseControl: {
                policy: {
                    enabled: false,
                    model: "typesafe/jev-1.14",
                    contradictionThreshold: 0.9,
                    supportThreshold: 0.8,
                    revision: 0,
                },
                checks: [],
                correction: {
                    invocationId: begun.invocationId,
                    instructionVersion: turnRow.instructionVersion,
                    reminder:
                        "Research has not started. Correct the draft against the current facts.",
                },
            },
        });
    });
    const context = await f.t.query(internal.execution.context.build, {
        missionId: turn.missionId,
        expectedGeneration: 1,
        correctionAdmission: true,
    });
    assert(context.kind === "ready");
    const input = JSON.parse(context.inputJson);
    expect(input.domain.responseControl.reminder).toContain(
        "Research has not started",
    );
    expect(input.domain.documentaryPreparation.needs.length).toBeGreaterThan(0);
    expect(input.domain.documentaryPreparation.allowance).toBeDefined();
    for (const name of [
        "detailOperation",
        "consult_prepared_material",
        "discover_sources_for_need",
        "submit_documentary_qualification",
        "request_documentary_check",
        "acquire_document",
        "consult_mission_state",
        "historyOperation",
        "historyReference",
    ])
        expect(context.inputJson).not.toContain(name);
});
