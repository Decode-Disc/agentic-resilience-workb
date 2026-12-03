import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { api, internal } from "@convex/_generated/api";
import { runPiMission } from "@convex/integrations/piMission";
import { type FunctionArgs, getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import { readMessageBodies } from "@/__tests__/setup/retained-messages";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";
import { reply, sseToolCalls } from "@/__tests__/setup/pi-native-transport";

restoreTestGlobalsAfterEach();

test("native_tool completion exposes submit_completion, accepts sole call with surrounding prose once, and settles session", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedInspectedEvidence();
    await installModel(f.t, nativePiFixtureRoute, "saved_material_inspection");
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.args.runId,
        corpusRevisionId: f.args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "native-completion-sole-prose",
        expectedGeneration: 4,
    });
    const initialContext = await f.t.query(internal.execution.context.build, {
        missionId,
        expectedGeneration: 4,
    });
    assert(initialContext.kind === "ready");
    const parsedInitial = JSON.parse(initialContext.inputJson);
    expect(parsedInitial.constraints.completion).toEqual({
        format: "tool",
        tool: "submit_completion",
    });
    const captureId: string =
        parsedInitial.domain.availableMaterials[0].captureId;
    const readingReference: string =
        parsedInitial.domain.availableMaterials[0].readingReferences[0]
            .reference;
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "pre-read",
            input: {
                kind: "read_in_context",
                reference: readingReference,
            },
        },
    );
    expect(
        (
            await dispatchFixtureOperation(f.t, {
                requestId,
                expectedGeneration: 4,
            })
        ).kind,
    ).toBe("success");
    const seenBodies: Record<string, unknown>[] = [];
    const network = vi.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
            seenBodies.push(JSON.parse(String(init?.body ?? "{}")));
            return new Response(
                [
                    `data: ${JSON.stringify({
                        id: "native-complete-1",
                        choices: [
                            {
                                index: 0,
                                delta: {
                                    role: "assistant",
                                    content:
                                        "I verified the capture and am submitting completion now.",
                                    tool_calls: [
                                        {
                                            index: 0,
                                            id: "call_complete_1",
                                            type: "function",
                                            function: {
                                                name: "submit_completion",
                                                arguments: JSON.stringify({
                                                    kind: "complete",
                                                    captureIds: [captureId],
                                                    workingNotes:
                                                        "Verified capture via native tool.",
                                                }),
                                            },
                                        },
                                    ],
                                },
                                finish_reason: null,
                            },
                        ],
                    })}`,
                    `data: ${JSON.stringify({
                        id: "native-complete-1",
                        choices: [
                            {
                                index: 0,
                                delta: {},
                                finish_reason: "tool_calls",
                            },
                        ],
                        usage: {
                            prompt_tokens: 15,
                            completion_tokens: 8,
                            total_tokens: 23,
                        },
                    })}`,
                    "data: [DONE]",
                    "",
                ].join("\n\n"),
                { headers: { "content-type": "text/event-stream" } },
            );
        },
    );
    vi.stubGlobal("fetch", network);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(missionId),
        session: await ctx.db
            .query("piSessions")
            .withIndex("by_mission", (q) => q.eq("missionId", missionId))
            .unique(),
        calls: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", missionId))
            .collect(),
    }));
    expect(network).toHaveBeenCalledOnce();
    const offeredTools = (
        seenBodies[0]?.tools as { function?: { name?: string } }[] | undefined
    )?.map((t) => t.function?.name);
    expect(offeredTools).toContain("submit_completion");
    expect(state.mission).toMatchObject({
        status: "completed",
        result: {
            kind: "saved_material_inspection_v1",
            captureIds: [captureId],
        },
        workingNotes: "Verified capture via native tool.",
    });
    expect(state.session?.settledSequence).toBe(state.session?.sequence);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.status).toBe("succeeded");
    expect(state.invocations).toHaveLength(1);
    expect(
        JSON.parse(state.invocations[0]?.receivedOutputJson ?? "null"),
    ).toMatchObject({
        kind: "completion_submission",
        call: { callId: "call_complete_1" },
    });
}, 30000);

