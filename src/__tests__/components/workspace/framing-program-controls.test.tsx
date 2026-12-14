import {
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FramingProposal } from "@/components/workspace/start/start-screens";
import {
    QUESTION_EDIT_OPEN_COPY,
    QUESTION_SAVE_PENDING_COPY,
    questionCapacityCopy,
} from "@/lib/presentation/workbench";

const [first, second] = [
    {
        id: "a",
        label: "Q1",
        shortLabel: "Pricing",
        text: "Who sets prices in the core activity?",
        rationale: "Assess pricing power.",
    },
    {
        id: "b",
        label: "Q2",
        shortLabel: "Switching",
        text: "What would customers rebuild to switch?",
        rationale: "Assess switching costs.",
    },
] as const;
const questions = [first, second];

function addCommand() {
    return screen.getByRole("button", { name: "Add research question" });
}

it.each([
    {
        state: "the program is at capacity",
        props: { addUnavailableReason: questionCapacityCopy(2) },
        reason: questionCapacityCopy(2),
    },
    {
        state: "another question is being edited",
        props: { editing: { questionId: "a", text: first.text } },
        reason: QUESTION_EDIT_OPEN_COPY,
    },
    {
        state: "the analyst's change is being saved",
        props: { pending: true },
        reason: QUESTION_SAVE_PENDING_COPY,
    },
])("explains on tap why Add question is unavailable while $state", ({
    props,
    reason,
}) => {
    const add = vi.fn();
    render(
        <FramingProposal
            questionTitles
            questions={questions}
            onAddRequest={add}
            onStart={vi.fn()}
            {...props}
        />,
    );
    const command = addCommand();
    // It stays reachable by keyboard and touch so the reason can be read.
    expect(command.hasAttribute("disabled")).toBe(false);
    expect(command.getAttribute("aria-disabled")).toBe("true");
    const description = command.getAttribute("aria-describedby");
    expect(
        description && document.getElementById(description)?.textContent,
    ).toBe(reason);

    fireEvent.click(command);

    expect(add).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toBe(reason);
});

it("adds a question when nothing blocks it", () => {
    const add = vi.fn();
    render(
        <FramingProposal
            questionTitles
            questions={questions}
            onAddRequest={add}
            onStart={vi.fn()}
        />,
    );
    expect(addCommand().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(addCommand());
    expect(add).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
});

it("edits a titled question in place instead of repeating its wording above the field", () => {
    render(
        <FramingProposal
            questionTitles
            questions={questions}
            editing={{ questionId: "a", text: first.text }}
            onEditRequest={vi.fn()}
            onStart={vi.fn()}
        />,
    );
    const list = screen.getByRole("list", { name: "Research questions" });
    const field = within(list).getByRole<HTMLTextAreaElement>("textbox", {
        name: "Edit research question",
    });
    expect(field.value).toBe(first.text);
    // The wording appears once: in the field, not again as the row title.
    expect(
        within(list).queryAllByText(first.text, {
            ignore: "textarea",
        }),
    ).toHaveLength(0);
    expect(within(list).getByText("Assess pricing power.")).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
        within(list).getByRole("button", { name: "Save question" }),
    ).toBeTruthy();
    // Other questions keep their rows.
    expect(
        within(list).getByRole("button", { name: /What would customers/ }),
    ).toBeTruthy();
});

it("keeps the analyst's clarification readable beside the question it changed", () => {
    render(
        <FramingProposal
            questionTitles
            questions={questions}
            clarifiedQuestionId="b"
            suppliedContext={{ answer: "the issue with the CEO" }}
            onStart={vi.fn()}
        />,
    );
    const clarification = screen.getByRole("region", {
        name: "Your clarification",
    });
    expect(clarification.closest("li")?.textContent).toContain(second.text);
    expect(clarification.querySelector("details")).toBeNull();
    expect(clarification.textContent).toBe(
        "You clarified: the issue with the CEO",
    );
    expect(
        within(clarification).getByText("the issue with the CEO").tagName,
    ).toBe("Q");
});

it("opens a folded program on a question requested from elsewhere and moves focus to it", async () => {
    const props = {
        questionTitles: true,
        collapsible: true,
        composer: <textarea aria-label="Refine the framing" />,
        questions,
        onStart: vi.fn(),
    };
    const view = render(<FramingProposal {...props} />);
    fireEvent.click(screen.getByText("Hide questions"));
    expect(
        screen.queryByRole("list", { name: "Research questions" }),
    ).toBeNull();

    view.rerender(
        <FramingProposal {...props} revealedQuestion={{ id: "b" }} />,
    );

    const row = within(
        screen.getByRole("list", { name: "Research questions" }),
    ).getByRole("button", { name: /What would customers/ });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(row));
});
