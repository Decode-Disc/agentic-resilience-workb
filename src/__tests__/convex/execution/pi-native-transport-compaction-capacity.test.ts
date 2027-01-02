import { api, internal } from "@convex/_generated/api";
import { executionError } from "@convex/execution/errors";
import { runPiMission } from "@convex/integrations/piMission";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import {
    claimFixturePiLease,
    retainFixtureOutput,
} from "@/__tests__/setup/pi-mission";
import { nativeToolReply } from "@/__tests__/setup/pi-native";
import { fixture, reply } from "@/__tests__/setup/pi-native-transport";
import { readRetainedBody } from "@/__tests__/setup/retained-history";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

test("the compaction adoption owner refuses a retained blocked response", async () => {
    const f = await fixture();
    const begun = await f.t.mutation(internal.execution.invocations.begin, {
        missionId: f.missionId,
        expectedGeneration: 4,
        piLease: await claimFixturePiLease(f.t, f.missionId, 4),
        taskKey: "refused-compaction",
        purpose: "compaction",
        provenance: "live",
    });
    if (begun.kind !== "ready")
        throw new Error("Expected compaction invocation");
    const args = { invocationId: begun.invocationId, expectedGeneration: 4 };
    await retainFixtureOutput(f.t, {
        ...args,
        responseJson: JSON.stringify({
            kind: "blocked",
            code: "invalid_output",
        }),
    });
    await expect(
        f.t.mutation(internal.execution.piControl.finishAuxiliary, args),
    ).rejects.toMatchObject({ data: { code: "invalid_output" } });
    expect(
        await f.t.run((ctx) => ctx.db.get(begun.invocationId)),
    ).not.toMatchObject({ status: "returned" });
});

test("native compaction shares the provider ledger and leaves original history and the required state available", async () => {
    let calls = 0;
    let completion: object = {};
    const network = vi.fn(
        async (_url: RequestInfo | URL, _init?: RequestInit) =>
            reply(
                ++calls === 1
                    ? {
                          summary:
                              "Working aid; exact originals remain retained.",
                      }
                    : completion,
            ),
    );
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(
        f.t,
        f.missionId,
        4,
        8,
        56000,
        "PRIVATE_COMPACTION_REASONING",
    );
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const retained = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        calls: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db.query("agentInvocations").collect(),
        commits: await ctx.db.query("piCommits").collect(),
    }));
    expect(retained.mission).toMatchObject({
        status: "completed",
        result: { captureIds: [f.captureId] },
    });
    expect(retained.calls).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                operation: "agent_compaction",
                status: "succeeded",
                dispatchOutcome: "response_received",
            }),
        ]),
    );
    expect(retained.invocations).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                purpose: "compaction",
                status: "returned",
            }),
        ]),
    );
    expect(
        retained.commits.some((commit) =>
            commit.payload?.includes("EXACT-ORIGINAL-0"),
        ),
    ).toBe(true);
    expect(network).toHaveBeenCalledTimes(2);
    expect(String(network.mock.calls[0]?.[1]?.body)).not.toContain(
        "PRIVATE_COMPACTION_REASONING",
    );
    expect(
        retained.commits.some((c) =>
            c.payload?.includes("PRIVATE_COMPACTION_REASONING"),
        ),
    ).toBe(true);
}, 30000);

test("an interrupted native compaction retains an unknown attempt and cannot redispatch on Resume", async () => {
    const network = vi.fn(async () => {
        throw new TypeError("Simulated compaction connection loss");
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 8, 56000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "blocked",
        blockCode: "attempt_outcome_unknown",
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                operation: "agent_compaction",
                status: "started",
            }),
        ]),
    );
    await expect(
        f.t.mutation(internal.execution.missions.resume, {
            missionId: f.missionId,
            expectedGeneration: 4,
            simulation: false,
        }),
    ).rejects.toThrow("attempt_outcome_unknown");
    expect(network).toHaveBeenCalledOnce();
}, 30000);

