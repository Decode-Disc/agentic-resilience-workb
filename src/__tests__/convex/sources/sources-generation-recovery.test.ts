import { api, internal } from "@convex/_generated/api";
import { recordMissionEvent } from "@convex/execution/authority";
import { PROVIDER_RECOVERY_COOLDOWN_MS } from "@convex/resourcePolicy";
import { assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import {
    nativePiFixtureRoute,
    nativeToolReply,
} from "@/__tests__/setup/pi-native";
import {
    seedCapturedSources,
    unexaminedGapDeclaration,
} from "@/__tests__/setup/sources-mission";
import { client } from "@/__tests__/setup/sources-time-limit";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

async function seedFramedSources() {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedCapturedSources();
    await installModel(f.t, nativePiFixtureRoute, "sources");
    await f.t.run(async (ctx) => {
        const fixedFramingRevisionId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Fixed workflow", questions: [] },
            requestKey: "recovery",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            agentExecutionVersion: 3,
            startMode: "framed",
            fixedFramingRevisionId,
        });
    });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    const completion = {
        kind: "complete",
        needs: preparation.sourcesMission.needs.map((need) => ({
            needId: need.id,
            gap: unexaminedGapDeclaration(),
            unperformed: ["Preparation remains unfinished."],
        })),
    };
    return { f, preparation, completion };
}

test("a single transient provider refusal is retried inside Sources without asking the analyst to settle", async () => {
    const { f, completion } = await seedFramedSources();
    const network = vi.fn(async () =>
        network.mock.calls.length === 1
            ? new Response(
                  JSON.stringify({ error: { message: "Rate limited" } }),
                  {
                      status: 429,
                      headers: { "content-type": "application/json" },
                  },
              )
            : nativeToolReply("submit_completion", completion),
    );
    vi.stubGlobal("fetch", network);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(network).toHaveBeenCalledOnce();
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "running",
    });
    vi.advanceTimersByTime(PROVIDER_RECOVERY_COOLDOWN_MS);
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(network).toHaveBeenCalledTimes(2);
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
    });
    await f.t.mutation(internal.sourcesMission.finish, {
        missionId: f.missionId,
        preparationId: f.preparationId,
        expectedGeneration: 4,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
});

test.each([
    "invalid_output",
    "repetition_stop",
])("public Resume continues Sources after %s through the worker and documentary handoff", async (code) => {
    const { f, preparation, completion } = await seedFramedSources();
    let resumed = false;
    const resumedBodies: string[] = [];
    const network = vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (resumed && init?.body) resumedBodies.push(String(init.body));
        return resumed
            ? nativeToolReply("submit_completion", completion)
            : new Response(
                  [
                      `data: ${JSON.stringify({ id: "reply", choices: [{ index: 0, delta: { role: "assistant", content: "Malformed completion" }, finish_reason: null }] })}`,
                      `data: ${JSON.stringify({ id: "reply", choices: [{ index: 0, delta: {}, finish_reason: "content_filter" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}`,
                      "data: [DONE]",
                      "",
                  ].join("\n\n"),
                  { headers: { "content-type": "text/event-stream" } },
              );
    });
    vi.stubGlobal("fetch", network);
    if (code === "repetition_stop") {
        // This stop can be present on a retained mission. Current execution only records repetition as a diagnostic.
        await f.t.run((ctx) =>
            ctx.db.patch(f.missionId, {
                status: "blocked",
                blockCode: code,
                noProgressTurns: 3,
            }),
        );
    } else {
        await f.t.mutation(internal.execution.missions.resume, {
            missionId: f.missionId,
            expectedGeneration: 4,
            simulation: false,
        });
        await f.t.finishAllScheduledFunctions(
            () => vi.advanceTimersByTime(10),
            500,
        );
    }
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "blocked",
        blockCode: code,
    });
    await f.t.mutation(internal.execution.handoffs.finishChild, {
        missionId: f.missionId,
    });
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    assert(run?.executionStatus === "paused");
    const callsBefore = network.mock.calls.length;
    const originals = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    resumed = true;
    const generation = await client(f).mutation(
        api.execution.researchControl.resume,
        { runId: f.runId, expectedGeneration: run.executionGeneration },
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
        generation,
    });
    expect(network).toHaveBeenCalledTimes(callsBefore + 1);
    expect(resumedBodies).toHaveLength(1);
    const resumedBody = JSON.parse(resumedBodies[0] ?? "{}") as {
        messages: Array<{
            role: string;
            content: unknown;
        }>;
    };
    expect(
        resumedBody.messages.filter((message) => message.role === "assistant"),
    ).toEqual([]);
    if (code === "invalid_output")
        expect(
            resumedBody.messages.some(
                (message) =>
                    message.role === "user" &&
                    typeof message.content === "string" &&
                    message.content.includes(
                        "The preceding response was refused and remains recorded. Correct the response from the current required state and do not repeat completed operations.",
                    ),
            ),
        ).toBe(true);
    expect(await f.t.run((ctx) => ctx.db.get(f.preparationId))).toMatchObject({
        deadlineAt: preparation.deadlineAt,
    });
    for (const receipt of originals)
        expect(await f.t.run((ctx) => ctx.db.get(receipt._id))).toEqual(
            receipt,
        );
    await f.t.mutation(internal.sourcesMission.finish, {
        missionId: f.missionId,
        preparationId: f.preparationId,
        expectedGeneration: generation,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
});

