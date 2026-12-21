import "@/__tests__/setup/public-dns";
import { api, internal } from "@convex/_generated/api";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/agentDefinition";
import { assert, expect, test, vi } from "vitest";
import {
    documentaryControlFixture,
    fixture,
    fixtureExaminationReply,
} from "@/__tests__/setup/documentary-control";
import {
    providerFixtureResponse,
    scopedFixtureControl,
} from "@/__tests__/setup/model-stream";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { nativeToolReply } from "@/__tests__/setup/pi-native";
import { unexaminedGapDeclaration } from "@/__tests__/setup/sources-mission";
import { client, decideTimeLimit } from "@/__tests__/setup/sources-time-limit";
import { seedWorkflowOwnedSources } from "@/__tests__/setup/sources-workflow";

async function expiredControl(
    interruption?: "analyst" | "cancelled" | "withdrawn",
) {
    const base = await fixture();
    const f = await seedWorkflowOwnedSources(60_000, base);
    if (interruption === "withdrawn")
        await f.t.run(async (ctx) => {
            await ctx.db.patch(f.visitorId, {
                role: "admin",
                analysesReserved: 1,
            });
            await ctx.db.patch(f.runId, { reservationStatus: "consumed" });
        });
    let reply!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
        entered = resolve;
    });
    const network = vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (String(init?.body).includes('"documentary_control"')) {
            entered();
            await new Promise<void>((resolve) => {
                reply = resolve;
            });
            return fixtureExaminationReply(init, (contributions) =>
                scopedFixtureControl(
                    contributions,
                    contributions.map((c) => ({
                        contributionId: c.id,
                        conclusion: "supported",
                        permittedUse: "context_only",
                        diagnostic: "The passage describes the workflow.",
                    })),
                ),
            );
        }
        const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
        assert(preparation?.sourcesMission);
        const completion = JSON.stringify({
            kind: "complete",
            needs: preparation.sourcesMission.needs.map((need) => ({
                needId: need.id,
                gap: unexaminedGapDeclaration(),
                unperformed: ["Further research remains necessary."],
            })),
        });
        return String(init?.body).includes(SUBMIT_COMPLETION_TOOL)
            ? nativeToolReply(SUBMIT_COMPLETION_TOOL, completion)
            : providerFixtureResponse({
                  choices: [
                      {
                          index: 0,
                          message: { role: "assistant", content: completion },
                          finish_reason: "stop",
                      },
                  ],
                  usage: {
                      prompt_tokens: 10,
                      completion_tokens: 10,
                      total_tokens: 20,
                  },
              });
    });
    vi.stubGlobal("fetch", network);
    await dispatchFixtureOperation(f.t, {
        requestId: base.requestId,
        expectedGeneration: 4,
    });
    vi.advanceTimersByTime(1);
    const jobs = f.t.finishInProgressScheduledFunctions();
    await started;
    if (interruption === "analyst")
        await client(f).mutation(api.execution.researchControl.pause, {
            runId: f.runId,
            expectedGeneration: 4,
        });
    if (interruption === "withdrawn")
        await client(f).mutation(api.admin.withdrawDossier, {
            runId: f.runId,
            reason: "Withdraw the test dossier while its documentary examination is running.",
        });
    if (interruption === "cancelled")
        await client(f).mutation(api.workflowControls.cancel, {
            runId: f.runId,
        });
    await f.t.action(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
    });
    for (let i = 0; i < 20; i++)
        await f.t.action(async () => {
            await vi.advanceTimersByTimeAsync(10);
        });
    if (!interruption)
        expect((await f.read()).run).toMatchObject({
            executionStatus: "paused",
            pauseReason: "sources_time_limit",
        });
    const call = await f.t.run((ctx) => ctx.db.query("providerCalls").first());
    assert(call);
    expect(call.reportedCost).toBeUndefined();
    expect(await f.t.run((ctx) => ctx.db.get(base.requestId))).toMatchObject({
        status: "unknown",
    });
    return {
        ...f,
        requestId: base.requestId,
        network,
        call,
        async lateReply() {
            reply();
            await jobs;
            await f.settle(100);
        },
    };
}

