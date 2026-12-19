import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

vi.mock("convex/react", async () => {
    const { convexReactHarness } = await import(
        "@/__tests__/helpers/convex-react-harness"
    );
    return convexReactHarness.module;
});

import { ConfigurationStateCard } from "@/components/admin/admin-overview";

type Entry = {
    capability:
        | "workbench_agent"
        | "public_context_search"
        | "sources_mission"
        | "documentary_qualification"
        | "source_previews";
    status: "ready" | "blocked";
    cause:
        | "paid_work_off"
        | "missing_model_key"
        | "missing_search_key"
        | "missing_sec_identity"
        | "missing_preview_service"
        | null;
    variables: Array<string>;
    missingVariables: Array<string>;
};

function entry(partial: Partial<Entry> & Pick<Entry, "capability">): Entry {
    return {
        status: "ready",
        cause: null,
        variables: [],
        missingVariables: [],
        ...partial,
    };
}

const readinessEntries: Array<Entry> = [
    entry({ capability: "workbench_agent", variables: ["OPENROUTER_API_KEY"] }),
    entry({
        capability: "public_context_search",
        status: "blocked",
        cause: "missing_search_key",
        variables: ["EXA_API_KEY"],
        missingVariables: ["EXA_API_KEY"],
    }),
    entry({
        capability: "sources_mission",
        status: "blocked",
        cause: "paid_work_off",
        variables: ["OPENROUTER_API_KEY"],
    }),
    entry({
        capability: "documentary_qualification",
        status: "blocked",
        cause: "missing_model_key",
        variables: ["OPENROUTER_API_KEY"],
        missingVariables: ["OPENROUTER_API_KEY"],
    }),
    entry({
        capability: "source_previews",
        status: "blocked",
        cause: "missing_preview_service",
        variables: ["PREVIEW_SERVICE_URL", "PREVIEW_SERVICE_SECRET"],
        missingVariables: ["PREVIEW_SERVICE_URL", "PREVIEW_SERVICE_SECRET"],
    }),
];

test("collapsed by default to a one-line summary; expanding shows the unchanged detail", () => {
    render(<ConfigurationStateCard readiness={readinessEntries} />);
    expect(screen.getByText("Configuration state")).toBeTruthy();
    expect(screen.getByText("4 of 5 blocked")).toBeTruthy();
    expect(screen.queryByText("Missing: EXA_API_KEY")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /blocked Details/ }));
    expect(screen.getByText("Research partner")).toBeTruthy();
    expect(screen.getAllByText("Ready").length).toBeGreaterThan(0);
    expect(screen.getByText("Public context search")).toBeTruthy();
    expect(screen.getByText(/search provider key is missing/i)).toBeTruthy();
    expect(screen.getByText(/Add the search provider key/i)).toBeTruthy();
    expect(screen.getByText(/Missing: EXA_API_KEY/)).toBeTruthy();
    expect(screen.getByText(/Paid work is turned off/i)).toBeTruthy();
    expect(
        screen.getByText(/Turn paid work on in the Paid work card/i),
    ).toBeTruthy();
    expect(screen.getByText("Documentary qualification")).toBeTruthy();
    expect(screen.getByText(/model provider key is missing/i)).toBeTruthy();
    // Internal cause codes stay out of the readable copy.
    expect(screen.queryByText(/missing_search_key/)).toBeNull();
    expect(screen.queryByText(/paid_work_off/)).toBeNull();
    expect(screen.queryByText(/missing_preview_service/)).toBeNull();
    expect(screen.queryByText(/missing_model_key/)).toBeNull();
});
