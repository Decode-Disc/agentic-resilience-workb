// biome-ignore assist/source/organizeImports: the control fixtures must stay first to register the DNS mock
import { parallelControlsFixture } from "@/__tests__/setup/parallel-controls";

import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { assert, expect, test, vi } from "vitest";
import workflowTest from "@/__tests__/convex/workflows/workflow-test-register.js";
import {
    documentaryReply,
    providerFixtureResponse,
} from "@/__tests__/setup/model-stream";
import {
    claimFixtureOperation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    client,
    decideTimeLimit,
    frameSourcesRun,
    seedTimeLimitConversation,
} from "@/__tests__/setup/sources-time-limit";

const TIMEOUT_MS = 60_000;
/** Captured before any test installs fake timers: lets real promises settle without moving the simulated clock. */
const wallTimeout = globalThis.setTimeout.bind(globalThis);

/** Waits for a persisted condition. A zero step leaves every scheduled function, including the rebind, unrun. */
async function until(done: () => Promise<boolean>, simulatedStepMs = 0) {
    for (let step = 0; step < 600; step++) {
        if (await done()) return;
        if (simulatedStepMs) await vi.advanceTimersByTimeAsync(simulatedStepMs);
        await new Promise<void>((resolve) => {
            wallTimeout(() => resolve(), 5);
        });
    }
    assert.fail("The expected persisted state was not reached");
}

/** A paid, finished reply that no control can be read from, so its attempt stays unresolved. */
function unusableReply() {
    return providerFixtureResponse({
        id: "offline-unusable",
        model: "z-ai/glm-5.3-flash",
        choices: [
            {
                index: 0,
                message: { role: "assistant", content: "{}" },
                finish_reason: "stop",
            },
        ],
        usage: {
            prompt_tokens: 10,
            completion_tokens: 10,
            total_tokens: 20,
            cost: 0.00001,
        },
    });
}

/** Starts `count` documentary controls whose paid provider answers are held until the test releases them. */
async function controlsInFlight(
    count = 1,
    prepare: (
        f: Awaited<ReturnType<typeof parallelControlsFixture>>,
    ) => Promise<void> = async () => {},
) {
    const f = await parallelControlsFixture(count);
    await frameSourcesRun(f);
    await prepare(f);
    const held: ((reply: typeof documentaryReply) => void)[] = [];
    const paid = vi.fn();
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        // The agent's own turns never answer: only the controls' replies are under test.
        if (JSON.parse(String(init?.body)).tools?.length)
            return new Promise<Response>(() => {});
        paid();
        const reply = await new Promise<typeof documentaryReply>((resolve) =>
            held.push(resolve),
        );
        return reply(init);
    });
    await f.t.run(async (ctx) => {
        // The agent turn queued by the fixture is not the one being interrupted.
        for (const job of await ctx.db.system
            .query("_scheduled_functions")
            .collect())
            if (job.name.includes("piWorker") && job.state.kind === "pending")
                await ctx.scheduler.cancel(job._id);
    });
    const requestIds: Id<"agentOperationRequests">[] = [];
    for (const [index, document] of f.documents.entries()) {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause: `control-${index}`,
                input: {
                    kind: "submit_documentary_qualification",
                    expectedTaskId: null,
                    ...JSON.parse(f.qualify(document, index + 1).rawArgs),
                },
            },
        );
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        });
        requestIds.push(requestId);
    }
    await until(async () => held.length === count, 1);

    const requests = () =>
        f.t.run(async (ctx) =>
            Promise.all(
                requestIds.map(async (id) => {
                    const request = await ctx.db.get(id);
                    assert(request);
                    return request;
                }),
            ),
        );
    const run = async () => {
        const current = await f.t.run((ctx) => ctx.db.get(f.runId));
        assert(current);
        return current;
    };
    return {
        ...f,
        paid,
        requestIds,
        requests,
        run,
        /** Holds the mission's worker lease, which the worker failure path requires. */
        async holdWorker() {
            const { writer, generation, holdsLease } = await f.t.run(
                async (ctx) => {
                    const mission = await ctx.db.get(f.missionId);
                    assert(mission);
                    const writer =
                        mission.piActiveWriter ?? "interrupted-writer";
                    if (!mission.piActiveWriter)
                        await ctx.db.patch(mission._id, {
                            piActiveWriter: writer,
                        });
                    return {
                        writer,
                        generation: mission.generation,
                        holdsLease: !!mission.piActiveWriter,
                    };
                },
            );
            if (!holdsLease)
                await f.t.mutation(internal.execution.piStore.claim, {
                    missionId: f.missionId,
                    expectedGeneration: generation,
                    writer,
                });
            return { writer, expectedGeneration: generation };
        },
        /** The real worker failure path: the mission is blocked while the controls stay in flight. */
        async stopWorker(
            error: string,
            lease?: { writer: string; expectedGeneration: number },
        ) {
            await f.t.mutation(internal.execution.piControl.closeWorker, {
                missionId: f.missionId,
                ...(lease ?? (await this.holdWorker())),
                error,
            });
        },
        async interrupt() {
            await this.stopWorker("execution_interrupted");
            expect(await run()).toMatchObject({
                executionStatus: "paused",
                pauseReason: "execution_interrupted",
            });
        },
        async resume() {
            return f.t
                .withIdentity({ subject: f.userId })
                .mutation(api.execution.researchControl.resume, {
                    runId: f.runId,
                    expectedGeneration: (await run()).executionGeneration,
                });
        },
        /** Releases the held answers and waits until none of the controls is still running its paid call. */
        async answer(reply: typeof documentaryReply = documentaryReply) {
            for (const release of held.splice(0)) release(reply);
            await until(async () =>
                (await requests()).every(
                    (request) =>
                        request.scheduledExecution?.phase !== "running",
                ),
            );
        },
        rebound: (generation: number) =>
            until(
                async () =>
                    (await requests()).every(
                        (request) => request.adoptionGeneration === generation,
                    ),
                10,
            ),
        completed: () =>
            until(
                async () =>
                    (await requests()).every(
                        (request) => request.status === "completed",
                    ),
                10,
            ),
    };
}

