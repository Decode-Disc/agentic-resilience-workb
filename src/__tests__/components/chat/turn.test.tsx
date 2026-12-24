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

it("shows live work as notes in place, folded finished steps and one moving line with its seconds", () => {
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
