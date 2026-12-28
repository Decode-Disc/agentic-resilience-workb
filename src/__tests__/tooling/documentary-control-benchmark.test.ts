import type { DocumentaryControlV3 } from "@convex/domain/sourcesContracts";
import type { DocumentaryControlAttempt } from "@convex/integrations/documentaryControl";
import { expect, test, vi } from "vitest";
import {
    compareControlDecisions,
    type DocumentaryControlSample,
    parseDocumentaryControlSamples,
    runDocumentaryControlBenchmark,
} from "../../../scripts/evaluations/documentary-control-benchmark";

function makeSample(id: string): DocumentaryControlSample {
    return {
        id,
        method: null,
        input: {
            contributions: [
                {
                    id: `contrib-${id}`,
                    version: 1,
                    needIds: ["need-1"],
                    statement: `Statement for ${id}`,
                    attribution: "Issuer",
                    period: "FY2025",
                    modality: "reported",
                    kind: "asserted_fact",
                    evidence: [],
                },
            ],
            needs: [
                {
                    id: "need-1",
                    version: 1,
                    information: "Check workflow control.",
                    questionIds: ["q1"],
                    commonContext: false,
                },
            ],
            evidence: [],
        },
    };
}

function makeControlOutput(
    contribId: string,
    overrides: Partial<{
        conclusion: "supported" | "documentary_conflict" | "not_established";
        permittedUse:
            | "documentary"
            | "attributed_argument_only"
            | "context_only"
            | "blocked";
        needUse:
            | "documentary"
            | "attributed_argument_only"
            | "context_only"
            | "blocked";
        restrictions: DocumentaryControlV3["restrictions"];
    }> = {},
): DocumentaryControlV3 {
    const permittedUse = overrides.permittedUse ?? "documentary";
    return {
        findings: {
            [contribId]: {
                conclusion: overrides.conclusion ?? "supported",
                permittedUse,
                diagnostic: "Supported by exact passage.",
                needs: {
                    "need-1": overrides.needUse ?? permittedUse,
                },
            },
        },
        restrictions: overrides.restrictions ?? [],
    };
}

test("parseDocumentaryControlSamples accepts structured samples and raw invocationInputJson records", () => {
    const structured = makeSample("s1");
    const raw = {
        id: "s2",
        invocationInputJson: JSON.stringify({
            ...makeSample("s2").input,
            method: "research-methods-v20",
        }),
    };
    const parsed = parseDocumentaryControlSamples({
        samples: [structured, raw],
    });
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ id: "s1", method: null });
    expect(parsed[1]).toMatchObject({
        id: "s2",
        method: "research-methods-v20",
    });
    expect(parsed[1]?.input.contributions[0]?.id).toBe("contrib-s2");
    expect(() => parseDocumentaryControlSamples({ samples: [] })).toThrow(
        /at least one/i,
    );
});

test("dry-run plans all 3 arms and never invokes the provider executor", async () => {
    const execute = vi.fn();
    const report = await runDocumentaryControlBenchmark({
        samples: [makeSample("a"), makeSample("b")],
        route: { model: "openai/gpt-5-mini" },
        baselineEffort: "high",
        lighterEffort: "low",
        concurrency: 3,
        confirmPaid: false,
        estimatedCallCostUsd: 0.72,
        execute,
    });
    expect(report.mode).toBe("dry_run");
    expect(report.plannedCalls).toBe(6);
    expect(report.estimatedWorstCaseCostUsd).toBeCloseTo(4.32, 4);
    expect(report.arms).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
});

test("paid mode rejects missing or non-positive maxCostUsd ceiling", async () => {
    await expect(
        runDocumentaryControlBenchmark({
            samples: [makeSample("a")],
            route: { model: "openai/gpt-5-mini" },
            baselineEffort: "high",
            lighterEffort: "low",
            concurrency: 3,
            confirmPaid: true,
            maxCostUsd: 0,
            execute: vi.fn(),
        }),
    ).rejects.toThrow(/maxCostUsd/i);
});