test("an admitted compaction response is retained after public Pause and Resume changes its generation", async () => {
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
        enter = resolve;
    });
    const released = new Promise<void>((resolve) => {
        release = resolve;
    });
    const network = vi.fn(async () => {
        enter();
        await released;
        return reply({ summary: "Confirmed compaction summary" });
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    await f.t.run((ctx) =>
        ctx.db.patch(f.args.runId, { agentExecutionVersion: 3 }),
    );
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 8, 56000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    const scheduled = await f.t.run((ctx) => ctx.db.get(f.missionId));
    if (!scheduled?.piWakeToken) throw new Error("Expected worker wake");
    const running = f.t.action(internal.execution.piWorker.run, {
        missionId: f.missionId,
        expectedGeneration: 4,
        token: scheduled.piWakeToken,
    });
    try {
        await entered;
        const client = f.t.withIdentity({ subject: f.userId });
        await client.mutation(api.execution.researchControl.pause, {
            runId: f.args.runId,
            expectedGeneration: 4,
        });
        const generation = await client.mutation(
            api.execution.researchControl.resume,
            { runId: f.args.runId, expectedGeneration: 5 },
        );
        await f.t.mutation(internal.execution.researchControl.resumeMissions, {
            runId: f.args.runId,
            generation,
            paginationOpts: { numItems: 20, cursor: null },
        });
        expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
            generation: 6,
        });
    } finally {
        release();
    }
    await running;
    const observed = await f.t.run(async (ctx) => ({
        calls: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
        mission: await ctx.db.get(f.missionId),
    }));
    expect(network).toHaveBeenCalledOnce();
    expect(
        observed.calls.filter((c) => c.operation === "agent_compaction"),
    ).toEqual([
        expect.objectContaining({
            status: "succeeded",
            dispatchOutcome: "response_received",
        }),
    ]);
    expect(
        observed.invocations.filter((i) => i.purpose === "compaction"),
    ).toEqual([
        expect.objectContaining({
            receivedOutputJson: expect.any(String),
            receivedWhileAuthorized: false,
        }),
    ]);
    expect(observed.mission).not.toMatchObject({ status: "completed" });
}, 30000);

test("native model capacity admits a request above 128 KiB and preserves its complete journal", async () => {
    let completion: object = {};
    let body = "";
    const network = vi.fn<typeof fetch>(async (_url, init) => {
        body = String(init?.body);
        return reply(completion);
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 3, 48000);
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
    expect(new TextEncoder().encode(body).length).toBeGreaterThan(128 * 1024);
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
    });
    const payload = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocationPayloads")
            .filter((q) => q.eq(q.field("part"), "request"))
            .first(),
    );
    expect(payload).toMatchObject({ state: "complete" });
    expect(payload?.json).toContain("EXACT-ORIGINAL-0");
}, 30000);

test.each([
    false,
    true,
])("native compaction retains its explicit budget through final HTTP serialization (verified route=%s)", async (verified) => {
    const budgets: Array<number | undefined> = [];
    let completion: object = {};
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            budgets.push(body.max_completion_tokens ?? body.max_tokens);
            return reply(
                budgets.length === 1
                    ? "A complete qualitative summary with its caveats."
                    : completion,
            );
        }),
    );
    const f = await fixture(undefined, verified ? 65536 : undefined);
    completion = { kind: "complete", captureIds: [f.captureId] };
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 8, 56000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(budgets).toHaveLength(2);
    expect(budgets[0]).toBe(8192);
    expect(budgets[1]).toBe(verified ? undefined : 8192);
    const requests = await f.t.run((ctx) =>
        ctx.db.query("agentInvocationPayloads").collect(),
    );
    expect(
        requests
            .filter((r) => r.part === "request")
            .map((r) => r.effectiveMaxOutputTokens),
    ).toEqual([8192, verified ? 65536 : 8192]);
}, 30000);

test.each([
    false,
    true,
])("a context-reduced native output cap and a fragmented request are retained before provider I/O (verified=%s)", async (verified) => {
    let f: Awaited<ReturnType<typeof fixture>>;
    let count = 0;
    const budgets: number[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            budgets.push(body.max_completion_tokens ?? body.max_tokens);
            if (++count === 1) {
                const request = await f.t.run((ctx) =>
                    ctx.db
                        .query("agentInvocationPayloads")
                        .filter((q) => q.eq(q.field("part"), "request"))
                        .first(),
                );
                expect(request).toMatchObject({
                    state: "complete",
                    effectiveMaxOutputTokens: 1,
                });
                if (!request?.textId)
                    throw new Error(
                        "Expected complete fragmented request before I/O",
                    );
                const textId = request.textId;
                const retained = await readRetainedBody(f.t, textId);
                expect(JSON.parse(retained).input).toEqual(body);
                return reply("Context.", "stop", {
                    prompt_tokens: 100,
                    completion_tokens: 1,
                    total_tokens: 101,
                });
            }
            return reply({ kind: "complete", captureIds: [f.captureId] });
        }),
    );
    f = await fixture(undefined, verified ? 65536 : undefined);
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 16, 48000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(budgets).toEqual([1, verified ? undefined : 8192]);
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
    });
}, 30000);

