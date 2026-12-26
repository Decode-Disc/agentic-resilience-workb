import { api, internal } from "@convex/_generated/api";
import { LIVE_PREVIEW_HOLD_CHARACTERS } from "@convex/resourcePolicy";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    ignoringFirstReply,
    nativePiFixtureRoute,
    nativeTextReply,
    nativeToolReply,
} from "@/__tests__/setup/pi-native";
import { seedWorkbench } from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

const longReply = "The program compares two readings. ".repeat(
    Math.ceil((LIVE_PREVIEW_HOLD_CHARACTERS + 1) / 35),
);
const content = (scope: string) => ({
    scope,
    questions: [
        {
            id: "switching",
            shortLabel: "Switching",
            text: `What constrains switching in ${scope}?`,
            rationale: "Separates contracts from lasting dependencies.",
        },
    ],
});
const save = (scope: string) =>
    nativeToolReply("adjust_framing", {
        content: content(scope),
        eventBasis: { kind: "none" },
    });

/** A reply the test writes piece by piece, so the dossier can be read while it is unfinished. */
function openReply() {
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let settled = false;
    const send = (value: unknown) =>
        stream?.enqueue(
            new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`),
        );
    const settle = (end: () => void) => {
        if (settled) return;
        settled = true;
        end();
    };
    return {
        requested: () => stream !== undefined,
        respond: () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        stream = controller;
                    },
                    cancel() {
                        settled = true;
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            ),
        write: (text: string) =>
            send({
                id: "open-reply",
                choices: [
                    {
                        index: 0,
                        delta: { role: "assistant", content: text },
                        finish_reason: null,
                    },
                ],
            }),
        finish: () =>
            settle(() => {
                send({
                    id: "open-reply",
                    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                    usage: { prompt_tokens: 10, completion_tokens: 5 },
                });
                stream?.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
                stream?.close();
            }),
        fail: () =>
            settle(() =>
                stream?.error(
                    new DOMException("Connection lost", "AbortError"),
                ),
            ),
    };
}

/** Runs the Research partner until its reply is open, with the scripted saves already applied. */
async function replyAfter(
    saves: (() => Response)[],
    /** The finished opening exchange, then the message this reply answers. */
    earlier?: { opening: (() => Response)[]; message: string },
) {
    const f = await seedWorkbench(false, nativePiFixtureRoute);
    const reply = openReply();
    const steps = [...(earlier?.opening ?? [])];
    vi.stubEnv("OPENROUTER_API_KEY", "unpaid-program-fixture");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(async (_url, init) => {
            if (init?.method === "GET") return Response.json({ data: {} });
            const step = steps.shift();
            if (!step) throw new Error("Unexpected provider call");
            return step();
        }),
    );
    if (earlier) {
        await f.t.finishAllScheduledFunctions(
            () => vi.advanceTimersByTime(10),
            500,
        );
        await f.client.mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "follow-up",
            delivery: "queue",
            text: earlier.message,
        });
    }
    steps.push(...saves, reply.respond);
    const execution = f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const snapshot = () =>
        f.client.query(api.workbench.snapshot, { runId: f.runId });
    await vi.waitFor(() => expect(reply.requested()).toBe(true), {
        timeout: 25000,
    });
    return {
        ...f,
        reply,
        snapshot,
        settled: () => f.client.query(api.framing.get, { runId: f.runId }),
        end: async () => {
            reply.finish();
            await execution;
        },
    };
}

test("a first program is held until its reply starts to appear, then stays", async () => {
    const f = await replyAfter([() => save("Claims switching")]);
    try {
        expect((await f.settled())?.content.scope).toBe("Claims switching");
        const waiting = await f.snapshot();
        expect(waiting.programUpdate).toBe("ready");
        expect(waiting.framing?.content.questions).toEqual([]);
        expect(JSON.stringify(waiting)).not.toContain(
            "What constrains switching",
        );
        f.reply.write(longReply);
        await vi.waitFor(
            async () => {
                expect(
                    await f.client.query(api.workbench.responsePreview, {
                        runId: f.runId,
                    }),
                ).toMatchObject({ text: longReply });
            },
            { timeout: 5000 },
        );
        const arrived = await f.snapshot();
        expect(arrived.programUpdate).toBeNull();
        expect(arrived.framing?.content.scope).toBe("Claims switching");
        expect(arrived.activeWork?.turn.status).toBe("active");
    } finally {
        await f.end();
    }
    expect((await f.snapshot()).framing?.content.scope).toBe(
        "Claims switching",
    );
}, 45000);

test("a reply too short to preview brings the program when it is published", async () => {
    const f = await replyAfter([() => save("Claims switching")]);
    f.reply.write("The program is saved.");
    expect((await f.snapshot()).programUpdate).toBe("ready");
    await f.end();
    const published = await f.snapshot();
    expect(published.activeWork).toBeNull();
    expect(published.programUpdate).toBeNull();
    expect(published.framing?.content.scope).toBe("Claims switching");
}, 45000);

test("stopping the reply shows the saved program at once", async () => {
    const f = await replyAfter([() => save("Claims switching")]);
    try {
        const turnId = (await f.snapshot()).activeWork?.turn._id;
        assert(turnId);
        await f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId,
        });
        const stopped = await f.snapshot();
        expect(stopped.programUpdate).toBeNull();
        expect(stopped.framing?.content.scope).toBe("Claims switching");
    } finally {
        await f.end();
    }
}, 45000);

test("a reply that cannot continue shows the saved program", async () => {
    const f = await replyAfter([() => save("Claims switching")]);
    f.reply.fail();
    await f.end();
    await vi.advanceTimersByTimeAsync(5000);
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const failed = await f.snapshot();
    expect(failed.activeWork?.missionStatus).toBe("blocked");
    expect(failed.programUpdate).toBeNull();
    expect(failed.framing?.content.scope).toBe("Claims switching");
}, 45000);

test("an existing program stays shown through two saves and refuses an edit made on it", async () => {
    const f = await replyAfter(
        [() => save("First rewrite"), () => save("Second rewrite")],
        {
            opening: [
                () => save("Program the analyst reads"),
                () => nativeTextReply("The program is saved."),
            ],
            message: "Rewrite the research program around repairers.",
        },
    );
    try {
        expect((await f.settled())?.content.scope).toBe("Second rewrite");
        const waiting = await f.snapshot();
        expect(waiting.programUpdate).toBe("updating");
        assert(waiting.framing);
        expect(waiting.framing.content.scope).toBe("Program the analyst reads");
        await expect(
            f.client.mutation(api.framing.save, {
                runId: f.runId,
                expectedRevision: waiting.framing.revision,
                requestKey: "edit-on-held-program",
                content: content("Analyst rewrite"),
            }),
        ).rejects.toThrow("framing_version_conflict");
    } finally {
        await f.end();
    }
    expect((await f.snapshot()).framing?.content.scope).toBe("Second rewrite");
}, 45000);

test("refused reply text does not bring the program early", async () => {
    const f = await replyAfter([() => save("Claims switching")]);
    try {
        const { session, invocationId } = await f.t.run(async (ctx) => {
            const session = await ctx.db.query("piSessions").first();
            const mission =
                session?.missionId && (await ctx.db.get(session.missionId));
            return {
                session,
                invocationId: mission ? mission.lastInvocationId : undefined,
            };
        });
        assert(session && invocationId);
        expect(
            await f.t.mutation(internal.execution.piStore.publishPreview, {
                sessionId: session._id,
                missionId: session.missionId,
                writer: session.writer,
                epoch: session.epoch,
                generation: session.generation,
                invocationId,
                sequence: session.sequence + 1,
                text: longReply,
            }),
        ).toBe(false);
        expect((await f.snapshot()).programUpdate).toBe("ready");
    } finally {
        await f.end();
    }
}, 45000);

test("the opening reply announces a program in preparation until it stops", async () => {
    const opening = await replyAfter([]);
    try {
        const before = await opening.snapshot();
        expect(before.programUpdate).toBe("preparing");
        expect(before.framing?.content.questions).toEqual([]);
        const turnId = before.activeWork?.turn._id;
        assert(turnId);
        await opening.client.mutation(
            api.execution.conversations.stopResponse,
            { runId: opening.runId, turnId },
        );
        expect((await opening.snapshot()).programUpdate).toBeNull();
    } finally {
        await opening.end();
    }
}, 45000);
