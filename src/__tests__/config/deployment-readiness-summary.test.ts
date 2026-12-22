import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
    formatDeploymentReadinessSummary,
    printDeploymentReadiness,
} from "../../../scripts/deployment-readiness-summary.ts";

function tempRootWithAdminKey(adminKey: string): string {
    const root = mkdtempSync(join(tmpdir(), "readiness-summary-"));
    const dir = join(root, ".convex/local/default");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ adminKey }));
    return root;
}

test("formats one ready or blocked line per capability", () => {
    const lines = formatDeploymentReadinessSummary([
        {
            capability: "workbench_agent",
            status: "ready",
            cause: null,
            variables: ["OPENROUTER_API_KEY"],
            missingVariables: [],
        },
        {
            capability: "sources_mission",
            status: "blocked",
            cause: "missing_search_key",
            variables: ["OPENROUTER_API_KEY", "EXA_API_KEY", "SEC_USER_AGENT"],
            missingVariables: ["EXA_API_KEY"],
        },
        {
            capability: "source_previews",
            status: "blocked",
            cause: "paid_work_off",
            variables: ["PREVIEW_SERVICE_URL"],
            missingVariables: [],
        },
        {
            capability: "firecrawl_reader",
            status: "skipped",
            cause: "missing_reader_key",
            variables: ["FIRECRAWL_API_KEY"],
            missingVariables: ["FIRECRAWL_API_KEY"],
        },
    ]);
    expect(lines).toEqual([
        "Research partner: ready",
        "Source preparation: blocked (missing_search_key) (set EXA_API_KEY)",
        "Document previews: blocked (paid_work_off)",
        "Firecrawl page reader: skipped (missing_reader_key) (set FIRECRAWL_API_KEY)",
    ]);
});

test("printDeploymentReadiness resolves with a warning when no admin key is configured", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const root = mkdtempSync(join(tmpdir(), "readiness-summary-"));
    await expect(printDeploymentReadiness(root, 9)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("no local admin key"),
    );
    warn.mockRestore();
});

test("printDeploymentReadiness resolves with a warning when the backend is unreachable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const root = tempRootWithAdminKey("test-admin-key");
    await expect(printDeploymentReadiness(root, 9)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("startup continues"),
    );
    warn.mockRestore();
});
