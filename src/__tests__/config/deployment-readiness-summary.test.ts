import { expect, test } from "vitest";
import { formatDeploymentReadinessSummary } from "../../../scripts/deployment-readiness-summary.ts";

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
    ]);
    expect(lines).toEqual([
        "Workbench agent: ready",
        "Sources mission: blocked (missing_search_key) (set EXA_API_KEY)",
        "Source previews: blocked (paid_work_off)",
    ]);
});