type InFlight = Awaited<ReturnType<typeof controlsInFlight>>;

/** Every paid answer is adopted once: retained, qualified and visible to the agent as a success. */
async function expectAdopted(f: InFlight, generation: number) {
    await f.completed();
    const count = f.requestIds.length;
    const saved = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        calls: (await ctx.db.query("providerCalls").collect()).filter(
            (call) => call.operation === "source_documentary_control",
        ),
    }));
    expect(f.paid).toHaveBeenCalledTimes(count);
    expect(saved.calls.map((call) => call.status)).toEqual(
        Array(count).fill("succeeded"),
    );
    expect(saved.preparation?.sourcesMission?.qualifications).toHaveLength(
        count,
    );
    for (const requestId of f.requestIds) {
        expect(
            await claimFixtureOperation(f.t, {
                requestId,
                expectedGeneration: generation,
            }),
        ).toMatchObject({ kind: "outcome", outcome: { kind: "success" } });
    }
    for (const request of await f.requests())
        expect(request).not.toHaveProperty("adoptionRefusalCode");
}

test(
    "an answer paid during the interruption is adopted after Resume without a second call",
    async () => {
        const f = await controlsInFlight();
        await f.interrupt();
        await f.answer();
        expect((await f.requests())[0]).not.toHaveProperty("outcome");
        await expectAdopted(f, await f.resume());
    },
    TIMEOUT_MS,
);

test(
    "a check suspended on its provider is shown waiting, with no running time, once research resumes",
    async () => {
        const f = await controlsInFlight();
        const step = async () => {
            const { sourcesWork } = await client(f).query(
                api.workbench.snapshot,
                { runId: f.runId },
            );
            return sourcesWork?.operations.find(
                ({ id }) => id === f.requestIds[0],
            )?.documentStep;
        };
        const [request] = await f.requests();
        assert(request?.scheduledExecution?.phase === "running");
        const working = {
            sourceId: f.documents[0]?.sourceId,
            step: "checking",
        };
        expect(await step()).toEqual({
            ...working,
            startedAt: request.scheduledExecution.startedAt,
        });
        await f.interrupt();
        vi.setSystemTime(Date.now() + 600_000);
        await f.answer(unusableReply);
        await f.resume();
        expect((await f.requests())[0]?.scheduledExecution?.phase).toBe(
            "waiting_provider",
        );
        expect(await step()).toEqual(working);
    },
    TIMEOUT_MS,
);