test("retained v3 does not expose submit_completion and refuses calling it without activating native_tool", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedInspectedEvidence();
    await installModel(f.t, nativePiFixtureRoute, "saved_material_inspection");
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.args.runId,
        corpusRevisionId: f.args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "retained-v3-no-submit-completion",
        expectedGeneration: 4,
    });
    await f.t.run((ctx) => ctx.db.patch(missionId, { definitionVersion: 3 }));
    const initialContext = await f.t.query(internal.execution.context.build, {
        missionId,
        expectedGeneration: 4,
    });
    assert(initialContext.kind === "ready");
    const parsedInitial = JSON.parse(initialContext.inputJson);
    expect(parsedInitial.constraints.completion.format).toBe("json");
    const captureId: string =
        parsedInitial.domain.availableMaterials[0].captureId;
    const readingReference: string =
        parsedInitial.domain.availableMaterials[0].readingReferences[0]
            .reference;
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "pre-read-v3",
            input: { kind: "read_in_context", reference: readingReference },
        },
    );
    expect(
        (
            await dispatchFixtureOperation(f.t, {
                requestId,
                expectedGeneration: 4,
            })
        ).kind,
    ).toBe("success");
    const seenBodies: Record<string, unknown>[] = [];
    let turn = 0;
    const network = vi.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
            seenBodies.push(JSON.parse(String(init?.body ?? "{}")));
            turn++;
            if (turn === 1)
                return sseToolCalls("retained-v3-call", [
                    {
                        callId: "unknown_submit",
                        name: "submit_completion",
                        rawArgs: JSON.stringify({
                            kind: "complete",
                            captureIds: [captureId],
                        }),
                    },
                ]);
            return reply({ kind: "complete", captureIds: [captureId] });
        },
    );
    vi.stubGlobal("fetch", network);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(network).toHaveBeenCalledTimes(2);
    const offeredTools = (
        seenBodies[0]?.tools as { function?: { name?: string } }[] | undefined
    )?.map((t) => t.function?.name);
    expect(offeredTools).not.toContain("submit_completion");
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(missionId),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", missionId))
            .collect(),
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", missionId))
            .collect(),
    }));
    expect(state.mission?.status).toBe("completed");
    expect(
        state.requests.find(
            (r) =>
                r.input.kind === "invalid" &&
                r.input.name === "submit_completion",
        ),
    ).toMatchObject({
        outcome: { kind: "refused", code: "invalid_operation_input" },
    });
    expect(
        JSON.parse(state.invocations[0]?.receivedOutputJson ?? "null").kind,
    ).toBe("operations");
}, 30000);

test("definition binding refuses conflicting completion capabilities and reserved operation names", async () => {
    const { bindAgentDefinition, getAgentDefinition } = await import(
        "@convex/execution/agentCatalog"
    );
    const { SUBMIT_COMPLETION_TOOL } = await import(
        "@convex/execution/agentDefinition"
    );
    const textDefinition = getAgentDefinition("workbench_v1");
    const structuredDefinition = getAgentDefinition(
        "saved_material_inspection_v1",
    );
    expect(() =>
        bindAgentDefinition({
            ...textDefinition,
            textCompletion: (text) => ({ kind: "complete", text }),
            completionTransport: "native_tool",
        }),
    ).toThrow(/definition_contract_invalid/);
    const existingOp = Object.values(structuredDefinition.operations)[0];
    assert(existingOp);
    expect(() =>
        bindAgentDefinition({
            ...structuredDefinition,
            operations: {
                ...structuredDefinition.operations,
                [SUBMIT_COMPLETION_TOOL]: existingOp,
            },
        }),
    ).toThrow(/operation_definition_conflict/);
});

