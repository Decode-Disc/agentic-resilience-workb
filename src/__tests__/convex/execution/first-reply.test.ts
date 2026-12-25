import { api, internal } from "@convex/_generated/api";
import { FIRST_REPLY_INSTRUCTIONS } from "@convex/domain/firstReply";
import { FIRST_REPLY_TIMEOUT_MS } from "@convex/resourcePolicy";
import { readResponseFacts } from "@convex/responseControlCore";
import { afterEach, assert, describe, expect, test, vi } from "vitest";
import {
    nativePiFixtureRoute,
    nativeToolReply,
} from "@/__tests__/setup/pi-native";
import { liveQualificationFixture } from "@/__tests__/setup/qualification-live-fixture";
import {
    saveUsableFramingProgram,
    seedWorkbench,
} from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const fields = {
    answer: " You may depend on the workflow owner. ",
    uncertainty: "The contractual position is unknown.",
    firstCheck: "Check who can reroute the work.",
};
const noteText =
    "You may depend on the workflow owner. The contractual position is unknown. Check who can reroute the work.";

function reply(content: string, status = 200) {
    if (status !== 200)
        return Response.json(
            { error: { message: "Deterministic refusal" } },
            { status },
        );
    return new Response(
        [
            `data: ${JSON.stringify({ id: "gen-first", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ id: "gen-first", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50, cost: 0.00002 } })}`,
            "data: [DONE]",
            "",
        ].join("\n\n"),
        {
            headers: {
                "content-type": "text/event-stream",
                "x-generation-id": "gen-first",
            },
        },
    );
}

type Workbench = Awaited<ReturnType<typeof seedWorkbench>>;

function startTurn(f: Workbench, simulation = false) {
    return f.t.mutation(internal.execution.conversations.startTurn, {
        runId: f.runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        simulation,
    });
}

async function firstTurn(
    respond: (
        request: Request,
        init: RequestInit | undefined,
    ) => Response | Promise<Response> = () => reply(JSON.stringify(fields)),
) {
    vi.stubEnv("OPENROUTER_API_KEY", "offline-only");
    const f = await seedWorkbench(false, nativePiFixtureRoute);
    const requests: Request[] = [];
    vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            requests.push(request.clone());
            return respond(request, init);
        },
    );
    const turn = await startTurn(f);
    assert(turn);
    const args = { missionId: turn.missionId, expectedGeneration: 1 };
    return {
        ...f,
        ...turn,
        args,
        requests,
        execute: () => f.t.action(internal.firstReplyActions.execute, args),
    };
}

function scheduledFirstReplies(f: Workbench) {
    return f.t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
            (job) => job.name.startsWith("firstReplyActions"),
        ),
    );
}

function stored(f: Workbench) {
    return f.t.run(async (ctx) => ({
        calls: await ctx.db.query("providerCalls").collect(),
        notes: await ctx.db.query("agentTurnNotes").collect(),
        budget: (await ctx.db.get(f.runId))?.sourcePreparationBudget,
    }));
}

describe("scheduling", () => {
    test("a first real turn schedules one first reply for its mission", async () => {
        const f = await firstTurn();
        expect(await scheduledFirstReplies(f)).toEqual([
            expect.objectContaining({ args: [f.args] }),
        ]);
    });

    test("an existing turn and a later turn schedule nothing more", async () => {
        const f = await firstTurn();
        await startTurn(f);
        expect(await scheduledFirstReplies(f)).toHaveLength(1);
        await f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: f.turnId,
        });
        await f.client.mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "follow-up",
            text: "And what about the second one?",
            delivery: "queue",
        });
        await f.client.mutation(api.execution.conversations.resumeQueue, {
            runId: f.runId,
        });
        const next = await startTurn(f);
        expect(next?.turnId).not.toBe(f.turnId);
        expect(await scheduledFirstReplies(f)).toHaveLength(1);
    });

    test("a simulation schedules nothing", async () => {
        vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
        vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
        const f = await seedWorkbench(true, nativePiFixtureRoute);
        expect(await startTurn(f, true)).not.toBeNull();
        expect(await scheduledFirstReplies(f)).toEqual([]);
    });

    test("a dossier with a saved research program schedules nothing", async () => {
        const f = await seedWorkbench(false, nativePiFixtureRoute);
        await saveUsableFramingProgram(f);
        expect(await startTurn(f)).not.toBeNull();
        expect(await scheduledFirstReplies(f)).toEqual([]);
    });
});