test(
    "an answer arriving after the resumed generation rebound the control is adopted",
    async () => {
        const f = await controlsInFlight();
        await f.interrupt();
        const generation = await f.resume();
        await f.rebound(generation);
        expect((await f.requests())[0]?.scheduledExecution?.phase).toBe(
            "running",
        );
        await f.answer();
        await expectAdopted(f, generation);
    },
    TIMEOUT_MS,
);

test(
    "an answer arriving after Resume but before the rebind is adopted",
    async () => {
        const f = await controlsInFlight();
        await f.interrupt();
        const generation = await f.resume();
        await f.answer();
        expect((await f.requests())[0]).not.toHaveProperty(
            "adoptionGeneration",
        );
        await expectAdopted(f, generation);
    },
    TIMEOUT_MS,
);

test(
    "three controls in flight at the interruption are all adopted, each paid once",
    async () => {
        const f = await controlsInFlight(3);
        await f.interrupt();
        await f.answer();
        await expectAdopted(f, await f.resume());
    },
    TIMEOUT_MS,
);

test.each(["paused", "resumed"] as const)(
    "a second interruption keeps the paid answer when it arrives while %s",
    async (arrival) => {
        const f = await controlsInFlight();
        await f.interrupt();
        await f.rebound(await f.resume());
        await f.interrupt();
        if (arrival === "paused") await f.answer();
        const generation = await f.resume();
        if (arrival === "resumed") await f.answer();
        await expectAdopted(f, generation);
    },
    TIMEOUT_MS,
);

/** Controls in flight on a dossier that has the conversation its pauses and decisions are reported in. */
function controlsWithWorkflow(count = 1) {
    return controlsInFlight(count, async (fixture) => {
        workflowTest.register(fixture.t);
        await seedTimeLimitConversation(fixture);
    });
}

/** The analyst uses the prepared material instead of resuming, while the dossier's workflow waits for the mission. */
async function requestSettlement(f: InFlight) {
    const { executionGeneration } = await f.run();
    await f.t.run(async (ctx) => {
        const { workflow } = await import("@convex/workflow");
        await ctx.db.patch(f.runId, {
            workflowId: await workflow.start(
                ctx,
                internal.researchWorkflow.run,
                {
                    runId: f.runId,
                    executionGeneration,
                    controlled: true,
                    reattachSources: { preparationId: f.preparationId },
                },
            ),
        });
    });
    await until(
        async () =>
            !!(await f.t.run((ctx) => ctx.db.get(f.missionId)))
                ?.completionEventId,
        10,
    );
    await client(f).mutation(api.execution.approvals.usePreparedSources, {
        runId: f.runId,
        expectedGeneration: executionGeneration,
    });
}

/** The handoff completed with nothing adopted, nothing left engaged and no further provider call. */
async function handedOff(f: InFlight) {
    await until(
        async () => (await f.run()).lifecycleState === "sources_prepared",
        10,
    );
    expect(await f.run()).toMatchObject({ executionStatus: "idle" });
    const saved = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        requests: await ctx.db.query("agentOperationRequests").collect(),
        calls: (await ctx.db.query("providerCalls").collect()).filter(
            (call) => call.operation === "source_documentary_control",
        ),
    }));
    expect(saved.preparation?.sourcesMission?.result).toBeDefined();
    expect(saved.preparation?.sourcesMission?.qualifications).toEqual([]);
    expect(
        saved.requests.filter((request) =>
            ["running", "waiting"].includes(request.status),
        ),
    ).toEqual([]);
    expect(f.paid).toHaveBeenCalledTimes(f.requestIds.length);
    expect(saved.calls).toHaveLength(f.requestIds.length);
    return saved;
}

