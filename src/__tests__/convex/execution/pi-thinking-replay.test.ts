import { internal } from "@convex/_generated/api";
import { executionError } from "@convex/execution/errors";
import { recoverPiInvocationBody } from "@convex/integrations/piInvocation";
import { runPiMission } from "@convex/integrations/piMission";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import { fixture, reply } from "@/__tests__/setup/pi-native-transport";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

test.each([
    false,
    true,
])("signature-only thinking survives native continuation and recovery (lost commit=%s)", async (lostCommit) => {
    const details = [
        {
            type: "reasoning.encrypted",
            data: "opaque-replay-signature".repeat(lostCommit ? 30000 : 1),
            id: "thought-1",
            format: "test-v1",
            index: 0,
        },
    ];
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    let captureId = "";
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            if (requests.length > 1)
                return reply({ kind: "complete", captureIds: [captureId] });
            return new Response(
                `${[
                    {
                        id: "thinking-replay",
                        choices: [
                            {
                                index: 0,
                                delta: {
                                    role: "assistant",
                                    reasoning_details: details,
                                    tool_calls: [
                                        {
                                            index: 0,
                                            id: "read-after-thinking",
                                            type: "function",
                                            function: {
                                                name: "consult_run_state",
                                                arguments: "{}",
                                            },
                                        },
                                    ],
                                },
                                finish_reason: null,
                            },
                        ],
                    },
                    {
                        id: "thinking-replay",
                        choices: [
                            {
                                index: 0,
                                delta: {},
                                finish_reason: "tool_calls",
                            },
                        ],
                    },
                ]
                    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                    .join("")}data: [DONE]\n\n`,
                { headers: { "content-type": "text/event-stream" } },
            );
        }),
    );
    const f = await fixture();
    captureId = f.captureId;
    if (lostCommit) {
        await expect(
            f.t.action((ctx) =>
                runPiMission(
                    {
                        ...ctx,
                        runMutation: async (ref, ...args) => {
                            if (
                                [
                                    "execution/piStore:append",
                                    "execution/piStore:publishCommit",
                                ].includes(getFunctionName(ref))
                            ) {
                                const retained = await f.t.run(async (db) =>
                                    (
                                        await db.db
                                            .query("agentInvocations")
                                            .collect()
                                    ).some((i) => i.receivedOutputJson),
                                );
                                if (retained)
                                    throw executionError(
                                        "execution_interrupted",
                                    );
                            }
                            return ctx.runMutation(ref, ...args);
                        },
                    },
                    { missionId: f.missionId, expectedGeneration: 4 },
                    "thinking-recovery",
                    nodeActionGenerationDeadline(Date.now()),
                ),
            ),
        ).rejects.toMatchObject({ data: { code: "execution_interrupted" } });
        expect(requests).toHaveLength(1);
        const saved = await f.t.run(async (ctx) => ({
            invocation: (await ctx.db.query("agentInvocations").collect()).find(
                (i) => i.receivedOutputJson,
            ),
            session: await ctx.db
                .query("piSessions")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .unique(),
        }));
        const { invocation, session } = saved;
        assert(invocation && session);
        const body = await f.t.action((ctx) =>
            recoverPiInvocationBody(ctx, invocation, "raw", {
                expectedGeneration: 4,
                sessionId: session._id,
            }),
        );
        expect(
            JSON.parse(JSON.parse(body ?? "null").backendOutputJson).content,
        ).toContainEqual(
            expect.objectContaining({
                type: "thinking",
                thinking: "",
                thinkingSignature: JSON.stringify(details),
            }),
        );
        await f.t.mutation(internal.execution.missions.resume, {
            missionId: f.missionId,
            expectedGeneration: 4,
            simulation: false,
        });
    }
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages).toContainEqual(
        expect.objectContaining({
            role: "assistant",
            reasoning_details: details,
        }),
    );
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        replies: await ctx.db.query("agentInvocationPayloads").collect(),
        calls: await ctx.db.query("providerCalls").collect(),
        commits: await ctx.db.query("piCommits").collect(),
    }));
    expect(state.mission?.status).toBe("completed");
    if (lostCommit) {
        const { readRetainedBody } = await import(
            "@/__tests__/setup/retained-history"
        );
        const bodies = await Promise.all(
            state.commits.flatMap((commit) =>
                commit.textId ? [readRetainedBody(f.t, commit.textId)] : [],
            ),
        );
        expect(
            bodies.some((body) => body.includes("opaque-replay-signature")),
        ).toBe(true);
    }
    expect(state.calls.map((c) => c.status)).toEqual([
        "succeeded",
        "succeeded",
    ]);
    expect(state.replies.filter((p) => p.part === "reply")).toHaveLength(2);
    for (const payload of state.replies.filter((p) => p.part === "reply")) {
        expect(payload.json).not.toContain("opaque-replay-signature");
        expect(payload.json).not.toContain('"type":"thinking"');
    }
});

test("retained thinking that exceeds cumulative storage keeps its receipt and cannot redispatch on resume", async () => {
    const { PI_SESSION_MAX_BYTES } = await import("@convex/resourcePolicy");
    let f: Awaited<ReturnType<typeof fixture>>;
    const signature = "THINKING_STORAGE_BOUNDARY".repeat(1000);
    const network = vi.fn<typeof fetch>(async () => {
        await f.t.run(async (ctx) => {
            const session = await ctx.db
                .query("piSessions")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .unique();
            assert(session);
            await ctx.db.patch(session._id, {
                retainedBytes: PI_SESSION_MAX_BYTES - 8192,
            });
        });
        const { nativeToolReply } = await import("@/__tests__/setup/pi-native");
        const completion = await nativeToolReply(
            "consult_run_state",
            {},
        ).text();
        return new Response(
            `data: ${JSON.stringify({ id: "native-tool", choices: [{ index: 0, delta: { reasoning_details: [{ type: "reasoning.encrypted", data: signature, format: "test" }] }, finish_reason: null }] })}\n\n${completion}`,
            { headers: { "content-type": "text/event-stream" } },
        );
    });
    vi.stubGlobal("fetch", network);
    f = await fixture();
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        calls: await ctx.db.query("providerCalls").collect(),
        sessions: await ctx.db.query("piSessions").collect(),
        commits: await ctx.db.query("piCommits").collect(),
        payloads: await ctx.db.query("agentInvocationPayloads").collect(),
    }));
    expect(state.mission).toMatchObject({
        status: "blocked",
        blockCode: "pi_storage_capacity",
    });
    expect(state.calls).toEqual([
        expect.objectContaining({
            status: "succeeded",
            dispatchOutcome: "response_received",
        }),
    ]);
    expect(
        state.sessions.every(
            (s) => (s.retainedBytes ?? 0) <= PI_SESSION_MAX_BYTES,
        ),
    ).toBe(true);
    expect(state.commits.some((c) => c.payload?.includes(signature))).toBe(
        false,
    );
    expect(state.payloads.filter((p) => p.part === "reply")).toHaveLength(1);
    await expect(
        f.t.mutation(internal.execution.missions.resume, {
            missionId: f.missionId,
            expectedGeneration: 4,
            simulation: false,
        }),
    ).rejects.toThrow("pi_storage_capacity");
    expect(network).toHaveBeenCalledOnce();
});