test("native completion refuses missing and oversized call identities", async () => {
    const { invocationStructureError } = await import(
        "@convex/execution/executionProtocol"
    );
    expect(
        invocationStructureError(
            {
                kind: "completion_submission",
                call: { callId: "", inputJson: "{}" },
            },
            true,
        ),
    ).toBe("invalid_tool_correlation");
    expect(
        invocationStructureError(
            {
                kind: "completion_submission",
                call: { callId: "x".repeat(161), inputJson: "{}" },
            },
            true,
        ),
    ).toBe("invalid_tool_correlation");
});

test("completion output remains bounded while accepted receipts stay intact", async () => {
    const { MAX_MODEL_OPERATION_OUTPUT_BYTES, renderCompletionToolOutcome } =
        await import("@convex/execution/agentDefinition");
    expect(() =>
        renderCompletionToolOutcome({
            kind: "refused",
            code: "completion_correction_required",
            diagnostic: "x".repeat(MAX_MODEL_OPERATION_OUTPUT_BYTES),
        }),
    ).toThrow(/operation_result_capacity/);
    expect(
        JSON.parse(renderCompletionToolOutcome({ kind: "accepted" })),
    ).toEqual({
        kind: "accepted",
    });
});

test("native completion corrects a missing call, malformed wire JSON and schema refusal before accepting one call", async () => {
    const { getAgentDefinition } = await import(
        "@convex/execution/agentCatalog"
    );
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedInspectedEvidence();
    await installModel(f.t, nativePiFixtureRoute, "saved_material_inspection");
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.args.runId,
        corpusRevisionId: f.args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "native-completion-corrections",
        expectedGeneration: 4,
    });
    const initialContext = await f.t.query(internal.execution.context.build, {
        missionId,
        expectedGeneration: 4,
    });
    assert(initialContext.kind === "ready");
    const parsedInitial = JSON.parse(initialContext.inputJson);
    const captureId: string =
        parsedInitial.domain.availableMaterials[0].captureId;
    const readingReference: string =
        parsedInitial.domain.availableMaterials[0].readingReferences[0]
            .reference;
    const preRead = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 4,
        cause: "pre-read-v4",
        input: { kind: "read_in_context", reference: readingReference },
    });
    expect(
        (
            await dispatchFixtureOperation(f.t, {
                requestId: preRead,
                expectedGeneration: 4,
            })
        ).kind,
    ).toBe("success");

    const malformedRaw = `{"kind":"complete","captureIds":["${captureId}"],"workingNotes":"line1\nline2"}`;
    let turn = 0;
    const network = vi.fn(async () => {
        turn++;
        if (turn === 1)
            // Missing tool call (even though text looks like JSON, native_tool requires submit_completion).
            return reply({ kind: "complete", captureIds: [captureId] });
        if (turn === 2)
            // Malformed original wire JSON (unescaped literal newline repaired by SDK, rejected by original JSON parse).
            return sseToolCalls("native-malformed", [
                {
                    callId: "call_malformed",
                    name: "submit_completion",
                    rawArgs: malformedRaw,
                },
            ]);
        if (turn === 3)
            // Schema-invalid arguments (wrong field type).
            return sseToolCalls("native-schema-bad", [
                {
                    callId: "call_schema_bad",
                    name: "submit_completion",
                    rawArgs: JSON.stringify({
                        kind: "complete",
                        captureIds: ["not-a-capture-id"],
                    }),
                },
            ]);
        return sseToolCalls("native-valid", [
            {
                callId: "call_valid",
                name: "submit_completion",
                rawArgs: JSON.stringify({
                    kind: "complete",
                    captureIds: [captureId],
                }),
            },
        ]);
    });
    vi.stubGlobal("fetch", network);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(network).toHaveBeenCalledTimes(4);
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(missionId),
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", missionId))
            .collect(),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state.mission).toMatchObject({
        status: "completed",
        result: {
            kind: "saved_material_inspection_v1",
            captureIds: [captureId],
        },
    });
    // Provider receipts remain status: "succeeded" independently of domain/schema refusals.
    expect(state.calls).toHaveLength(4);
    expect(state.calls.every((c) => c.status === "succeeded")).toBe(true);
    expect(
        JSON.parse(state.invocations[0]?.receivedOutputJson ?? "null"),
    ).toEqual({ kind: "completion_submission", call: null });
    expect(state.invocations[0]?.blockCode).toBe(
        "completion_correction_required",
    );
    // Original malformed wire JSON is retained unchanged (never SDK-repaired JSON).
    expect(
        JSON.parse(state.invocations[1]?.receivedOutputJson ?? "null"),
    ).toEqual({
        kind: "completion_submission",
        call: { callId: "call_malformed", inputJson: malformedRaw },
    });
    expect(state.invocations[1]?.blockCode).toBe(
        "completion_correction_required",
    );
    expect(state.invocations[2]?.blockCode).toBe(
        "completion_correction_required",
    );
    expect(state.invocations[3]?.blockCode).toBeUndefined();
    expect(
        getAgentDefinition("saved_material_inspection_v1", 5)
            .completionTransport,
    ).toBe("native_tool");
}, 30000);

