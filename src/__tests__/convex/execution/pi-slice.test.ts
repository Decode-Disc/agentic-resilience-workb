import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { conversationValidationDefinition } from "@convex/domain/conversationValidation";
import { runPiMission } from "@convex/integrations/piMission";
import {
    NATIVE_WORKER_POLICY,
    nodeActionGenerationDeadline,
    PI_IN_SLICE_POLL_INTERVAL_MS,
    PI_IN_SLICE_WAIT_MS,
    PI_OPERATION_WAIT_POLL_MS,
    PI_SESSION_LEASE_MS,
    PI_WORKER_SLICE_MS,
} from "@convex/resourcePolicy";
import { getFunctionName } from "convex/server";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedConversation } from "@/__tests__/setup/agent-harness";
import { advanceRunningWorker } from "@/__tests__/setup/worker-clock";

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

/** A simulated mission whose model first calls one operation, then completes. */
async function slicedMission(operation: { name: string; inputJson: string }) {
    vi.useFakeTimers();
    const f = await seedConversation(true);
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        text: "Check the request",
        delivery: "queue",
        requestKey: "slice",
    });
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "conversation_validation_v1",
            scope: { kind: "conversation_validation_v1" },
            simulation: true,
        },
    );
    assert(active);
    const { missionId } = active;
    let operated = false;
    vi.spyOn(conversationValidationDefinition, "simulate").mockImplementation(
        () => ({
            kind: "operations",
            requests: [
                !operated
                    ? { callId: "slice-operation", ...operation }
                    : {
                          callId: "slice-completion",
                          name: "submit_completion",
                          inputJson:
                              '{"kind":"complete","text":"The request was checked."}',
                      },
            ],
        }),
    );
    const scope = { missionId, expectedGeneration: 1 };
    /** Runs one worker that already holds the session, observing its calls. */
    const runClaimedWorker = async (
        writer: string,
        after: (name: string) => void | Promise<void> = () => {},
        /** Stops the process after the matching mutation: nothing later is persisted. */
        stopAfter: (
            name: string,
            args: unknown,
            ctx: ActionCtx,
        ) => Promise<boolean> = async () => false,
        /** Runs before each call, for changes made while the worker is at work. */
        before: (name: string) => Promise<void> = async () => {},
    ) => {
        const calls: string[] = [];
        await f.t.action((ctx) => {
            let stopped = false;
            const mutate: ActionCtx["runQuery"] = async (
                reference,
                ...args
            ) => {
                if (stopped) throw new Error("worker_process_stopped");
                const run = ctx.runMutation as ActionCtx["runQuery"];
                const result = await run(reference, ...args);
                if (await stopAfter(getFunctionName(reference), args[0], ctx)) {
                    stopped = true;
                    throw new Error("worker_process_stopped");
                }
                return result;
            };
            const observed =
                (run: ActionCtx["runQuery"]) =>
                async (
                    reference: Parameters<ActionCtx["runQuery"]>[0],
                    ...args: unknown[]
                ) => {
                    const name = getFunctionName(reference);
                    calls.push(name);
                    await before(name);
                    const result = await run(reference, ...(args as [never]));
                    if (name === executeLocal || name === dispatch)
                        operated = true;
                    await after(name);
                    return result;
                };
            return runPiMission(
                {
                    ...ctx,
                    runQuery: observed(ctx.runQuery) as ActionCtx["runQuery"],
                    runMutation: observed(mutate) as ActionCtx["runMutation"],
                    runAction: observed(
                        ctx.runAction as ActionCtx["runQuery"],
                    ) as ActionCtx["runAction"],
                },
                scope,
                writer,
                nodeActionGenerationDeadline(Date.now()),
            );
        });
        return calls;
    };
    /** Admits the scheduled wake and runs one worker. */
    const runWorker = async (
        ...[writer, ...observers]: Parameters<typeof runClaimedWorker>
    ) => {
        const mission = await f.t.run((ctx) => ctx.db.get(missionId));
        assert(mission?.piWakeToken);
        expect(
            await f.t.mutation(internal.execution.piControl.prepare, {
                ...scope,
                writer,
                token: mission.piWakeToken,
            }),
        ).toBe(true);
        return runClaimedWorker(writer, ...observers);
    };
    const persisted = () =>
        f.t.run(async (ctx) => ({
            mission: await ctx.db.get(missionId),
            invocations: await ctx.db.query("agentInvocations").collect(),
            requests: await ctx.db.query("agentOperationRequests").collect(),
            providerCalls: await ctx.db.query("providerCalls").collect(),
        }));
    return { ...f, scope, missionId, runWorker, runClaimedWorker, persisted };
}

