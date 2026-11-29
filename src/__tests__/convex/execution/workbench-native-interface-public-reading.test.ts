import { api, internal } from "@convex/_generated/api";
import { assert, expect, test, vi } from "vitest";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import {
    nativePiFixtureRoute,
    nativeTextReply as reply,
    nativeToolReply as toolReply,
} from "@/__tests__/setup/pi-native";
import { seedWorkbench } from "@/__tests__/setup/workbench";
import { registerNativeInterfaceCleanup } from "@/__tests__/setup/workbench-native-interface";

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    return { ...actual, default: { ...actual, lookup }, lookup };
});

registerNativeInterfaceCleanup();

test("Workbench reads public context before Start and pins a dated passage to the saved scope", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubEnv("EXA_API_KEY", "local-fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 1, readings: 1 }),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        "Will it survive after the recent crisis?",
        undefined,
        4,
    );
    const url = "https://93.184.216.34/report";
    const excerpt = "Supply restrictions took effect in April 2025.";
    const publishedDate = "2025-04-16T00:00:00Z";
    const dispatches: string[] = [];
    let modelCalls = 0;
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input, init) => {
            const endpoint = String(input);
            if (endpoint === "https://api.exa.ai/search") {
                dispatches.push(endpoint);
                return Response.json({
                    results: [
                        {
                            id: "read",
                            url,
                            title: "Dated report",
                            publishedDate,
                        },
                        {
                            id: "unread",
                            url: "https://93.184.216.34/unread",
                            title: "Unread lead",
                            publishedDate,
                        },
                        {
                            id: "private",
                            url: "https://127.0.0.1/private",
                            title: "Private lead",
                            publishedDate,
                        },
                    ],
                    costDollars: { total: 0.01 },
                });
            }
            if (endpoint === "https://api.exa.ai/contents") {
                expect(JSON.stringify(init?.body)).not.toContain("127.0.0.1");
                dispatches.push(endpoint);
                return Response.json({
                    results: [{ id: "read", url, text: excerpt }],
                    costDollars: { total: 0.01 },
                });
            }
            if (modelCalls++ === 0)
                return toolReply("verify_public_context", {
                    query: "recent supply restriction event",
                });
            if (modelCalls === 2) {
                const observations = await t.run((ctx) =>
                    ctx.db.query("agentOperationRequests").collect(),
                );
                const observed = observations.find(
                    (item) => item.input.kind === "verify_public_context",
                );
                assert(
                    observed?.outcome?.kind === "success",
                    JSON.stringify(observed),
                );
                expect(
                    await dispatchFixtureOperation(t, {
                        requestId: observed._id,
                        expectedGeneration: 1,
                    }),
                ).toEqual(observed.outcome);
                expect(JSON.parse(observed.outcome.valueJson)).toMatchObject({
                    status: "observed",
                    references: [
                        {
                            url,
                            excerpt,
                            publisher: "93.184.216.34",
                            dates: {
                                publication: {
                                    status: "known",
                                    evidence: [
                                        {
                                            value: "2025-04-16",
                                            precision: "day",
                                        },
                                    ],
                                },
                            },
                            publishedAt: Date.parse(publishedDate),
                        },
                    ],
                });
                return toolReply("adjust_framing", {
                    content: {
                        scope: "April 2025 supply restrictions",
                        questions: [
                            {
                                id: "supply",
                                text: "What constrained supply?",
                                shortLabel: "Supply",
                                rationale: "Identify exposed dependencies.",
                            },
                        ],
                    },
                    eventBasis: {
                        kind: "public",
                        label: "April 2025 supply restrictions",
                        lookupRequestId: observed._id,
                        referenceIndexes: [0],
                    },
                });
            }
            return reply(
                "The proposed program examines supply constraints after the April restrictions.",
            );
        }),
    );
    const active = await t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(dispatches).toEqual([
        "https://api.exa.ai/search",
        "https://api.exa.ai/contents",
    ]);
    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run?.researchStartedAt).toBeUndefined();
    expect(run?.sourcePreparationId).toBeUndefined();
    const saved = await client.query(api.framing.get, { runId });
    assert(saved?.eventBasis?.kind === "public");
    await client.mutation(api.framing.save, {
        runId,
        expectedRevision: saved.revision,
        requestKey: "question-refinement",
        content: {
            ...saved.content,
            questions: saved.content.questions.map((question) => ({
                ...question,
                text: "Which dependencies constrained supply?",
            })),
        },
    });
    expect(
        (await client.query(api.framing.get, { runId }))?.eventBasis,
    ).toEqual(saved.eventBasis);
    const receipts = await t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .collect(),
    );
    expect(
        receipts.filter(({ operation }) =>
            operation.startsWith("framing_context_"),
        ),
    ).toEqual([
        expect.objectContaining({
            operation: "framing_context_search",
            status: "succeeded",
        }),
        expect.objectContaining({
            operation: "framing_context_read",
            status: "succeeded",
        }),
    ]);
}, 30000);