test.each([
    "once",
    "alternative",
] as const)("an in-flight documentary control expires and %s settles without replay or late adoption", async (choice) => {
    const f = await expiredControl();
    await decideTimeLimit(f, choice);
    for (
        let i = 0;
        i < 1000 && (await f.read()).run?.executionStatus !== "idle";
        i++
    )
        await f.t.action(async () => {
            await vi.advanceTimersByTimeAsync(50);
        });
    expect(await f.t.run((ctx) => ctx.db.get(f.call._id))).toEqual(f.call);
    const beforeLate = await f.t.run((ctx) => ctx.db.get(f.requestId));
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
    expect(f.network).toHaveBeenCalledTimes(choice === "once" ? 2 : 1);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
    await f.lateReply();
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toEqual(beforeLate);
    const call = await f.t.run((ctx) => ctx.db.get(f.call._id));
    expect(call?.reportedCost).toBe(0.00001);
    expect(call?.dispatchOutcome).not.toBe("not_dispatched");
    if (choice === "once")
        expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
            status: "completed",
            outcome: { kind: "unavailable", code: "operation_outcome_unknown" },
        });
}, 60_000);

test.each([
    "analyst",
    "cancelled",
    "withdrawn",
] as const)("expiry preserves an existing %s stop during documentary control", async (interruption) => {
    const f = await expiredControl(interruption);
    const before = await f.read();
    expect(before.run?.pauseReason).not.toBe("sources_time_limit");
    if (interruption === "analyst")
        expect(before.run).toMatchObject({
            executionStatus: "paused",
            pauseReason: "analyst",
        });
    else expect(before.run?.executionStatus).toBe("cancelled");
    await f.lateReply();
    const after = await f.read();
    assert(before.run && after.run);
    const { sourcePreparationBudget: beforeBudget, ...beforeState } =
        before.run;
    const { sourcePreparationBudget: afterBudget, ...afterState } = after.run;
    expect(afterState).toEqual(beforeState);
    expect(beforeBudget?.reserved).toBe(1);
    if (interruption !== "withdrawn") expect(afterBudget?.reserved).toBe(0);
    else expect(afterState.withdrawnAt).toBeDefined();
    expect(f.network).toHaveBeenCalledTimes(1);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
}, 60_000);

test("an expired search with a declared unavailable outcome also notifies the research owner", async () => {
    const f = await seedWorkflowOwnedSources(60_000);
    vi.stubEnv("EXA_API_KEY", "offline-only");
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
        entered = resolve;
    });
    vi.stubGlobal("fetch", async () => {
        entered();
        await new Promise<void>((resolve) => {
            release = resolve;
        });
        return Response.json({ results: [] });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "search-at-deadline",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "workflow software",
            },
        },
    );
    await dispatchFixtureOperation(f.t, { requestId, expectedGeneration: 4 });
    vi.advanceTimersByTime(1);
    const jobs = f.t.finishInProgressScheduledFunctions();
    await started;
    await f.t.action(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
    });
    for (let i = 0; i < 20; i++)
        await f.t.action(async () => {
            await vi.advanceTimersByTimeAsync(10);
        });
    const beforeReply = await f.read();
    release();
    await jobs;
    expect(beforeReply.run).toMatchObject({
        executionStatus: "paused",
        pauseReason: "sources_time_limit",
    });
}, 60_000);

