import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { recoverPiInvocationBody } from "@convex/integrations/piInvocation";
import { runPiMission } from "@convex/integrations/piMission";
import { visiblePiProgress } from "@convex/integrations/piModelAdapter";
import {
    nodeActionGenerationDeadline,
    PROVIDER_RECOVERY_COOLDOWN_MS,
} from "@convex/resourcePolicy";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { type FunctionArgs, getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import { originalOperationArguments } from "@/__tests__/setup/agent-harness";
import { claimFixturePiLease } from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import {
    fixture,
    inspectReplies,
    reply,
} from "@/__tests__/setup/pi-native-transport";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

test.each([
    false,
    true,
])("a large incomplete native reply retains its receipt and exact recovery bytes (compaction=%s)", async (compaction) => {
    const text = "Incomplete observed summary. ".repeat(21000);
    const network = vi.fn(async () =>
        reply(text, "length", {
            prompt_tokens: 10,
            completion_tokens: 6144,
            total_tokens: 6154,
            cost: 0.01,
        }),
    );
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    if (compaction) {
        const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
        await seedPiHistory(f.t, f.missionId, 4, 8, 56000);
        await f.t.mutation(internal.execution.missions.resume, {
            missionId: f.missionId,
            expectedGeneration: 4,
            simulation: false,
        });
    }
    let verifiedStagedReceipt = false;
    if (!compaction) {
        await expect(
            f.t.action((ctx) =>
                runPiMission(
                    {
                        ...ctx,
                        runMutation: async (reference, ...args) => {
                            if (
                                getFunctionName(reference) ===
                                "execution/invocationLifecycle:recordModelReply"
                            ) {
                                const settlement = args[0] as FunctionArgs<
                                    typeof internal.execution.invocationLifecycle.recordModelReply
                                >;
                                const raw =
                                    settlement.prepared?.rawOutputTextId;
                                const envelope =
                                    settlement.observableReplyTextId;
                                assert(
                                    raw &&
                                        envelope &&
                                        settlement.attempt.invocationId,
                                );
                                expect(settlement.reply).toBeUndefined();
                                expect(
                                    settlement.observableReplyJson,
                                ).toBeUndefined();
                                const invocationId =
                                    settlement.attempt.invocationId;
                                const original = await f.t.run((db) =>
                                    db.db.get(invocationId),
                                );
                                assert(original?.providerCallId);
                                const providerCallId = original.providerCallId;
                                const wrong = {
                                    ...settlement,
                                    prepared: {
                                        ...settlement.prepared,
                                        rawOutputTextId: envelope,
                                    },
                                };
                                await expect(
                                    ctx.runMutation(
                                        internal.execution.invocationLifecycle
                                            .recordModelReply,
                                        wrong,
                                    ),
                                ).rejects.toThrow("invocation_result_invalid");
                                expect(
                                    await f.t.run((db) =>
                                        db.db.get(providerCallId),
                                    ),
                                ).toMatchObject({ status: "started" });
                                expect(
                                    await f.t.run((db) =>
                                        db.db.get(invocationId),
                                    ),
                                ).not.toHaveProperty("receivedOutputJson");
                                verifiedStagedReceipt = true;
                            }
                            return ctx.runMutation(reference, ...args);
                        },
                    },
                    { missionId: f.missionId, expectedGeneration: 4 },
                    "staged-receipt-test",
                    nodeActionGenerationDeadline(Date.now()),
                ),
            ),
        ).rejects.toMatchObject({ data: { code: "invalid_output" } });
        expect(verifiedStagedReceipt).toBe(true);
    }
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const state = await f.t.run(async (ctx) => ({
        receipts: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db.query("agentInvocations").collect(),
        payloads: await ctx.db.query("agentInvocationPayloads").collect(),
    }));
    expect(network).toHaveBeenCalledOnce();
    expect(state.receipts).toEqual([
        expect.objectContaining({
            status: "failed",
            reportedCost: 0.01,
            dispatchOutcome: "response_received",
        }),
    ]);
    expect(
        state.payloads.some(
            (payload) =>
                payload.part === "reply" && payload.state === "complete",
        ),
    ).toBe(true);
    const invocation = state.invocations.find(
        (item) => item.providerCallId === state.receipts[0]?._id,
    );
    if (!invocation) throw new Error("Expected observed invocation");
    if (compaction) expect(invocation.status).not.toBe("returned");
    const session = await f.t.run((ctx) =>
        ctx.db
            .query("piSessions")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .unique(),
    );
    assert(session);
    const restored = await f.t.action((ctx) =>
        recoverPiInvocationBody(ctx, invocation, "raw", {
            expectedGeneration: 4,
            sessionId: session._id,
        }),
    );
    expect(restored?.includes(text)).toBe(true);
    expect(invocation.rawOutputJson).toBeUndefined();
    await f.t.action(internal.execution.piWorker.run, {
        missionId: f.missionId,
        expectedGeneration: 4,
        token: "expired-wake",
    });
    expect(network).toHaveBeenCalledOnce();
}, 30000);

test("native receipts distinguish requested identity from resolved model, upstream provider and reported cost", async () => {
    let captureId: string;
    const network = vi.fn(async () =>
        reply(
            { kind: "complete", captureIds: [captureId] },
            "stop",
            {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
                cost: 0.1234,
            },
            { model: "resolved/model-revision", provider: "resolved-upstream" },
        ),
    );
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    captureId = f.captureId;
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([
        expect.objectContaining({
            status: "succeeded",
            reportedCost: 0.1234,
            usage: expect.objectContaining({
                model: nativePiFixtureRoute.model,
                resolvedModel: "resolved/model-revision",
                provider: "resolved-upstream",
            }),
        }),
    ]);
    expect(network).toHaveBeenCalledOnce();
}, 30000);

test.each([
    "low",
    "high",
    "max",
    "none",
] as const)("native Pi dispatch preserves the pinned %s effort in its HTTP request", async (reasoningEffort) => {
    let captureId: string;
    let body: Record<string, unknown> | undefined;
    const network = vi.fn<typeof fetch>(async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return reply({ kind: "complete", captureIds: [captureId] });
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture(reasoningEffort);
    captureId = f.captureId;
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(body).toMatchObject({
        reasoning: {
            enabled: reasoningEffort !== "none",
            effort: reasoningEffort,
            exclude: false,
        },
        max_completion_tokens: 8192,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
        reasoningEffort,
    });
    expect(network).toHaveBeenCalledOnce();
}, 30000);

test.each([
    { repeat: false, format: "malformed" },
    { repeat: true, format: "malformed" },
    { repeat: false, format: "wrong_schema" },
    { repeat: true, format: "wrong_schema" },
])("native Pi corrects received completions ($format, repeated=$repeat)", async ({
    repeat,
    format,
}) => {
    const malformed =
        'Preparation is finished.\n```json\n{"kind":"complete","captureIds":[]}\n```';
    const invalid =
        format === "malformed"
            ? malformed
            : JSON.stringify({ kind: "complete", text: "Finished." });
    const code = "invalid_completion";
    let f: Awaited<ReturnType<typeof fixture>>;
    const bodies: { messages: { role: string; content: unknown }[] }[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            bodies.push(JSON.parse(String(init?.body)));
            return reply(
                bodies.length <= (repeat ? 5 : 1)
                    ? invalid
                    : { kind: "complete", captureIds: [f.captureId] },
                "stop",
                {
                    prompt_tokens: 10,
                    completion_tokens: 5,
                    total_tokens: 15,
                    cost: 0.001,
                },
            );
        }),
    );
    f = await fixture();
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const observed = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        calls: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    }));
    expect(observed.mission).toMatchObject({
        status: "completed",
        noProgressTurns: repeat ? 5 : 1,
    });
    expect(observed.calls).toHaveLength(repeat ? 6 : 2);
    expect(observed.calls[0]).toMatchObject({
        status: "succeeded",
        dispatchOutcome: "response_received",
        reportedCost: 0.001,
    });
    expect(
        observed.calls.reduce((sum, call) => sum + (call.reportedCost ?? 0), 0),
    ).toBe(repeat ? 0.006 : 0.002);
    expect(observed.invocations).toHaveLength(repeat ? 6 : 2);
    expect(observed.invocations[0]).toMatchObject({
        correction: { code },
        blockCode: "completion_correction_required",
    });
    const secondMessages = bodies[1]?.messages ?? [];
    const assistantMessages = secondMessages.filter(
        (m) => m.role === "assistant",
    );
    const userMessages = secondMessages.filter((m) => m.role === "user");
    const systemMessages = secondMessages.filter((m) => m.role === "system");
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0]?.content).toBe(invalid);
    for (const assistant of assistantMessages) {
        const serialized = JSON.stringify(assistant.content);
        expect(serialized).not.toContain(
            "The preceding completion was refused",
        );
        expect(serialized).not.toContain(
            "The preceding completion was not adopted",
        );
        expect(serialized).not.toContain(
            "The preceding proposal was not adopted",
        );
        expect(serialized).not.toContain(code);
    }
    expect(JSON.stringify(systemMessages)).toContain(code);
    expect(JSON.stringify(systemMessages)).toContain(f.captureId);
    expect(userMessages.at(-1)?.content).toBe(
        "Application observation (data, not an analyst message): the preceding draft was not delivered to the analyst. Follow lastObservableInvocation.correction in the current required state, then write a complete standalone reply for the analyst without mentioning internal validation or refusal.",
    );
    await expect(
        f.t.query(internal.execution.piControl.publicationState, {
            missionId: f.missionId,
            expectedGeneration: 4,
        }),
    ).resolves.toEqual({
        completed: true,
        staleInstructions: false,
        correctionRequired: false,
    });
    expect(observed.requests).toHaveLength(1);
    expect(observed.requests[0]?.input.kind).toBe("read_in_context");
}, 30000);