test("native_tool completion handles mixed rounds (completion before and after operations) and duplicate completions while executing authorized work once", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedInspectedEvidence();
    await installModel(f.t, nativePiFixtureRoute, "saved_material_inspection");
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.args.runId,
        corpusRevisionId: f.args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "native-completion-mixed-and-dup",
        expectedGeneration: 4,
    });
    const initialContext = await f.t.query(internal.execution.context.build, {
        missionId,
        expectedGeneration: 4,
    });
    assert(initialContext.kind === "ready");
    const parsedInitial = JSON.parse(initialContext.inputJson);
    const captureId: string =
        parsedInitial.domain.availableMaterials[0].captureId;
    const readingReference: string =
        parsedInitial.domain.availableMaterials[0].readingReferences[0]
            .reference;

    let turn = 0;
    const network = vi.fn(async () => {
        turn++;
        if (turn === 1)
            // Completion BEFORE authorized read_in_context.
            return sseToolCalls("mixed-before", [
                {
                    callId: "comp_before",
                    name: "submit_completion",
                    rawArgs: JSON.stringify({
                        kind: "complete",
                        captureIds: [captureId],
                    }),
                },
                {
                    callId: "read_1",
                    name: "read_in_context",
                    rawArgs: JSON.stringify({ reference: readingReference }),
                },
            ]);
        if (turn === 2)
            // Authorized search_available_material BEFORE completion.
            return sseToolCalls("mixed-after", [
                {
                    callId: "search_1",
                    name: "search_available_material",
                    rawArgs: JSON.stringify({
                        reference: readingReference,
                        query: "revenue",
                    }),
                },
                {
                    callId: "comp_after",
                    name: "submit_completion",
                    rawArgs: JSON.stringify({
                        kind: "complete",
                        captureIds: [captureId],
                    }),
                },
            ]);
        if (turn === 3)
            // Duplicate submit_completion calls in the same turn.
            return sseToolCalls("dup-comp", [
                {
                    callId: "dup_1",
                    name: "submit_completion",
                    rawArgs: JSON.stringify({
                        kind: "complete",
                        captureIds: [captureId],
                    }),
                },
                {
                    callId: "dup_2",
                    name: "submit_completion",
                    rawArgs: JSON.stringify({
                        kind: "complete",
                        captureIds: [captureId],
                    }),
                },
            ]);
        return sseToolCalls("sole-final", [
            {
                callId: "sole_final",
                name: "submit_completion",
                rawArgs: JSON.stringify({
                    kind: "complete",
                    captureIds: [captureId],
                }),
            },
        ]);
    });
    vi.stubGlobal("fetch", network);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(network).toHaveBeenCalledTimes(4);
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(missionId),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", missionId))
            .collect(),
        session: await ctx.db
            .query("piSessions")
            .withIndex("by_mission", (q) => q.eq("missionId", missionId))
            .unique(),
    }));
    expect(state.mission).toMatchObject({
        status: "completed",
        state: {
            kind: "saved_material_inspection_v1",
            inspectedCaptureIds: [captureId],
        },
        result: {
            kind: "saved_material_inspection_v1",
            captureIds: [captureId],
        },
    });
    expect(state.session?.settledSequence).toBe(state.session?.sequence);
    // Authorized read_in_context and search_available_material each executed once with real retained results.
    const reads = state.requests.filter(
        (r) => r.input.kind === "read_in_context",
    );
    expect(reads).toHaveLength(1);
    expect(reads[0]?.outcome?.kind).toBe("success");
    const searches = state.requests.filter(
        (r) => r.input.kind === "search_available_material",
    );
    expect(searches).toHaveLength(1);
    expect(searches[0]?.outcome?.kind).toBe("success");
    // Mixed/duplicate submit_completion calls became ordinary retained invalid-request refusals.
    const refusedCompletions = state.requests.filter(
        (r) =>
            r.input.kind === "invalid" && r.input.name === "submit_completion",
    );
    expect(refusedCompletions.length).toBeGreaterThanOrEqual(1);
    expect(
        refusedCompletions.every(
            (r) =>
                r.outcome?.kind === "refused" &&
                r.outcome.code === "completion_must_be_sole_call",
        ),
    ).toBe(true);
}, 30000);

