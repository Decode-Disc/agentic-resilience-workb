import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import {
    startSourcesOperation,
    unexaminedGapDeclaration,
} from "@/__tests__/setup/sources-mission";
import "@convex/execution/agentCatalog";
import { internal } from "@convex/_generated/api";
import { completeSources } from "@convex/domain/sources";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function claimCheck(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    proposition = "Activity context",
) {
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "late-completion-work",
            input: {
                kind: "request_documentary_check",
                needId: "common-context",
                sourceId: f.sourceId,
                proposition,
                evidence: [
                    {
                        readRequestId: f.readRequestId,
                        passageOrder: f.passage.order,
                    },
                ],
            },
        },
    );
    expect(
        await startSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "outcome", outcome: { kind: "waiting" } });
    return requestId;
}

test.each([
    "omitted",
    "duplicated",
    "omitted-with-late",
    "duplicated-with-late",
] as const)("direct handoff rejects %s work already present in its admitted context", async (mode) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await seedCapturedSources();
    const requestId = await claimCheck(f);
    await f.t.mutation(internal.sourcesMission.reserve, {
        epoch: 1,
        requestId,
        expectedGeneration: 4,
    });
    await f.t.mutation(internal.execution.operations.recordResult, {
        epoch: 1,
        requestId,
        expectedGeneration: 4,
        outcome: { kind: "unavailable", code: "missing_configuration" },
    });
    const invocation = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "known-work-accounting",
        provenance: "simulation",
    });
    assert(invocation.kind === "ready");
    expect(JSON.parse(invocation.inputJson).activeWork.work).toMatchObject([
        { requestId },
    ]);
    if (mode.endsWith("with-late")) {
        const lateRequest = await claimCheck(f, "Additional activity context");
        await f.t.mutation(internal.sourcesMission.reserve, {
            epoch: 1,
            requestId: lateRequest,
            expectedGeneration: 4,
        });
        await f.t.mutation(internal.execution.operations.recordResult, {
            epoch: 1,
            requestId: lateRequest,
            expectedGeneration: 4,
            outcome: { kind: "unavailable", code: "missing_configuration" },
        });
    }
    await expect(
        f.t.run((ctx) =>
            completeSources(ctx, f.preparationId, {
                kind: "complete",
                needListRevision: 1,
                needs: [
                    {
                        needId: "common-context",
                        workRequestIds: mode.startsWith("duplicated")
                            ? [requestId, requestId]
                            : [],
                        unperformed: [
                            "Documentary checking remains unfinished.",
                        ],
                    },
                ],
            }),
        ),
    ).rejects.toThrow("sources_work_unaccounted");
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("Sources native_tool completion refuses stale work accounting with mission_context_changed via tool result and completes on refreshed state", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const { installModel } = await import(
        "@/__tests__/setup/model-configuration"
    );
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    const f = await seedCapturedSources();
    await installModel(f.t, nativePiFixtureRoute, "sources");
    let turn = 0;
    const seenToolResults: string[] = [];
    const network = vi.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? "{}"));
            for (const msg of body.messages ?? [])
                if (msg.role === "tool" && typeof msg.content === "string")
                    seenToolResults.push(msg.content);
            turn++;
            if (turn === 1) {
                // Engage and settle new native check work AFTER turn 1's context was admitted -> mission_context_changed.
                const lateRequest = await claimCheck(f, "Late activity check");
                await f.t.mutation(internal.sourcesMission.reserve, {
                    epoch: 1,
                    requestId: lateRequest,
                    expectedGeneration: 4,
                });
                await f.t.mutation(internal.execution.operations.recordResult, {
                    epoch: 1,
                    requestId: lateRequest,
                    expectedGeneration: 4,
                    outcome: {
                        kind: "unavailable",
                        code: "missing_configuration",
                    },
                });
            }
            return new Response(
                [
                    `data: ${JSON.stringify({
                        id: `src-current-fresh-${turn}`,
                        choices: [
                            {
                                index: 0,
                                delta: {
                                    role: "assistant",
                                    tool_calls: [
                                        {
                                            index: 0,
                                            id: `fresh_call_${turn}`,
                                            type: "function",
                                            function: {
                                                name: "submit_completion",
                                                arguments: JSON.stringify({
                                                    kind: "complete",
                                                    needs: [
                                                        {
                                                            needId: "common-context",
                                                            gap: unexaminedGapDeclaration(),
                                                            unperformed: [
                                                                "Documentary checking remains unfinished.",
                                                            ],
                                                        },
                                                    ],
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
                        id: `src-current-fresh-${turn}`,
                        choices: [
                            {
                                index: 0,
                                delta: {},
                                finish_reason: "tool_calls",
                            },
                        ],
                        usage: { prompt_tokens: 10, completion_tokens: 5 },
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
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        1000,
    );
    expect(network).toHaveBeenCalledTimes(2);
    expect(
        seenToolResults.some((text) =>
            text.includes('"code":"mission_context_changed"'),
        ),
    ).toBe(true);
    const after = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        session: await ctx.db
            .query("piSessions")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .unique(),
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    }));
    expect(after.mission?.status).toBe("completed");
    expect(after.session?.settledSequence).toBe(after.session?.sequence);
    expect(after.invocations[0]?.blockCode).toBe("mission_context_changed");
    expect(after.invocations[1]?.blockCode).toBeUndefined();
}, 30000);