test.each([
    false,
    true,
])("native Pi delivers first completion feedback after two non-progress consultations (repeat=%s)", async (repeat) => {
    const malformed =
        'Preparation is finished.\n```json\n{"kind":"complete","captureIds":[]}\n```';
    let f: Awaited<ReturnType<typeof fixture>>;
    const bodies: { messages: { content: unknown }[]; tools: unknown[] }[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            bodies.push(JSON.parse(String(init?.body)));
            const usage = {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
                cost: 0.001,
            };
            if (bodies.length <= 2) {
                const name = "consult_run_state";
                return new Response(
                    `data: ${JSON.stringify({ id: name, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `consult-${bodies.length}`, type: "function", function: { name, arguments: "{}" } }] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: name, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage })}\n\ndata: [DONE]\n\n`,
                    { headers: { "content-type": "text/event-stream" } },
                );
            }
            if (bodies.length === 3) {
                expect(
                    (await f.t.run((ctx) => ctx.db.get(f.missionId)))
                        ?.noProgressTurns,
                ).toBe(2);
            }
            return reply(
                bodies.length <= (repeat ? 5 : 3)
                    ? malformed
                    : { kind: "complete", captureIds: [f.captureId] },
                "stop",
                usage,
            );
        }),
    );
    f = await fixture();
    const before = await f.t.run((ctx) => ctx.db.get(f.missionId));
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        receipts: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    }));
    const rejected = state.invocations.find((i) => i.correction);
    expect(rejected?.blockCode).toBe("completion_correction_required");
    expect(state.mission).toMatchObject({
        status: "completed",
        deadlineAt: before?.deadlineAt,
        generation: before?.generation,
        progressKeys: before?.progressKeys,
        noProgressTurns: repeat ? 5 : 3,
        result: {
            kind: "saved_material_inspection_v1",
            captureIds: [f.captureId],
        },
    });
    expect(state.receipts).toHaveLength(repeat ? 6 : 4);
    expect(state.receipts.at(-1)?.status).toBe("succeeded");
    expect(state.receipts[2]).toMatchObject({
        status: "succeeded",
        dispatchOutcome: "response_received",
        reportedCost: 0.001,
    });
    expect(state.receipts[3]).toMatchObject({
        status: "succeeded",
        reportedCost: 0.001,
    });
    expect(rejected).toMatchObject({
        correction: { code: "invalid_completion" },
    });
    expect(JSON.stringify(bodies[3]?.messages)).toContain(
        "Preparation is finished.",
    );
    expect(JSON.stringify(bodies[3]?.messages)).toContain(
        "Call submit_completion alone",
    );
    expect(JSON.stringify(bodies[3]?.messages)).toContain(f.captureId);
    expect(bodies[3]?.tools).toEqual(bodies[2]?.tools);
}, 30000);

