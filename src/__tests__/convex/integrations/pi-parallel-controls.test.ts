import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sourcesDefinition } from "@convex/domain/sourcesAgent";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { createPiMissionTools } from "@convex/integrations/piMissionTools";
import { createPiRetainedOperations } from "@convex/integrations/piRetainedOperations";
import { MAX_CONCURRENT_DOCUMENTARY_CONTROLS } from "@convex/resourcePolicy";
import { assert, describe, expect, test, vi } from "vitest";

type OperationOutcome = NonNullable<Doc<"agentOperationRequests">["outcome"]>;
type ToolContext = Parameters<
    ReturnType<typeof createPiRetainedOperations>["resultText"]
>[2];
type TestAgentDefinition = Parameters<
    typeof createPiRetainedOperations
>[0]["definition"];

const reqId = (n: number) => `req-${n}` as Id<"agentOperationRequests">;
const srcId = (n: number) => `src-${n}` as Id<"sources">;
const capId = (n: number) => `cap-${n}` as Id<"sourceCaptures">;
const missionId = "mission-1" as Id<"agentMissions">;

function makeQualificationRequest(
    n: number,
    sourceNum = n,
    captureNum = n,
    status: Doc<"agentOperationRequests">["status"] = "pending",
) {
    return {
        _id: reqId(n),
        status,
        input: {
            kind: "submit_documentary_qualification" as const,
            sourceId: srcId(sourceNum),
            captureId: capId(captureNum),
            expectedTaskId: null,
            producer: { state: "not_established" as const },
            changes: [],
        },
    } as unknown as Doc<"agentOperationRequests">;
}

function makeCheckRequest(
    n: number,
    sourceNum = n,
    status: Doc<"agentOperationRequests">["status"] = "pending",
) {
    return {
        _id: reqId(n),
        status,
        input: {
            kind: "request_documentary_check" as const,
            needId: "common-context",
            sourceId: srcId(sourceNum),
            proposition: `Proposition ${n}`,
            evidence: [],
        },
    } as unknown as Doc<"agentOperationRequests">;
}

const fakePiLease = {
    sessionId: "s" as Id<"piSessions">,
    writer: "w",
    epoch: 1,
};

function fakeToolContext(abortSignal?: AbortSignal): ToolContext {
    return { abortSignal } as unknown as ToolContext;
}

function makeFakeSlice(): Parameters<
    typeof createPiRetainedOperations
>[0]["slice"] {
    const controller = new AbortController();
    return {
        signal: controller.signal,
        context: { abortSignal: controller.signal } as unknown as ToolContext,
        waitUntil: (ms: number) => Date.now() + ms,
        resumeAfter: vi.fn(),
        sleepUntil: vi.fn(),
    } as unknown as Parameters<typeof createPiRetainedOperations>[0]["slice"];
}

const minimalDefinition = {
    id: "sources_v1",
    version: 1,
    operations: sourcesDefinition.operations,
} as unknown as TestAgentDefinition;

const fakeApi = {
    taskId: 1,
    memo: vi.fn(async () => undefined),
    createTask: vi.fn(async () => 1),
    waitForTask: vi.fn(async () => ({
        state: { outcome: { status: "completed", result: "{}" } },
    })),
};

/** The execution mode of every tool a mission of this agent installs in Pi, as the worker builds them. */
async function installedExecutionModes(
    id: Parameters<typeof getAgentDefinition>[0],
) {
    const install = vi.fn();
    await createPiMissionTools({
        definition: getAgentDefinition(id),
        registry: { install },
        extension: { name: "test" },
        slice: makeFakeSlice(),
    } as unknown as Parameters<typeof createPiMissionTools>[0]);
    const tools: { name: string; executionMode?: string }[] =
        install.mock.calls[0]?.[0].tools ?? [];
    const named = (mode: string) =>
        tools
            .filter((tool) => tool.executionMode === mode)
            .map((tool) => tool.name)
            .sort();
    return { parallel: named("parallel"), sequential: named("sequential") };
}

describe("the execution mode of the tools a mission installs", () => {
    test("runs the Source researcher's reads and documentary controls in parallel, never saved-material indexing or completion", async () => {
        const modes = await installedExecutionModes("sources_v1");
        expect(modes.parallel).toEqual([
            "consult_conversation",
            "consult_mission_state",
            "consult_run_state",
            "request_documentary_check",
            "submit_documentary_qualification",
        ]);
        expect(modes.sequential).toEqual(
            expect.arrayContaining([
                "discover_sources_for_need",
                "read_in_context",
                "search_available_material",
                "submit_completion",
            ]),
        );
    });

    test("runs the Research partner's reads in parallel and none of its effects", async () => {
        const modes = await installedExecutionModes("workbench_v1");
        expect(modes.parallel).toEqual([
            "consult_conversation",
            "consult_mission_state",
            "consult_prepared_material",
            "consult_run_state",
        ]);
        expect(modes.sequential).toEqual(
            expect.arrayContaining(["adjust_framing", "control_research"]),
        );
    });
});

