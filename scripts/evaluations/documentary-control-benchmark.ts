import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
    DocumentaryContribution,
    DocumentaryControlV3,
    documentaryNeedValidator,
} from "@convex/domain/sourcesContracts";
import {
    type DocumentaryControlAttempt,
    examineDocumentaryContributions,
} from "@convex/integrations/documentaryControl";
import type { SourceQualificationRoute } from "@convex/integrations/sourceQualificationConfig";
import type { reasoningEffort } from "@convex/modelConfigurationSchema";
import {
    RESOURCE_POLICY_VERSION,
    STRUCTURED_OUTPUT_POLICY,
} from "@convex/resourcePolicy";
import type { Infer } from "convex/values";

export type ReasoningEffort = Infer<typeof reasoningEffort>;

export type DocumentaryControlInput = {
    contributions: DocumentaryContribution[];
    needs: Infer<typeof documentaryNeedValidator>[];
    evidence: unknown[];
};

export type DocumentaryControlSample = {
    id: string;
    input: DocumentaryControlInput;
    method: string | null;
};

export type BenchmarkArmName =
    | "sequential_baseline"
    | "parallel_baseline"
    | "sequential_lighter";

export type BenchmarkExecutor = (
    sample: DocumentaryControlSample,
    route: SourceQualificationRoute,
    armName: BenchmarkArmName,
) => Promise<DocumentaryControlAttempt>;

export type DecisionMismatch = {
    sampleId: string;
    contributionId: string | null;
    field: "conclusion" | "permittedUse" | "needUse" | "restrictions";
    needId?: string;
    baseline: string;
    candidate: string;
};

export type ValidityComparison = {
    comparableCount: number;
    exactMatchCount: number;
    mismatches: DecisionMismatch[];
};

export type ArmSummary = {
    name: BenchmarkArmName;
    concurrency: number;
    reasoningEffort: ReasoningEffort;
    wallClockMs: number;
    callCount: number;
    succeeded: number;
    failed: number;
    medianLatencyMs: number | null;
    p95LatencyMs: number | null;
    totalOutputTokens: number;
    totalReasoningTokens: number;
    totalCostUsd: number;
    stoppedByBudget: boolean;
};

export type BenchmarkReport = {
    mode: "dry_run" | "paid";
    model: string;
    sampleCount: number;
    plannedCalls: number;
    estimatedCallCostUsd: number;
    estimatedWorstCaseCostUsd: number;
    maxCostUsd: number | null;
    totalCostUsd: number;
    stoppedByBudget: boolean;
    arms: ArmSummary[];
    throughputComparison: {
        baselineWallClockMs: number;
        parallelWallClockMs: number;
        savedMs: number;
        speedupRatio: number | null;
    } | null;
    validityComparison: ValidityComparison | null;
};

export type RunBenchmarkOptions = {
    samples: readonly DocumentaryControlSample[];
    route: SourceQualificationRoute;
    baselineEffort: ReasoningEffort;
    lighterEffort: ReasoningEffort;
    concurrency?: number;
    confirmPaid?: boolean;
    maxCostUsd?: number;
    estimatedCallCostUsd?: number;
    callTimeoutMs?: number;
    execute?: BenchmarkExecutor;
};

const DEFAULT_ESTIMATED_CALL_COST_USD = 0.72;
const DEFAULT_CALL_TIMEOUT_MS = 5 * 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseControlInput(
    value: unknown,
    label: string,
): DocumentaryControlInput {
    if (!isRecord(value))
        throw new Error(`Invalid documentary control input for ${label}`);
    if (
        !Array.isArray(value.contributions) ||
        !Array.isArray(value.needs) ||
        !Array.isArray(value.evidence)
    )
        throw new Error(
            `Sample ${label} must include contributions, needs, and evidence arrays`,
        );
    return {
        contributions: value.contributions as DocumentaryContribution[],
        needs: value.needs as Infer<typeof documentaryNeedValidator>[],
        evidence: value.evidence,
    };
}

