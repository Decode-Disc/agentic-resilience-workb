import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sourcesDefinition } from "@convex/domain/sourcesAgent";
import { workbenchDefinition } from "@convex/domain/workbenchAgent";
import { piToolMetadata } from "@convex/integrations/piModelAdapter";
import { createPiRetainedOperations } from "@convex/integrations/piRetainedOperations";
import { MAX_CONCURRENT_DOCUMENTARY_CONTROLS } from "@convex/resourcePolicy";
import { v } from "convex/values";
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

describe("piToolMetadata executionMode alignment", () => {
    test("marks pure read consultations and documentary controls parallel, and keeps material reads and other mutations sequential", async () => {
        for (const [name, op] of Object.entries(sourcesDefinition.operations)) {
            const meta = await piToolMetadata(name, op);
            const expectedParallel =
                op.effectKind === "read" ||
                name === "submit_documentary_qualification" ||
                name === "request_documentary_check";
            expect(meta.executionMode, `sources_v1:${name}`).toBe(
                expectedParallel ? "parallel" : "sequential",
            );
        }
        // Saved-material durable effects must stay sequential to match claimOperationInTx.
        const searchOp = sourcesDefinition.operations.search_available_material;
        const readOp = sourcesDefinition.operations.read_in_context;
        assert(searchOp && readOp);
        expect(
            (await piToolMetadata("search_available_material", searchOp))
                .executionMode,
        ).toBe("sequential");
        expect(
            (await piToolMetadata("read_in_context", readOp)).executionMode,
        ).toBe("sequential");
        // Every operation on workbench_v1 matches effectKind === "read" -> parallel.
        for (const [name, op] of Object.entries(
            workbenchDefinition.operations,
        )) {
            const meta = await piToolMetadata(name, op);
            expect(meta.executionMode, `workbench_v1:${name}`).toBe(
                op.effectKind === "read" ? "parallel" : "sequential",
            );
        }
        // Synthetic read consultation (e.g., consult_conversation with effectKind: "read") is parallel.
        expect(
            (
                await piToolMetadata("consult_conversation", {
                    description: "Consult conversation",
                    inputValidator: v.object({}),
                    effectKind: "read",
                })
            ).executionMode,
        ).toBe("parallel");
        // Synthetic completion tool without effectKind stays sequential.
        expect(
            (
                await piToolMetadata("submit_completion", {
                    description: "Complete",
                    inputValidator: v.object({}),
                })
            ).executionMode,
        ).toBe("sequential");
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