describe("createPiRetainedOperations bounded parallel queue and drain pipelining", () => {
    test("queues 5 concurrent independent controls at MAX_CONCURRENT_DOCUMENTARY_CONTROLS and wakes #4 and #5 as slots free", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const gates = new Map<string, () => void>();
        const started: string[] = [];

        const ctx = {
            runAction: vi.fn(
                async (
                    _fn: unknown,
                    args: { requestId: Id<"agentOperationRequests"> },
                ): Promise<OperationOutcome> => {
                    started.push(args.requestId);
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    await new Promise<void>((resolve) => {
                        gates.set(args.requestId, resolve);
                    });
                    inFlight -= 1;
                    return {
                        kind: "success",
                        valueJson: JSON.stringify({ ok: true }),
                    };
                },
            ),
            runQuery: vi.fn(),
            runMutation: vi.fn(),
        } as unknown as ActionCtx;

        const slice = makeFakeSlice();
        const ops = createPiRetainedOperations({
            ctx,
            definition: minimalDefinition,
            args: { missionId, expectedGeneration: 1 },
            piLease: fakePiLease,
            slice,
        });

        const requests = [1, 2, 3, 4, 5].map((n) =>
            makeQualificationRequest(n),
        );
        const promises = requests.map((req) =>
            ops.resultText(req, fakeApi as never, fakeToolContext()),
        );

        await vi.waitFor(() => {
            expect(started).toHaveLength(MAX_CONCURRENT_DOCUMENTARY_CONTROLS);
        });
        expect(maxInFlight).toBe(MAX_CONCURRENT_DOCUMENTARY_CONTROLS);

        // Release #1 -> #4 should enter immediately.
        gates.get(reqId(1))?.();
        await vi.waitFor(() => {
            expect(started).toHaveLength(4);
        });
        expect(maxInFlight).toBe(MAX_CONCURRENT_DOCUMENTARY_CONTROLS);

        // Release #2 -> #5 should enter immediately.
        gates.get(reqId(2))?.();
        await vi.waitFor(() => {
            expect(started).toHaveLength(5);
        });
        expect(maxInFlight).toBe(MAX_CONCURRENT_DOCUMENTARY_CONTROLS);

        gates.get(reqId(3))?.();
        gates.get(reqId(4))?.();
        gates.get(reqId(5))?.();
        const results = await Promise.all(promises);
        expect(results).toHaveLength(5);
        expect(inFlight).toBe(0);
    });

    test("serializes qualification and check targeting the same sourceId locally", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        let releaseFirst: () => void = () => {};
        const order: string[] = [];

        const ctx = {
            runAction: vi.fn(
                async (
                    _fn: unknown,
                    args: { requestId: Id<"agentOperationRequests"> },
                ): Promise<OperationOutcome> => {
                    order.push(`start:${args.requestId}`);
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    if (args.requestId === reqId(1)) {
                        await new Promise<void>((r) => {
                            releaseFirst = r;
                        });
                    }
                    inFlight -= 1;
                    order.push(`end:${args.requestId}`);
                    return {
                        kind: "success",
                        valueJson: JSON.stringify({ ok: true }),
                    };
                },
            ),
            runQuery: vi.fn(),
            runMutation: vi.fn(),
        } as unknown as ActionCtx;

        const ops = createPiRetainedOperations({
            ctx,
            definition: minimalDefinition,
            args: { missionId, expectedGeneration: 1 },
            piLease: fakePiLease,
            slice: makeFakeSlice(),
        });

        const qual = makeQualificationRequest(1, 10, 100);
        const check = makeCheckRequest(2, 10);
        const p1 = ops.resultText(qual, fakeApi as never, fakeToolContext());
        const p2 = ops.resultText(check, fakeApi as never, fakeToolContext());

        await vi.waitFor(() => {
            expect(order).toEqual([`start:${reqId(1)}`]);
        });
        releaseFirst();
        await Promise.all([p1, p2]);
        expect(maxInFlight).toBe(1);
        expect(order).toEqual([
            `start:${reqId(1)}`,
            `end:${reqId(1)}`,
            `start:${reqId(2)}`,
            `end:${reqId(2)}`,
        ]);
    });

    test("aborts a queued control cleanly and releases slots on dispatch errors", async () => {
        const gates = new Map<string, () => void>();
        const started: string[] = [];

        const ctx = {
            runAction: vi.fn(
                async (
                    _fn: unknown,
                    args: { requestId: Id<"agentOperationRequests"> },
                ): Promise<OperationOutcome> => {
                    started.push(args.requestId);
                    if (args.requestId === reqId(1)) {
                        throw new Error("transient_dispatch_boom");
                    }
                    await new Promise<void>((resolve) => {
                        gates.set(args.requestId, resolve);
                    });
                    return {
                        kind: "success",
                        valueJson: JSON.stringify({ ok: true }),
                    };
                },
            ),
            runQuery: vi.fn(),
            runMutation: vi.fn(),
        } as unknown as ActionCtx;

        const ops = createPiRetainedOperations({
            ctx,
            definition: minimalDefinition,
            args: { missionId, expectedGeneration: 1 },
            piLease: fakePiLease,
            slice: makeFakeSlice(),
        });

        const abort4 = new AbortController();
        const p1 = ops
            .resultText(
                makeQualificationRequest(1),
                fakeApi as never,
                fakeToolContext(),
            )
            .catch((e: unknown) => e);
        const p2 = ops.resultText(
            makeQualificationRequest(2),
            fakeApi as never,
            fakeToolContext(),
        );
        const p3 = ops.resultText(
            makeQualificationRequest(3),
            fakeApi as never,
            fakeToolContext(),
        );
        const p4 = ops
            .resultText(
                makeQualificationRequest(4),
                fakeApi as never,
                fakeToolContext(abort4.signal),
            )
            .catch((e: unknown) => e);

        // #1 throws immediately -> releases slot -> #4 starts, wait: abort #5 while queued when 2,3,4 occupy slots.
        await vi.waitFor(() => {
            expect(started).toContain(reqId(4));
        });
        const abort5 = new AbortController();
        const p5 = ops
            .resultText(
                makeQualificationRequest(5),
                fakeApi as never,
                fakeToolContext(abort5.signal),
            )
            .catch((e: unknown) => e);
        abort5.abort(new Error("caller_aborted"));
        const err5 = await p5;
        expect(err5).toBeInstanceOf(Error);
        expect((err5 as Error).message).toBe("caller_aborted");

        // Remaining active controls (#2, #3, #4) still complete and release slots cleanly.
        gates.get(reqId(2))?.();
        gates.get(reqId(3))?.();
        gates.get(reqId(4))?.();
        expect(await p1).toBeInstanceOf(Error);
        await Promise.all([p2, p3, p4]);
        // Slot 6 can still be acquired after abort + error.
        const p6 = ops.resultText(
            makeQualificationRequest(6),
            fakeApi as never,
            fakeToolContext(),
        );
        await vi.waitFor(() => {
            expect(gates.has(reqId(6))).toBe(true);
        });
        gates.get(reqId(6))?.();
        await p6;
    });

    test("drain() pipelines pending documentary controls into free slots alongside already-waiting controls", async () => {
        const dispatched: string[] = [];
        let settled = false;
        const ctx = {
            runQuery: vi.fn(async (_fn: unknown, args: object) =>
                "limit" in args
                    ? [
                          makeQualificationRequest(2, 2, 2, "waiting"),
                          makeQualificationRequest(3, 3, 3, "waiting"),
                          makeQualificationRequest(4, 4, 4, "pending"),
                          makeQualificationRequest(5, 5, 5, "pending"),
                      ]
                    : {
                          status: "completed",
                          outcome: {
                              kind: "success",
                              valueJson: JSON.stringify({ ok: true }),
                          },
                      },
            ),
            runAction: vi.fn(
                async (
                    _fn: unknown,
                    args: { requestId: Id<"agentOperationRequests"> },
                ): Promise<OperationOutcome> => {
                    dispatched.push(args.requestId);
                    if (args.requestId === reqId(4)) {
                        return { kind: "waiting", reference: "wait-4" };
                    }
                    return {
                        kind: "success",
                        valueJson: JSON.stringify({ ok: true }),
                    };
                },
            ),
            runMutation: vi.fn(),
        } as unknown as ActionCtx;

        const slice = makeFakeSlice();
        const ops = createPiRetainedOperations({
            ctx,
            definition: minimalDefinition,
            args: { missionId, expectedGeneration: 1 },
            piLease: fakePiLease,
            slice,
        });

        // One pass: requests remain on the first look, none once a control has settled.
        await ops.drain(async () => {
            if (settled) return null;
            settled = true;
            return makeQualificationRequest(2, 2, 2, "waiting");
        });
        // req-4 was dispatched into the 3rd free slot while req-2 & req-3 were waiting; req-5 was NOT dispatched while 3 were active.
        expect(dispatched).toContain(reqId(4));
        expect(dispatched).not.toContain(reqId(5));
    });
});