/** Parses either structured benchmark samples or raw invocationInputJson records exported from Convex. */
export function parseDocumentaryControlSamples(
    raw: unknown,
): DocumentaryControlSample[] {
    const items = Array.isArray(raw)
        ? raw
        : isRecord(raw) && Array.isArray(raw.samples)
          ? raw.samples
          : null;
    if (!items || items.length === 0)
        throw new Error(
            "Input must contain at least one documentary control sample.",
        );
    return items.map((entry, index) => {
        if (!isRecord(entry))
            throw new Error(`Sample at index ${index} must be an object`);
        const id =
            typeof entry.id === "string" && entry.id.trim().length > 0
                ? entry.id.trim()
                : `sample-${index + 1}`;
        if (typeof entry.invocationInputJson === "string") {
            const parsed: unknown = JSON.parse(entry.invocationInputJson);
            if (!isRecord(parsed))
                throw new Error(`Invalid invocationInputJson in sample ${id}`);
            return {
                id,
                input: parseControlInput(parsed, id),
                method:
                    typeof parsed.method === "string" ? parsed.method : null,
            };
        }
        return {
            id,
            input: parseControlInput(entry.input, id),
            method: typeof entry.method === "string" ? entry.method : null,
        };
    });
}

function normalizedRestrictions(control: DocumentaryControlV3): string[] {
    const keys: string[] = [];
    for (const restriction of control.restrictions) {
        for (const target of restriction.targets) {
            keys.push(
                `${target.contributionId}|${target.needId ?? "*"}|${restriction.maximumUse}`,
            );
        }
    }
    return keys.sort();
}

/** Compares documentary control verdicts between baseline and lighter-reasoning runs. */
export function compareControlDecisions(
    baseline: ReadonlyMap<string, DocumentaryControlV3>,
    candidate: ReadonlyMap<string, DocumentaryControlV3>,
): ValidityComparison {
    let comparableCount = 0;
    let exactMatchCount = 0;
    const mismatches: DecisionMismatch[] = [];

    for (const [sampleId, base] of baseline) {
        const cand = candidate.get(sampleId);
        if (!cand) continue;
        comparableCount += 1;
        let sampleMatched = true;

        for (const [contributionId, baseFinding] of Object.entries(
            base.findings,
        )) {
            const candFinding = cand.findings[contributionId];
            if (!candFinding) {
                sampleMatched = false;
                mismatches.push({
                    sampleId,
                    contributionId,
                    field: "conclusion",
                    baseline: baseFinding.conclusion,
                    candidate: "<missing>",
                });
                continue;
            }
            if (baseFinding.conclusion !== candFinding.conclusion) {
                sampleMatched = false;
                mismatches.push({
                    sampleId,
                    contributionId,
                    field: "conclusion",
                    baseline: baseFinding.conclusion,
                    candidate: candFinding.conclusion,
                });
            }
            if (baseFinding.permittedUse !== candFinding.permittedUse) {
                sampleMatched = false;
                mismatches.push({
                    sampleId,
                    contributionId,
                    field: "permittedUse",
                    baseline: baseFinding.permittedUse,
                    candidate: candFinding.permittedUse,
                });
            }
            for (const [needId, baseNeedUse] of Object.entries(
                baseFinding.needs,
            )) {
                const candNeedUse = candFinding.needs[needId] ?? "<missing>";
                if (baseNeedUse !== candNeedUse) {
                    sampleMatched = false;
                    mismatches.push({
                        sampleId,
                        contributionId,
                        field: "needUse",
                        needId,
                        baseline: baseNeedUse,
                        candidate: candNeedUse,
                    });
                }
            }
        }

        const baseRestr = normalizedRestrictions(base);
        const candRestr = normalizedRestrictions(cand);
        if (JSON.stringify(baseRestr) !== JSON.stringify(candRestr)) {
            sampleMatched = false;
            mismatches.push({
                sampleId,
                contributionId: null,
                field: "restrictions",
                baseline: baseRestr.join("; ") || "(none)",
                candidate: candRestr.join("; ") || "(none)",
            });
        }

        if (sampleMatched) exactMatchCount += 1;
    }

    return { comparableCount, exactMatchCount, mismatches };
}

