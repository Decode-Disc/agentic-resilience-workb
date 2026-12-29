import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { assert, expect, test, vi } from "vitest";
import {
    dispatchLookup,
    enqueueLookup,
} from "@/__tests__/setup/framing-lookup";
import {
    ignoringFirstReply,
    nativePiFixtureRoute,
    nativeTextReply as reply,
    nativeToolReply as toolReply,
} from "@/__tests__/setup/pi-native";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import {
    saveUsableFramingProgram,
    seedWorkbench,
} from "@/__tests__/setup/workbench";

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    return { ...actual, default: { ...actual, lookup }, lookup };
});

restoreTestGlobalsAfterEach();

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
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                const body = JSON.parse(init.body);
                payloads.push(body);
                offeredTools.push(
                    body.tools.map(
                        (tool: { function: { name: string } }) =>
                            tool.function.name,
                    ),
                );
                if (!launched && payloads.length === 1)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Investigate the recent disruption.",
                            questions: [
                                {
                                    id: "disruption",
                                    shortLabel: "Disruption",
                                    text: "What caused the recent disruption?",
                                    rationale:
                                        "Identify the event and its consequences.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                return reply(
                    "The tentative program remains available for your review.",
                );
            }),
        ),
    );
    const { t, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate the recent disruption.",
        undefined,
        currentVersions.workbench_v1,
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
    for (const name of ["search_public_context", "acquire_document"])
        expect(offeredTools[0]?.includes(name)).toBe(!launched);
    expect(state.method).toContain(
        launched
            ? "Consult relevant dossier material"
            : "Interpret each analyst message as of receivedAt",
    );
    expect(state.method).not.toContain(
        launched
            ? "Interpret each analyst message as of receivedAt"
            : "Consult relevant dossier material",
    );
    expect(payloads[0].messages).toContainEqual(
        expect.objectContaining({
            role: "user",
            content: "Investigate the recent disruption.",
        }),
    );
}, 30000);

test("public discovery lets Workbench inspect dated search results and reformulate before choosing any reading", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    let generation = 0;
    let searches = 0;
    const contentsRequests: string[] = [];
    const errors: unknown[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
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
                                    searches === 1
                                        ? "2026-04-09"
                                        : "2026-11-17",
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
                    const currentGeneration = generation++;
                    if (currentGeneration === 0)
                        return toolReply("search_public_context", {
                            query: "recent announcement",
                        });
                    const result = JSON.parse(
                        request.messages
                            .filter((m: { role: string }) => m.role === "tool")
                            .at(-1).content,
                    );
                    expect(result.kind).toBe("success");
                    if (currentGeneration === 3)
                        return reply(
                            "The November announcement now anchors the proposed program.",
                        );
                    expect(result.value.searchId).toBeTruthy();
                    expect(result.value.searchResults[0]).toMatchObject({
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
                        : toolReply("adjust_framing", {
                              content: {
                                  scope: "Investigate the recent announcement.",
                                  questions: [
                                      {
                                          id: "announcement",
                                          shortLabel: "Announcement",
                                          text: "What did the November announcement change?",
                                          rationale:
                                              "Identify the event to investigate.",
                                      },
                                  ],
                              },
                              eventBasis: { kind: "none" },
                          });
                } catch (error) {
                    errors.push(error);
                    throw error;
                }
            }),
        ),
    );
    const { t, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate the recent announcement.",
        undefined,
        currentVersions.workbench_v1,
        "balanced",
        false,
        { publicContextBudget: { searches: 3, readings: 2 } },
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    if (errors.length) throw errors[0];
    expect(searches).toBe(2);
    expect(generation).toBe(4);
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
    ).toHaveLength(3);
    expect(observed.run?.sourcePreparationId).toBeUndefined();
}, 30000);

test("a web search, an opened page and a method reading are each named as the step they were", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const packageId = getAgentDefinition("workbench_v1").skills?.packageId;
    const url = "https://example.com/announcement";
    let generation = 0;
    const shownSteps = async () =>
        (
            await fixture.client.query(api.workbench.snapshot, {
                runId: fixture.runId,
            })
        ).activeWork?.operations.map(({ framingStep }) => framingStep);
    let whileReading: Awaited<ReturnType<typeof shownSteps>>;
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn<typeof fetch>(async (input) => {
                if (generation === 2) whileReading ??= await shownSteps();
                if (String(input).endsWith("/search"))
                    return Response.json({
                        results: [{ id: "lead", url, title: "Announcement" }],
                        costDollars: { total: 0.007 },
                    });
                if (String(input).endsWith("/contents"))
                    return Response.json({
                        results: [],
                        costDollars: { total: 0 },
                    });
                generation++;
                if (generation === 1)
                    return toolReply("search_public_context", {
                        query: "announcement",
                    });
                if (generation === 2) {
                    const [search] = await fixture.t.run((ctx) =>
                        ctx.db.query("agentOperationRequests").collect(),
                    );
                    assert(search);
                    return toolReply("acquire_document", {
                        reference: documentaryReference({
                            issuer: "operation",
                            operationId: search._id,
                            item: "searchResult",
                            index: 0,
                        }),
                    });
                }
                if (generation === 3)
                    return toolReply("read", {
                        path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
                    });
                return reply("The program still needs your review.");
            }),
        ),
    );
    const fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate the recent announcement.",
        undefined,
        currentVersions.workbench_v1,
        "balanced",
        false,
        { publicContextBudget: { searches: 3, readings: 2 } },
    );
    // Without a saved program every reply is refused and requested again until the work limit.
    await saveUsableFramingProgram(fixture);
    const { t, client, runId } = fixture;
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const turn = await t.run((ctx) =>
        ctx.db.query("agentConversationTurns").first(),
    );
    assert(turn);

    const work = await client.query(api.workbench.turnWork, {
        runId,
        turnId: turn._id,
    });

    expect(work.operations.map(({ title }) => title)).toEqual([
        "Search the web",
        "Open a web page",
        "Read the research method",
    ]);
    // The page is already named by its search result while it is still being read.
    const named = [
        { kind: "search", query: "announcement" },
        { kind: "page", url, title: "Announcement" },
    ];
    expect(whileReading).toEqual(named);
    expect(work.operations.map(({ framingStep }) => framingStep)).toEqual([
        ...named,
        undefined,
    ]);
}, 30000);

test("a changed excerpt is not progress for the Research partner", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    let highlight = "Claims review is automated.";
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json({
                results: [
                    {
                        id: "announcement",
                        url: "https://example.com/announcement",
                        title: "Announcement",
                        highlights: [highlight],
                    },
                ],
            }),
        ),
    );
    const f = await enqueueLookup("announcement");
    const answer = async (requestId: typeof f.requestId) => {
        const outcome = await dispatchLookup({ ...f, requestId });
        assert(outcome.kind === "success" && "progressKeys" in outcome);
        return {
            progressKeys: outcome.progressKeys,
            searchResults: JSON.parse(outcome.valueJson).searchResults,
        };
    };
    const first = await answer(f.requestId);
    highlight = "Claims review still needs an adjuster.";
    const second = await answer(
        await f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "second-lookup",
            input: {
                kind: "search_public_context",
                messageId: f.messageId,
                query: "announcement review",
            },
        }),
    );

    expect(first.searchResults[0].searchExcerpt).toBe(
        "Claims review is automated.",
    );
    expect(second.searchResults[0].searchExcerpt).toBe(
        "Claims review still needs an adjuster.",
    );
    expect(first.progressKeys).toHaveLength(1);
    expect(second.progressKeys).toEqual(first.progressKeys);
}, 30000);
