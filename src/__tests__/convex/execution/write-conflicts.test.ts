import { api } from "@convex/_generated/api";
import { executionError } from "@convex/execution/errors";
import { withWriteConflictRetry } from "@convex/execution/writeConflicts";
import { WRITE_CONFLICT_RETRY } from "@convex/resourcePolicy";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import {
    driveControlTurn,
    parallelControlsFixture,
} from "@/__tests__/setup/parallel-controls";

/** Captured before the fixture installs fake timers: lets real promises settle between two simulated steps. */
const wallTimeout = globalThis.setTimeout.bind(globalThis);

/** Recorded from the local backend on 2026-12-27. */
const conflict = () =>
    new Error(
        'Documents read from or written to the "agentOperationRequests" table changed while this mutation was being run and on every subsequent retry. A call to "execution/operations.js:recordResult" changed the document with ID "rd7". See https://docs.convex.dev/error#1',
    );
const conflicts = vi.hoisted(() => ({
    admit: [] as (() => Error)[],
    claim: [] as (() => Error)[],
    settle: [] as (() => Error)[],
}));
// convex-test runs one transaction at a time, so the conflict is raised inside the real mutation, which then rolls back.
vi.mock("@convex/execution/piSession", async (original) => {
    const actual =
        await original<typeof import("@convex/execution/piSession")>();
    return {
        ...actual,
        requirePiDispatchLease: async (
            ...args: Parameters<typeof actual.requirePiDispatchLease>
        ) => {
            await actual.requirePiDispatchLease(...args);
            // The first transaction of a turn to check the writer's lease admits the agent's own model call.
            const raise = conflicts.admit.shift();
            if (raise) throw raise();
        },
    };
});
vi.mock("@convex/execution/providerCallReceipts", async (original) => {
    const actual =
        await original<
            typeof import("@convex/execution/providerCallReceipts")
        >();
    return {
        ...actual,
        // Only `operations.claim` asks this, for a control joining one already engaged.
        modelAttemptFitsBeside: async (
            ...args: Parameters<typeof actual.modelAttemptFitsBeside>
        ) => {
            const fits = await actual.modelAttemptFitsBeside(...args);
            const raise = conflicts.claim.shift();
            if (raise) throw raise();
            return fits;
        },
    };
});
vi.mock("@convex/execution/executionProtocol", async (original) => {
    const actual =
        await original<typeof import("@convex/execution/executionProtocol")>();
    return {
        ...actual,
        cancelPendingWake: async (
            ...args: Parameters<typeof actual.cancelPendingWake>
        ) => {
            await actual.cancelPendingWake(...args);
            // Only the transaction recording an operation's result cancels that operation's own wake.
            const [ctx, wakeId] = args;
            const settling = (
                await ctx.db.query("agentOperationRequests").collect()
            ).some(
                ({ scheduledExecution }) =>
                    scheduledExecution &&
                    "wakeId" in scheduledExecution &&
                    scheduledExecution.wakeId === wakeId,
            );
            const raise = settling ? conflicts.settle.shift() : undefined;
            if (raise) throw raise();
        },
    };
});

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    conflicts.admit = [];
    conflicts.claim = [];
    conflicts.settle = [];
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** Runs one mutation call whose successive runs fail with `failures`, then commit. */
async function runWith(failures: (() => Error)[]) {
    let runs = 0;
    const ctx = withWriteConflictRetry({
        runMutation: async (): Promise<never> => {
            const failure = failures[runs++];
            if (failure) throw failure();
            return "committed" as never;
        },
    });
    const settled = Promise.allSettled([ctx.runMutation()]);
    await vi.runAllTimersAsync();
    const [result] = await settled;
    return { runs, result };
}

test("a mutation that lost every attempt of the platform runs again until it commits", async () => {
    vi.useFakeTimers();
    expect(await runWith([conflict, conflict])).toEqual({
        runs: 3,
        result: { status: "fulfilled", value: "committed" },
    });
});

test("a conflict that never clears reaches the caller after the bounded attempts", async () => {
    vi.useFakeTimers();
    const { runs, result } = await runWith(Array(50).fill(conflict));
    expect(runs).toBe(WRITE_CONFLICT_RETRY.additionalAttempts + 1);
    expect(result).toMatchObject({ status: "rejected", reason: conflict() });
});

test.each([
    ["a refusal of the mutation", () => executionError("stale_execution")],
    ["an unrelated failure", () => new Error("fetch failed")],
])("%s is never repeated", async (_name, failure) => {
    vi.useFakeTimers();
    const { runs, result } = await runWith([failure]);
    expect(runs).toBe(1);
    expect(result.status).toBe("rejected");
});