test.each([
    "invalid JSON",
    "rebound call identity",
] as const)("a structured mission does not execute an untrusted call with %s", async (fault) => {
    let captureId: string;
    let original = '{"sourceId":';
    const network = vi.fn(async () => {
        if (network.mock.calls.length > 1)
            return reply({ kind: "complete", captureIds: [captureId] });
        const events = [
            {
                id: "invalid-tool",
                choices: [
                    {
                        index: 0,
                        delta: {
                            role: "assistant",
                            tool_calls: [
                                {
                                    index: 0,
                                    id: "bad-call",
                                    type: "function",
                                    function: {
                                        name: "read_in_context",
                                        arguments: original,
                                    },
                                },
                            ],
                        },
                        finish_reason: null,
                    },
                ],
            },
            ...(fault === "rebound call identity"
                ? [
                      {
                          id: "invalid-tool",
                          choices: [
                              {
                                  index: 0,
                                  delta: {
                                      tool_calls: [
                                          {
                                              index: 0,
                                              id: "rebound-call",
                                              function: { arguments: "" },
                                          },
                                      ],
                                  },
                                  finish_reason: null,
                              },
                          ],
                      },
                  ]
                : []),
            {
                id: "invalid-tool",
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            },
        ];
        return new Response(
            `${events
                .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                .join("")}data: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
        );
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    captureId = f.captureId;
    if (fault === "rebound call identity")
        original = JSON.stringify({
            sourceId: f.args.sourceId,
            passageOrder: 0,
        });
    const existing = new Set(
        (
            await f.t.run((ctx) =>
                ctx.db
                    .query("agentOperationRequests")
                    .withIndex("by_mission", (q) =>
                        q.eq("missionId", f.missionId),
                    )
                    .collect(),
            )
        ).map((r) => r._id),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const result = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
        receipts: await ctx.db.query("providerCalls").collect(),
    }));
    if (fault === "rebound call identity") {
        expect(result.mission).toMatchObject({
            status: "blocked",
            blockCode: "invalid_output",
        });
        expect(result.requests.filter((r) => !existing.has(r._id))).toEqual([]);
        expect(result.receipts).toEqual([
            expect.objectContaining({
                status: "failed",
                errorCode: "invalid_output",
            }),
        ]);
        expect(network).toHaveBeenCalledTimes(1);
    } else {
        expect(result.mission?.status).toBe("completed");
        expect(
            result.requests.filter((r) => r.input.kind === "invalid"),
        ).toEqual([
            expect.objectContaining({
                input: expect.objectContaining({
                    kind: "invalid",
                    inputReference: expect.objectContaining({
                        callId: "bad-call",
                    }),
                }),
                outcome: expect.objectContaining({ kind: "refused" }),
            }),
        ]);
        const refused = result.requests.find(
            (request) => request.input.kind === "invalid",
        );
        assert(refused);
        expect(await originalOperationArguments(f.t, refused)).toBe(original);
        expect(result.receipts).toHaveLength(2);
        expect(network).toHaveBeenCalledTimes(2);
    }
    expect(
        result.requests.some(
            (r) => !existing.has(r._id) && r.input.kind === "read_in_context",
        ),
    ).toBe(false);
}, 30000);

test.each([
    "literal newline",
    "non-JSON whitespace",
])("SDK-repaired %s JSON is refused before effect adoption and corrected through the native loop", async (malformation) => {
    let original = "";
    let current: Awaited<ReturnType<typeof fixture>>;
    const network = vi.fn(
        async (
            _url: RequestInfo | URL,
            _init?: RequestInit,
        ): Promise<Response> =>
            network.mock.calls.length === 1
                ? new Response(
                      [
                          `data: ${JSON.stringify({ id: "repaired-tool", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "NON_OBSERVABLE_REASONING", tool_calls: [{ index: 0, id: "repair-call", type: "function", function: { name: "search_available_material", arguments: original } }] }, finish_reason: null }] })}`,
                          ...[
                              { reasoning: " alias" },
                              { reasoning_text: " text" },
                              {
                                  reasoning_details: [
                                      {
                                          type: "reasoning.text",
                                          text: " details",
                                      },
                                  ],
                              },
                          ].map(
                              (delta) =>
                                  `data: ${JSON.stringify({ id: "repaired-tool", choices: [{ index: 0, delta, finish_reason: null }] })}`,
                          ),
                          `data: ${JSON.stringify({ id: "repaired-tool", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}`,
                          "data: [DONE]",
                          "",
                      ].join("\n\n"),
                      { headers: { "content-type": "text/event-stream" } },
                  )
                : reply({ kind: "complete", captureIds: [current.captureId] }),
    );
    vi.stubGlobal("fetch", network);
    current = await fixture();
    original =
        malformation === "literal newline"
            ? `{ "sourceId": "${current.args.sourceId}", "query": "line\nline" }`
            : `\u00a0${JSON.stringify({ sourceId: current.args.sourceId, query: "line" })}\u00a0`;
    await current.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const observed = await current.t.run(async (ctx) => ({
        calls: await ctx.db.query("providerCalls").collect(),
        replies: (
            await ctx.db.query("agentInvocationPayloads").collect()
        ).filter((p) => p.part === "reply"),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) =>
                q.eq("missionId", current.missionId),
            )
            .collect(),
        mission: await ctx.db.get(current.missionId),
    }));
    expect(observed.calls.map((call) => call.status)).toEqual([
        "succeeded",
        "succeeded",
    ]);
    const payload = observed.replies[0];
    if (payload?.state !== "complete" || payload.json === undefined)
        throw new Error("Expected complete observable reply");
    const content = JSON.parse(payload.json).content;
    expect(content).toEqual([
        expect.objectContaining({
            id: "repair-call",
            rawArguments: original,
            arguments:
                malformation === "literal newline"
                    ? { sourceId: current.args.sourceId, query: "line\nline" }
                    : {},
            argumentsError: expect.any(String),
        }),
    ]);
    const reasoning = await current.t.run(async (ctx) => {
        const text = await ctx.db
            .query("retainedTexts")
            .withIndex("by_key", (q) =>
                q.eq("key", `${payload.invocationId}:reasoning`),
            )
            .unique();
        assert(text);
        return ctx.db
            .query("retainedTextFragments")
            .withIndex("by_text_and_index", (q) => q.eq("textId", text._id))
            .collect();
    });
    expect(reasoning.map((part) => part.content).join("")).toBe(
        "NON_OBSERVABLE_REASONING alias text details",
    );
    const continuation = String(network.mock.calls[1]?.[1]?.body);
    expect(continuation).toContain("repair-call");
    expect(continuation).toContain("reasoning_details");
    expect(JSON.parse(continuation).messages).toContainEqual(
        expect.objectContaining({
            role: "assistant",
            reasoning_details: [
                expect.objectContaining({
                    type: "reasoning.text",
                    text: " details",
                }),
            ],
        }),
    );
    expect(payload.json).not.toContain("NON_OBSERVABLE_REASONING");
    expect(observed.requests.filter((r) => r.input.kind === "invalid")).toEqual(
        [
            expect.objectContaining({
                input: expect.objectContaining({
                    inputReference: expect.objectContaining({
                        callId: "repair-call",
                    }),
                }),
                outcome: expect.objectContaining({ kind: "refused" }),
            }),
        ],
    );
    const refused = observed.requests.find(
        (request) => request.input.kind === "invalid",
    );
    assert(refused);
    expect(await originalOperationArguments(current.t, refused)).toBe(original);
    expect(observed.mission).toMatchObject({
        status: "completed",
    });
    expect(network).toHaveBeenCalledTimes(2);
}, 30000);

test.each([
    0, 70_000,
])("valid interleaved argument fragments retain their exact JSON and complete through the native tool loop (%i leading space bytes)", async (leadingSpaces) => {
    let current: Awaited<ReturnType<typeof fixture>>;
    let originals: string[] = [];
    const chunks = (tool_calls: object[]) => ({
        id: "fragmented-native",
        choices: [{ index: 0, delta: { tool_calls }, finish_reason: null }],
    });
    const network = vi.fn(async (): Promise<Response> => {
        if (network.mock.calls.length > 1)
            return reply({ kind: "complete", captureIds: [current.captureId] });
        const first = originals[0];
        const second = originals[1];
        if (first === undefined || second === undefined)
            throw new Error("Expected original argument text");
        const events = [
            chunks([
                {
                    index: 4,
                    type: "function",
                    function: {
                        name: "search_available_material",
                        arguments: first.slice(0, 10),
                    },
                },
            ]),
            chunks([
                {
                    index: 2,
                    id: "second-call",
                    type: "function",
                    function: {
                        name: "search_available_material",
                        arguments: second.slice(0, 20),
                    },
                },
            ]),
            chunks([
                {
                    index: 4,
                    id: "first-call",
                    function: { arguments: first.slice(10, 25) },
                },
                { index: 2, function: { arguments: second.slice(20) } },
            ]),
            chunks([
                { id: "first-call", function: { arguments: first.slice(25) } },
            ]),
            {
                id: "fragmented-native",
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            },
        ];
        return new Response(
            [
                ...events.map((event) => `data: ${JSON.stringify(event)}`),
                "data: [DONE]",
                "",
            ].join("\n\n"),
            { headers: { "content-type": "text/event-stream" } },
        );
    });
    vi.stubGlobal("fetch", network);
    current = await fixture();
    const reference = documentaryReference({
        issuer: "capture",
        captureId: current.captureId,
    });
    originals = [
        `${" ".repeat(leadingSpaces)}\r\n ${JSON.stringify({ query: "line\nline", reference })} \t`,
        JSON.stringify({ reference, query: "résilience" }),
    ];
    await current.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const observed = await current.t.run(async (ctx) => ({
        calls: await ctx.db.query("providerCalls").collect(),
        replies: (
            await ctx.db.query("agentInvocationPayloads").collect()
        ).filter((p) => p.part === "reply"),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) =>
                q.eq("missionId", current.missionId),
            )
            .collect(),
        mission: await ctx.db.get(current.missionId),
    }));
    const firstReply = observed.replies[0];
    assert(firstReply?.state === "complete");
    const [replyJson] = await inspectReplies(current, [firstReply]);
    assert(replyJson);
    expect(JSON.parse(replyJson).content).toEqual([
        {
            type: "toolCall",
            id: "first-call",
            name: "search_available_material",
            rawArguments: originals[0],
            arguments: { reference, query: "line\nline" },
        },
        {
            type: "toolCall",
            id: "second-call",
            name: "search_available_material",
            rawArguments: originals[1],
            arguments: { reference, query: "résilience" },
        },
    ]);
    expect(observed.calls.map((c) => c.status)).toEqual([
        "succeeded",
        "succeeded",
    ]);
    expect(
        observed.requests.filter(
            (r) => r.input.kind === "search_available_material",
        ),
    ).toEqual([
        expect.objectContaining({
            status: "completed",
            outcome: expect.objectContaining({ kind: "success" }),
        }),
        expect.objectContaining({
            status: "completed",
            outcome: expect.objectContaining({ kind: "success" }),
        }),
    ]);
    expect(observed.mission).toMatchObject({ status: "completed" });
    expect(network).toHaveBeenCalledTimes(2);
}, 30000);

test.each([
    { label: "empty", arguments: "", complete: true },
    { label: "missing", arguments: undefined, complete: false },
])("native arguments must have an observable valid JSON object ($label)", async ({
    arguments: argumentText,
    complete,
}) => {
    const network = vi.fn(
        async () =>
            new Response(
                [
                    `data: ${JSON.stringify({ id: "missing-native", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "missing-call", type: "function", function: { name: "consult_mission_state", arguments: argumentText } }] }, finish_reason: null }] })}`,
                    `data: ${JSON.stringify({ id: "missing-native", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}`,
                    "data: [DONE]",
                    "",
                ].join("\n\n"),
                { headers: { "content-type": "text/event-stream" } },
            ),
    );
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        await ctx.db.patch(f.missionId, {
            modelLimits: { ...mission.modelLimits, work: 5 },
        });
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const observed = await f.t.run(async (ctx) => ({
        calls: await ctx.db.query("providerCalls").collect(),
        replies: (
            await ctx.db.query("agentInvocationPayloads").collect()
        ).filter((p) => p.part === "reply"),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    }));
    if (complete) {
        expect(observed.calls.length).toBeGreaterThan(1);
        expect(
            observed.calls.every((call) => call.status === "succeeded"),
        ).toBe(true);
        expect(
            observed.requests.some(
                (r) =>
                    r.input.kind === "invalid" && r.outcome?.kind === "refused",
            ),
        ).toBe(true);
        expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
            status: "blocked",
            blockCode: "work_budget_exhausted",
        });
    } else {
        expect(observed.calls).toEqual([
            expect.objectContaining({
                status: "failed",
                errorCode: "invalid_output",
                diagnostic: expect.objectContaining({
                    reason: "tool_arguments_invalid",
                }),
            }),
        ]);
        expect(observed.requests).toHaveLength(1);
        expect(network).toHaveBeenCalledOnce();
    }
    const payload = observed.replies[0];
    expect(payload?.state).toBe(complete ? "complete" : "incomplete");
    if (complete && payload?.json !== undefined)
        expect(JSON.parse(payload.json).content[0].rawArguments).toBe("");
    if (!complete) expect(payload?.json).toBeUndefined();
}, 30000);

test.each([
    { label: "short", original: '{"sourceId":' },
    {
        label: "large escaped",
        original: `{"sourceId":${"\\".repeat(150_000)}`,
    },
])("malformed original tool arguments remain inspectable through correction until the work budget is exhausted ($label)", async ({
    original,
}) => {
    const network = vi.fn(
        async () =>
            new Response(
                [
                    `data: ${JSON.stringify({ id: "malformed-tool", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "NON_OBSERVABLE_REASONING", tool_calls: [{ index: 0, id: "malformed-call", type: "function", function: { name: "read_in_context", arguments: original } }] }, finish_reason: null }] })}`,
                    `data: ${JSON.stringify({ id: "malformed-tool", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}`,
                    "data: [DONE]",
                    "",
                ].join("\n\n"),
                { headers: { "content-type": "text/event-stream" } },
            ),
    );
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        await ctx.db.patch(f.missionId, {
            modelLimits: { ...mission.modelLimits, work: 5 },
        });
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const observed = await f.t.run(async (ctx) => ({
        calls: await ctx.db.query("providerCalls").collect(),
        replies: (
            await ctx.db.query("agentInvocationPayloads").collect()
        ).filter((payload) => payload.part === "reply"),
        requests: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_status", (q) =>
                q.eq("missionId", f.missionId),
            )
            .collect(),
        mission: await ctx.db.get(f.missionId),
    }));
    const completeReplies = observed.replies.filter(
        (reply) => reply.state === "complete",
    );
    expect(completeReplies).toHaveLength(observed.calls.length);
    expect(
        observed.replies
            .filter((reply) => reply.state !== "complete")
            .map(({ state, code, json }) => ({ state, code, json })),
    ).toEqual([
        { state: "incomplete", code: "not_dispatched", json: undefined },
    ]);
    const replies = await inspectReplies(f, completeReplies);
    expect(
        replies.map((json) => JSON.parse(json).content[0].rawArguments),
    ).toEqual(Array(completeReplies.length).fill(original));
    expect(replies.join("")).toContain("argumentsError");
    expect(replies.join("")).not.toContain("NON_OBSERVABLE_REASONING");

    expect(observed.calls.length).toBeGreaterThan(1);
    expect(observed.calls.every((call) => call.status === "succeeded")).toBe(
        true,
    );
    expect(
        observed.requests.some(
            (r) => r.input.kind === "invalid" && r.outcome?.kind === "refused",
        ),
    ).toBe(true);
    expect(observed.mission).toMatchObject({
        status: "blocked",
        blockCode: "work_budget_exhausted",
    });
}, 30000);

function providerRefusal(status: number, retryAfterSeconds?: number) {
    return new Response(
        JSON.stringify({ error: { message: "Fixture provider refusal" } }),
        {
            status,
            headers: {
                "content-type": "application/json",
                ...(retryAfterSeconds === undefined
                    ? {}
                    : { "retry-after": String(retryAfterSeconds) }),
            },
        },
    );
}

/** Lets durable sleeps elapse: each step advances the clock by one second. */
/** Runs the fixture mission against a provider that answers the nth dispatch, advancing the clock through recovery waits. */
async function settleAgainst(
    answer: (dispatch: number, captureId: string) => Response,
) {
    const dispatchedAt: number[] = [];
    let captureId = "";
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
            dispatchedAt.push(Date.now());
            return answer(dispatchedAt.length, captureId);
        }),
    );
    const f = await fixture();
    captureId = f.captureId;
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(5_000),
        500,
    );
    return f.t.run(async (ctx) => ({
        captureId: f.captureId,
        dispatchedAt,
        mission: await ctx.db.get(f.missionId),
        calls: (await ctx.db.query("providerCalls").collect()).filter(
            (call) => call.operation === "agent_reasoning",
        ),
    }));
}

test("a confirmed transient model failure is retried once after the recovery cooldown and the mission continues", async () => {
    const observed = await settleAgainst((dispatch, captureId) =>
        dispatch === 1
            ? providerRefusal(429)
            : reply({ kind: "complete", captureIds: [captureId] }),
    );
    expect(observed.mission).toMatchObject({
        status: "completed",
        result: { captureIds: [observed.captureId] },
    });
    expect(
        observed.calls.map(({ status, errorCode, retryable, httpStatus }) => ({
            status,
            errorCode,
            retryable,
            httpStatus,
        })),
    ).toEqual([
        {
            status: "failed",
            errorCode: "transport_unavailable",
            retryable: true,
            httpStatus: 429,
        },
        {
            status: "succeeded",
            errorCode: undefined,
            retryable: undefined,
            httpStatus: 200,
        },
    ]);
    const [first, second] = observed.dispatchedAt;
    assert(first !== undefined && second !== undefined);
    expect(observed.dispatchedAt).toHaveLength(2);
    expect(second - first).toBeGreaterThanOrEqual(
        PROVIDER_RECOVERY_COOLDOWN_MS,
    );
}, 60000);

test("a Retry-After longer than the recovery cooldown delays the single retry", async () => {
    const retryAfterSeconds = PROVIDER_RECOVERY_COOLDOWN_MS / 1_000 + 20;
    const observed = await settleAgainst((dispatch, captureId) =>
        dispatch === 1
            ? providerRefusal(503, retryAfterSeconds)
            : reply({ kind: "complete", captureIds: [captureId] }),
    );
    expect(observed.mission).toMatchObject({ status: "completed" });
    const [first, second] = observed.dispatchedAt;
    assert(first !== undefined && second !== undefined);
    expect(second - first).toBeGreaterThanOrEqual(retryAfterSeconds * 1_000);
}, 60000);

test("a transient failure that recurs on the retry blocks the mission after exactly one retry", async () => {
    const observed = await settleAgainst(() => providerRefusal(429));
    expect(observed.dispatchedAt).toHaveLength(2);
    expect(observed.calls).toHaveLength(2);
    expect(observed.mission).toMatchObject({
        status: "blocked",
        blockCode: "transport_unavailable",
    });
}, 60000);

test("a confirmed non-transient model failure is not retried", async () => {
    const observed = await settleAgainst(() => providerRefusal(401));
    expect(observed.dispatchedAt).toHaveLength(1);
    expect(observed.calls).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: "access_unavailable",
            retryable: false,
            dispatchOutcome: "response_received",
            httpStatus: 401,
        }),
    ]);
    expect(observed.mission).toMatchObject({
        status: "blocked",
        blockCode: "access_unavailable",
    });
}, 60000);

test.each([
    "length",
    "content_filter",
])("native %s termination settles a confirmed invalid-output incident", async (finishReason) => {
    let completion: object = {};
    const network = vi.fn(async () => {
        const delta = {
            role: "assistant",
            content: "Inspection complete.",
            tool_calls: [
                {
                    index: 0,
                    id: "native-complete",
                    type: "function",
                    function: {
                        name: "submit_completion",
                        arguments: JSON.stringify(completion),
                    },
                },
            ],
        };
        return new Response(
            `data: ${JSON.stringify({ id: "fixture-native", choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "fixture-native", choices: [{ index: 0, delta: {}, finish_reason: finishReason }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
        );
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: "invalid_output",
            dispatchOutcome: "response_received",
        }),
    ]);
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "blocked",
    });
    expect(network).toHaveBeenCalledOnce();
}, 30000);

