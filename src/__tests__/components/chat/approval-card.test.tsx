import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
    ApprovalCard,
    type ApprovalCardOption,
} from "@/components/chat/approval-card";

const timeLimitOptions: ApprovalCardOption<
    "alternative" | "once" | "always"
>[] = [
    {
        value: "alternative",
        label: "Use what's prepared",
        consequence: "Finishes preparation with the sources already captured.",
    },
    {
        value: "once",
        label: "Continue preparation",
        consequence: "Keeps gathering sources in another preparation window.",
        standing: { value: "always", label: "Always continue" },
    },
];

function renderTimeLimit(
    overrides: Partial<Parameters<typeof ApprovalCard>[0]> = {},
) {
    const onChoose = vi.fn();
    render(
        <ApprovalCard
            title="The Source researcher reached its time limit"
            state="request"
            options={timeLimitOptions}
            onChoose={onChoose}
            {...overrides}
        />,
    );
    return onChoose;
}

const confirm = () => screen.getByRole("button", { name: /^Confirm/ });

test("nothing is chosen until the analyst selects an outcome and confirms it", () => {
    const onChoose = renderTimeLimit();
    expect(screen.getByText("Needs your decision")).toBeTruthy();
    expect(confirm()).toHaveProperty("disabled", true);
    expect(screen.queryAllByRole("button", { pressed: true })).toHaveLength(0);

    fireEvent.click(
        screen.getByRole("button", { name: /^Use what's prepared/ }),
    );
    expect(onChoose).not.toHaveBeenCalled();
    expect(confirm().textContent).toBe("Confirm: Use what's prepared");
    fireEvent.click(confirm());
    expect(onChoose).toHaveBeenCalledWith("alternative");
});

test("each outcome shows its consequence before it is chosen", () => {
    renderTimeLimit();
    const option = screen.getByRole("button", {
        name: /^Continue preparation/,
    });
    expect(option.textContent).toContain(
        "Keeps gathering sources in another preparation window.",
    );
});

test("a standing permission is offered only beside the outcome that allows it, unchecked", () => {
    const onChoose = renderTimeLimit();
    fireEvent.click(
        screen.getByRole("button", { name: /^Use what's prepared/ }),
    );
    expect(screen.queryByRole("checkbox")).toBeNull();

    fireEvent.click(
        screen.getByRole("button", { name: /^Continue preparation/ }),
    );
    const remember = screen.getByRole("checkbox", {
        name: "Don’t ask again for this dossier",
    });
    expect(remember.getAttribute("aria-checked")).toBe("false");
    expect(confirm().textContent).toBe("Confirm: Continue preparation");

    fireEvent.click(remember);
    expect(confirm().textContent).toBe("Confirm: Always continue");
    fireEvent.click(confirm());
    expect(onChoose).toHaveBeenCalledWith("always");
});

test("a standing permission does not carry over to another outcome", () => {
    const onChoose = renderTimeLimit();
    fireEvent.click(
        screen.getByRole("button", { name: /^Continue preparation/ }),
    );
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(
        screen.getByRole("button", { name: /^Use what's prepared/ }),
    );
    fireEvent.click(
        screen.getByRole("button", { name: /^Continue preparation/ }),
    );
    expect(screen.getByRole("checkbox").getAttribute("aria-checked")).toBe(
        "false",
    );
    fireEvent.click(
        screen.getByRole("button", { name: /^Use what's prepared/ }),
    );
    fireEvent.click(confirm());
    expect(onChoose).toHaveBeenCalledWith("alternative");
});

test("number keys choose an outcome and Enter on the chosen outcome confirms it", () => {
    const onChoose = renderTimeLimit();
    const first = screen.getByRole("button", { name: /^Use what's prepared/ });
    first.focus();
    fireEvent.keyDown(first, { key: "2" });
    const second = screen.getByRole("button", {
        name: /^Continue preparation/,
    });
    expect(second.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("once");
});

test("a blocked outcome explains why and cannot be chosen", () => {
    const reason =
        "Another of your analyses is running. Continue when it finishes, or use what's prepared now.";
    renderTimeLimit({
        options: [
            timeLimitOptions[0] as ApprovalCardOption<
                "alternative" | "once" | "always"
            >,
            {
                ...(timeLimitOptions[1] as ApprovalCardOption<
                    "once" | "always"
                >),
                disabledReason: reason,
            },
        ],
    });
    const blocked = screen.getByRole("button", {
        name: /^Continue preparation/,
    });
    expect(blocked).toHaveProperty("disabled", true);
    const text = (blocked.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    expect(text).toContain(reason);
    expect(
        screen.getByRole("button", { name: /^Use what's prepared/ }),
    ).toHaveProperty("disabled", false);
});

test("a decided request collapses to its receipt without choices", () => {
    renderTimeLimit({
        state: "superseded",
        statusLabel: "Superseded: Continue preparation was not applied.",
    });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe(
        "Superseded: Continue preparation was not applied.",
    );
});

test.each([
    false,
    true,
])("a receipt restores removed-choice focus without taking focus from another task (outside=%s)", (outside) => {
    const view = (state: "request" | "done") => (
        <>
            <button type="button">Another task</button>
            <ApprovalCard
                title="Pause research?"
                state={state}
                statusLabel={state === "done" ? "Research paused." : undefined}
                options={[
                    {
                        value: "once",
                        label: "Pause research",
                        consequence: "Suspends research progression.",
                    },
                ]}
                onChoose={vi.fn()}
            />
        </>
    );
    const { rerender } = render(view("request"));
    const otherTask = screen.getByRole("button", { name: "Another task" });
    (outside
        ? otherTask
        : screen.getByRole("button", { name: /^Pause research/ })
    ).focus();
    rerender(view("done"));
    const receipt = screen.getByRole("status");
    expect(receipt.textContent).toBe("Research paused.");
    expect(
        screen.queryByRole("button", { name: /^Pause research/ }),
    ).toBeNull();
    expect(document.activeElement).toBe(outside ? otherTask : receipt);
});