test("the reply is requested on the mission route and stored as a provisional note with its cost", async () => {
    const f = await firstTurn();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await f.execute();

    expect(timeout).toHaveBeenCalledWith(FIRST_REPLY_TIMEOUT_MS);
    expect(f.requests).toHaveLength(1);
    const body = await f.requests[0]?.json();
    expect(body.model).toBe(nativePiFixtureRoute.model);
    expect(body.provider.only).toEqual(["test-provider"]);
    expect(body.messages).toHaveLength(2);
    const [system, user] = body.messages.map(
        (message: { role: string; content: string | { text: string }[] }) => ({
            role: message.role,
            text:
                typeof message.content === "string"
                    ? message.content
                    : message.content.map((part) => part.text).join(""),
        }),
    );
    expect(system.role).toBe("system");
    // The shared structured transport states the response schema after the instructions.
    expect(
        system.text.startsWith(`${FIRST_REPLY_INSTRUCTIONS}\n\nJSON schema:`),
    ).toBe(true);
    expect(user.role).toBe("user");
    expect(user.text).toBe("Study CCC Intelligent Solutions Holdings Inc..");
    expect(body.response_format).toMatchObject({
        type: "json_schema",
        json_schema: {
            name: "first_reply",
            strict: true,
            schema: {
                additionalProperties: false,
                required: ["answer", "uncertainty", "firstCheck"],
                properties: {
                    answer: {
                        description:
                            "Your provisional answer to the question itself, in one sentence.",
                    },
                    uncertainty: {
                        description:
                            "What could make this answer wrong, in one sentence.",
                    },
                    firstCheck: {
                        description:
                            "What the research should check first to confirm or overturn it, in one sentence.",
                    },
                },
            },
        },
    });
    const state = await stored(f);
    expect(state.notes).toEqual([
        expect.objectContaining({
            turnId: f.turnId,
            provisional: true,
            text: noteText,
        }),
    ]);
    expect(state.notes[0]).not.toHaveProperty("invocationId");
    expect(state.calls).toEqual([
        expect.objectContaining({
            operation: "first_reply",
            operationKey: `first-reply:${f.turnId}`,
            missionId: f.missionId,
            status: "succeeded",
            reportedCost: 0.00002,
            providerObservation: expect.objectContaining({
                generationId: "gen-first",
            }),
        }),
    ]);
    expect(state.budget).toMatchObject({ work: 1, reserved: 0, dispatches: 1 });
});

test("executing twice makes one provider call", async () => {
    const f = await firstTurn();
    await Promise.all([f.execute(), f.execute()]);
    await f.execute();
    expect(f.requests).toHaveLength(1);
    const state = await stored(f);
    expect(state.calls).toHaveLength(1);
    expect(state.notes).toHaveLength(1);
});

test.each([
    [
        "an empty field",
        () => reply(JSON.stringify({ ...fields, firstCheck: "  " })),
        { status: "succeeded" },
        { work: 1, reserved: 0 },
    ],
    [
        "invalid JSON",
        () => reply("not json"),
        { status: "failed", errorCode: "invalid_output" },
        { incidents: 1, reserved: 0 },
    ],
    [
        "a provider refusal",
        () => reply("", 503),
        { status: "failed", httpStatus: 503 },
        { incidents: 1, reserved: 0 },
    ],
])("%s stores no note and settles the receipt", async (_name, respond, receipt, budget) => {
    const f = await firstTurn(respond);
    const mission = () => f.t.run((ctx) => ctx.db.get(f.missionId));
    const before = await mission();
    await f.execute();
    const state = await stored(f);
    expect(f.requests).toHaveLength(1);
    expect(state.notes).toEqual([]);
    expect(state.calls).toEqual([expect.objectContaining(receipt)]);
    expect(state.budget).toMatchObject(budget);
    expect(await mission()).toEqual(before);
});

