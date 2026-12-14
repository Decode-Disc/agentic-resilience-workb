import { appendFileSync } from "node:fs";
import { basename, relative } from "node:path";
import type {
    FullConfig,
    FullResult,
    Reporter,
    Suite,
    TestCase,
    TestError,
} from "@playwright/test/reporter";

export interface PlaywrightStepSummaryCounts {
    passed: number;
    failed: number;
    skipped: number;
    flaky: number;
}

export interface PlaywrightStepSummaryFailure {
    title: string;
    location: string;
    message: string;
}

const MAX_ERROR_LINE_LENGTH = 240;
// Built dynamically so the escape character never appears in a regex literal.
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function singleLine(value: string): string {
    const line =
        value
            .replaceAll(ANSI_PATTERN, "")
            .split("\n")
            .map((part) => part.trim())
            .find((part) => part.length > 0) ?? "";
    const escaped = line.replaceAll("|", "\\|");
    return escaped.length > MAX_ERROR_LINE_LENGTH
        ? `${escaped.slice(0, MAX_ERROR_LINE_LENGTH)}…`
        : escaped;
}

function formatDuration(durationMs: number): string {
    const totalSeconds = Math.round(durationMs / 1_000);
    if (totalSeconds < 60) return `${(durationMs / 1_000).toFixed(1)}s`;
    return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

export function formatPlaywrightStepSummary(input: {
    label: string;
    shardLabel?: string;
    durationMs: number;
    counts: PlaywrightStepSummaryCounts;
    failures: PlaywrightStepSummaryFailure[];
    globalErrors: string[];
}): string {
    const { counts } = input;
    const total = counts.passed + counts.failed + counts.skipped;
    const heading = input.shardLabel
        ? `${input.label} (${input.shardLabel})`
        : input.label;
    const lines = [
        `## Playwright Test Report — ${heading}`,
        "",
        "### Summary",
        "",
        `- **Tests**: ${counts.failed > 0 ? "❌" : "✅"} **${counts.passed} passed** · ${total} total`,
    ];
    if (counts.failed > 0) lines.push(`- **Failed**: ${counts.failed}`);
    if (counts.skipped > 0) lines.push(`- **Skipped**: ${counts.skipped}`);
    if (counts.flaky > 0)
        lines.push(`- **Flaky (passed on retry)**: ${counts.flaky}`);
    lines.push(`- **Duration**: ${formatDuration(input.durationMs)}`);
    if (input.failures.length > 0) {
        lines.push("", "### Failures", "");
        for (const failure of input.failures) {
            lines.push(
                `- ❌ \`${failure.location}\` ${singleLine(failure.title)} — ${singleLine(failure.message)}`,
            );
        }
    }
    if (input.globalErrors.length > 0) {
        lines.push("", "### Global errors", "");
        for (const error of input.globalErrors) {
            lines.push(`- ${singleLine(error)}`);
        }
    }
    return lines.join("\n");
}

function failureOf(test: TestCase): PlaywrightStepSummaryFailure | null {
    const result = test.results.at(-1);
    if (!result) return null;
    if (
        result.status === "passed" ||
        result.status === "skipped" ||
        test.expectedStatus === result.status
    ) {
        return null;
    }
    const file = relative(process.cwd(), test.location.file);
    const title = test
        .titlePath()
        .filter((part) => part.length > 0 && part !== basename(file))
        .join(" › ");
    return {
        title,
        location: `${file}:${test.location.line}`,
        message: result.error?.message ?? result.error?.stack ?? result.status,
    };
}

/**
 * Appends a Vitest-style report to $GITHUB_STEP_SUMMARY so Playwright jobs
 * get the same run summary as the Vitest jobs. Outside GitHub Actions the
 * summary path is unset and the reporter is a no-op.
 */
export default class PlaywrightStepSummaryReporter implements Reporter {
    private readonly label: string;
    private suite: Suite | undefined;
    private readonly globalErrors: string[] = [];

    constructor(options: { label?: string } = {}) {
        this.label = options.label ?? "Playwright tests";
    }

    printsToStdio(): boolean {
        return false;
    }

    onBegin(_config: FullConfig, suite: Suite): void {
        this.suite = suite;
    }

    onError(error: TestError): void {
        this.globalErrors.push(error.message ?? error.stack ?? "unknown error");
    }

    onEnd(result: FullResult): void {
        const summaryPath = process.env.GITHUB_STEP_SUMMARY;
        if (!summaryPath) return;
        const counts: PlaywrightStepSummaryCounts = {
            passed: 0,
            failed: 0,
            skipped: 0,
            flaky: 0,
        };
        const failures: PlaywrightStepSummaryFailure[] = [];
        for (const test of this.suite?.allTests() ?? []) {
            const last = test.results.at(-1);
            if (!last) continue;
            if (last.status === "skipped" || test.outcome() === "skipped") {
                counts.skipped++;
                continue;
            }
            const failure = failureOf(test);
            if (failure) {
                counts.failed++;
                failures.push(failure);
            } else {
                counts.passed++;
                if (test.outcome() === "flaky") counts.flaky++;
            }
        }
        const markdown = formatPlaywrightStepSummary({
            label: this.label,
            shardLabel: process.env.PLAYWRIGHT_STEP_SUMMARY_LABEL,
            durationMs: result.duration,
            counts,
            failures,
            globalErrors: this.globalErrors,
        });
        appendFileSync(summaryPath, `${markdown}\n`);
    }
}