/** The Source researcher asks to read a passage its earlier search returned. */
async function seedPassageReading() {
    const seeded = await seedFramedSources();
    const { f, completion } = seeded;
    const search = await f.t.run((ctx) => ctx.db.get(f.readRequestId));
    assert(search?.outcome?.kind === "success");
    const [passage] = JSON.parse(search.outcome.valueJson).passages;
    const bodies: string[] = [];
    /** Runs while the model's first reply, the reading, is on its way. */
    let duringFirstReply = async () => {};
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init?: RequestInit) => {
            bodies.push(String(init?.body));
            if (bodies.length > 1)
                return nativeToolReply("submit_completion", completion);
            await duringFirstReply();
            return nativeToolReply("read_in_context", {
                reference: passage.reference,
            });
        }),
    );
    const settle = () =>
        f.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const run = async () => {
        const current = await f.t.run((ctx) => ctx.db.get(f.runId));
        assert(current);
        return current;
    };
    return {
        ...seeded,
        bodies,
        run,
        settle,
        mission: () => f.t.run((ctx) => ctx.db.get(f.missionId)),
        reading: () =>
            f.t.run((ctx) =>
                ctx.db
                    .query("agentOperationRequests")
                    .filter((q) =>
                        q.eq(q.field("input.kind"), "read_in_context"),
                    )
                    .unique(),
            ),
        startWorker: async (whileReplying = async () => {}) => {
            duringFirstReply = whileReplying;
            await f.t.mutation(internal.execution.missions.resume, {
                missionId: f.missionId,
                expectedGeneration: 4,
                simulation: false,
            });
            await settle();
        },
        pause: async () => {
            await client(f).mutation(api.execution.researchControl.pause, {
                runId: f.runId,
                expectedGeneration: (await run()).executionGeneration,
            });
        },
        resume: async () => {
            await client(f).mutation(api.execution.researchControl.resume, {
                runId: f.runId,
                expectedGeneration: (await run()).executionGeneration,
            });
            await settle();
        },
    };
}

test("a passage found before the analyst paused is read once research resumes", async () => {
    const s = await seedPassageReading();
    await s.startWorker(s.pause);
    expect(await s.run()).toMatchObject({
        executionStatus: "paused",
        pauseReason: "analyst",
    });
    expect(await s.reading()).toMatchObject({ status: "pending" });

    await s.resume();

    expect(await s.reading()).toMatchObject({
        status: "completed",
        outcome: { kind: "success" },
    });
    expect(await s.mission()).toMatchObject({ status: "completed" });
    expect(s.bodies).toHaveLength(2);
});

test("a passage found before the documentary needs changed is refused to the agent, which continues", async () => {
    const s = await seedPassageReading();
    await s.startWorker(() =>
        s.f.t.run(async (ctx) => {
            const preparation = await ctx.db.get(s.f.preparationId);
            assert(preparation?.sourcesMission);
            await ctx.db.patch(preparation._id, {
                sourcesMission: {
                    ...preparation.sourcesMission,
                    needListRevision:
                        preparation.sourcesMission.needListRevision + 1,
                },
            });
        }),
    );

    expect(await s.reading()).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "framing_observation_stale" },
    });
    expect(await s.mission()).toMatchObject({ status: "completed" });
    expect(s.bodies).toHaveLength(2);
    expect(s.bodies[1]).toContain("framing_observation_stale");
});

