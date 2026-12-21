import { api, internal } from "@convex/_generated/api";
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