test("runs 3 arms with verified concurrency=1, concurrency=3, lighter reasoning effort, and decision diff", async () => {
    const samples = [
        makeSample("s1"),
        makeSample("s2"),
        makeSample("s3"),
        makeSample("s4"),
    ];
    let inFlight = 0;
    const maxInFlightByArm: Record<string, number> = {};
    const effortsByArm: Record<string, Set<string | undefined>> = {};

    const execute = vi.fn(
        async (
            sample: DocumentaryControlSample,
            route: { model: string; reasoningEffort?: string },
            armName: string,
        ): Promise<DocumentaryControlAttempt> => {
            inFlight += 1;
            maxInFlightByArm[armName] = Math.max(
                maxInFlightByArm[armName] ?? 0,
                inFlight,
            );
            effortsByArm[armName] ??= new Set();
            effortsByArm[armName].add(route.reasoningEffort);
            await new Promise((resolve) =>
                setTimeout(resolve, route.reasoningEffort === "low" ? 10 : 25),
            );
            inFlight -= 1;
            const contribId = sample.input.contributions[0]!.id;
            const mismatchLighter =
                armName === "sequential_lighter" && sample.id === "s3";
            return {
                status: "succeeded",
                model: route.model,
                latencyMs: route.reasoningEffort === "low" ? 10 : 25,
                dispatchOutcome: "response_received",
                reportedCost: route.reasoningEffort === "low" ? 0.05 : 0.12,
                inputTokens: 1000,
                outputTokens: route.reasoningEffort === "low" ? 300 : 1200,
                reasoningTokens: route.reasoningEffort === "low" ? 100 : 900,
                output: makeControlOutput(contribId, {
                    permittedUse: mismatchLighter
                        ? "context_only"
                        : "documentary",
                }),
            };
        },
    );

    const report = await runDocumentaryControlBenchmark({
        samples,
        route: { model: "openai/gpt-5-mini" },
        baselineEffort: "high",
        lighterEffort: "low",
        concurrency: 3,
        confirmPaid: true,
        maxCostUsd: 5,
        estimatedCallCostUsd: 0.2,
        execute,
    });

    expect(report.mode).toBe("paid");
    expect(report.stoppedByBudget).toBe(false);
    expect(execute).toHaveBeenCalledTimes(12);
    expect(maxInFlightByArm.sequential_baseline).toBe(1);
    expect(maxInFlightByArm.parallel_baseline).toBe(3);
    expect(maxInFlightByArm.sequential_lighter).toBe(1);
    expect([...(effortsByArm.sequential_baseline ?? [])]).toEqual(["high"]);
    expect([...(effortsByArm.parallel_baseline ?? [])]).toEqual(["high"]);
    expect([...(effortsByArm.sequential_lighter ?? [])]).toEqual(["low"]);
    expect(report.validityComparison?.comparableCount).toBe(4);
    expect(report.validityComparison?.exactMatchCount).toBe(3);
    expect(report.validityComparison?.mismatches).toHaveLength(2);
    expect(report.validityComparison?.mismatches[0]).toMatchObject({
        sampleId: "s3",
        contributionId: "contrib-s3",
        field: "permittedUse",
        baseline: "documentary",
        candidate: "context_only",
    });
    expect(report.validityComparison?.mismatches[1]).toMatchObject({
        sampleId: "s3",
        contributionId: "contrib-s3",
        field: "needUse",
        needId: "need-1",
        baseline: "documentary",
        candidate: "context_only",
    });
});

test("stops cleanly before exceeding maxCostUsd without dispatching extra calls", async () => {
    const samples = [makeSample("s1"), makeSample("s2"), makeSample("s3")];
    const execute = vi.fn(
        async (
            sample: DocumentaryControlSample,
            route: { model: string },
        ): Promise<DocumentaryControlAttempt> => ({
            status: "succeeded",
            model: route.model,
            latencyMs: 5,
            dispatchOutcome: "response_received",
            reportedCost: 0.4,
            output: makeControlOutput(sample.input.contributions[0]!.id),
        }),
    );

    const report = await runDocumentaryControlBenchmark({
        samples,
        route: { model: "openai/gpt-5-mini" },
        baselineEffort: "high",
        lighterEffort: "low",
        concurrency: 3,
        confirmPaid: true,
        maxCostUsd: 0.9,
        estimatedCallCostUsd: 0.4,
        execute,
    });

    expect(report.stoppedByBudget).toBe(true);
    // At $0.40/call and $0.90 ceiling, only 2 calls ($0.80) can be admitted; the 3rd would reserve $1.20 > $0.90.
    expect(execute).toHaveBeenCalledTimes(2);
    expect(report.totalCostUsd).toBeCloseTo(0.8, 4);
});