test("native_tool completion treats missing original wire arguments as a transport-integrity failure", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedInspectedEvidence();
    await installModel(f.t, nativePiFixtureRoute, "saved_material_inspection");
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.args.runId,
        corpusRevisionId: f.args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "native-missing-wire-args",
        expectedGeneration: 4,
    });
    // Tool call arrives with empty arguments stream (missing original wire arguments) -> transport failure, never repaired.
    const network = vi.fn(
        async () =>
            new Response(
                [
                    `data: ${JSON.stringify({
                        id: "missing-wire",
                        choices: [
                            {
                                index: 0,
                                delta: {
                                    role: "assistant",
                                    tool_calls: [
                                        {
                                            index: 0,
                                            id: "call_no_args",
                                            type: "function",
                                            function: {
                                                name: "submit_completion",
                                            },
                                        },
                                    ],
                                },
                                finish_reason: null,
                            },
                        ],
                    })}`,
                    `data: ${JSON.stringify({
                        id: "missing-wire",
                        choices: [
                            {
                                index: 0,
                                delta: {},
                                finish_reason: "tool_calls",
                            },
                        ],
                        usage: { prompt_tokens: 10, completion_tokens: 4 },
                    })}`,
                    "data: [DONE]",
                    "",
                ].join("\n\n"),
                { headers: { "content-type": "text/event-stream" } },
            ),
    );
    vi.stubGlobal("fetch", network);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(network).toHaveBeenCalledOnce();
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(missionId),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state.mission).toMatchObject({
        status: "blocked",
        blockCode: "invalid_output",
    });
    expect(state.calls[0]).toMatchObject({
        status: "failed",
        diagnostic: { reason: "tool_arguments_invalid" },
    });
}, 30000);

test("completion refusal capacity includes its diagnostic wrapper", async () => {
    const definition = await import("@convex/execution/agentDefinition");
    const feedback = {
        code: "invalid_completion",
        issues: [{ path: "needs", expected: "" }],
    };
    assert(feedback.issues[0]);
    feedback.issues[0].expected = "x".repeat(
        65400 - new TextEncoder().encode(JSON.stringify(feedback)).length,
    );
    expect(new TextEncoder().encode(JSON.stringify(feedback)).length).toBe(
        65400,
    );
    expect(() =>
        definition.renderCompletionToolRefusal(
            "completion_correction_required",
            feedback,
        ),
    ).toThrow("operation_result_capacity");
    expect(
        JSON.parse(
            definition.renderCompletionToolRefusal("stale_instructions"),
        ),
    ).toMatchObject({
        kind: "refused",
        code: "stale_instructions",
        diagnostic: expect.stringContaining("analyst"),
    });
});

