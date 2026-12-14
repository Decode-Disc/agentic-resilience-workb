import { api } from "@convex/_generated/api";
import { fireEvent, render, screen } from "@testing-library/react";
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

test("collapsed by default; expanding names only needed blocked capabilities plainly", () => {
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
    const toggle = screen.getByRole("button", {
        name: "Some capabilities are unavailable",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(
        screen.queryByText(/public searches and readings are unavailable/),
    ).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const detail = screen.getByText(
        /public searches and readings are unavailable/,
    );
    expect(detail.textContent).toContain("Existing results stay readable");
    // Unneeded capabilities and every internal detail stay out.
    expect(detail.textContent).not.toContain("documentary preparation");
    expect(detail.textContent).not.toMatch(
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
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.firstChild).toBeNull();
});
