// @vitest-environment node

import { formatPlaywrightStepSummary } from "@scripts/playwright-step-summary-reporter";
import { expect, test } from "vitest";

test("formats a passing run like the Vitest job summary", () => {
    const summary = formatPlaywrightStepSummary({
        label: "Workbench UI browser tests",
        shardLabel: "shard 1/2",
        durationMs: 95_000,
        counts: { passed: 92, failed: 0, skipped: 0, flaky: 0 },
        failures: [],
        globalErrors: [],
    });

    expect(summary).toContain(
        "## Playwright Test Report — Workbench UI browser tests (shard 1/2)",
    );
    expect(summary).toContain("- **Tests**: ✅ **92 passed** · 92 total");
    expect(summary).toContain("- **Duration**: 1m 35s");
    expect(summary).not.toContain("### Failures");
});

test("lists failures with one sanitized error line each", () => {
    const summary = formatPlaywrightStepSummary({
        label: "Browser E2E tests",
        durationMs: 12_345,
        counts: { passed: 40, failed: 1, skipped: 2, flaky: 1 },
        failures: [
            {
                title: "workspace | layout",
                location: "e2e/workspace.spec.ts:42",
                message: `${String.fromCharCode(27)}[2mError: expect(received).toBe(expected)${String.fromCharCode(27)}[22m\n  at line 42`,
            },
        ],
        globalErrors: ["webServer failed to start"],
    });

    expect(summary).toContain("- **Tests**: ❌ **40 passed** · 43 total");
    expect(summary).toContain("- **Failed**: 1");
    expect(summary).toContain("- **Skipped**: 2");
    expect(summary).toContain("- **Flaky (passed on retry)**: 1");
    expect(summary).toContain(
        "- ❌ `e2e/workspace.spec.ts:42` workspace \\| layout — Error: expect(received).toBe(expected)",
    );
    expect(summary).toContain("- webServer failed to start");
    expect(summary).not.toContain(String.fromCharCode(27));
});
