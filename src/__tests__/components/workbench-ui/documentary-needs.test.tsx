import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { DocumentaryNeeds } from "@/components/workbench-ui/documentary-needs";

const longNeed =
    "Where does the Now Platform sit in the enterprise workflow chain, which processes run through its orchestration layer, and what does it control, observe or gate in those flows?";

function renderNeeds() {
    const onOpenSource = vi.fn();
    render(
        <DocumentaryNeeds
            questions={[{ id: "q1", label: "Q1", question: "Position" }]}
            onOpenSource={onOpenSource}
            needs={[
                {
                    id: "workflow",
                    label: longNeed,
                    questions: ["q1"],
                    outcome: "unperformed",
                    documents: 2,
                    contributions: 5,
                    sources: [
                        {
                            id: "annual",
                            title: "10-K · 2026-01-29",
                            meta: "4 contributions",
                            reading: "partial",
                        },
                        {
                            id: "register",
                            title: "Salesforce is taking on ServiceNow in ITSM",
                            meta: "1 contribution",
                            reading: "full",
                        },
                    ],
                },
            ]}
        />,
    );
    return { onOpenSource };
}

test("a long need and its documents each open from an explicit control", () => {
    const { onOpenSource } = renderNeeds();
    // The need text itself is not a hidden trigger.
    expect(screen.queryByRole("button", { name: longNeed })).toBeNull();
    const more = screen.getByRole("button", { name: "Show full need" });
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();

    // The narrow-layout copy of the outcome is hidden by CSS, which jsdom does not apply.
    const [documents] = screen.getAllByRole("button", { name: /^2 documents/ });
    if (!documents) throw new Error("Documents control missing");
    expect(documents.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(documents);
    expect(documents.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(
        within(
            screen.getAllByRole("list", {
                name: "Documents for this need",
            })[0] as HTMLElement,
        ).getByRole("button", {
            name: /Salesforce is taking on ServiceNow in ITSM/,
        }),
    );
    expect(onOpenSource).toHaveBeenCalledWith("register", "workflow");
});

test("a prepared need with unperformed notes says so in its mark without a second badge", () => {
    const question = { id: "q1", label: "Q1", question: "Position" };
    const need = {
        id: "insurer",
        label: "How far insurers depend on platform-run steps",
        questions: ["q1"],
        outcome: "prepared" as const,
        documents: 2,
    };
    render(
        <DocumentaryNeeds
            questions={[question]}
            needs={[
                {
                    ...need,
                    statedGap: true,
                    incomplete: true,
                    sources: [
                        {
                            id: "annual",
                            title: "10-K · 2026-01-29",
                            meta: "2 contributions",
                            reading: "partial",
                        },
                    ],
                },
                {
                    ...need,
                    id: "stopped",
                    outcome: "unperformed" as const,
                    incomplete: false,
                },
            ]}
        />,
    );
    // A prepared need can state a gap and still have left research unfinished.
    expect(screen.getAllByText("Gap").length).toBeGreaterThan(0);
    expect(screen.queryByText("Incomplete")).toBeNull();
    expect(screen.getAllByText("Unperformed").length).toBeGreaterThan(0);
    expect(
        screen.getAllByRole("button", {
            name: "Serves Q1: Prepared material · gap stated · research not finished · 2 documents",
        }).length,
    ).toBeGreaterThan(0);
});

test("a prepared need with a stated gap reads as Gap while a search with nothing usable reads as Nothing usable", () => {
    const question = { id: "q1", label: "Q1", question: "Position" };
    const need = {
        id: "insurer",
        label: "How far insurers depend on platform-run steps",
        questions: ["q1"],
        outcome: "prepared" as const,
        documents: 3,
    };
    const { unmount } = render(
        <DocumentaryNeeds
            questions={[question]}
            needs={[
                { ...need, statedGap: true },
                { ...need, id: "empty", outcome: "gap" as const, documents: 0 },
            ]}
        />,
    );
    expect(screen.getAllByText("Gap").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Nothing usable").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Q1: Position" }));
    expect(
        screen.getByText(
            "2 documentary needs · 1 prepared · 1 with nothing usable",
        ),
    ).toBeTruthy();
    expect(
        screen.getAllByRole("button", {
            name: "Serves Q1: Prepared material · gap stated · 3 documents",
        }).length,
    ).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(
        /statedGap|none_identified|unperformed/,
    );
    unmount();
    render(<DocumentaryNeeds questions={[question]} needs={[need]} />);
    expect(screen.queryByText("Gap")).toBeNull();
    expect(
        screen.getAllByRole("button", {
            name: "Serves Q1: Prepared material · 3 documents",
        }).length,
    ).toBeGreaterThan(0);
});