test("nonterminal native tool turns avoid terminal invocation lookups", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedInspectedEvidence();
    await installModel(f.t, nativePiFixtureRoute, "saved_material_inspection");
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        corpusRevisionId: f.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "nonterminal-lookup",
        expectedGeneration: 4,
    });
    const context = await f.t.query(internal.execution.context.build, {
        missionId,
        expectedGeneration: 4,
    });
    assert(context.kind === "ready");
    const material = JSON.parse(context.inputJson).domain.availableMaterials[0];
    let turn = 0;
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            ++turn === 1
                ? sseToolCalls("read", [
                      {
                          callId: "read",
                          name: "read_in_context",
                          rawArgs: JSON.stringify({
                              reference:
                                  material.readingReferences[0].reference,
                          }),
                      },
                  ])
                : sseToolCalls("complete", [
                      {
                          callId: "done",
                          name: "submit_completion",
                          rawArgs: JSON.stringify({
                              kind: "complete",
                              captureIds: [material.captureId],
                          }),
                      },
                  ]),
        ),
    );
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    let nonterminalLookups = 0;
    const adoptionInputs: unknown[] = [];
    const { nodeActionGenerationDeadline } = await import(
        "@convex/resourcePolicy"
    );
    await f.t.action((ctx) =>
        runPiMission(
            {
                ...ctx,
                runMutation: async (reference, ...args) => {
                    if (
                        getFunctionName(reference) ===
                        "execution/invocations:finish"
                    )
                        adoptionInputs.push(args[0]);
                    return ctx.runMutation(reference, ...args);
                },
                runQuery: async (reference, ...args) => {
                    if (
                        getFunctionName(reference) ===
                            "execution/piControl:nativeInvocation" &&
                        (await f.t.run((dbCtx) => dbCtx.db.get(missionId)))
                            ?.status !== "completed"
                    )
                        nonterminalLookups++;
                    return ctx.runQuery(reference, ...args);
                },
            },
            { missionId, expectedGeneration: 4 },
            "lookup-worker",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect((await f.t.run((ctx) => ctx.db.get(missionId)))?.status).toBe(
        "completed",
    );
    expect(turn).toBe(2);
    expect(nonterminalLookups).toBe(0);
    expect(adoptionInputs).toHaveLength(2);
    for (const input of adoptionInputs)
        expect(input).not.toHaveProperty("rawOutputJson");
    const invocations = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocations")
            .filter((q) => q.eq(q.field("missionId"), missionId))
            .collect(),
    );
    const terminal = invocations.find(
        (invocation) => invocation.nativeCompletion,
    );
    assert(terminal?.rawOutputJson);
    expect(JSON.parse(terminal.rawOutputJson).backendOutputJson).toContain(
        '"done"',
    );
});