test("native Pi transport journals the complete request and reply and accounts its admitted provider call", async () => {
    let completion: object = {};
    const network = vi.fn(async () => reply(completion));
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const final = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        return {
            mission,
            invocation: mission?.lastInvocationId
                ? await ctx.db.get(mission.lastInvocationId)
                : null,
        };
    });
    expect(final.invocation?.receivedOutputJson).not.toContain("blocked");
    expect(final.mission).toMatchObject({ status: "completed" });
    expect(network).toHaveBeenCalledOnce();
    const observed = await f.t.run(async (ctx) => ({
        calls: await ctx.db.query("providerCalls").collect(),
        payloads: await ctx.db.query("agentInvocationPayloads").collect(),
    }));
    expect(observed.calls).toEqual([
        expect.objectContaining({
            status: "succeeded",
            dispatchOutcome: "response_received",
            operation: "agent_reasoning",
        }),
    ]);
    expect(observed.payloads).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ part: "request", state: "complete" }),
            expect.objectContaining({ part: "reply", state: "complete" }),
        ]),
    );
    expect(JSON.stringify(observed.payloads)).not.toContain("test-only-key");
}, 30000);

test("an interrupted dispatched native request blocks without redispatch on Resume", async () => {
    const network = vi.fn(async () => {
        throw new TypeError("Simulated connection loss");
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const before = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(before.mission).toMatchObject({
        status: "blocked",
        blockCode: "attempt_outcome_unknown",
    });
    expect(before.calls).toEqual([
        expect.objectContaining({ status: "started" }),
    ]);
    await expect(
        f.t.mutation(internal.execution.missions.resume, {
            missionId: f.missionId,
            expectedGeneration: 4,
            simulation: false,
        }),
    ).rejects.toThrow("attempt_outcome_unknown");
    expect(network).toHaveBeenCalledOnce();
}, 30000);

test("disabled paid work prevents native Pi dispatch and preserves an explicit non-dispatch outcome", async () => {
    const network = vi.fn(async () => {
        throw new Error("Unexpected provider dispatch");
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    await f.t.run((ctx) =>
        ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: Date.now(),
        }),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "blocked",
        blockCode: "paid_work_disabled",
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
    expect(network).not.toHaveBeenCalled();
}, 30000);

for (const stop of ["cancel", "revoke"] as const) {
    test(`a native reply arriving after ${stop} retains its receipt without adopting the result`, async () => {
        let entered!: () => void;
        const dispatched = new Promise<void>((resolve) => {
            entered = resolve;
        });
        let release!: () => void;
        const response = new Promise<void>((resolve) => {
            release = resolve;
        });
        // A distinctive JSON spelling lets us wait for this partial in durable storage.
        const jsonPrefix = '{"\\u006bind":';
        let completionTail = "";
        const network = vi.fn(async () => {
            let started = false;
            const encoder = new TextEncoder();
            return new Response(
                new ReadableStream<Uint8Array>({
                    async pull(controller) {
                        if (!started) {
                            started = true;
                            const frame = {
                                id: "fixture-native",
                                choices: [
                                    {
                                        index: 0,
                                        delta: {
                                            reasoning_content:
                                                "Before cancellation",
                                        },
                                        finish_reason: null,
                                    },
                                ],
                            };
                            controller.enqueue(
                                encoder.encode(
                                    `data: ${JSON.stringify(frame)}\n\n`,
                                ),
                            );
                            controller.enqueue(
                                encoder.encode(
                                    `data: ${JSON.stringify({ ...frame, choices: [{ index: 0, delta: { content: jsonPrefix }, finish_reason: null }] })}\n\n`,
                                ),
                            );
                            return;
                        }
                        entered();
                        await response;
                        controller.enqueue(
                            new Uint8Array(
                                await reply(completionTail).arrayBuffer(),
                            ),
                        );
                        controller.close();
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            );
        });
        vi.stubGlobal("fetch", network);
        const f = await fixture();
        completionTail = `"complete","captureIds":${JSON.stringify([f.captureId])}}`;
        const running = f.t.finishAllScheduledFunctions(
            () => vi.advanceTimersByTime(10),
            500,
        );
        try {
            await dispatched;
            await vi.waitFor(async () => {
                await f.t.action(async () => {
                    await vi.advanceTimersByTimeAsync(150);
                });
                const partials = await f.t.run((ctx) =>
                    ctx.db.query("piCommits").collect(),
                );
                expect(
                    partials.some((commit) =>
                        commit.payload?.includes("u006bind"),
                    ),
                ).toBe(true);
            });
            const commits = await f.t.run((ctx) =>
                ctx.db.query("piCommits").collect(),
            );
            expect(
                commits.some((commit) =>
                    commit.payload?.includes("Before cancellation"),
                ),
            ).toBe(false);
            if (stop === "cancel") {
                const { api } = await import("@convex/_generated/api");
                await f.t
                    .withIdentity({ subject: f.userId })
                    .mutation(api.workflowControls.cancel, {
                        runId: f.args.runId,
                    });
            } else
                await f.t.run((ctx) =>
                    ctx.db.patch(f.visitorId, { status: "revoked" }),
                );
        } finally {
            release();
            await running;
        }
        const observed = await f.t.run(async (ctx) => ({
            mission: await ctx.db.get(f.missionId),
            invocations: await ctx.db.query("agentInvocations").collect(),
            calls: await ctx.db.query("providerCalls").collect(),
        }));
        expect(observed.mission).not.toHaveProperty("result");
        expect(observed.calls).toEqual([
            expect.objectContaining({
                status: "succeeded",
                dispatchOutcome: "response_received",
            }),
        ]);
        expect(observed.invocations).toEqual([
            expect.objectContaining({
                receivedWhileAuthorized: false,
                reasoningTextId: expect.any(String),
            }),
        ]);
        expect(network).toHaveBeenCalledOnce();
    }, 30000);
}

const nodeGenerationWindowMs = nodeActionGenerationDeadline(0);
test.each([
    75_000,
    nodeGenerationWindowMs + 1,
])("responsive native generation after %s ms respects mission authority and the Node host boundary", async (elapsedMs) => {
    let entered!: () => void;
    let release!: () => void;
    const dispatched = new Promise<void>((resolve) => {
        entered = resolve;
    });
    const response = new Promise<void>((resolve) => {
        release = resolve;
    });
    let signal: AbortSignal | null | undefined;
    let completion: object = {};
    const network = vi.fn(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
            signal = init?.signal;
            entered();
            const aborted = new Promise<never>((_resolve, reject) => {
                signal?.addEventListener(
                    "abort",
                    () => reject(signal?.reason),
                    { once: true },
                );
            });
            await Promise.race([response, aborted]);
            return reply(completion);
        },
    );
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    const timers: ReturnType<typeof setTimeout>[] = [];
    const clock = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        timers.push(
            setTimeout(
                () =>
                    controller.abort(
                        new DOMException("Authority expired", "TimeoutError"),
                    ),
                ms,
            ),
        );
        return controller.signal;
    });
    const running = f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    try {
        await dispatched;
        // Virtual timer callbacks need the Convex action context used by the storage heartbeat.
        await f.t.action(async () => {
            await vi.advanceTimersByTimeAsync(elapsedMs);
        });
        expect(signal?.aborted, String(signal?.reason)).toBe(
            elapsedMs > nodeGenerationWindowMs,
        );
        const call = await f.t.run((ctx) =>
            ctx.db.query("providerCalls").first(),
        );
        const mission = await f.t.run((ctx) => ctx.db.get(f.missionId));
        if (!call || !mission)
            throw new Error("Missing admitted native attempt");
        expect(call.leaseExpiresAt).toBe(mission.deadlineAt + 10000);
        const active = await f.t.run((ctx) =>
            ctx.db
                .query("piSessions")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .unique(),
        );
        if (!active) throw new Error("Missing active writer");
        const duplicate = f.t.mutation(internal.providerCalls.recordAttempt, {
            piLease: {
                sessionId: active._id,
                writer: active.writer,
                epoch: active.epoch,
            },
            missionId: call.missionId,
            invocationId: call.invocationId,
            inputHash: call.inputHash,
            runId: call.runId,
            corpusRevisionId: call.corpusRevisionId,
            executionGeneration: call.executionGeneration,
            workflowVersion: call.workflowVersion,
            stepKey: call.stepKey,
            service: "model",
            operation: call.operation,
            operationKey: call.operationKey,
            attempt: call.attempt,
            status: "started",
        });
        if (elapsedMs > nodeGenerationWindowMs)
            await expect(duplicate).rejects.toThrow("execution_interrupted");
        else
            expect(await duplicate).toMatchObject({
                providerCallId: call._id,
                shouldExecute: false,
                status: "started",
            });
    } finally {
        release();
        try {
            await running;
        } finally {
            clock.mockRestore();
            for (const timer of timers) clearTimeout(timer);
        }
    }
    const result = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        calls: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db.query("agentInvocations").collect(),
    }));
    if (elapsedMs > nodeGenerationWindowMs) {
        expect(result.mission).toMatchObject({
            status: "blocked",
            blockCode: "execution_interrupted",
        });
        expect(
            await f.t.run((ctx) =>
                ctx.db.query("agentExecutionEvents").collect(),
            ),
        ).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    missionId: f.missionId,
                    kind: "mission_blocked",
                    code: "node_action_deadline",
                }),
            ]),
        );
        expect(result.calls).toHaveLength(1);
        expect(result.calls[0]?.status).not.toBe("succeeded");
        expect(result.calls[0]?.reportedCost).toBeUndefined();
        expect(result.mission).not.toHaveProperty("result");
        await f.t.action(internal.execution.piWorker.run, {
            missionId: f.missionId,
            expectedGeneration: 4,
            token: "expired-wake",
        });
    } else {
        expect(result.mission).toMatchObject({ status: "completed" });
        expect(result.calls).toEqual([
            expect.objectContaining({
                status: "succeeded",
                dispatchOutcome: "response_received",
            }),
        ]);
    }
    expect(result.invocations).toHaveLength(1);
    expect(network).toHaveBeenCalledOnce();
});