test("a reply past its deadline is recorded as an unknown charge and stores nothing", async () => {
    const f = await firstTurn(
        (_request, init) =>
            new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                assert(signal);
                signal.addEventListener("abort", () => reject(signal.reason));
            }),
    );
    // The mission deadline is nearer than the first reply's own, so it applies.
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { deadlineAt: Date.now() + 50 }),
    );
    await f.execute();
    const state = await stored(f);
    expect(state.notes).toEqual([]);
    expect(state.calls).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: "request_timeout",
            dispatchOutcome: "unknown",
        }),
    ]);
    expect(state.budget).toMatchObject({ reserved: 1, dispatches: 1 });
});

test.each([
    [
        "paid work disabled",
        (f: Workbench) =>
            f.t.run((ctx) =>
                ctx.db.insert("paidWorkControls", {
                    key: "global",
                    enabled: false,
                    updatedAt: 1,
                }),
            ),
    ],
    [
        "an exhausted budget",
        (f: Workbench) =>
            f.t.run((ctx) =>
                ctx.db.patch(f.runId, {
                    sourcePreparationBudget: {
                        version: 2,
                        work: 120,
                        incidents: 0,
                        reserved: 0,
                        dispatches: 120,
                    },
                }),
            ),
    ],
])("%s prevents the call and records no receipt", async (_name, arrange) => {
    const f = await firstTurn();
    await arrange(f);
    await f.execute();
    expect(f.requests).toEqual([]);
    const state = await stored(f);
    expect(state.calls).toEqual([]);
    expect(state.notes).toEqual([]);
});

test("a turn stopped before the call starts makes no call", async () => {
    const f = await firstTurn();
    await f.client.mutation(api.execution.conversations.stopResponse, {
        runId: f.runId,
        turnId: f.turnId,
    });
    await f.execute();
    expect(f.requests).toEqual([]);
    expect((await stored(f)).calls).toEqual([]);
});

test("a turn stopped while the call is in flight keeps the cost and discards the text", async () => {
    let stop: () => Promise<unknown> = async () => {};
    const f = await firstTurn(async () => {
        await stop();
        return reply(JSON.stringify(fields));
    });
    stop = () =>
        f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: f.turnId,
        });
    await f.execute();
    const state = await stored(f);
    expect(state.notes).toEqual([]);
    expect(state.calls).toEqual([
        expect.objectContaining({
            status: "succeeded",
            reportedCost: 0.00002,
        }),
    ]);
    expect(state.budget).toMatchObject({ work: 1, reserved: 0 });
});

test("a turn that finished while the call was in flight keeps the cost and discards the text", async () => {
    let finish: () => Promise<unknown> = async () => {};
    const f = await firstTurn(async () => {
        await finish();
        return reply(JSON.stringify(fields));
    });
    finish = () =>
        f.t.run((ctx) => ctx.db.patch(f.turnId, { status: "published" }));
    await f.execute();
    const state = await stored(f);
    expect(state.notes).toEqual([]);
    expect(state.calls).toEqual([
        expect.objectContaining({ status: "succeeded" }),
    ]);
});

test("admission refuses every identity that stored state does not confirm", async () => {
    const f = await firstTurn();
    const job = await f.t.query(internal.firstReply.forExecution, f.args);
    assert(job);
    const identity = {
        missionId: f.missionId,
        runId: f.runId,
        executionGeneration: 1,
        workflowVersion: job.workflowVersion,
        inputHash: job.inputHash,
        operation: "first_reply",
        stepKey: "first_reply",
        service: "model" as const,
        operationKey: job.operationKey,
        attempt: 1,
        status: "started" as const,
    };
    const other = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        const { _id, _creationTime, ...copy } = run;
        return ctx.db.insert("researchRuns", copy);
    });
    for (const forged of [
        { inputHash: "a".repeat(64) },
        { operationKey: "first-reply:elsewhere" },
        { runId: other },
        { executionGeneration: 2 },
        { attempt: 2 },
        { stepKey: "agent_reasoning" },
    ])
        await expect(
            f.t.mutation(internal.providerCalls.recordAttempt, {
                ...identity,
                ...forged,
            }),
        ).rejects.toThrow();
    expect((await stored(f)).calls).toEqual([]);

    await f.t.mutation(internal.providerCalls.recordAttempt, identity);
    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            ...identity,
            inputHash: "a".repeat(64),
            status: "succeeded",
        }),
    ).rejects.toThrow("attempt_identity_conflict");
});

