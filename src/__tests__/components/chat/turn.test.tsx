import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
    ConversationTurn,
    type ConversationTurnSnapshot,
} from "@/components/chat/conversation-turn";

it("folds intermediate commentary and operations only when the turn ends, keeping the answer visible", () => {
    const turn: ConversationTurnSnapshot = {
        id: "t1",
        state: "running",
        entries: [
            { kind: "message", id: "comment", phase: "commentary" },
            {
                kind: "operation",
                operation: {
                    id: "op",
                    title: "Read retained material",
                    summary: "Network participation",
                    state: "completed",
                },
            },
            { kind: "message", id: "answer", phase: "answer" },
        ],
    };
    const renderMessage = (id: string) => (
        <a href={id === "answer" ? "#answer" : "#progress"}>
            {id === "answer" ? "Final interpretation" : "Public progress"}
        </a>
    );
    const { rerender } = render(
        <ConversationTurn turn={turn} renderMessage={renderMessage} />,
    );
    expect(screen.getByRole("link", { name: "Public progress" })).toBeTruthy();
    expect(
        screen.queryByRole("button", { name: /Inspect work for this reply$/ }),
    ).toBeNull();
    rerender(
        <ConversationTurn
            turn={{ ...turn, state: "completed" }}
            renderMessage={renderMessage}
        />,
    );
    expect(screen.queryByRole("link", { name: "Public progress" })).toBeNull();
    expect(screen.getByText("Final interpretation")).toBeTruthy();
    fireEvent.click(
        screen.getByRole("button", { name: /Inspect work for this reply$/ }),
    );
    expect(screen.getByText("Public progress")).toBeTruthy();
});

it("keeps intermediate work inside its disclosure and the final answer outside it", () => {
    const turn: ConversationTurnSnapshot = {
        id: "mixed-turn",
        state: "completed",
        entries: [
            { kind: "message", id: "comment", phase: "commentary" },
            {
                kind: "operation",
                operation: {
                    id: "work",
                    title: "Inspect reporting",
                    summary: "Retained",
                    state: "completed",
                },
            },
            { kind: "message", id: "answer", phase: "answer" },
        ],
    };
    render(
        <ConversationTurn
            turn={turn}
            renderMessage={(id) => (
                <p>
                    {id === "answer"
                        ? "Final interpretation"
                        : "Intermediate observation"}
                </p>
            )}
        />,
    );
    expect(screen.getByText("Final interpretation")).toBeTruthy();
    expect(
        screen.queryByRole("region", { name: "Agent activities" }),
    ).toBeNull();
    fireEvent.click(
        screen.getByRole("button", { name: /Inspect work for this reply$/ }),
    );
    expect(
        screen
            .getByText("Intermediate observation")
            .compareDocumentPosition(screen.getByText("Inspect reporting")) &
            Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("Final interpretation")).toBeTruthy();
});

it("formats retained response duration in hours, minutes and seconds", () => {
    render(
        <ConversationTurn
            turn={{
                id: "long-turn",
                state: "completed",
                startedAt: "2026-11-17T10:00:00Z",
                finishedAt: "2026-11-17T11:02:05Z",
                entries: [
                    {
                        kind: "operation",
                        operation: {
                            id: "op",
                            title: "Inspect material",
                            summary: "Retained",
                            state: "completed",
                        },
                    },
                ],
            }}
            renderMessage={() => null}
        />,
    );
    expect(
        screen.getByRole("button", { name: /Inspect work for this reply$/ })
            .textContent,
    ).toContain("Worked for 1h 02m 05s");
});

const step = (
    id: string,
    title: string,
    state: "running" | "completed" = "completed",
) => ({
    kind: "operation" as const,
    operation: { id, title, summary: "", state },
});

it("shows live work with the first answer in place, folded finished steps and one moving line with its seconds", () => {
    vi.useFakeTimers();
    try {
        vi.setSystemTime(new Date("2026-11-17T10:00:12Z"));
        render(
            <ConversationTurn
                turn={{
                    id: "live-turn",
                    state: "running",
                    startedAt: "2026-11-17T10:00:00Z",
                    entries: [
                        {
                            kind: "note",
                            id: "note",
                            text: "I will check the saved documents first.",
                            provisional: true,
                        },
                        step("a", "Check run state"),
                        step("b", "Read filing"),
                        step("c", "Search public context", "running"),
                    ],
                }}
                renderMessage={() => null}
            />,
        );
        expect(
            screen.getByText("I will check the saved documents first."),
        ).toBeTruthy();
        const finished = screen.getByRole("button", {
            name: /^Check run state and 1 more/,
        });
        expect(finished.getAttribute("aria-expanded")).toBe("false");
        expect(screen.getByRole("status").textContent).toBe(
            "Search public context",
        );
        expect(screen.getByRole("timer").textContent).toBe("12s");
        act(() => vi.advanceTimersByTime(3000));
        expect(screen.getByRole("timer").textContent).toBe("15s");
        fireEvent.click(finished);
        expect(finished.getAttribute("aria-expanded")).toBe("true");
        expect(screen.getByText("Read filing")).toBeTruthy();
    } finally {
        vi.useRealTimers();
    }
});

it("hands focus from live work to the folded line when the reply ends", () => {
    const turn: ConversationTurnSnapshot = {
        id: "focused-turn",
        state: "running",
        entries: [step("a", "Check run state")],
    };
    const { rerender } = render(
        <ConversationTurn turn={turn} renderMessage={() => null} />,
    );
    act(() => screen.getByRole("button", { name: /^Check run state/ }).focus());
    rerender(
        <ConversationTurn
            turn={{ ...turn, state: "completed" }}
            renderMessage={() => null}
        />,
    );
    expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /Inspect work for this reply$/ }),
    );
});