test("the native HTTP request observes the shared mission-deadline abort signal", async () => {
    let entered!: () => void;
    const dispatched = new Promise<void>((resolve) => {
        entered = resolve;
    });
    let release!: () => void;
    const response = new Promise<void>((resolve) => {
        release = resolve;
    });
    let signal: AbortSignal | null | undefined;
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const clock = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) =>
            ms < 60_000 ? deadline.signal : timeout(ms),
        );
    let completion: object = {};
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            signal = init?.signal;
            entered();
            await response;
            return reply(completion);
        }),
    );
    const f = await fixture();
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { deadlineAt: Date.now() + 30_000 }),
    );
    completion = { kind: "complete", captureIds: [f.captureId] };
    const running = f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    try {
        await dispatched;
        deadline.abort();
        expect(signal?.aborted).toBe(true);
    } finally {
        release();
        await running;
        clock.mockRestore();
    }
}, 30000);

test("a stale Pi writer cannot reserve provider spend and a late generation receipt can still be retained", async () => {
    const { t, missionId, sourceId } = await fixture();
    const expectedGeneration = 4;
    const scope = { missionId, expectedGeneration };
    const piLease = await claimFixturePiLease(t, missionId, expectedGeneration);
    const begun = await t.mutation(internal.execution.invocations.begin, {
        ...scope,
        piLease,
        taskKey: "provider-fence",
        purpose: "compaction",
        provenance: "live",
        returnInputReference: true,
    });
    assert(begun.kind === "ready_reference");
    await t.mutation(internal.execution.invocations.retainRequest, {
        invocationId: begun.invocationId,
        expectedGeneration,
        piLease,
        requestJson: '{"messages":[]}',
    });
    const invocation = await t.run((ctx) => ctx.db.get(begun.invocationId));
    assert(invocation);
    const attempt = {
        missionId,
        invocationId: begun.invocationId,
        runId: invocation.runId,
        corpusRevisionId: invocation.corpusRevisionId,
        executionGeneration: expectedGeneration,
        workflowVersion: invocation.definitionVersion,
        stepKey: "agent_compaction",
        service: "model" as const,
        operation: "agent_compaction",
        operationKey: `mission:${missionId}:invocation:${begun.invocationId}:attempt:1`,
        attempt: 1,
        inputHash: begun.inputHash,
        status: "started" as const,
    };
    await t.run((ctx) =>
        ctx.db.patch(piLease.sessionId, { leaseUntil: Date.now() }),
    );
    const expectNoReservation = async () => {
        for (const receipt of [
            internal.execution.providerCallReceipts.recordMissionModelAttempt,
            internal.providerCalls.recordAttempt,
        ]) {
            await expect(
                t.mutation(receipt, { ...attempt, piLease }),
            ).rejects.toThrow("pi_writer_fenced");
        }
        expect(
            await t.run((ctx) => ctx.db.query("providerCalls").first()),
        ).toBeNull();
    };
    await expectNoReservation();
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...attempt,
            sourceId,
            piLease,
        }),
    ).rejects.toThrow("qualification_attempt_invalid");
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").first()),
    ).toBeNull();

    const { sessionId, writer, epoch } = await t.mutation(
        internal.execution.piStore.claim,
        {
            ...scope,
            writer: piLease.writer,
        },
    );
    expect(epoch).toBe(piLease.epoch + 1);
    await expectNoReservation();

    const granted = await t.mutation(
        internal.execution.providerCallReceipts.recordMissionModelAttempt,
        {
            ...attempt,
            piLease: { sessionId, writer, epoch },
        },
    );
    expect(granted.shouldExecute).toBe(true);
    await t.run((ctx) => ctx.db.patch(sessionId, { leaseUntil: Date.now() }));
    await t.mutation(internal.providerCalls.observeGeneration, {
        invocationId: begun.invocationId,
        generationId: "generation-receipt",
    });
    await t.mutation(internal.providerCalls.requestBilling, {
        invocationId: begun.invocationId,
    });
    expect(
        await t.run((ctx) => ctx.db.get(granted.providerCallId)),
    ).toMatchObject({
        invocationId: begun.invocationId,
        providerObservation: { generationId: "generation-receipt" },
        billing: { state: "pending" },
    });
});