test("the agent's state carries the provisional answer and the response-control facts do not", async () => {
    const f = await firstTurn();
    const build = async () => {
        const context = await f.t.query(
            internal.execution.context.build,
            f.args,
        );
        assert(context.kind === "ready");
        return JSON.parse(context.inputJson);
    };
    expect((await build()).domain).not.toHaveProperty("provisionalAnswer");
    await f.execute();
    expect((await build()).domain.provisionalAnswer).toBe(noteText);
    const facts = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        const run = await ctx.db.get(f.runId);
        assert(mission && run);
        return readResponseFacts(ctx, mission, run);
    });
    assert(facts.kind === "ready");
    expect(facts.factsJson).not.toContain("workflow owner");
});

test("an answer arriving while the agent works reaches its next generation", async () => {
    const agentRequests: string[] = [];
    let agentStarted: () => void = () => {};
    const agentStart = new Promise<void>((resolve) => {
        agentStarted = resolve;
    });
    let readStored: () => ReturnType<typeof stored>;
    let stop: () => Promise<unknown> = async () => {};
    const f = await firstTurn(async (request) => {
        const body = await request.text();
        if (body.includes('"first_reply"')) {
            await agentStart;
            return reply(JSON.stringify(fields));
        }
        agentRequests.push(body);
        if (agentRequests.length === 1) {
            agentStarted();
            await vi.waitFor(async () =>
                expect((await readStored()).notes).toHaveLength(1),
            );
            return nativeToolReply("adjust_framing", "{");
        }
        // Two generations are enough; stopping ends the turn.
        await stop();
        return reply("Stopped.");
    });
    readStored = () => stored(f);
    stop = () =>
        f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: f.turnId,
        });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(agentRequests).toHaveLength(2);
    expect(agentRequests[0]).not.toContain("provisionalAnswer");
    expect(agentRequests[1]).toContain("provisionalAnswer");
    const state = await stored(f);
    expect(
        state.calls.filter((call) => call.operation === "first_reply"),
    ).toEqual([expect.objectContaining({ status: "succeeded" })]);
}, 30000);

test("a qualification run admits the reply and sends it through its relay", async () => {
    const f = await liveQualificationFixture();
    vi.stubEnv("OPENROUTER_API_KEY", "offline-only");
    const mission = await f.t.run(async (ctx) => {
        const context = await ctx.db.get(f.contextId);
        assert(context?.paidQualification);
        await ctx.db.patch(context._id, {
            paidQualification: {
                ...context.paidQualification,
                relayOrigin: "http://127.0.0.1:43210",
            },
        });
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .unique();
        const turn = conversation?.activeTurnId
            ? await ctx.db.get(conversation.activeTurnId)
            : null;
        return turn?.missionId ? ctx.db.get(turn.missionId) : null;
    });
    assert(mission);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: mission._id,
        expectedGeneration: mission.generation,
        simulation: false,
    });
    const sent: { url: string; correlation: unknown }[] = [];
    vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            sent.push({
                url: request.url,
                correlation: JSON.parse(
                    request.headers.get("x-workbench-relay-dispatch") ?? "null",
                ),
            });
            return reply(JSON.stringify(fields));
        },
    );
    await f.t.action(internal.firstReplyActions.execute, {
        missionId: mission._id,
        expectedGeneration: mission.generation,
    });
    expect(sent).toEqual([
        {
            url: "http://127.0.0.1:43210/chat/completions",
            correlation: expect.objectContaining({
                operation: "first_reply",
                runId: f.runId,
                missionId: mission._id,
            }),
        },
    ]);
    const calls = await f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
    );
    expect(calls).toEqual([
        expect.objectContaining({
            operation: "first_reply",
            status: "succeeded",
            qualificationReservationUsd: expect.any(Number),
        }),
    ]);
}, 30000);

test("the note a first reply wrote is purged with its dossier", async () => {
    const f = await firstTurn();
    await f.execute();
    expect((await stored(f)).notes).toHaveLength(1);
    await f.t.action(internal.dossierPurge.purgeResearchDossiers, {
        runIds: [f.runId],
        reason: "Remove a dossier with a first reply",
    });
    expect((await stored(f)).notes).toEqual([]);
}, 30000);