const succeeded: OperationOutcome = {
    kind: "success",
    valueJson: JSON.stringify({ ok: true }),
};
const refusedForRoom: OperationOutcome = {
    kind: "unavailable",
    code: "operation_in_progress",
};

function deferredOutcome() {
    let resolve: (outcome: OperationOutcome) => void = () => {};
    let reject: (error: Error) => void = () => {};
    const promise = new Promise<OperationOutcome>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/** Qualification controls on independent sources; each dispatch takes the next scripted answer of its control. */
function scriptedControls(
    script: Record<number, (OperationOutcome | Promise<OperationOutcome>)[]>,
) {
    const dispatched: string[] = [];
    const ctx = {
        runAction: vi.fn(
            async (
                _fn: unknown,
                args: { requestId: Id<"agentOperationRequests"> },
            ): Promise<OperationOutcome> => {
                dispatched.push(args.requestId);
                const n = Number(args.requestId.replace("req-", ""));
                const answer = script[n]?.shift();
                assert(answer, `unscripted dispatch of ${args.requestId}`);
                return answer;
            },
        ),
        runQuery: vi.fn(),
        runMutation: vi.fn(),
    } as unknown as ActionCtx;
    const ops = createPiRetainedOperations({
        ctx,
        definition: minimalDefinition,
        args: { missionId, expectedGeneration: 1 },
        piLease: fakePiLease,
        slice: makeFakeSlice(),
    });
    const returned = new Map<number, string>();
    return {
        /** What each control has returned to the model so far. */
        returned,
        dispatches: (n: number) =>
            dispatched.filter((id) => id === reqId(n)).length,
        dispatch: (n: number) => ops.dispatch(reqId(n)),
        async run(n: number) {
            const text = await ops.resultText(
                makeQualificationRequest(n),
                fakeApi as never,
                fakeToolContext(),
            );
            returned.set(n, text);
            return text;
        },
    };
}

/** Lets every already-answered dispatch run to its next await. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("a documentary control the allowance cannot yet hold beside its siblings", () => {
    test("waits for the held sibling to settle, then retries and succeeds", async () => {
        const sibling = deferredOutcome();
        const controls = scriptedControls({
            1: [sibling.promise],
            2: [refusedForRoom, succeeded],
        });
        const first = controls.run(1);
        const second = controls.run(2);

        await flush();
        expect(controls.dispatches(2)).toBe(1);
        expect(controls.returned.has(2)).toBe(false);

        sibling.resolve(succeeded);
        await first;
        expect(await second).not.toContain("operation_in_progress");
        expect(controls.dispatches(2)).toBe(2);
    });

    test("retries at once when a sibling settled during its dispatch, without waiting for the others", async () => {
        const settling = deferredOutcome();
        const answer = deferredOutcome();
        const stillHeld = deferredOutcome();
        const controls = scriptedControls({
            1: [settling.promise],
            2: [answer.promise, succeeded],
            3: [stillHeld.promise],
        });
        const first = controls.run(1);
        const second = controls.run(2);
        const third = controls.run(3);
        await flush();

        settling.resolve(succeeded);
        await first;
        answer.resolve(refusedForRoom);
        await flush();

        expect(controls.dispatches(2)).toBe(2);
        expect(await second).not.toContain("operation_in_progress");
        expect(controls.returned.has(3)).toBe(false);
        stillHeld.resolve(succeeded);
        await third;
    });

    test("returns the refusal once every held control is blocked, instead of waiting forever", async () => {
        const controls = scriptedControls({
            1: [refusedForRoom, refusedForRoom],
            2: [refusedForRoom, refusedForRoom],
        });
        void controls.run(1);
        void controls.run(2);

        await vi.waitFor(() => {
            expect(controls.returned.size).toBe(2);
        });
        for (const text of controls.returned.values())
            expect(text).toContain("operation_in_progress");
    });
});

describe("dispatches of one stored request", () => {
    test("share one server call while it is in flight, and reach the server again once it settled", async () => {
        const answer = deferredOutcome();
        const controls = scriptedControls({
            1: [answer.promise, succeeded],
        });
        const first = controls.dispatch(1);
        const second = controls.dispatch(1);

        await flush();
        expect(controls.dispatches(1)).toBe(1);
        answer.resolve(refusedForRoom);
        expect(await first).toEqual(refusedForRoom);
        expect(await second).toEqual(refusedForRoom);

        expect(await controls.dispatch(1)).toEqual(succeeded);
        expect(controls.dispatches(1)).toBe(2);
    });

    test("give a failure to every caller sharing it without keeping it", async () => {
        const answer = deferredOutcome();
        const controls = scriptedControls({
            1: [answer.promise, succeeded],
        });
        const both = Promise.allSettled([
            controls.dispatch(1),
            controls.dispatch(1),
        ]);
        const failure = new Error("dispatch_failed");
        answer.reject(failure);

        expect(await both).toEqual([
            { status: "rejected", reason: failure },
            { status: "rejected", reason: failure },
        ]);
        expect(await controls.dispatch(1)).toEqual(succeeded);
        expect(controls.dispatches(1)).toBe(2);
    });
});