const replaced = (id: string, text: string, reason: string) =>
    ({ kind: "note", id, text, replacedReason: reason }) as const;

const revisedTurn: ConversationTurnSnapshot = {
    id: "revised-turn",
    state: "completed",
    entries: [
        replaced("earlier", "Earliest draft about vendors.", "Earlier reason."),
        step("a", "Save the program"),
        replaced(
            "latest",
            "Latest draft about approvals.",
            "The previous answer came before the research program was saved.",
        ),
        { kind: "message", id: "answer", phase: "answer" },
    ],
};

it("shows the revised answer with its reason and keeps the previous one closed and out of the work", () => {
    render(
        <ConversationTurn
            turn={revisedTurn}
            renderMessage={() => <a href="#answer">Final answer</a>}
        />,
    );
    expect(screen.getByText("Revised answer")).toBeTruthy();
    expect(
        screen.getByText(
            "The previous answer came before the research program was saved.",
        ),
    ).toBeTruthy();
    expect(screen.queryByText("Latest draft about approvals.")).toBeNull();
    const previous = screen.getByRole("button", { name: "Previous answer" });
    expect(previous.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(
        screen.getByRole("button", { name: /Inspect work for this reply$/ }),
    );
    expect(screen.queryByText("Latest draft about approvals.")).toBeNull();
    // Only the latest replaced reply gets the card; an earlier one stays a note in the work.
    expect(screen.getByText("Earliest draft about vendors.")).toBeTruthy();
    expect(screen.queryByText("Earlier reason.")).toBeNull();
    const answer = screen.getByRole("link", { name: "Final answer" });
    previous.focus();
    fireEvent.click(previous);
    expect(previous.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByText("Latest draft about approvals.")).toHaveLength(
        1,
    );
    expect(screen.getByRole("link", { name: "Final answer" })).toBe(answer);
    expect(document.activeElement).toBe(previous);
});

it("keeps the same card while the new answer is being written", () => {
    const { rerender } = render(
        <ConversationTurn
            turn={{
                ...revisedTurn,
                state: "running",
                entries: revisedTurn.entries.slice(0, -1),
            }}
            renderMessage={() => null}
        />,
    );
    expect(screen.getByText("Revising the answer")).toBeTruthy();
    expect(screen.queryByText("Latest draft about approvals.")).toBeNull();
    const previous = screen.getByRole("button", { name: "Previous answer" });
    fireEvent.click(previous);
    previous.focus();
    rerender(
        <ConversationTurn turn={revisedTurn} renderMessage={() => null} />,
    );
    expect(screen.getByText("Revised answer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Previous answer" })).toBe(
        previous,
    );
    expect(previous.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(previous);
});

it.each([
    "interrupted",
    "blocked",
] as const)("keeps the replaced text as an ordinary note when the reply was %s before a new answer", (state) => {
    render(
        <ConversationTurn
            turn={{
                ...revisedTurn,
                state,
                entries: revisedTurn.entries.slice(0, -1),
            }}
            renderMessage={() => null}
        />,
    );
    expect(
        screen.queryByRole("button", { name: "Previous answer" }),
    ).toBeNull();
    fireEvent.click(
        screen.getByRole("button", {
            name: /Inspect work for this reply$/,
        }),
    );
    expect(screen.getByText("Latest draft about approvals.")).toBeTruthy();
});

const firstAnswerLabel =
    "First answer, before any document was read. Not verified.";
const firstAnswer = {
    kind: "note" as const,
    id: "first",
    text: "Coordination is hard to replace.",
    provisional: true,
};

/** The label is read before the answer it qualifies. */
function expectLabelledFirstAnswer() {
    expect(
        screen
            .getByText(firstAnswerLabel)
            .compareDocumentPosition(screen.getByText(firstAnswer.text)) &
            Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
        screen.getByRole("note", { name: "Research partner first answer" }),
    ).toBeTruthy();
}

it("labels the first answer live and inside the folded work, beside a revised answer it never stands in for", () => {
    const turn: ConversationTurnSnapshot = {
        ...revisedTurn,
        entries: [firstAnswer, ...revisedTurn.entries],
    };
    const { rerender } = render(
        <ConversationTurn
            turn={{
                ...turn,
                state: "running",
                entries: turn.entries.slice(0, -1),
            }}
            renderMessage={() => null}
        />,
    );
    expectLabelledFirstAnswer();
    expect(screen.getByText("Revising the answer")).toBeTruthy();
    rerender(<ConversationTurn turn={turn} renderMessage={() => null} />);
    fireEvent.click(
        screen.getByRole("button", { name: /Inspect work for this reply$/ }),
    );
    expectLabelledFirstAnswer();
    expect(screen.getByText("Revised answer")).toBeTruthy();
    expect(screen.queryByText("Latest draft about approvals.")).toBeNull();
});

it.each([
    "interrupted",
    "blocked",
] as const)("keeps the labelled first answer in the work of a %s reply", (state) => {
    render(
        <ConversationTurn
            turn={{ id: "stopped", state, entries: [firstAnswer] }}
            renderMessage={() => null}
        />,
    );
    fireEvent.click(
        screen.getByRole("button", { name: /Inspect work for this reply$/ }),
    );
    expectLabelledFirstAnswer();
    expect(
        screen.queryByRole("button", { name: "Previous answer" }),
    ).toBeNull();
});
