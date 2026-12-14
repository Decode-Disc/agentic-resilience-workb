import { api } from "@convex/_generated/api";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("convex/react", async () => {
    const { convexReactHarness } = await import(
        "@/__tests__/helpers/convex-react-harness"
    );
    return convexReactHarness.module;
});

import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import { DeploymentReadinessWarning } from "@/components/workspace/deployment-readiness-warning";

beforeEach(() => {
    convexReactHarness.reset();
});

test("warns calmly, naming only needed blocked capabilities and no configuration detail", () => {
    convexReactHarness.query(api.deploymentReadiness.analyst).returns([
        { capability: "workbench_agent", status: "ready" },
        { capability: "public_context_search", status: "blocked" },
        { capability: "sources_mission", status: "blocked" },
        { capability: "documentary_qualification", status: "blocked" },
        { capability: "source_previews", status: "ready" },
    ]);
    render(
        <DeploymentReadinessWarning
            needed={[
                "workbench_agent",
                "public_context_search",
                "source_previews",
            ]}
        />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Some capabilities are unavailable");
    expect(alert.textContent).toContain(
        "public searches and readings are unavailable",
    );
    expect(alert.textContent).toContain("Existing results stay readable");
    // Unneeded capabilities and every internal detail stay out.
    expect(alert.textContent).not.toContain("documentary preparation");
    expect(alert.textContent).not.toMatch(
        /OPENROUTER|EXA_API_KEY|SEC_USER_AGENT|missing_|paid_work|_off|blocked/i,
    );
});

test("renders nothing when every needed capability is ready", () => {
    convexReactHarness.query(api.deploymentReadiness.analyst).returns([
        { capability: "workbench_agent", status: "ready" },
        { capability: "public_context_search", status: "ready" },
    ]);
    const { container } = render(
        <DeploymentReadinessWarning
            needed={["workbench_agent", "public_context_search"]}
        />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.firstChild).toBeNull();
});