test("native receipts retain total input, cached input and reasoning usage", async () => {
    let completion: object = {};
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            reply(completion, "stop", {
                prompt_tokens: 100,
                prompt_tokens_details: { cached_tokens: 80 },
                completion_tokens: 5,
                completion_tokens_details: { reasoning_tokens: 3 },
                total_tokens: 105,
            }),
        ),
    );
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([
        expect.objectContaining({
            status: "succeeded",
            usage: expect.objectContaining({
                inputTokens: 100,
                cachedInputTokens: 80,
                outputTokens: 5,
                reasoningTokens: 3,
            }),
        }),
    ]);
}, 30000);

test("a fresh native turn preserves the real stop over a historical time-limit explanation", async () => {
    const { seedResearchStateScenario } = await import(
        "@/__tests__/setup/research-state"
    );
    const { readResearchState } = await import("@convex/domain/researchState");
    vi.stubEnv("OPENROUTER_API_KEY", "offline-research-state-fixture");
    const requests: Array<{
        messages: Array<{ role: string; content: unknown }>;
    }> = [];
    const network = vi.fn<typeof fetch>(async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        if (requests.length === 1)
            return new Response(
                `data: ${JSON.stringify({ id: "research-consultation", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "consult-current-state", type: "function", function: { name: "consult_run_state", arguments: "{}" } }] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
                { headers: { "content-type": "text/event-stream" } },
            );
        if (requests.length > 2)
            throw new Error("Unexpected additional provider request");
        return reply(
            "Sources preparation ended with partial material. The Source researcher's model response could not be used. Four retained documents are distinct from five consultable captures. The economic investigation remains unfinished.",
        );
    });
    vi.stubGlobal("fetch", network);
    const f = await seedResearchStateScenario(
        {
            outcome: "partial",
            blockCode: "invalid_output",
            historicalTimeLimitNote: true,
            retainedDocumentCount: 4,
            capturedDocumentCount: 5,
        },
        { route: nativePiFixtureRoute },
    );
    const before = await f.t.run(async (ctx) => ({
        run: await ctx.db.get(f.runId),
        preparation: await ctx.db.get(f.preparationId),
        observation: await ctx.db.get(f.observationId),
        sourceMission: await ctx.db.get(f.missionId),
    }));
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(requests).toHaveLength(2);
    const system = requests[0]?.messages.find(
        (message) => message.role === "system",
    )?.content;
    expect(typeof system).toBe("string");
    const text = String(system);
    const state = JSON.parse(
        text.slice(
            text.indexOf("Required current mission state:\n") +
                "Required current mission state:\n".length,
            text.indexOf("\n\n<instructions>"),
        ),
    );
    expect(state.domain.research).toMatchObject({
        status: "idle",
        sources: {
            outcome: "partial",
            executionStop: {
                blockCode: "invalid_output",
                missionId: f.missionId,
            },
            retainedDocuments: f.sourceIds.slice(0, 4).map((sourceId, i) => ({
                sourceId,
                title:
                    i === 0
                        ? "Workflow products"
                        : `Retained workflow document ${i + 1}`,
            })),
        },
        actions: {
            resume: { applicable: false },
            usePrepared: { applicable: false },
        },
    });
    expect(state.domain.availableMaterials).toHaveLength(5);
    const after = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        if (!run) throw new Error("Missing run");
        return {
            run,
            preparation: await ctx.db.get(f.preparationId),
            observation: await ctx.db.get(f.observationId),
            sourceMission: await ctx.db.get(f.missionId),
            research: await readResearchState(ctx, run),
            operations: await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission", (q) =>
                    q.eq("missionId", f.workbenchMissionId),
                )
                .collect(),
            calls: await ctx.db.query("providerCalls").collect(),
            messages: await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect(),
        };
    });
    const consultation = after.operations.find(
        (request) => request.input.kind === "consult_run_state",
    );
    expect(consultation).toMatchObject({
        operationVersion: 3,
        status: "completed",
        outcome: { kind: "success" },
    });
    if (consultation?.outcome?.kind !== "success")
        throw new Error("Missing retained consultation");
    expect(JSON.parse(consultation.outcome.valueJson).research).toEqual(
        after.research,
    );
    const { sourcePreparationBudget: beforeBudget, ...beforeAuthority } =
        before.run ?? {};
    const { sourcePreparationBudget: afterBudget, ...afterAuthority } =
        after.run;
    expect(afterAuthority).toEqual(beforeAuthority);
    expect(afterBudget).toEqual({
        ...beforeBudget,
        dispatches: (beforeBudget?.dispatches ?? 0) + 2,
        work: (beforeBudget?.work ?? 0) + 2,
    });
    expect(after.preparation).toEqual(before.preparation);
    expect(after.observation).toEqual(before.observation);
    expect(after.sourceMission).toEqual(before.sourceMission);
    expect(after.calls).toHaveLength(2);
    expect(after.calls.every((call) => call.status === "succeeded")).toBe(true);
    expect(
        after.messages.filter((message) => message.role === "assistant"),
    ).toHaveLength(1);
});

test("Pi durable progress strips thinking from every partial and remaps subsequent visible block indices", () => {
    const partial = fauxAssistantMessage("Visible");
    partial.content.unshift({ type: "thinking", thinking: "Private" });
    expect(
        visiblePiProgress({
            type: "thinking_delta",
            contentIndex: 0,
            delta: "Private",
            partial,
        }),
    ).toBeUndefined();
    const event = visiblePiProgress({
        type: "text_delta",
        contentIndex: 1,
        delta: "Visible",
        partial,
    });
    expect(event).toMatchObject({
        type: "text_delta",
        contentIndex: 0,
        delta: "Visible",
        partial: { content: [{ type: "text", text: "Visible" }] },
    });
    expect(
        JSON.stringify(visiblePiProgress({ type: "start", partial })),
    ).not.toContain("Private");
});

test.each([
    "stop",
    "length",
])("a failed reasoning write preserves the native %s receipt", async (finish) => {
    const f = await fixture();
    vi.stubGlobal("fetch", async () => {
        const frame = {
            id: "fixture-native",
            choices: [
                {
                    index: 0,
                    delta: { reasoning_content: "partial reasoning" },
                    finish_reason: null,
                },
            ],
        };
        const completion = { kind: "complete", captureIds: [f.captureId] };
        const completionFrame = {
            id: "fixture-native",
            choices: [
                {
                    index: 0,
                    delta: {
                        role: "assistant",
                        content: "Inspection complete.",
                        tool_calls: [
                            {
                                index: 0,
                                id: "native-complete",
                                type: "function",
                                function: {
                                    name: "submit_completion",
                                    arguments: JSON.stringify(completion),
                                },
                            },
                        ],
                    },
                    finish_reason: null,
                },
            ],
        };
        const terminalFrame = {
            id: "fixture-native",
            choices: [{ index: 0, delta: {}, finish_reason: finish }],
            usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
            },
        };
        return new Response(
            `${[frame, completionFrame, terminalFrame]
                .map((event) => `data: ${JSON.stringify(event)}`)
                .join("\n\n")}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
        );
    });
    let attempted = false;
    const run = f.t.action((ctx) =>
        runPiMission(
            {
                ...ctx,
                async runMutation(ref, ...args) {
                    if (
                        getFunctionName(ref) ===
                            "execution/invocationLifecycle:stageObservedReply" &&
                        (
                            args[0] as FunctionArgs<
                                typeof internal.execution.invocationLifecycle.stageObservedReply
                            >
                        ).part === "reasoning"
                    ) {
                        attempted = true;
                        throw new Error("Journal unavailable");
                    }
                    return ctx.runMutation(ref, ...args);
                },
            },
            { missionId: f.missionId, expectedGeneration: 4 },
            "journal-failure",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    if (finish === "length")
        await expect(run).rejects.toMatchObject({
            data: { code: "invalid_output" },
        });
    else await run;
    expect(attempted).toBe(true);
    const call = await f.t.run((ctx) => ctx.db.query("providerCalls").unique());
    expect(call).toMatchObject(
        finish === "stop"
            ? { status: "succeeded" }
            : {
                  status: "failed",
                  errorCode: "invalid_output",
                  retryable: true,
              },
    );
});

test.each([
    "stale_instructions",
    "mission_context_changed",
] as const)("native Pi preserves assistant role purity on %s without injecting refusal prose into assistant messages", async (refusal) => {
    const { seedPausedWorkbench, startWorkbenchTurn } = await import(
        "@/__tests__/setup/workbench"
    );
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const bodies: { messages: { role: string; content: unknown }[] }[] = [];
    const firstDraft = "Initial analyst draft before state change.";
    const finalDraft = "Final analyst reply after refreshing state.";
    const f = await seedPausedWorkbench();
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: `role-purity-${refusal}`,
        text: "Summarize the current research program.",
        delivery: "queue",
    });
    const active = await startWorkbenchTurn(f, false);
    let injected = false;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            bodies.push(JSON.parse(String(init?.body)));
            if (bodies.length === 1) {
                if (refusal === "stale_instructions") {
                    injected = true;
                    await f.client.mutation(
                        api.execution.conversations.submit,
                        {
                            runId: f.runId,
                            requestKey: "steer-during-text-completion",
                            text: "Keep the summary to one sentence.",
                            delivery: "steer",
                            turnId: active.turnId,
                        },
                    );
                }
                return reply(firstDraft, "stop", {
                    prompt_tokens: 10,
                    completion_tokens: 5,
                    total_tokens: 15,
                    cost: 0.001,
                });
            }
            return reply(finalDraft, "stop", {
                prompt_tokens: 12,
                completion_tokens: 6,
                total_tokens: 18,
                cost: 0.001,
            });
        }),
    );
    if (refusal === "mission_context_changed") {
        await f.t.action((ctx) =>
            runPiMission(
                {
                    ...ctx,
                    runMutation: async (reference, ...args) => {
                        if (
                            !injected &&
                            getFunctionName(reference) ===
                                "execution/invocations:finish"
                        ) {
                            injected = true;
                            await f.t.run(async (db) => {
                                const run = await db.db.get(f.runId);
                                assert(run);
                                await db.db.patch(f.runId, {
                                    coveragePreset: "first_party_depth",
                                });
                            });
                        }
                        return ctx.runMutation(reference, ...args);
                    },
                },
                { missionId: active.missionId, expectedGeneration: 1 },
                "mission-context-changed-role-purity",
                nodeActionGenerationDeadline(Date.now()),
            ),
        );
    } else {
        await f.t.finishAllScheduledFunctions(
            () => vi.advanceTimersByTime(10),
            500,
        );
    }
    const invocations = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", active.missionId))
            .collect(),
    );
    expect(invocations[0]?.blockCode).toBe(refusal);
    expect(bodies.length).toBeGreaterThanOrEqual(2);
    const secondMessages = bodies[1]?.messages ?? [];
    const assistantMessages = secondMessages.filter(
        (m) => m.role === "assistant",
    );
    const userMessages = secondMessages.filter((m) => m.role === "user");
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0]?.content).toBe(firstDraft);
    for (const assistant of assistantMessages) {
        const serialized = JSON.stringify(assistant.content);
        expect(serialized).not.toContain(
            "The preceding completion was refused",
        );
        expect(serialized).not.toContain(
            "The preceding completion was not adopted",
        );
        expect(serialized).not.toContain(
            "The preceding proposal was not adopted",
        );
    }
    expect(userMessages.at(-1)?.content).toBe(
        refusal === "stale_instructions"
            ? "Keep the summary to one sentence."
            : "Application observation (data, not an analyst message): required mission context changed. Continue with the current required state and active instructions before completing.",
    );
    const mission = await f.t.run((ctx) => ctx.db.get(active.missionId));
    expect(mission?.status).toBe("completed");
}, 30000);