test.each([
    ["within its window", false],
    ["after its window ended", true],
])("the analyst resumes a preparation already stopped by a refused passage, %s", async (_case, expired) => {
    const s = await seedPassageReading();
    await s.startWorker(s.pause);
    // The stop recorded before this refusal was returned to the agent.
    await s.f.t.run(async (ctx) => {
        await ctx.db.patch(s.f.missionId, {
            status: "blocked",
            blockCode: "framing_observation_stale",
        });
        await ctx.db.patch(s.f.runId, { pauseReason: "execution_interrupted" });
    });
    if (expired) {
        vi.advanceTimersByTime(61_000);
        await s.resume();
        expect(await s.run()).toMatchObject({
            executionStatus: "paused",
            pauseReason: "sources_time_limit",
        });
        const decision = await s.f.t.run((ctx) =>
            ctx.db
                .query("approvalRequests")
                .filter((q) => q.eq(q.field("status"), "pending"))
                .unique(),
        );
        assert(decision);
        expect(decision.action).toBe("continue_sources_preparation");
        return;
    }

    await s.resume();

    expect(await s.reading()).toMatchObject({ outcome: { kind: "success" } });
    expect(await s.mission()).toMatchObject({ status: "completed" });
});

const HOUR = 3_600_000;

/** What the dossier reports about the Source researcher's working time, as the analyst's screen reads it. */
async function reportedWork(
    f: Awaited<ReturnType<typeof seedPassageReading>>["f"],
) {
    const { sourcesWork } = await client(f).query(api.workbench.snapshot, {
        runId: f.runId,
    });
    assert(sourcesWork);
    const { startedAt, finishedAt, pausedMs, resumedAt } = sourcesWork;
    return {
        finishedAt,
        resumedAt,
        pausedMs,
        workedMs: (finishedAt ?? Date.now()) - startedAt - pausedMs,
    };
}

const recordLateEvent = (
    f: Awaited<ReturnType<typeof seedPassageReading>>["f"],
) =>
    f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        await recordMissionEvent(ctx, mission, {
            kind: "mission_waiting",
            cause: "fixture",
        });
    });

test("time spent paused never counts as Source researcher work, during the pause or after it", async () => {
    const s = await seedPassageReading();
    await s.f.t.run((ctx) =>
        ctx.db.patch(s.f.preparationId, { deadlineAt: Date.now() + 3 * HOUR }),
    );
    await s.startWorker(s.pause);
    const paused = await reportedWork(s.f);
    expect(paused.finishedAt).toBeDefined();
    expect(paused.pausedMs).toBe(0);
    expect(paused.resumedAt).toBeUndefined();

    vi.advanceTimersByTime(HOUR);
    await recordLateEvent(s.f);
    expect(await reportedWork(s.f)).toEqual(paused);

    await client(s.f).mutation(api.execution.researchControl.resume, {
        runId: s.f.runId,
        expectedGeneration: (await s.run()).executionGeneration,
    });
    const resumed = await reportedWork(s.f);
    expect(resumed.finishedAt).toBeUndefined();
    expect(resumed.resumedAt).toBeGreaterThanOrEqual(
        (paused.finishedAt ?? Number.NaN) + HOUR,
    );
    expect(resumed.pausedMs).toBeGreaterThanOrEqual(HOUR);
    expect(resumed.workedMs).toBe(paused.workedMs);

    await s.settle();
    const completed = await reportedWork(s.f);
    expect(completed.workedMs).toBeLessThan(paused.workedMs + 60_000);
    vi.advanceTimersByTime(HOUR);
    await recordLateEvent(s.f);
    expect(await reportedWork(s.f)).toEqual(completed);
});

test("a time limit recorded while research is already stopped does not add the wait to the work", async () => {
    const s = await seedPassageReading();
    await s.startWorker(s.pause);
    const paused = await reportedWork(s.f);
    await s.f.t.run(async (ctx) => {
        await ctx.db.patch(s.f.missionId, {
            status: "blocked",
            blockCode: "framing_observation_stale",
        });
        await ctx.db.patch(s.f.runId, { pauseReason: "execution_interrupted" });
    });
    vi.advanceTimersByTime(HOUR);
    await s.resume();
    expect(await s.run()).toMatchObject({ pauseReason: "sources_time_limit" });

    expect(await reportedWork(s.f)).toEqual(paused);
});
