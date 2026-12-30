import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
    SourceMatrix,
    type SourceMatrixRow,
} from "@/components/workbench-ui/source-matrix";

const row = (patch: Partial<SourceMatrixRow> = {}): SourceMatrixRow => ({
    id: "doc",
    docType: "DOC",
    title: "AI Comes to Car Repair | WIRED",
    displayTitle: "AI Comes to Car Repair",
    line: "WIRED · Apr 2021",
    badges: [],
    contributions: {
        statement:
            "Body-shop owners say photo-based estimates are often wrong.",
        more: "and 2 more",
        alerts: [{ id: "conflict", tone: "counter", label: "1 contradicted" }],
    },
    questions: [],
    selection: <span>Retained</span>,
    ...patch,
});

function renderMatrix(rows: SourceMatrixRow[]) {
    const onOpen = vi.fn();
    render(
        <SourceMatrix caption="Document matrix" rows={rows} onOpen={onOpen} />,
    );
    return onOpen;
}

test("the title button keeps the full title as its name and shows the visible title", () => {
    const onOpen = renderMatrix([row()]);
    const title = screen.getByRole("button", {
        name: "AI Comes to Car Repair | WIRED",
    });
    expect(title.getAttribute("title")).toBe("AI Comes to Car Repair | WIRED");
    expect(title.textContent).toBe("AI Comes to Car Repair");
    fireEvent.click(title);
    expect(onOpen).toHaveBeenCalledWith("doc");
});

test("the to-check mark explains itself without opening the row", () => {
    const explanation =
        "The origin has not been checked yet. The saved text may be incomplete.";
    const onOpen = renderMatrix([
        row({ toCheck: { text: explanation, reading: "unknown" } }),
    ]);
    const check = screen.getByRole("button", { name: explanation });
    fireEvent.click(check);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("WIRED · Apr 2021"));
    expect(onOpen).toHaveBeenCalledWith("doc");
});

test("no to-check mark appears when nothing remains to check", () => {
    renderMatrix([row()]);
    expect(screen.getAllByRole("button")).toHaveLength(1);
});

test("badges sit on the quiet line and explain a missing source or partial capture", () => {
    renderMatrix([
        row({
            title: "PRIVATE MOTOR INSURANCE MARKET INVESTIGATION",
            displayTitle: "PRIVATE MOTOR INSURANCE MARKET INVESTIGATION",
            line: "assets.publishing.service.gov.uk",
            leadingBadge: {
                tone: "unknown",
                label: "Source not established",
            },
            badges: [{ tone: "dashed", label: "Excerpt only" }],
            toCheck: {
                text: "Only an excerpt of the document was saved.",
                reading: "partial",
            },
        }),
    ]);
    expect(screen.getByText("Source not established")).toBeTruthy();
    expect(screen.getByText("assets.publishing.service.gov.uk")).toBeTruthy();
    expect(screen.getByText("Excerpt only")).toBeTruthy();
    expect(
        screen.getByRole("button", {
            name: "Only an excerpt of the document was saved.",
        }),
    ).toBeTruthy();
});

test("contributions lead with the statement and keep alerts beside the remainder", () => {
    renderMatrix([row()]);
    expect(
        screen.getByText(
            "Body-shop owners say photo-based estimates are often wrong.",
        ),
    ).toBeTruthy();
    expect(screen.getByText("and 2 more")).toBeTruthy();
    expect(screen.getByText("1 contradicted")).toBeTruthy();
});

test("withheld statements show the contribution count and unevaluated documents keep their label", () => {
    renderMatrix([
        row({
            id: "withheld",
            title: "Withheld statement",
            displayTitle: "Withheld statement",
            contributions: { countLabel: "4 contributions", alerts: [] },
        }),
        row({
            id: "empty",
            title: "Not evaluated",
            displayTitle: "Not evaluated",
            contributions: undefined,
            emptyContributionsLabel:
                "Text saved, not evaluated. No contribution yet.",
        }),
    ]);
    expect(screen.getByText("4 contributions")).toBeTruthy();
    expect(
        screen.getByText("Text saved, not evaluated. No contribution yet."),
    ).toBeTruthy();
});