test.each([
    "search",
    "contents",
] as const)("an edit during framing %s fences stale adoption and retains known work", async (editedDuring) => {
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubEnv("EXA_API_KEY", "local-fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 1, readings: 1 }),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        undefined,
        undefined,
        4,
    );
    const analystScope = { scope: "Analyst-selected workflow", questions: [] };
    let modelCalls = 0;
    const providerEndpoints: string[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input) => {
            const url = String(input);
            if (url.startsWith("https://api.exa.ai/")) {
                providerEndpoints.push(url);
                if (url.endsWith(editedDuring)) {
                    const before = await client.query(api.framing.get, {
                        runId,
                    });
                    assert(before);
                    await client.mutation(api.framing.save, {
                        runId,
                        expectedRevision: before.revision,
                        requestKey: "edit-during-lookup",
                        content: analystScope,
                    });
                }
                if (url.endsWith("/contents"))
                    return Response.json({
                        results: [
                            {
                                id: "lead",
                                url: "https://93.184.216.34/report",
                                text: "The exact observed passage.",
                            },
                        ],
                        costDollars: { total: 0.01 },
                    });
                return Response.json({
                    results: [
                        {
                            id: "lead",
                            url: "https://93.184.216.34/report",
                            title: "Dated report",
                            publishedDate: "2025-04-16",
                        },
                    ],
                    costDollars: { total: 0.01 },
                });
            }
            if (modelCalls++ === 0)
                return toolReply("verify_public_context", {
                    query: "recent supply restrictions",
                });
            return reply("The analyst-selected workflow is in the program.");
        }),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(providerEndpoints).toEqual([
        "https://api.exa.ai/search",
        ...(editedDuring === "contents" ? ["https://api.exa.ai/contents"] : []),
    ]);
    expect((await client.query(api.framing.get, { runId }))?.content).toEqual(
        analystScope,
    );
    const [operations, receipts] = await t.run((ctx) =>
        Promise.all([
            ctx.db.query("agentOperationRequests").collect(),
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", runId))
                .collect(),
        ]),
    );
    const lookup = operations.find(
        ({ input }) => input.kind === "verify_public_context",
    );
    if (editedDuring === "contents") {
        assert(lookup?.outcome?.kind === "success");
        expect(JSON.parse(lookup.outcome.valueJson)).toMatchObject({
            references: [{ excerpt: "The exact observed passage." }],
        });
        expect(lookup.adoptionRefusalCode).toBe("stale_instructions");
    } else {
        expect(lookup).toMatchObject({
            outcome: { kind: "unavailable", code: "stale_instructions" },
        });
    }
    expect(
        receipts.find(
            ({ operation }) => operation === "framing_context_search",
        ),
    ).toMatchObject({
        status: "succeeded",
        dispatchOutcome: "response_received",
        reportedCost: 0.01,
    });
}, 30000);