/** A parked call is closed with what its suspension reports, and neither its wake nor its expiry stays scheduled. */
async function expectClosedAtSettlement(f: InFlight) {
    for (const request of await f.requests()) {
        expect(request).toMatchObject({
            status: "completed",
            outcome: { kind: "unavailable", code: "execution_interrupted" },
            scheduledExecution: { phase: "finished" },
        });
        const expiryJobId = request.expiryJobId;
        assert(expiryJobId);
        expect(
            (await f.t.run((ctx) => ctx.db.system.get(expiryJobId)))?.state
                .kind,
        ).toBe("canceled");
    }
}

test.each([1, 3])(
    "settling instead of resuming closes %i parked paid answers and hands off",
    async (count) => {
        const f = await controlsWithWorkflow(count);
        await f.interrupt();
        await f.answer();
        await requestSettlement(f);
        const saved = await handedOff(f);
        await expectClosedAtSettlement(f);
        expect(saved.calls.map((call) => call.status)).toEqual(
            Array(count).fill("succeeded"),
        );
    },
    TIMEOUT_MS,
);

test.each([
    ["adoptable", documentaryReply],
    ["unusable", unusableReply],
] as const)(
    "a settlement requested while a control is in flight hands off once its %s answer arrives",
    async (_answer, reply) => {
        const f = await controlsWithWorkflow();
        await f.interrupt();
        await requestSettlement(f);
        for (let step = 0; step < 20; step++)
            await vi.advanceTimersByTimeAsync(10);
        expect(await f.run()).toMatchObject({
            lifecycleState: "discovering_sources",
        });
        await f.answer(reply);
        await handedOff(f);
        const [request] = await f.requests();
        expect(request?.outcome).toMatchObject({
            kind: "unavailable",
            code: "execution_interrupted",
        });
    },
    TIMEOUT_MS,
);

test(
    "settling an analyst pause closes its unresolved provider attempt and hands off",
    async () => {
        const f = await controlsWithWorkflow();
        await client(f).mutation(api.execution.researchControl.pause, {
            runId: f.runId,
            expectedGeneration: 4,
        });
        await f.answer(unusableReply);
        expect(await f.run()).toMatchObject({
            executionStatus: "paused",
            pauseReason: "analyst",
        });
        await requestSettlement(f);
        await handedOff(f);
        await expectClosedAtSettlement(f);
    },
    TIMEOUT_MS,
);

test(
    "a renewed window reports an answer paid during the time-limit pause at its own deadline",
    async () => {
        const f = await controlsWithWorkflow();
        const lease = await f.holdWorker();
        // The clock passes the window while the operation's expiry is still pending in the scheduler.
        vi.setSystemTime(Date.now() + 3_600_001);
        await f.stopWorker("execution_deadline", lease);
        await f.t.mutation(internal.execution.handoffs.finishChild, {
            missionId: f.missionId,
        });
        expect(await f.run()).toMatchObject({
            executionStatus: "paused",
            pauseReason: "sources_time_limit",
        });
        await f.answer();
        expect((await f.requests())[0]).toMatchObject({
            status: "waiting",
            scheduledExecution: { phase: "waiting_provider" },
        });
        await decideTimeLimit(f, "once");
        await until(
            async () => (await f.requests())[0]?.status !== "waiting",
            10,
        );
        expect((await f.requests())[0]?.outcome).toMatchObject({
            kind: "unavailable",
            code: "execution_deadline",
        });
        expect(await f.run()).toMatchObject({ executionStatus: "running" });
        expect(
            await f.t.run((ctx) => ctx.db.get(f.missionId)),
        ).not.toMatchObject({ status: "blocked" });
        expect(f.paid).toHaveBeenCalledTimes(1);
    },
    TIMEOUT_MS,
);

test(
    "a window that ends before the analyst decides loses the paid answer and still hands off",
    async () => {
        const f = await controlsWithWorkflow();
        await f.interrupt();
        await f.answer();
        await vi.advanceTimersByTimeAsync(3_700_000);
        await requestSettlement(f);
        await handedOff(f);
        const [request] = await f.requests();
        expect(request?.outcome?.kind).not.toBe("success");
    },
    TIMEOUT_MS,
);
