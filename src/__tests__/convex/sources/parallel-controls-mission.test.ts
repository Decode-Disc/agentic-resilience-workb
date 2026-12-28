import { MAX_CONCURRENT_DOCUMENTARY_CONTROLS } from "@convex/resourcePolicy";
import { assert, expect, test } from "vitest";
import {
    discoverSources,
    driveControlTurn,
    parallelControlsFixture,
} from "@/__tests__/setup/parallel-controls";

const TIMEOUT_MS = 60_000;
type Turn = Awaited<ReturnType<typeof driveControlTurn>>;
const controlOutcomes = (turn: Turn) =>
    turn.requests
        .filter((r) => r.input.kind === "submit_documentary_qualification")
        .map((r) => r.outcome?.kind);

test(
    "three controls of one turn overlap, are paid once each and return in request order",
    async () => {
        const f = await parallelControlsFixture(3);
        const turn = await driveControlTurn(
            f,
            f.documents.map((d, i) => f.qualify(d, i + 1)),
            80_000,
        );
        expect(turn.overlap).toBe(3);
        const starts = turn.controls.map((c) => c.startedAt);
        // All three start in the first worker, not once the first control outlives its wait.
        expect(Math.max(...starts) - Math.min(...starts)).toBeLessThan(5_000);
        expect(turn.controls).toHaveLength(3);
        expect(controlOutcomes(turn)).toEqual([
            "success",
            "success",
            "success",
        ]);
        // The agent decides how many controls share a turn, so it must be told what the executor allows.
        const limit = `up to ${MAX_CONCURRENT_DOCUMENTARY_CONTROLS} `;
        const told = turn.firstRequest;
        assert(told);
        for (const name of [
            "submit_documentary_qualification",
            "request_documentary_check",
        ])
            expect(
                told.tools.find((tool) => tool.function.name === name)?.function
                    .description,
            ).toContain(limit);
        expect(JSON.stringify(told.messages[0])).toContain(limit);
        expect(
            turn.returned.map((message) => /call-\d/.exec(message)?.[0]),
        ).toEqual(["call-1", "call-2", "call-3"]);
    },
    TIMEOUT_MS,
);

test(
    "a read requested beside three controls does not delay their overlap and returns in request order",
    async () => {
        const f = await parallelControlsFixture(3);
        const [first, second, third] = f.documents;
        assert(first && second && third);
        const turn = await driveControlTurn(
            f,
            [
                f.qualify(first, 1),
                {
                    callId: "call-2",
                    name: "consult_mission_state",
                    rawArgs: "{}",
                },
                f.qualify(second, 3),
                f.qualify(third, 4),
            ],
            80_000,
        );
        const starts = turn.controls.map((c) => c.startedAt);
        expect(turn.controls).toHaveLength(3);
        // All three start in the first worker, not once the read has made the round sequential.
        expect(Math.max(...starts) - Math.min(...starts)).toBeLessThan(5_000);
        expect(turn.overlap).toBe(3);
        expect(
            turn.requests
                .filter((r) => r.input.kind !== "search_available_material")
                .map((r) => [r.input.kind, r.outcome?.kind]),
        ).toEqual([
            ["submit_documentary_qualification", "success"],
            ["consult_mission_state", "success"],
            ["submit_documentary_qualification", "success"],
            ["submit_documentary_qualification", "success"],
        ]);
        expect(
            turn.returned.map((message) => /call-\d/.exec(message)?.[0]),
        ).toEqual(["call-1", "call-2", "call-3", "call-4"]);
    },
    TIMEOUT_MS,
);

test(
    "a search requested beside a running control waits for it without reopening workers",
    async () => {
        const f = await parallelControlsFixture(3);
        const [first, second, third] = f.documents;
        assert(first && second && third);
        const turn = await driveControlTurn(
            f,
            [
                f.qualify(first, 1),
                discoverSources(2),
                f.qualify(second, 3),
                f.qualify(third, 4),
            ],
            80_000,
        );
        expect(turn.workerCount).toBeLessThanOrEqual(7);
        expect(turn.controls).toHaveLength(3);
        // The search does not keep the independent controls behind it from overlapping.
        expect(turn.overlap).toBe(3);
        expect(
            turn.requests
                .filter((r) => r.input.kind !== "search_available_material")
                .map((r) => r.outcome?.kind),
        ).toEqual(["success", "success", "success", "success"]);
        expect(
            turn.returned.map((message) => /call-\d/.exec(message)?.[0]),
        ).toEqual(["call-1", "call-2", "call-3", "call-4"]);
    },
    TIMEOUT_MS,
);

test(
    "a control the budget admits only without its sibling waits for it instead of being dropped",
    async () => {
        const f = await parallelControlsFixture(2);
        await f.t.run((ctx) =>
            ctx.db.patch(f.runId, {
                sourcePreparationBudget: {
                    version: 2,
                    work: 60,
                    incidents: 39,
                    reserved: 0,
                    dispatches: 99,
                },
            }),
        );
        const turn = await driveControlTurn(
            f,
            f.documents.map((d, i) => f.qualify(d, i + 1)),
            20_000,
        );
        expect(turn.overlap).toBe(1);
        expect(controlOutcomes(turn)).toEqual(["success", "success"]);
        expect(turn.returned).toHaveLength(2);
        expect(turn.returned.join()).not.toContain("operation_in_progress");
    },
    TIMEOUT_MS,
);

test(
    "a submission that repeats a field one level too high is controlled at once, while a conflicting copy is refused",
    async () => {
        const f = await parallelControlsFixture(2);
        const [first, second] = f.documents;
        assert(first && second);
        const withStrayStatement = (
            call: ReturnType<typeof f.qualify>,
            stray?: string,
        ) => {
            const input = JSON.parse(call.rawArgs);
            const [change] = input.changes;
            change.statement = stray ?? change.contribution.statement;
            return { ...call, rawArgs: JSON.stringify(input) };
        };
        const turn = await driveControlTurn(
            f,
            [
                withStrayStatement(f.qualify(first, 1)),
                withStrayStatement(f.qualify(second, 2), "Another statement."),
            ],
            1_000,
        );
        expect(turn.controls).toHaveLength(1);
        expect(
            turn.requests
                .filter((r) => r.input.kind !== "search_available_material")
                .map((r) => [r.input.kind, r.outcome?.kind]),
        ).toEqual([
            ["submit_documentary_qualification", "success"],
            ["invalid", "refused"],
        ]);
        expect(turn.returned[0]).toContain("success");
        expect(turn.returned[1]).toContain(
            "it belongs at changes[0].contribution.statement",
        );
    },
    TIMEOUT_MS,
);