test.each([
    false,
    true,
])("dated framing context carries admitted dates and phase guidance through the installed serializer (launched=%s)", async (launched) => {
    const payloads: Array<{
        messages: Array<{ role: string; content: string }>;
    }> = [];
    const offeredTools: string[][] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
            const body = JSON.parse(init.body);
            payloads.push(body);
            offeredTools.push(
                body.tools.map(
                    (tool: { function: { name: string } }) =>
                        tool.function.name,
                ),
            );
            return reply(
                "The tentative program remains available for your review.",
            );
        }),
    );
    const { t, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate the recent disruption.",
        undefined,
        5,
    );
    await t.run((ctx) =>
        ctx.db.patch(runId, { coveragePreset: "independent_scrutiny" }),
    );
    if (launched)
        await t.run(async (ctx) => {
            const run = await ctx.db.get(runId);
            assert(run);
            await ctx.db.patch(runId, {
                fixedFramingRevisionId: run.currentFramingRevisionId,
            });
        });
    const delivery = await t.run(async (ctx) => {
        const messages = await ctx.db.query("agentMessageDeliveries").collect();
        const message = messages.find(
            (m) => m.runId === runId && m.role === "user",
        );
        assert(message);
        await ctx.db.patch(message._id, { createdAt: Date.UTC(2026, 10, 18) });
        return message;
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    assert(payloads[0]);
    const stateMessage = payloads[0].messages.find((m) =>
        m.content.includes("Required current mission state:"),
    );
    assert(stateMessage);
    const state = JSON.parse(
        stateMessage.content
            .split("Required current mission state:\n")[1]
            ?.split("\n")[0] ?? "null",
    );
    expect(state.conversationInstructions.messages).toContainEqual({
        messageId: delivery._id,
        text: "Investigate the recent disruption.",
        receivedAt: "2026-11-18T00:00:00.000Z",
    });
    expect(state.domain.coveragePreset).toBe("independent_scrutiny");
    expect(offeredTools[0]).toContain("consult_run_state");
    for (const name of ["search_public_context", "read_public_context"])
        expect(offeredTools[0]?.includes(name)).toBe(!launched);
    expect(offeredTools[0]).not.toContain("verify_public_context");
    expect(state.method).toContain(
        launched
            ? "Consult relevant dossier material"
            : "Interpret each analyst message as of its receivedAt",
    );
    expect(state.method).not.toContain(
        launched
            ? "Interpret each analyst message as of its receivedAt"
            : "Consult relevant dossier material",
    );
    expect(payloads[0].messages).toContainEqual(
        expect.objectContaining({
            role: "user",
            content: "Investigate the recent disruption.",
        }),
    );
}, 30000);

test("public discovery lets Workbench inspect dated leads and reformulate before choosing any reading", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 3, readings: 2 }),
    );
    let generation = 0;
    let searches = 0;
    const contentsRequests: string[] = [];
    const errors: unknown[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            if (String(url).endsWith("/search")) {
                searches++;
                return Response.json({
                    results: [
                        {
                            id: `lead-${searches}`,
                            url: `https://example.com/event-${searches}`,
                            title:
                                searches === 1
                                    ? "April announcement"
                                    : "November announcement",
                            publishedDate:
                                searches === 1 ? "2026-04-09" : "2026-11-17",
                        },
                    ],
                    costDollars: { total: 0.007 },
                });
            }
            if (String(url).endsWith("/contents")) {
                contentsRequests.push(String(init?.body));
                throw new Error("Discovery must not acquire content");
            }
            try {
                const request = JSON.parse(String(init?.body));
                const tools = request.tools.map(
                    (tool: { function: { name: string } }) =>
                        tool.function.name,
                );
                expect(tools).toContain("search_public_context");
                expect(tools).not.toContain("verify_public_context");
                if (generation++ === 0)
                    return toolReply("search_public_context", {
                        query: "recent announcement",
                    });
                const result = JSON.parse(
                    request.messages
                        .filter((m: { role: string }) => m.role === "tool")
                        .at(-1).content,
                );
                expect(result.kind).toBe("success");
                expect(result.value.searchId).toBeTruthy();
                expect(result.value.candidates[0]).toMatchObject({
                    title:
                        searches === 1
                            ? "April announcement"
                            : "November announcement",
                    publishedAt:
                        searches === 1
                            ? "2026-04-09T00:00:00.000Z"
                            : "2026-11-17T00:00:00.000Z",
                });
                return searches === 1
                    ? toolReply("search_public_context", {
                          query: "November announcement",
                      })
                    : reply(
                          "I found a relevant publication to read before refining the program.",
                      );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    const { t, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate the recent announcement.",
        undefined,
        5,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    if (errors.length) throw errors[0];
    expect(searches).toBe(2);
    expect(generation).toBe(3);
    expect(contentsRequests).toEqual([]);
    const observed = await t.run(async (ctx) => ({
        requests: await ctx.db.query("agentOperationRequests").collect(),
        missions: await ctx.db.query("agentMissions").collect(),
        run: await ctx.db.get(runId),
    }));
    expect(
        observed.requests.filter(
            (r) => r.input.kind === "search_public_context",
        ),
    ).toEqual([
        expect.objectContaining({
            status: "completed",
            adoptedAt: expect.any(Number),
        }),
        expect.objectContaining({
            status: "completed",
            adoptedAt: expect.any(Number),
        }),
    ]);
    expect(
        observed.missions.find((m) => m.definitionId === "workbench_v1")
            ?.progressKeys,
    ).toHaveLength(2);
    expect(observed.run?.sourcePreparationId).toBeUndefined();
}, 30000);

test("selected publication reaches a later passage through native read continuation", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 2, readings: 2 }),
    );
    const decisive = "On November 17, validation rights moved to the insurer.";
    const text = `${"Background. ".repeat(800)}\n${decisive}`;
    const contentRequests: unknown[] = [];
    const errors: unknown[] = [];
    let generation = 0;
    let searchId = "";
    let hash = "";
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            if (String(url).endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            id: "first",
                            url: "https://example.com/first",
                            title: "Unselected announcement",
                        },
                        {
                            id: "second",
                            url: "https://example.org/second",
                            title: "Validation rights",
                            publishedDate: "2026-11-17",
                        },
                    ],
                });
            if (String(url).endsWith("/contents")) {
                contentRequests.push(JSON.parse(String(init?.body)));
                return Response.json({
                    results: [
                        {
                            id: "second",
                            url: "https://example.org/second",
                            text,
                        },
                    ],
                });
            }
            try {
                const request = JSON.parse(String(init?.body));
                if (generation++ === 0)
                    return toolReply("search_public_context", {
                        query: "validation announcement",
                    });
                const result = JSON.parse(
                    request.messages
                        .filter((m: { role: string }) => m.role === "tool")
                        .at(-1).content,
                );
                expect(result.kind).toBe("success");
                if (generation === 2) {
                    searchId = result.value.searchId;
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 1 },
                    });
                }
                expect(result.value.readId).toBeTruthy();
                expect(result.value.readId).not.toBe(searchId);
                expect(result.value.reference.url).toBe(
                    "https://example.org/second",
                );
                if (generation === 3) {
                    expect(result.value.reference.excerpt).not.toContain(
                        decisive,
                    );
                    expect(result.value.continuation).toBe(result.value.readId);
                    hash = result.value.document.contentHash;
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 1 },
                        continuation: result.value.continuation,
                    });
                }
                expect(result.value.reference.excerpt).toContain(decisive);
                expect(result.value.document.contentHash).toBe(hash);
                expect(result.value.continuation).toBeUndefined();
                return reply(
                    "The publication describes changed validation rights. That passage can inform the proposed research question.",
                );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    const { t, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Inspect the validation-rights announcement.",
        undefined,
        5,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    if (errors.length) throw errors[0];
    expect(generation).toBe(4);
    expect(contentRequests).toEqual([
        expect.objectContaining({ urls: ["https://example.org/second"] }),
    ]);
    expect(
        (
            await t.run((ctx) =>
                ctx.db.query("agentOperationRequests").collect(),
            )
        ).filter((r) => r.input.kind === "read_public_context"),
    ).toEqual([
        expect.objectContaining({
            status: "completed",
            adoptedAt: expect.any(Number),
        }),
        expect.objectContaining({
            status: "completed",
            adoptedAt: expect.any(Number),
        }),
    ]);
    expect(
        (await t.run((ctx) => ctx.db.get(runId)))?.sourcePreparationId,
    ).toBeUndefined();
}, 30000);