function percentile(values: number[], p: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
    );
    return sorted[index] ?? null;
}

function finiteNonNegative(value: number | undefined): number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : 0;
}

function defaultLiveExecutor(callTimeoutMs: number): BenchmarkExecutor {
    return async (sample, route) =>
        examineDocumentaryContributions(
            sample.input,
            route,
            {
                authority: {
                    resourcePolicy: RESOURCE_POLICY_VERSION,
                    deadlineAt: Date.now() + callTimeoutMs,
                    structuredOutputPolicy: STRUCTURED_OUTPUT_POLICY,
                },
            },
            sample.method,
        );
}

/** Runs the 3-arm #123 measurement (sequential baseline, parallel baseline, sequential lighter reasoning). */
export async function runDocumentaryControlBenchmark(
    options: RunBenchmarkOptions,
): Promise<BenchmarkReport> {
    if (options.samples.length === 0)
        throw new Error("Benchmark requires at least one sample.");
    const concurrency = Math.max(1, Math.floor(options.concurrency ?? 3));
    const estimatedCallCostUsd =
        options.estimatedCallCostUsd ?? DEFAULT_ESTIMATED_CALL_COST_USD;
    const plannedCalls = options.samples.length * 3;
    const estimatedWorstCaseCostUsd = plannedCalls * estimatedCallCostUsd;

    if (!options.confirmPaid) {
        return {
            mode: "dry_run",
            model: options.route.model,
            sampleCount: options.samples.length,
            plannedCalls,
            estimatedCallCostUsd,
            estimatedWorstCaseCostUsd,
            maxCostUsd: options.maxCostUsd ?? null,
            totalCostUsd: 0,
            stoppedByBudget: false,
            arms: [],
            throughputComparison: null,
            validityComparison: null,
        };
    }

    const maxCostUsd = options.maxCostUsd;
    if (
        typeof maxCostUsd !== "number" ||
        !Number.isFinite(maxCostUsd) ||
        maxCostUsd <= 0
    )
        throw new Error(
            "Paid execution requires a positive finite maxCostUsd ceiling.",
        );

    const execute =
        options.execute ??
        defaultLiveExecutor(options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS);

    let spentUsd = 0;
    let reservedUsd = 0;
    let stoppedByBudget = false;

    const armSpecs: Array<{
        name: BenchmarkArmName;
        concurrency: number;
        reasoningEffort: ReasoningEffort;
    }> = [
        {
            name: "sequential_baseline",
            concurrency: 1,
            reasoningEffort: options.baselineEffort,
        },
        {
            name: "parallel_baseline",
            concurrency,
            reasoningEffort: options.baselineEffort,
        },
        {
            name: "sequential_lighter",
            concurrency: 1,
            reasoningEffort: options.lighterEffort,
        },
    ];

    const arms: ArmSummary[] = [];
    const outputsByArm = new Map<
        BenchmarkArmName,
        Map<string, DocumentaryControlV3>
    >();

    for (const spec of armSpecs) {
        const armRoute: SourceQualificationRoute = {
            ...options.route,
            reasoningEffort: spec.reasoningEffort,
        };
        const armOutputs = new Map<string, DocumentaryControlV3>();
        outputsByArm.set(spec.name, armOutputs);

        const latencies: number[] = [];
        let succeeded = 0;
        let failed = 0;
        let totalOutputTokens = 0;
        let totalReasoningTokens = 0;
        let armCostUsd = 0;
        let armStoppedByBudget = false;
        let nextIndex = 0;
        const armStartedAt = Date.now();

        const worker = async () => {
            while (nextIndex < options.samples.length) {
                if (
                    spentUsd + reservedUsd + estimatedCallCostUsd >
                    maxCostUsd
                ) {
                    stoppedByBudget = true;
                    armStoppedByBudget = true;
                    return;
                }
                const sample = options.samples[nextIndex];
                nextIndex += 1;
                if (!sample) return;
                reservedUsd += estimatedCallCostUsd;
                const callStartedAt = Date.now();
                try {
                    const attempt = await execute(sample, armRoute, spec.name);
                    const latencyMs =
                        typeof attempt.latencyMs === "number"
                            ? attempt.latencyMs
                            : Date.now() - callStartedAt;
                    latencies.push(latencyMs);
                    const callCost =
                        typeof attempt.reportedCost === "number" &&
                        Number.isFinite(attempt.reportedCost)
                            ? attempt.reportedCost
                            : estimatedCallCostUsd;
                    spentUsd += callCost;
                    armCostUsd += callCost;
                    totalOutputTokens += finiteNonNegative(
                        attempt.outputTokens,
                    );
                    totalReasoningTokens += finiteNonNegative(
                        attempt.reasoningTokens,
                    );
                    if (attempt.status === "succeeded") {
                        succeeded += 1;
                        armOutputs.set(sample.id, attempt.output);
                    } else {
                        failed += 1;
                    }
                } finally {
                    reservedUsd -= estimatedCallCostUsd;
                }
            }
        };

        await Promise.all(
            Array.from(
                { length: Math.min(spec.concurrency, options.samples.length) },
                () => worker(),
            ),
        );

        arms.push({
            name: spec.name,
            concurrency: spec.concurrency,
            reasoningEffort: spec.reasoningEffort,
            wallClockMs: Date.now() - armStartedAt,
            callCount: succeeded + failed,
            succeeded,
            failed,
            medianLatencyMs: percentile(latencies, 50),
            p95LatencyMs: percentile(latencies, 95),
            totalOutputTokens,
            totalReasoningTokens,
            totalCostUsd: armCostUsd,
            stoppedByBudget: armStoppedByBudget,
        });
    }

    const seqArm = arms.find((a) => a.name === "sequential_baseline");
    const parArm = arms.find((a) => a.name === "parallel_baseline");
    const throughputComparison =
        seqArm && parArm && seqArm.callCount > 0 && parArm.callCount > 0
            ? {
                  baselineWallClockMs: seqArm.wallClockMs,
                  parallelWallClockMs: parArm.wallClockMs,
                  savedMs: seqArm.wallClockMs - parArm.wallClockMs,
                  speedupRatio:
                      parArm.wallClockMs > 0
                          ? seqArm.wallClockMs / parArm.wallClockMs
                          : null,
              }
            : null;

    const baseOutputs = outputsByArm.get("sequential_baseline");
    const lighterOutputs = outputsByArm.get("sequential_lighter");
    const validityComparison =
        baseOutputs && lighterOutputs
            ? compareControlDecisions(baseOutputs, lighterOutputs)
            : null;

    return {
        mode: "paid",
        model: options.route.model,
        sampleCount: options.samples.length,
        plannedCalls,
        estimatedCallCostUsd,
        estimatedWorstCaseCostUsd,
        maxCostUsd,
        totalCostUsd: spentUsd,
        stoppedByBudget,
        arms,
        throughputComparison,
        validityComparison,
    };
}