test("a confirmed context overflow after a native tool round compacts and refreshes execution with the original receipts retained", async () => {
    let count = 0;
    let completion: object = {};
    const network = vi.fn(async () => {
        if (++count === 1) return nativeToolReply("consult_run_state", {});
        if (count === 2)
            return new Response(
                JSON.stringify({
                    error: { message: "maximum context length exceeded" },
                }),
                {
                    status: 400,
                    headers: { "content-type": "application/json" },
                },
            );
        return reply(
            count === 3
                ? "A complete qualitative summary with its limitations."
                : completion,
        );
    });
    vi.stubGlobal("fetch", network);
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 3, 48000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
    });
    expect(network).toHaveBeenCalledTimes(4);
    const read = await f.t.run((ctx) =>
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .filter((q) => q.eq(q.field("input.kind"), "consult_run_state"))
            .first(),
    );
    expect(read).toMatchObject({
        input: { kind: "consult_run_state" },
        status: "completed",
        outcome: { kind: "success" },
    });
    const receipts = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    expect(receipts[1]).toMatchObject({
        status: "failed",
        errorCode: "context_capacity",
        dispatchOutcome: "response_received",
    });
    expect(receipts[2]).toMatchObject({
        operation: "agent_compaction",
        status: "succeeded",
    });
}, 30000);

test("ordinary native generation uses the model context budget instead of the one-shot ceiling", async () => {
    let f: Awaited<ReturnType<typeof fixture>>;
    let effectiveLimit: number | undefined;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            effectiveLimit = body.max_completion_tokens ?? body.max_tokens;
            const request = await f.t.run((ctx) =>
                ctx.db
                    .query("agentInvocationPayloads")
                    .filter((q) => q.eq(q.field("part"), "request"))
                    .first(),
            );
            expect(request?.effectiveMaxOutputTokens).toBe(effectiveLimit);
            return reply({ kind: "complete", captureIds: [f.captureId] });
        }),
    );
    f = await fixture("high");
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(effectiveLimit).toBeGreaterThan(6144);
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "completed",
    });
}, 30000);

test.each([
    false,
    true,
])("a complete long native compaction is successful and its exact summary reaches the following request (reopen=%s)", async (reopen) => {
    const summary = "Validated context. ".repeat(2400);
    const requests: Array<{ messages: unknown[] }> = [];
    let completion: object = {};
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return reply(requests.length === 1 ? summary : completion, "stop", {
                prompt_tokens: 10,
                completion_tokens: requests.length === 1 ? 5000 : 5,
                cost: 0.001,
            });
        }),
    );
    const f = await fixture();
    completion = { kind: "complete", captureIds: [f.captureId] };
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 8, 56000);
    if (reopen) {
        let lostWrites = 0;
        await expect(
            f.t.action((ctx) =>
                runPiMission(
                    {
                        ...ctx,
                        runMutation: async (reference, ...args) => {
                            const name = getFunctionName(reference);
                            if (
                                [
                                    "execution/piStore:append",
                                    "execution/piStore:publishCommit",
                                ].includes(name)
                            ) {
                                const retained = await f.t.run(async (dbCtx) =>
                                    (
                                        await dbCtx.db
                                            .query("agentInvocations")
                                            .collect()
                                    ).some(
                                        (i) =>
                                            i.purpose === "compaction" &&
                                            i.receivedOutputJson,
                                    ),
                                );
                                if (retained) {
                                    lostWrites++;
                                    throw executionError(
                                        "execution_interrupted",
                                    );
                                }
                            }
                            return ctx.runMutation(reference, ...args);
                        },
                    },
                    { missionId: f.missionId, expectedGeneration: 4 },
                    "lost-compaction-commit",
                    nodeActionGenerationDeadline(Date.now()),
                ),
            ),
        ).rejects.toMatchObject({ data: { code: "execution_interrupted" } });
        expect(lostWrites).toBeGreaterThan(0);
        expect(requests).toHaveLength(1);
    }
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        calls: await ctx.db.query("providerCalls").collect(),
        invocations: await ctx.db.query("agentInvocations").collect(),
    }));
    const compaction = state.invocations.find(
        (i) => i.purpose === "compaction",
    );
    expect(
        state.calls.find((c) => c.operation === "agent_compaction"),
    ).toMatchObject({ status: "succeeded", reportedCost: 0.001 });
    expect(
        state.calls.filter((c) => c.operation === "agent_compaction"),
    ).toHaveLength(1);
    expect(compaction).toMatchObject({ status: "returned" });
    expect(JSON.parse(compaction?.receivedOutputJson ?? "null")).toEqual({
        kind: "operations",
        requests: [],
    });
    expect(state.mission).toMatchObject({
        status: "completed",
        result: { captureIds: [f.captureId] },
    });
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]?.messages)).toContain(summary.trim());
}, 30000);