test("publicationState reports durable correctionRequired across a slice boundary after a refused completion", async () => {
    const invalid = JSON.stringify({ kind: "complete", text: "Wrong shape." });
    let f: Awaited<ReturnType<typeof fixture>>;
    const bodies: { messages: { role: string; content: unknown }[] }[] = [];
    let observedMidRefusal:
        | {
              completed: boolean;
              staleInstructions: boolean;
              correctionRequired: boolean;
          }
        | undefined;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            bodies.push(JSON.parse(String(init?.body)));
            return reply(
                bodies.length === 1
                    ? invalid
                    : { kind: "complete", captureIds: [f.captureId] },
                "stop",
                {
                    prompt_tokens: 10,
                    completion_tokens: 5,
                    total_tokens: 15,
                    cost: 0.001,
                },
            );
        }),
    );
    f = await fixture();
    await f.t.action((ctx) =>
        runPiMission(
            {
                ...ctx,
                runQuery: async (reference, ...args) => {
                    const result = await ctx.runQuery(reference, ...args);
                    if (
                        !observedMidRefusal &&
                        getFunctionName(reference) ===
                            "execution/piControl:publicationState"
                    ) {
                        observedMidRefusal = result as {
                            completed: boolean;
                            staleInstructions: boolean;
                            correctionRequired: boolean;
                        };
                    }
                    return result;
                },
            },
            { missionId: f.missionId, expectedGeneration: 4 },
            "durable-correction-required-check",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(observedMidRefusal).toEqual({
        completed: false,
        staleInstructions: false,
        correctionRequired: true,
    });
    expect(bodies).toHaveLength(2);
    const mission = await f.t.run((ctx) => ctx.db.get(f.missionId));
    expect(mission?.status).toBe("completed");
}, 30000);