function formatBenchmarkSummary(report: BenchmarkReport): string {
    if (report.mode === "dry_run") {
        return [
            `Dry run — no provider calls executed.`,
            `Model: ${report.model} | Samples: ${report.sampleCount} | Planned calls (3 arms): ${report.plannedCalls}`,
            `Estimated worst-case cost (@ $${report.estimatedCallCostUsd.toFixed(2)}/call): $${report.estimatedWorstCaseCostUsd.toFixed(2)}`,
            `Re-run with --confirm-paid --max-cost-usd <ceiling> to execute.`,
        ].join("\n");
    }
    const lines = [
        `| Arm | Concurrency | Effort | Calls (ok/fail) | Wall (ms) | Median (ms) | p95 (ms) | Reasoning tok | Cost ($) |`,
        `| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |`,
        ...report.arms.map(
            (arm) =>
                `| ${arm.name} | ${arm.concurrency} | ${arm.reasoningEffort} | ${arm.succeeded}/${arm.failed} | ${arm.wallClockMs} | ${arm.medianLatencyMs ?? "-"} | ${arm.p95LatencyMs ?? "-"} | ${arm.totalReasoningTokens} | ${arm.totalCostUsd.toFixed(4)} |`,
        ),
        `Total cost: $${report.totalCostUsd.toFixed(4)} (ceiling: $${report.maxCostUsd?.toFixed(2) ?? "-"}, stoppedByBudget: ${report.stoppedByBudget})`,
    ];
    if (report.throughputComparison) {
        const { savedMs, speedupRatio } = report.throughputComparison;
        lines.push(
            `Throughput (parallel vs sequential): saved ${savedMs} ms (speedup ${speedupRatio ? `${speedupRatio.toFixed(2)}x` : "n/a"})`,
        );
    }
    if (report.validityComparison) {
        const { exactMatchCount, comparableCount, mismatches } =
            report.validityComparison;
        lines.push(
            `Validity (lighter vs baseline): ${exactMatchCount}/${comparableCount} exact matches (${mismatches.length} field diffs)`,
        );
    }
    return lines.join("\n");
}