test.each([
    "stale_instructions",
    "after_tools_steering",
    "invalid_arguments",
    "pending_operations",
] as const)("native conversation completion recovers from %s through the real tool loop", async (scenario) => {
    const { seedConversation } = await import(
        "@/__tests__/setup/agent-harness"
    );
    const { nodeActionGenerationDeadline, PI_SLICE_YIELD_SAFETY_MS } =
        await import("@convex/resourcePolicy");
    const { conversationValidationV3Definition } = await import(
        "@convex/domain/conversationValidation"
    );
    vi.useFakeTimers();
    const f = await seedConversation(true);
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "native-validation",
        text: "Validate the active request",
        delivery: "queue",
    });
    const turnId = await f.t.mutation(
        internal.execution.conversations.claimTurn,
        { runId: f.runId },
    );
    assert(turnId);
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        conversationTurnId: turnId,
        definitionId: "conversation_validation_v1",
        scope: { kind: "conversation_validation_v1" },
        requestKey: `native-validation:${scenario}`,
        expectedGeneration: 1,
    });
    await f.t.run((ctx) => ctx.db.patch(missionId, { definitionVersion: 3 }));
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 1,
        simulation: true,
    });
    const replyText =
        scenario === "pending_operations"
            ? "Validated active request. ".repeat(3000).trim()
            : "Validated active request.";
    let turns = 0;
    let waitingId:
        | import("@convex/_generated/dataModel").Id<"agentOperationRequests">
        | undefined;
    const originalSimulation = conversationValidationV3Definition.simulate;
    // This scripted model replaces only generation; domain completion and all effects remain real.
    const observedInputs = new Map<string, number>();
    conversationValidationV3Definition.simulate = (input) => {
        const key = JSON.stringify(input);
        let turn = observedInputs.get(key);
        if (turn === undefined) {
            turn = ++turns;
            observedInputs.set(key, turn);
        }
        if (scenario === "after_tools_steering" && turn === 1)
            return {
                kind: "operations",
                requests: [
                    {
                        callId: "consult-before-steering",
                        name: "consult_run_state",
                        inputJson: "{}",
                    },
                ],
            };
        return {
            kind: "operations",
            requests: [
                {
                    callId: `complete:${turn}`,
                    name: "submit_completion",
                    inputJson: JSON.stringify({
                        kind: "complete",
                        text:
                            scenario === "invalid_arguments" && turn === 1
                                ? {}
                                : replyText,
                    }),
                },
            ],
        };
    };
    let injected = false;
    let localReadSettled = false;
    let stagedSimulation = false;
    let adoptedSimulationByReference = false;
    const run = () =>
        f.t.action((ctx) =>
            runPiMission(
                {
                    ...ctx,
                    runMutation: async (reference, ...args) => {
                        const name = getFunctionName(reference);
                        if (scenario === "after_tools_steering") {
                            if (
                                name ===
                                getFunctionName(
                                    internal.execution.operations.executeLocal,
                                )
                            ) {
                                const outcome = await ctx.runMutation(
                                    reference,
                                    ...args,
                                );
                                expect(outcome).toMatchObject({
                                    kind: "success",
                                });
                                localReadSettled = true;
                                return outcome;
                            }
                            if (
                                !injected &&
                                localReadSettled &&
                                name ===
                                    getFunctionName(
                                        internal.execution.piStore
                                            .inputSnapshot,
                                    )
                            ) {
                                injected = true;
                                await f.client.mutation(
                                    api.execution.conversations.submit,
                                    {
                                        runId: f.runId,
                                        requestKey: "steer-during-after-tools",
                                        text: "Use the updated request",
                                        delivery: "steer",
                                        turnId,
                                    },
                                );
                            }
                        }
                        if (
                            scenario === "pending_operations" &&
                            getFunctionName(reference) ===
                                "execution/invocationLifecycle:retainOutput"
                        ) {
                            const observation = args[0] as FunctionArgs<
                                typeof internal.execution.invocationLifecycle.retainOutput
                            >;
                            if (
                                observation.responseTextId &&
                                observation.observableReplyTextId
                            ) {
                                expect(
                                    observation.responseJson,
                                ).toBeUndefined();
                                expect(
                                    observation.observableReplyJson,
                                ).toBeUndefined();
                                stagedSimulation = true;
                            }
                        }
                        if (
                            getFunctionName(reference) ===
                                "execution/invocations:finish" &&
                            !injected &&
                            (scenario === "pending_operations" ||
                                scenario === "stale_instructions")
                        ) {
                            if (scenario === "pending_operations") {
                                const finish = args[0] as FunctionArgs<
                                    typeof internal.execution.invocations.finish
                                >;
                                expect(finish.response).toBeUndefined();
                                expect(finish.rawOutputJson).toBeUndefined();
                                expect(finish.preparedReply).toBeDefined();
                                adoptedSimulationByReference = true;
                            }
                            injected = true;
                            if (scenario === "stale_instructions")
                                await f.client.mutation(
                                    api.execution.conversations.submit,
                                    {
                                        runId: f.runId,
                                        requestKey: "steer-native-validation",
                                        text: "Use the updated request",
                                        delivery: "steer",
                                        turnId,
                                    },
                                );
                            else {
                                waitingId = await f.t.mutation(
                                    internal.execution.operations.enqueue,
                                    {
                                        missionId,
                                        expectedGeneration: 1,
                                        cause: "deferred-validation",
                                        input: {
                                            kind: "wait_fixture_result",
                                            value: 7,
                                        },
                                    },
                                );
                                expect(
                                    await dispatchFixtureOperation(f.t, {
                                        requestId: waitingId,
                                        expectedGeneration: 1,
                                    }),
                                ).toMatchObject({ kind: "waiting" });
                            }
                        }
                        return ctx.runMutation(reference, ...args);
                    },
                },
                { missionId, expectedGeneration: 1 },
                "validation-worker",
                scenario === "pending_operations"
                    ? Date.now() + PI_SLICE_YIELD_SAFETY_MS
                    : nodeActionGenerationDeadline(Date.now()),
            ),
        );
    try {
        await run();
        if (scenario === "pending_operations") {
            expect(
                (await f.t.run((ctx) => ctx.db.get(missionId)))?.status,
            ).not.toBe("completed");
            const deferredId = waitingId;
            assert(deferredId);
            expect(
                (await f.t.run((ctx) => ctx.db.get(deferredId)))?.status,
            ).toBe("waiting");
            await f.t.mutation(
                internal.domain.conversationValidation.completeDeferred,
                { requestId: deferredId, expectedGeneration: 1 },
            );
            await run();
            expect(turns).toBe(1);
            expect(stagedSimulation).toBe(true);
            expect(adoptedSimulationByReference).toBe(true);
            expect(
                await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
            ).toEqual([]);
            expect(
                (await f.t.run((ctx) => ctx.db.get(deferredId)))?.outcome,
            ).toEqual({ kind: "success", valueJson: '{"value":14}' });
        } else expect(turns).toBe(2);
        const state = await f.t.run(async (ctx) => ({
            mission: await ctx.db.get(missionId),
            events: await ctx.db
                .query("agentExecutionEvents")
                .withIndex("by_mission_and_sequence", (q) =>
                    q.eq("missionId", missionId),
                )
                .collect(),
            commits: await ctx.db.query("piCommits").collect(),
        }));
        expect(state.mission).toMatchObject({
            status: "completed",
            textualOutcome: { kind: "conversation_validation_v1" },
        });
        const history = await f.client.query(
            api.execution.conversations.listMessages,
            {
                runId: f.runId,
                paginationOpts: { numItems: 20, cursor: null },
            },
        );
        expect(
            (await readMessageBodies(f.client, history.page))
                .filter((entry) => entry.role === "assistant")
                .map((entry) => entry.text),
        ).toEqual([replyText]);
        if (scenario === "after_tools_steering") {
            expect(localReadSettled && injected).toBe(true);
            expect(
                (await readMessageBodies(f.client, history.page))
                    .filter((entry) => entry.role === "user")
                    .map((entry) => entry.text),
            ).toContain("Use the updated request");
        } else if (scenario !== "invalid_arguments")
            expect(state.events.some((event) => event.code === scenario)).toBe(
                true,
            );
        else
            expect(
                state.commits.map((commit) => commit.payload).join("\n"),
            ).toContain("invalid_arguments");
    } finally {
        conversationValidationV3Definition.simulate = originalSimulation;
    }
});