const executeLocal = getFunctionName(
    internal.execution.operations.executeLocal,
);
const dispatch = getFunctionName(internal.execution.operations.dispatch);
const admission = getFunctionName(internal.execution.invocations.begin);
const wakeStatus = getFunctionName(
    internal.execution.piControl.operationWakeStatus,
);
const finish = getFunctionName(internal.execution.invocations.finish);

test("an elapsed slice starts no further generation and the next worker completes without repeating the operation", async () => {
    const f = await slicedMission({
        name: "consult_run_state",
        inputJson: "{}",
    });

    const first = await f.runWorker("first-slice", async (name) => {
        if (name === executeLocal)
            await advanceRunningWorker(PI_WORKER_SLICE_MS + 1);
    });

    expect(first.filter((name) => name === executeLocal)).toHaveLength(1);
    expect(first.filter((name) => name === admission)).toHaveLength(1);
    const yielded = await f.persisted();
    expect(yielded.invocations).toHaveLength(1);
    expect(yielded.providerCalls).toEqual([]);
    expect(yielded.mission?.status).toBe("ready");
    expect(yielded.mission?.blockCode).toBeUndefined();
    expect(yielded.mission?.piActiveWriter).toBeUndefined();
    expect(yielded.mission?.piWakeAt).toBe(
        Date.now() + NATIVE_WORKER_POLICY.resumeDelayMs,
    );

    vi.setSystemTime(Date.now() + NATIVE_WORKER_POLICY.resumeDelayMs);
    const second = await f.runWorker("second-slice");

    expect(second.filter((name) => name === executeLocal)).toEqual([]);
    expect(second.filter((name) => name === admission)).toHaveLength(1);
    const completed = await f.persisted();
    expect(completed.mission?.status).toBe("completed");
    expect(completed.invocations).toHaveLength(2);
    expect(completed.requests.map((request) => request.input.kind)).toEqual([
        "consult_run_state",
    ]);
});

test("an operation that settles after thirty seconds is adopted by the worker that waited for it", async () => {
    const f = await slicedMission({
        name: "wait_fixture_result",
        inputJson: '{"value":7}',
    });
    let checks = 0;
    const calls = await f.runWorker(
        "waiting-worker",
        (name) => {
            if (name !== wakeStatus || checks !== 1) return;
            // Measured documentary controls lasted ten seconds or more, most of them under thirty.
            vi.setSystemTime(Date.now() + 30_000);
            void vi.advanceTimersByTimeAsync(PI_IN_SLICE_POLL_INTERVAL_MS);
        },
        async () => false,
        async (name) => {
            if (name !== wakeStatus || ++checks !== 2) return;
            const [waiting] = (await f.persisted()).requests;
            assert(waiting);
            await f.t.mutation(
                internal.domain.conversationValidation.completeDeferred,
                { requestId: waiting._id, expectedGeneration: 1 },
            );
        },
    );

    expect(calls.filter((name) => name === admission)).toHaveLength(2);
    const completed = await f.persisted();
    expect(completed.mission?.status).toBe("completed");
    expect(completed.requests).toEqual([
        expect.objectContaining({
            outcome: { kind: "success", valueJson: '{"value":14}' },
        }),
    ]);
});

test("an operation still waiting after the brief wait yields the worker until the next poll", async () => {
    const f = await slicedMission({
        name: "wait_fixture_result",
        inputJson: '{"value":7}',
    });

    const first = await f.runWorker("first-slice", (name) => {
        if (name === wakeStatus)
            vi.setSystemTime(Date.now() + PI_IN_SLICE_WAIT_MS);
    });

    expect(first.filter((name) => name === admission)).toHaveLength(1);
    const yielded = await f.persisted();
    expect(yielded.invocations).toHaveLength(1);
    expect(yielded.mission?.status).toBe("waiting");
    expect(yielded.mission?.blockCode).toBeUndefined();
    expect(yielded.mission?.piWakeAt).toBe(
        Date.now() + PI_OPERATION_WAIT_POLL_MS,
    );
    expect(yielded.requests).toEqual([
        expect.objectContaining({ status: "waiting" }),
    ]);
    const [waiting] = yielded.requests;
    assert(waiting);

    await f.t.mutation(
        internal.domain.conversationValidation.completeDeferred,
        { requestId: waiting._id, expectedGeneration: 1 },
    );
    await f.runWorker("second-slice");

    // The resumed durable wait reads the retained result; no second operation is admitted.
    const completed = await f.persisted();
    expect(completed.mission?.status).toBe("completed");
    expect(completed.requests).toEqual([
        expect.objectContaining({
            _id: waiting._id,
            outcome: { kind: "success", valueJson: '{"value":14}' },
        }),
    ]);
});