test("selected publication replay can finish beyond three non-progress invocations without repeated acquisition", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 1, readings: 1 }),
    );
    let searchId = "";
    let generations = 0;
    let acquisitions = 0;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            if (String(url).endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            id: "same",
                            url: "https://example.com/same",
                            title: "One publication",
                        },
                    ],
                });
            if (String(url).endsWith("/contents")) {
                acquisitions++;
                return Response.json({
                    results: [
                        {
                            id: "same",
                            url: "https://example.com/same",
                            text: "A retained factual passage.",
                        },
                    ],
                });
            }
            if (++generations === 8)
                return reply(
                    "The retained publication is available for inspection.",
                );
            if (generations > 8)
                throw new Error("Expected completion after retained reads");
            if (generations === 1)
                return toolReply("search_public_context", {
                    query: "same publication",
                });
            const request = JSON.parse(String(init?.body));
            if (!searchId)
                searchId = JSON.parse(
                    request.messages
                        .filter((m: { role: string }) => m.role === "tool")
                        .at(-1).content,
                ).value.searchId;
            return toolReply("read_public_context", {
                target: { kind: "candidate", searchId, index: 0 },
            });
        }),
    );
    const { t, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Read the publication.",
        undefined,
        5,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const mission = await t.run(async (ctx) =>
        (await ctx.db.query("agentMissions").collect()).find(
            (m) => m.runId === runId && m.definitionId === "workbench_v1",
        ),
    );
    expect(mission).toMatchObject({
        status: "completed",
    });
    expect(acquisitions).toBe(1);
    expect(generations).toBe(8);
}, 30000);