/** Prepares a one-million-token revision with an optional history threshold and pins the fixture mission to it. */
async function thresholdFixture(summarizeAbove?: number) {
    const f = await fixture();
    const { admittedModelAdmin, fixtureModelDescriptor } = await import(
        "@/__tests__/setup/model-configuration"
    );
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    const { prepareNativeProfiles } = await import(
        "@convex/integrations/piModelProfiles"
    );
    const { NATIVE_PROFILE_CATALOG } = await import(
        "@convex/integrations/modelRouting"
    );
    const admin = await admittedModelAdmin(f.t);
    const before = await f.t.run(async (ctx) => {
        const catalog = await ctx.db.query("modelCatalog").first();
        return catalog
            ? {
                  _id: catalog._id,
                  revision: catalog.revision,
                  model: catalog.model,
                  provider: catalog.provider,
                  descriptor: catalog.currentRevisionId
                      ? (await ctx.db.get(catalog.currentRevisionId))
                            ?.descriptor
                      : undefined,
              }
            : null;
    });
    if (!before?.descriptor) throw new Error("Expected an installed model");
    const descriptor = {
        ...fixtureModelDescriptor,
        ...before.descriptor,
        contextWindow: 1_000_000,
        maxTokens: 128_000,
        ...(summarizeAbove === undefined
            ? {}
            : { summarizeHistoryAbove: summarizeAbove }),
    };
    const profiles = await prepareNativeProfiles(
        { ...nativePiFixtureRoute, model: before.model },
        descriptor,
    );
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: before.model,
            provider: before.provider,
            label: before.model,
            catalogId: before._id,
            expectedRevision: before.revision,
            requestKey: `threshold-fixture:${summarizeAbove ?? "none"}`,
        },
    );
    const ready = await admin.mutation(
        internal.modelConfiguration.finishPreparation,
        {
            catalogId: pending.catalogId,
            revision: pending.revision,
            descriptor,
            profiles,
            profileCatalog: NATIVE_PROFILE_CATALOG,
        },
    );
    const revisionId = await f.t.run(async (ctx) => {
        const catalog = await ctx.db.get(ready.catalogId);
        if (!catalog?.currentRevisionId)
            throw new Error("Expected a prepared revision");
        await ctx.db.patch(f.missionId, {
            modelRevisionId: catalog.currentRevisionId,
        });
        return catalog.currentRevisionId;
    });
    if (!revisionId) throw new Error("Expected a prepared revision");
    return f;
}