test("a reopened worker does not adopt a preparation that was retired before it stopped", async () => {
    const f = await slicedMission({
        name: "consult_run_state",
        inputJson: "{}",
    });

    // The preparation is retired through the production transitions, then the process stops.
    await expect(
        f.runWorker(
            "stopped-worker",
            () => {},
            async (name, args, ctx) => {
                if (name !== admission) return false;
                const { piLease, expectedGeneration } = args as {
                    piLease: {
                        sessionId: Id<"piSessions">;
                        writer: string;
                        epoch: number;
                    };
                    expectedGeneration: number;
                };
                const [admitted] = (await f.persisted()).invocations;
                assert(admitted);
                const invocation = {
                    invocationId: admitted._id,
                    expectedGeneration,
                };
                await ctx.runMutation(
                    internal.execution.invocations.retainOutput,
                    {
                        ...invocation,
                        piLease,
                        responseJson: JSON.stringify({
                            kind: "blocked",
                            code: "native_input_changed",
                        }),
                    },
                );
                await ctx.runMutation(
                    internal.execution.piControl.retireForRepreparation,
                    invocation,
                );
                return true;
            },
        ),
    ).rejects.toThrow("worker_process_stopped");

    const [retired] = (await f.persisted()).invocations;
    assert(retired);
    expect(retired).toMatchObject({
        status: "returned",
        blockCode: "native_input_changed",
    });

    vi.setSystemTime(Date.now() + PI_SESSION_LEASE_MS + 1);
    await f.t.mutation(internal.execution.piStore.claim, {
        ...f.scope,
        writer: "reopened-worker",
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { piActiveWriter: "reopened-worker" }),
    );
    const finished: unknown[] = [];
    await f.runClaimedWorker(
        "reopened-worker",
        () => {},
        async (name, args) => {
            if (name === finish)
                finished.push(
                    (args as { invocationId?: unknown }).invocationId,
                );
            return false;
        },
    );

    // The next preparation is admitted as a new invocation; the retired one stays as it was.
    const completed = await f.persisted();
    expect(completed.mission?.status).toBe("completed");
    expect(completed.invocations[0]).toEqual(retired);
    expect(finished).not.toContain(retired._id);
    expect(finished.length).toBeGreaterThan(0);
    expect(completed.providerCalls).toEqual([]);
});

test("a worker that stopped after receiving a reply reuses it without calling the model again", async () => {
    const f = await slicedMission({
        name: "consult_run_state",
        inputJson: "{}",
    });
    const retainOutput = getFunctionName(
        internal.execution.invocationLifecycle.retainOutput,
    );
    await expect(
        f.runWorker(
            "stopped-worker",
            () => {},
            async (name) => name === retainOutput,
        ),
    ).rejects.toThrow("worker_process_stopped");
    const [received] = (await f.persisted()).invocations;
    assert(received?.receivedOutputJson);

    vi.setSystemTime(Date.now() + PI_SESSION_LEASE_MS + 1);
    await f.t.mutation(internal.execution.piStore.claim, {
        ...f.scope,
        writer: "reopened-worker",
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { piActiveWriter: "reopened-worker" }),
    );
    const resumed = await f.runClaimedWorker("reopened-worker");

    const completed = await f.persisted();
    expect(completed.mission?.status).toBe("completed");
    // Only the completion turn reached the model; the received reply ran its operation once.
    expect(
        resumed.filter(
            (name) =>
                name ===
                getFunctionName(
                    internal.execution.invocationLifecycle.forExecutionBundle,
                ),
        ),
    ).toHaveLength(1);
    expect(completed.invocations).toHaveLength(2);
    expect(completed.requests).toHaveLength(1);
    expect(completed.providerCalls).toEqual([]);
});