/**
 * Keeps the simulated clock all but still until a control has been admitted to its provider. The work before that
 * call takes real time, as much as the host needs, while a sibling's backoff runs on the simulated clock.
 * A mission blocked before any admission releases the clock, so that the assertions report it.
 */
function holdClockUntilAControlIsAdmitted(
    f: Awaited<ReturnType<typeof parallelControlsFixture>>,
) {
    const advance = vi.advanceTimersByTimeAsync.bind(vi);
    return vi
        .spyOn(vi, "advanceTimersByTimeAsync")
        .mockImplementation(async (ms) => {
            const release = await f.t.run(async (ctx) => {
                const mission = await ctx.db.get(f.missionId);
                const calls = await ctx.db.query("providerCalls").collect();
                return (
                    mission?.status === "blocked" ||
                    calls.some(
                        (c) => c.operation === "source_documentary_control",
                    )
                );
            });
            return advance(release ? ms : 1);
        });
}

test.each([
    ["the agent admits its model call", "admit"],
    ["a sibling control is claimed", "claim"],
    ["a control records its result", "settle"],
] as const)(
    "a conflict while %s leaves the preparation running and pays each control once",
    async (_name, moment) => {
        const f = await parallelControlsFixture(3);
        conflicts[moment] = [conflict, conflict];
        const turn = await driveControlTurn(
            f,
            f.documents.map((d, i) => f.qualify(d, i + 1)),
            20_000,
        );
        expect(conflicts[moment]).toHaveLength(0);
        expect(
            turn.requests
                .filter(
                    (r) => r.input.kind === "submit_documentary_qualification",
                )
                .map((r) => [r.status, r.outcome?.kind]),
        ).toEqual(Array(3).fill(["completed", "success"]));
        expect(turn.controls).toHaveLength(3);
        const mission = await f.t.run((ctx) => ctx.db.get(f.missionId));
        assert(mission);
        expect(mission.status).toBe("running");
    },
    60_000,
);

test("a claim that never gets past its conflicts interrupts the research, which resumes without paying a control twice", async () => {
    const f = await parallelControlsFixture(3);
    // Only a framed research run is suspended by a worker interruption.
    await f.t.run(async (ctx) => {
        const frameId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Studied workflow", questions: [] },
            requestKey: "fixed",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            fixedFramingRevisionId: frameId,
            currentFramingRevisionId: frameId,
        });
    });
    // Shortest jitter: a claim gives up after 5.9 s, while the worker still waits in its slice on the first control
    // (PI_IN_SLICE_WAIT_MS). Left to chance it can take 11.8 s, past that wait, which is a different path.
    vi.spyOn(Math, "random").mockReturnValue(0);
    conflicts.claim = Array(100).fill(conflict);
    const clock = holdClockUntilAControlIsAdmitted(f);
    const turn = await driveControlTurn(
        f,
        f.documents.map((d, i) => f.qualify(d, i + 1)),
        20_000,
    );
    const state = () =>
        f.t.run(async (ctx) => {
            const mission = await ctx.db.get(f.missionId);
            const run = await ctx.db.get(f.runId);
            const requests = await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .collect();
            const calls = await ctx.db.query("providerCalls").collect();
            assert(mission && run);
            return {
                mission,
                run,
                controls: requests.filter(
                    (r) => r.input.kind === "submit_documentary_qualification",
                ),
                agentTurns: calls.filter(
                    (c) => c.operation === "agent_reasoning",
                ).length,
            };
        });
    clock.mockRestore();
    const interrupted = await state();
    expect(interrupted.mission).toMatchObject({
        status: "blocked",
        blockCode: "execution_interrupted",
    });
    expect(interrupted.run).toMatchObject({
        executionStatus: "paused",
        pauseReason: "execution_interrupted",
    });
    // The first control was claimed and paid before its siblings met the conflict; they were never dispatched.
    expect(interrupted.controls.slice(1).map((r) => r.status)).toEqual([
        "pending",
        "pending",
    ]);
    expect(turn.controls).toHaveLength(1);

    conflicts.claim = [];
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.researchControl.resume, {
            runId: f.runId,
            expectedGeneration: interrupted.run.executionGeneration ?? 0,
        });
    let resumed = await state();
    for (let step = 0; step < 600 && resumed.agentTurns < 2; step++) {
        await vi.advanceTimersByTimeAsync(250);
        await new Promise<void>((resolve) => {
            wallTimeout(() => resolve(), 10);
        });
        resumed = await state();
    }
    // The agent asks for its next turn once every control has answered.
    expect(resumed.agentTurns).toBe(2);
    expect(resumed.mission.status).toBe("running");
    expect(
        resumed.controls.slice(1).map((r) => [r.status, r.outcome?.kind]),
    ).toEqual(Array(2).fill(["completed", "success"]));
    expect(turn.controls).toHaveLength(3);
}, 60_000);