test("a late documentary reply leaves the time-limit decision pending until the analyst chooses", async () => {
    const f = await expiredControl();
    const before = await f.read();
    const request = await f.t.run((ctx) => ctx.db.get(f.requestId));
    const decision = await client(f).query(api.researchRuns.getMine, {
        runId: f.runId,
    });
    assert(decision.sourcesDecisionRequestId);
    await f.lateReply();
    const after = await f.read();
    assert(before.run && after.run);
    const { sourcePreparationBudget: _beforeBudget, ...beforeState } =
        before.run;
    const { sourcePreparationBudget: _afterBudget, ...afterState } = after.run;
    expect(afterState).toEqual(beforeState);
    expect(after.run).toMatchObject({
        executionStatus: "paused",
        pauseReason: "sources_time_limit",
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toEqual(request);
    expect(
        (await client(f).query(api.researchRuns.getMine, { runId: f.runId }))
            .sourcesDecisionRequestId,
    ).toBe(decision.sourcesDecisionRequestId);
    expect(f.network).toHaveBeenCalledTimes(1);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
}, 60_000);

/** The Sources agent requests a control whose provider call is cut off by the window, before or after its operation expires. */
async function agentControlCutOff(first: "expiry" | "cut-off") {
    const lagMs = 1_000;
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(
            () =>
                controller.abort(
                    new DOMException("Authority expired", "TimeoutError"),
                ),
            first === "expiry" ? ms + lagMs : ms,
        );
        return controller.signal;
    });
    const base = await documentaryControlFixture("context");
    const f = await seedWorkflowOwnedSources(60_000, base);
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, {
            definitionVersion: currentVersions.sources_v1,
        }),
    );
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    const completion = JSON.stringify({
        kind: "complete",
        needs: preparation.sourcesMission.needs.map((need) => ({
            needId: need.id,
            gap: unexaminedGapDeclaration(),
            unperformed: ["Further research remains necessary."],
        })),
    });
    const { kind, expectedTaskId: _unqualified, ...submission } = base.input;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
        entered = resolve;
    });
    const agentCalls: string[] = [];
    const controls = vi.fn();
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body);
        if (body.includes('"documentary_control"')) {
            controls();
            entered();
            return new Promise<Response>((_resolve, reject) =>
                init?.signal?.addEventListener(
                    "abort",
                    () => reject(init.signal?.reason),
                    { once: true },
                ),
            );
        }
        agentCalls.push(body);
        return agentCalls.length === 1
            ? nativeToolReply(kind, submission)
            : nativeToolReply(SUBMIT_COMPLETION_TOOL, completion);
    });
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    const running = f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        10_000,
    );
    await started;
    const readControl = () =>
        f.t.run(async (ctx) =>
            (
                await ctx.db
                    .query("agentOperationRequests")
                    .withIndex("by_mission_and_status", (q) =>
                        q.eq("missionId", f.missionId),
                    )
                    .collect()
            ).find((request) => request.input.kind === kind),
        );
    if (first === "cut-off") {
        const control = await readControl();
        await f.t.run(async (ctx) => {
            assert(control?.expiryJobId && control.deadlineAt);
            await ctx.scheduler.cancel(control.expiryJobId);
            await ctx.db.patch(control._id, {
                expiryJobId: await ctx.scheduler.runAt(
                    control.deadlineAt + lagMs,
                    internal.execution.operations.expire,
                    {
                        requestId: control._id,
                        expectedGeneration: control.expectedGeneration,
                    },
                ),
            });
        });
    }
    await f.t.action(async () => {
        await vi.advanceTimersByTimeAsync(62_000);
    });
    await running;
    return { ...f, agentCalls, controls, readControl };
}

test.each([
    ["expiry", "once"],
    ["expiry", "alternative"],
    ["cut-off", "once"],
    ["cut-off", "alternative"],
] as const)(
    "a control requested by the agent and ended by the window, %s first, leaves a working %s decision",
    async (first, choice) => {
        const f = await agentControlCutOff(first);
        expect((await f.readControl())?.status).toBe(
            first === "expiry" ? "unknown" : "observed",
        );
        expect((await f.read()).run).toMatchObject({
            executionStatus: "paused",
            pauseReason: "sources_time_limit",
        });
        await decideTimeLimit(f, choice);
        await f.settle(300);
        expect((await f.read()).run).toMatchObject({
            lifecycleState: "sources_prepared",
            executionStatus: "idle",
        });
        expect(f.controls).toHaveBeenCalledTimes(1);
        expect(f.agentCalls).toHaveLength(choice === "once" ? 2 : 1);
        if (choice === "once") {
            const messages: { role: string; content: string }[] = JSON.parse(
                f.agentCalls[1] ?? "",
            ).messages;
            expect(
                messages.find((message) => message.role === "tool")?.content,
            ).toContain('"kind":"unavailable"');
        }
    },
    60_000,
);