test("a history summary threshold outside the permitted range is refused without a write", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "operator-key");
    const { convexTest } = await import("convex-test");
    const { default: schema } = await import("@convex/schema");
    const { admittedModelAdmin } = await import(
        "@/__tests__/setup/model-configuration"
    );
    const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
    const admin = await admittedModelAdmin(t);
    const model = "example/threshold-limit";
    const fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://openrouter.ai/api/v1/models/user")
            return Response.json({
                data: [
                    {
                        id: model,
                        context_length: 1_000_000,
                        top_provider: { max_completion_tokens: 131_072 },
                        pricing: {
                            prompt: "0.00000003",
                            completion: "0.0000001",
                        },
                        supported_parameters: ["tools", "max_tokens"],
                    },
                ],
            });
        if (url === `https://openrouter.ai/api/v1/models/${model}/endpoints`)
            return Response.json({ data: { id: model, endpoints: [] } });
        throw new Error("Unapproved metadata request");
    });
    vi.stubGlobal("fetch", fetch);
    const base = {
        model,
        label: "Threshold limit",
        approvedPrices: { input: 0.15, output: 0.6 },
    };
    const prepare = (input: {
        requestKey: string;
        summarizeHistoryAbove?: number;
        catalogId?: import("@convex/_generated/dataModel").Id<"modelCatalog">;
        expectedRevision?: number;
        declaredContextWindow?: number;
    }) =>
        admin.action(api.modelConfigurationActions.prepare, {
            ...base,
            ...input,
        });
    await expect(
        prepare({ requestKey: "low", summarizeHistoryAbove: 63_999 }),
    ).rejects.toThrow("invalid_model_configuration");
    await expect(
        prepare({ requestKey: "fraction", summarizeHistoryAbove: 80_000.5 }),
    ).rejects.toThrow("invalid_model_configuration");
    expect(fetch).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("modelCatalog").collect()),
    ).toEqual([]);
    const refused = await prepare({
        requestKey: "reserve",
        summarizeHistoryAbove: 983_616,
    });
    expect(refused).toMatchObject({
        ready: false,
        failure: "summary_threshold_too_high",
    });
    expect(
        await t.run((ctx) => ctx.db.query("modelRevisions").collect()),
    ).toEqual([]);
    const accepted = await prepare({
        requestKey: "below",
        catalogId: refused.catalogId,
        expectedRevision: refused.revision,
        summarizeHistoryAbove: 983_615,
    });
    expect(accepted.ready).toBe(true);
    const currentRevisionId = async () =>
        (await t.run((ctx) => ctx.db.query("modelCatalog").first()))
            ?.currentRevisionId;
    const before = await currentRevisionId();
    const reduced = await prepare({
        requestKey: "carried",
        catalogId: accepted.catalogId,
        expectedRevision: accepted.revision,
        declaredContextWindow: 900_000,
    });
    expect(reduced).toMatchObject({
        ready: false,
        failure: "summary_threshold_too_high",
    });
    expect(await currentRevisionId()).toBe(before);
}, 30000);

test.each([
    80_000,
    undefined,
])("a one-million-token model with threshold %s summarizes a history above it before the next ordinary request", async (summarizeAbove) => {
    const budgets: Array<number | undefined> = [];
    const bodies: Array<Record<string, unknown>> = [];
    let completion: object = {};
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            bodies.push(body);
            budgets.push(body.max_completion_tokens ?? body.max_tokens);
            return reply(
                summarizeAbove !== undefined && bodies.length === 1
                    ? "A complete summary with exact caveats."
                    : completion,
            );
        }),
    );
    const f = await thresholdFixture(summarizeAbove);
    completion = { kind: "complete", captureIds: [f.captureId] };
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 8, 56_000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        invocations: await ctx.db.query("agentInvocations").collect(),
    }));
    expect(state.mission).toMatchObject({
        status: "completed",
        result: { captureIds: [f.captureId] },
    });
    const compactions = state.invocations.filter(
        (invocation) => invocation.purpose === "compaction",
    );
    if (summarizeAbove === undefined) {
        expect(compactions).toEqual([]);
        expect(budgets).toEqual([128_000]);
    } else {
        expect(compactions).toHaveLength(1);
        expect(budgets).toEqual([13_107, 128_000]);
        expect(JSON.stringify(bodies[1]?.messages)).toContain(
            "A complete summary with exact caveats.",
        );
    }
}, 30000);