test("the spend ceiling counts calls still in flight and accepts an exact fit", async () => {
    let parallelEntered: () => void = () => {};
    const parallelStarted = new Promise<void>((resolve) => {
        parallelEntered = resolve;
    });
    const held: (() => void)[] = [];
    const execute = vi.fn(
        async (
            sample: DocumentaryControlSample,
            route: { model: string },
            armName: string,
        ): Promise<DocumentaryControlAttempt> => {
            if (armName === "parallel_baseline") {
                await new Promise<void>((resolve) => {
                    held.push(resolve);
                    parallelEntered();
                });
            }
            return {
                status: "succeeded",
                model: route.model,
                latencyMs: 1,
                dispatchOutcome: "response_received",
                reportedCost: 0.25,
                output: makeControlOutput(`contrib-${sample.id}`),
            };
        },
    );

    const running = runDocumentaryControlBenchmark({
        samples: [makeSample("s1"), makeSample("s2"), makeSample("s3")],
        route: { model: "openai/gpt-5-mini" },
        baselineEffort: "high",
        lighterEffort: "low",
        concurrency: 3,
        confirmPaid: true,
        // Three sequential calls, then room for exactly two more.
        maxCostUsd: 1.25,
        estimatedCallCostUsd: 0.25,
        execute,
    });
    // Every parallel worker has decided by the time this continuation runs.
    await parallelStarted;
    expect(held).toHaveLength(2);
    for (const release of held) release();
    const report = await running;

    expect(execute).toHaveBeenCalledTimes(5);
    expect(
        report.arms.map(({ callCount, stoppedByBudget }) => ({
            callCount,
            stoppedByBudget,
        })),
    ).toEqual([
        { callCount: 3, stoppedByBudget: false },
        { callCount: 2, stoppedByBudget: true },
        { callCount: 0, stoppedByBudget: true },
    ]);
    expect(report.totalCostUsd).toBe(1.25);
});

test("compareControlDecisions ignores restriction ordering and detects target/maximumUse diffs", () => {
    const baseline = makeControlOutput("c1", {
        restrictions: [
            {
                targets: [{ contributionId: "c1", needId: "need-1" }],
                maximumUse: "context_only",
                diagnostic: "A",
            },
            {
                targets: [{ contributionId: "c1", needId: null }],
                maximumUse: "attributed_argument_only",
                diagnostic: "B",
            },
        ],
    });
    const reorderedSame = makeControlOutput("c1", {
        restrictions: [
            {
                targets: [{ contributionId: "c1", needId: null }],
                maximumUse: "attributed_argument_only",
                diagnostic: "Different wording",
            },
            {
                targets: [{ contributionId: "c1", needId: "need-1" }],
                maximumUse: "context_only",
                diagnostic: "Other wording",
            },
        ],
    });
    const stricterDiff = makeControlOutput("c1", {
        restrictions: [
            {
                targets: [{ contributionId: "c1", needId: "need-1" }],
                maximumUse: "blocked",
                diagnostic: "C",
            },
        ],
    });

    expect(
        compareControlDecisions(
            new Map([["s1", baseline]]),
            new Map([["s1", reorderedSame]]),
        ),
    ).toEqual({
        comparableCount: 1,
        exactMatchCount: 1,
        mismatches: [],
    });

    const diff = compareControlDecisions(
        new Map([["s1", baseline]]),
        new Map([["s1", stricterDiff]]),
    );
    expect(diff.exactMatchCount).toBe(0);
    expect(diff.mismatches).toEqual([
        expect.objectContaining({
            sampleId: "s1",
            field: "restrictions",
        }),
    ]);
});