function cliFlag(args: string[], name: string): string | undefined {
    const index = args.indexOf(name);
    if (index < 0) return undefined;
    const value = args[index + 1];
    if (!value || value.startsWith("--"))
        throw new Error(`Missing value for ${name}`);
    return value;
}

async function main() {
    const args = process.argv.slice(2);
    const inputPath = cliFlag(args, "--input");
    const routePath = cliFlag(args, "--route");
    const model = cliFlag(args, "--model");
    if (!inputPath || (!model && !routePath)) {
        throw new Error(
            "Usage: node --experimental-strip-types scripts/evaluations/documentary-control-benchmark.ts --input <samples.json> (--route <route.json> | --model <openrouter-model>) [--baseline-effort high] [--lighter-effort low] [--concurrency 3] [--estimated-call-cost-usd 0.05] [--confirm-paid --max-cost-usd <usd>] [--output <report.json>]",
        );
    }
    const samples = parseDocumentaryControlSamples(
        JSON.parse(readFileSync(resolve(inputPath), "utf8")),
    );
    const baseRoute: SourceQualificationRoute = routePath
        ? (JSON.parse(
              readFileSync(resolve(routePath), "utf8"),
          ) as SourceQualificationRoute)
        : { model: model! };
    const route: SourceQualificationRoute = model
        ? { ...baseRoute, model }
        : baseRoute;
    const baselineEffort = (cliFlag(args, "--baseline-effort") ??
        route.reasoningEffort ??
        "high") as ReasoningEffort;
    const lighterEffort = (cliFlag(args, "--lighter-effort") ??
        "low") as ReasoningEffort;
    const concurrency = Number(cliFlag(args, "--concurrency") ?? "3");
    const confirmPaid = args.includes("--confirm-paid");
    const maxCostRaw = cliFlag(args, "--max-cost-usd");
    const maxCostUsd =
        maxCostRaw !== undefined ? Number(maxCostRaw) : undefined;
    const estimatedRaw = cliFlag(args, "--estimated-call-cost-usd");
    const estimatedCallCostUsd =
        estimatedRaw !== undefined ? Number(estimatedRaw) : undefined;
    const outputPath = cliFlag(args, "--output");

    const report = await runDocumentaryControlBenchmark({
        samples,
        route,
        baselineEffort,
        lighterEffort,
        concurrency,
        confirmPaid,
        maxCostUsd,
        estimatedCallCostUsd,
    });
    console.log(formatBenchmarkSummary(report));
    if (outputPath) {
        writeFileSync(
            resolve(outputPath),
            `${JSON.stringify(report, null, 2)}\n`,
        );
    }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
}