test("a second ordinary turn with little new history after a threshold summary does not summarize again", async () => {
    const budgets: Array<number | undefined> = [];
    let count = 0;
    let completion: object = {};
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            budgets.push(body.max_completion_tokens ?? body.max_tokens);
            if (++count === 1)
                return reply("A complete summary with exact caveats.");
            if (count === 2) return nativeToolReply("consult_run_state", {});
            return reply(completion);
        }),
    );
    const f = await thresholdFixture(80_000);
    completion = { kind: "complete", captureIds: [f.captureId] };
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, f.missionId, 4, 8, 56_000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        invocations: await ctx.db.query("agentInvocations").collect(),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state.mission).toMatchObject({
        status: "completed",
        result: { captureIds: [f.captureId] },
    });
    expect(budgets).toEqual([13_107, 128_000, 128_000]);
    expect(
        state.invocations.filter((i) => i.purpose === "compaction"),
    ).toHaveLength(1);
    expect(
        state.calls.filter((c) => c.operation === "agent_compaction"),
    ).toHaveLength(1);
}, 30000);

test("native Pi tool execution delivers >50 KiB and exact 64 KiB + wrapper history outcomes intact for both history tools without truncation", async () => {
    const { getAgentDefinition } = await import(
        "@convex/execution/agentCatalog"
    );
    const { MAX_MODEL_OPERATION_OUTPUT_BYTES, modelOperationOutcome } =
        await import("@convex/execution/agentDefinition");
    const { piToolMetadata } = await import(
        "@convex/integrations/piModelAdapter"
    );
    const { PI_MISSION_EXTENSION } = await import(
        "@convex/integrations/modelInput"
    );
    const { MAX_OPERATION_RESULT_BYTES } = await import(
        "@convex/resourcePolicy"
    );
    const { longestRequestId: requestId } = await import(
        "@/__tests__/setup/rendered-request"
    );
    const { BACKGROUND_CONTEXT } = await import(
        "@earendil-works/chord/context"
    );
    const { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } =
        await import("@earendil-works/pi-ai");
    const {
        createRegistry,
        defineExtension,
        defineTool,
        Harness,
        MemoryStorage,
    } = await import("@earendil-works/pi-durable");

    const definition = getAgentDefinition("workbench_v1");

    const runNativeToolOutcome = async (
        toolName: "consult_mission_state" | "consult_conversation",
        outcome: import("@convex/execution/agentDefinition").OperationOutcome,
    ) => {
        const operation = definition.operations[toolName];
        assert(operation);
        const faux = fauxProvider({
            models: [
                {
                    id: "native-output-check",
                    contextWindow: 128000,
                    maxTokens: 4096,
                },
            ],
        });
        let seenToolResultText: string | undefined;
        let seenToolResultError: boolean | undefined;
        faux.setResponses([
            () =>
                fauxAssistantMessage([fauxToolCall(toolName, {})], {
                    stopReason: "toolUse",
                }),
            (context) => {
                const toolMsg = context.messages.find(
                    (message) => message.role === "toolResult",
                );
                if (toolMsg && toolMsg.role === "toolResult") {
                    seenToolResultError = toolMsg.isError;
                    const first = toolMsg.content[0];
                    if (first && first.type === "text")
                        seenToolResultText = first.text;
                }
                return fauxAssistantMessage("Observed intact tool result.");
            },
        ]);
        const registry = createRegistry();
        registry.install(
            defineExtension({
                name: PI_MISSION_EXTENSION,
                tools: [
                    defineTool({
                        ...(await piToolMetadata(toolName, operation)),
                        async execute() {
                            const text = modelOperationOutcome(
                                definition,
                                requestId,
                                outcome,
                            );
                            return {
                                output: [{ type: "text" as const, text }],
                                isError: outcome.kind !== "success",
                            };
                        },
                    }),
                ],
            }),
        );
        const models = createModels();
        models.setProvider(faux.provider);
        const harness = await Harness.open(
            new MemoryStorage(),
            { models, registry },
            BACKGROUND_CONTEXT,
        );
        try {
            const agent = {
                model: {
                    provider: faux.provider.id,
                    modelId: faux.getModel().id,
                },
                thinkingLevel: "off" as const,
                instructions: "Observe tool output.",
            };
            const root = await harness.root(BACKGROUND_CONTEXT, { agent });
            await root.configure(agent, BACKGROUND_CONTEXT);
            const submitted = await root.submit(
                {
                    type: "input",
                    content: "Check history",
                    requestId: toolName,
                },
                BACKGROUND_CONTEXT,
            );
            await submitted.wait(BACKGROUND_CONTEXT);
        } finally {
            await harness.close(BACKGROUND_CONTEXT);
        }
        return { text: seenToolResultText, isError: seenToolResultError };
    };

    for (const toolName of [
        "consult_mission_state",
        "consult_conversation",
    ] as const) {
        // Build an exact MAX_OPERATION_RESULT_BYTES (65,536 byte) canonical JSON payload with multiline content & continueCursor
        const cursor = "history:req_exact_boundary_12345";
        const baseObj =
            toolName === "consult_mission_state"
                ? {
                      kind: "consult_mission_state",
                      state: { version: 2 },
                      history: {
                          entries: [
                              {
                                  sequence: 1,
                                  offset: 0,
                                  totalCharacters: 90000,
                                  content: "",
                              },
                          ],
                          continueCursor: cursor,
                      },
                  }
                : {
                      entries: [
                          {
                              messageId: "msg_1",
                              role: "user",
                              offset: 0,
                              totalCharacters: 90000,
                              content: "",
                          },
                      ],
                      continueCursor: cursor,
                  };
        const baseBytes = Buffer.byteLength(JSON.stringify(baseObj));
        const multilinePrefix = "line1\nline2\n";
        const multilinePrefixEscapedBytes =
            Buffer.byteLength(JSON.stringify(multilinePrefix)) - 2;
        const padLen =
            MAX_OPERATION_RESULT_BYTES -
            baseBytes -
            multilinePrefixEscapedBytes;
        const exactContent = `${multilinePrefix}${"x".repeat(padLen)}`;
        const targetEntry =
            toolName === "consult_mission_state"
                ? (baseObj as { history: { entries: { content: string }[] } })
                      .history.entries[0]
                : (baseObj as { entries: { content: string }[] }).entries[0];
        assert(targetEntry);
        targetEntry.content = exactContent;
        const exactValueJson = JSON.stringify(baseObj);
        expect(Buffer.byteLength(exactValueJson)).toBe(
            MAX_OPERATION_RESULT_BYTES,
        );

        const expectedRendered = modelOperationOutcome(definition, requestId, {
            kind: "success",
            valueJson: exactValueJson,
        });
        expect(Buffer.byteLength(expectedRendered)).toBe(
            MAX_MODEL_OPERATION_OUTPUT_BYTES,
        );
        targetEntry.content = `${exactContent}x`;
        const oneByteOver = JSON.stringify(baseObj);
        targetEntry.content = exactContent;
        expect(() =>
            modelOperationOutcome(definition, requestId, {
                kind: "success",
                valueJson: oneByteOver,
            }),
        ).toThrow(/operation_result_capacity/);

        const delivered = await runNativeToolOutcome(toolName, {
            kind: "success",
            valueJson: exactValueJson,
        });
        expect(delivered.isError).toBe(false);
        expect(delivered.text).toBe(expectedRendered);
        const reparsed = JSON.parse(delivered.text ?? "");
        expect(reparsed).toEqual({
            kind: "success",
            requestId,
            value: baseObj,
        });

        // Noncanonical historical JSON (extra whitespace) is normalized to canonical JSON and delivered intact
        const noncanonical = `  ${exactValueJson.replace('"continueCursor":', '"continueCursor":   ')}  `;
        expect(Buffer.byteLength(noncanonical)).toBeGreaterThan(
            MAX_OPERATION_RESULT_BYTES,
        );
        const deliveredNoncanonical = await runNativeToolOutcome(toolName, {
            kind: "success",
            valueJson: noncanonical,
        });
        expect(deliveredNoncanonical.text).toBe(expectedRendered);

        // Refusal feedback renders cleanly through the same native tool boundary
        const refusalOutcome = {
            kind: "refused" as const,
            code: "history_cursor_invalid",
        };
        const deliveredRefusal = await runNativeToolOutcome(
            toolName,
            refusalOutcome,
        );
        expect(deliveredRefusal.isError).toBe(true);
        expect(deliveredRefusal.text).toBe(
            modelOperationOutcome(definition, requestId, refusalOutcome),
        );
    }

    // Oversized value that still exceeds capacity after canonical normalization is rejected explicitly
    expect(() =>
        modelOperationOutcome(definition, requestId, {
            kind: "success",
            valueJson: JSON.stringify({
                oversized: "z".repeat(MAX_OPERATION_RESULT_BYTES),
            }),
        }),
    ).toThrow(/operation_result_capacity/);
});
