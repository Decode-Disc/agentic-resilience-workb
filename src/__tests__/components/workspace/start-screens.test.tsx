import {
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { useState } from "react";
import { assert, describe, expect, it, vi } from "vitest";
import {
    researchRequest,
    typeInResearchRequest,
} from "@/__tests__/helpers/research-composer";
import {
    firstQuestionRow,
    openFirstQuestion,
} from "@/__tests__/helpers/research-questions";
import { ResearchComposerView } from "@/components/workspace/start/research-composer-view";
import {
    CompanyMandatePanel,
    FramingClarification,
    FramingProposal,
    StartAngleSuggestions,
} from "@/components/workspace/start/start-screens";
import { useCompanySearch } from "@/components/workspace/start/use-company-search";
import { StartScreenPreview } from "@/development/workbench-ui/start-screen-examples";

/** The illustrative framing screen with its first question opened, as before reading or editing it. */
function renderFramingWithFirstQuestionOpen() {
    sessionStorage.clear();
    render(
        <StartScreenPreview
            name="framing"
            theme="light"
            onNavigate={vi.fn()}
        />,
    );
    const program = within(
        screen.getByRole("region", { name: "Proposed framing" }),
    );
    openFirstQuestion(program);
    return program;
}

describe("Start presentation without backend providers", () => {
    it("reports composer edits and shows a value supplied by the caller", async () => {
        const change = vi.fn();
        const { rerender } = render(
            <ComposerFixture value="Initial angle" onValueChange={change} />,
        );
        await waitFor(() =>
            expect(researchRequest().textContent).toBe("Initial angle"),
        );

        await typeInResearchRequest("!");
        expect(change).toHaveBeenLastCalledWith("Initial angle!");

        rerender(
            <ComposerFixture value="Preset angle" onValueChange={change} />,
        );
        await waitFor(() =>
            expect(researchRequest().textContent).toBe("Preset angle"),
        );
    });
    it("reveals the remaining suggested angles on request and moves focus to the first one", () => {
        const select = vi.fn();
        render(
            <StartAngleSuggestions
                angles={[
                    { id: "first", label: "First angle" },
                    { id: "second", label: "Second angle" },
                    { id: "third", label: "Third angle" },
                    { id: "fourth", label: "Fourth angle" },
                ]}
                onSelect={select}
            />,
        );

        fireEvent.click(
            screen.getByRole("button", { name: "Show 2 more requests" }),
        );

        expect(screen.queryByRole("button", { name: /more angle/ })).toBeNull();
        const third = screen.getByRole("button", { name: "Third angle" });
        expect(document.activeElement).toBe(third);
        fireEvent.click(third);
        expect(select).toHaveBeenCalledWith("third");
    });
    it("presents the research program directly without a questionnaire for each economic question", () => {
        render(<FramingFixture />);
        openFirstQuestion();
        expect(
            screen.queryByRole("form", {
                name: "Optional research directions",
            }),
        ).toBeNull();
        expect(
            screen.getByRole("region", { name: "Framing summary" }),
        ).toBeTruthy();
        expect(
            within(
                screen.getByRole("region", { name: "Framing summary" }),
            ).getByText("Who controls routing?"),
        ).toBeTruthy();
        expect(screen.queryByRole("radio")).toBeNull();
    });
    it("updates the proposed scope from a supplied clarification without starting research", () => {
        const start = vi.fn();
        render(<FramingFixture needsContext onStart={start} />);
        fireEvent.click(
            screen.getByRole("radio", { name: "Repair network management" }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
        expect(
            within(
                screen.getByRole("region", { name: "Proposed research scope" }),
            ).getByText("Repair network management"),
        ).toBeTruthy();
        expect(
            within(
                screen.getByRole("region", { name: "Your clarification" }),
            ).getByText("Repair network management"),
        ).toBeTruthy();
        expect(
            screen.queryByRole("region", { name: "Clarify research context" }),
        ).toBeNull();
        // With every question folded, focus returns to the first question of the updated program.
        expect(document.activeElement).toBe(firstQuestionRow());
        expect(start).not.toHaveBeenCalled();
    });
    it("accepts the system proposal without requiring a contextual answer", () => {
        const start = vi.fn();
        render(<FramingFixture needsContext onStart={start} />);
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
        expect(
            screen.queryByRole("region", { name: "Clarify research context" }),
        ).toBeNull();
        expect(
            within(
                screen.getByRole("region", { name: "Your clarification" }),
            ).getByText("Photo-led claims"),
        ).toBeTruthy();
        expect(
            within(
                screen.getByRole("region", { name: "Proposed research scope" }),
            ).getByText("Photo-led claims"),
        ).toBeTruthy();
        expect(start).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Start research" }));
        expect(start).toHaveBeenCalledTimes(1);
    });
    it("accepts a freeform scope and can reopen its context control", () => {
        render(<FramingFixture />);
        fireEvent.click(screen.getByRole("button", { name: "Adjust scope" }));
        fireEvent.change(
            screen.getByRole("textbox", { name: "Or describe another scope" }),
            { target: { value: "Claims intake" } },
        );
        expect(
            screen
                .getAllByRole("radio")
                .some((radio) => radio.getAttribute("aria-checked") === "true"),
        ).toBe(false);
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
        expect(
            within(
                screen.getByRole("region", { name: "Proposed research scope" }),
            ).getByText("Claims intake"),
        ).toBeTruthy();
    });
    it("edits a question inline without taking over the conversation composer", () => {
        const program = renderFramingWithFirstQuestionOpen();
        fireEvent.click(program.getByRole("button", { name: "Edit question" }));
        const editor = within(
            program.getByRole("region", { name: "Framing summary" }),
        ).getByRole("textbox", { name: "Edit research question" });
        expect(document.activeElement).toBe(editor);
        fireEvent.change(editor, {
            target: { value: "Who can change routing rules?" },
        });
        expect(
            program.getByRole("textbox", {
                name: "Refine the framing in your own words",
            }),
        ).toBeTruthy();
        expect(
            program.getByRole<HTMLButtonElement>("button", {
                name: "Start research",
            }).disabled,
        ).toBe(true);
        fireEvent.click(program.getByRole("button", { name: "Save question" }));
        expect(
            program.getByRole("heading", {
                name: "Who can change routing rules?",
            }),
        ).toBeTruthy();
        expect(
            program.getByRole<HTMLButtonElement>("button", {
                name: "Start research",
            }).disabled,
        ).toBe(false);
    });
    it("cancels a question edit without changing its wording and returns focus to its editing command", async () => {
        const program = renderFramingWithFirstQuestionOpen();
        const original = program.getByRole("region", {
            name: "Framing summary",
        }).textContent;
        const edit = program.getByRole("button", { name: "Edit question" });
        edit.focus();
        fireEvent.click(edit);
        fireEvent.change(
            program.getByRole("textbox", { name: "Edit research question" }),
            { target: { value: "Discard this change" } },
        );
        fireEvent.click(program.getByRole("button", { name: "Cancel" }));
        expect(
            program.getByRole("region", { name: "Framing summary" })
                .textContent,
        ).toBe(original);
        await waitFor(() => expect(document.activeElement).toBe(edit));
    });
    it("keeps shifted and composing Enter inside the composer and sends an ordinary Enter", async () => {
        sessionStorage.clear();
        render(
            <StartScreenPreview
                name="framing"
                theme="light"
                onNavigate={vi.fn()}
            />,
        );
        const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Refine the framing in your own words",
        });
        fireEvent.change(input, {
            target: { value: "Inspect the dependencies" },
        });
        fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
        fireEvent.keyDown(input, { key: "Enter", isComposing: true });
        expect(
            within(screen.getByRole("log")).queryByText(
                "Inspect the dependencies",
            ),
        ).toBeNull();
        expect(input.value).toBe("Inspect the dependencies");
        fireEvent.keyDown(input, { key: "Enter" });
        await waitFor(() =>
            expect(
                within(screen.getByRole("log")).getByText(
                    "Inspect the dependencies",
                ),
            ).toBeTruthy(),
        );
        expect(input.value).toBe("");
    });
    it("keeps confirmation controls disabled while its caller is preparing framing", () => {
        render(
            <CompanyMandatePanel
                company={{
                    legalName: "ExampleCo",
                    ticker: "EXAMPLE",
                    exchange: "Illustrative",
                    cik: "Fixture",
                }}
                mandate="Primary sources first"
                pending
                onConfirm={vi.fn()}
                onChangeCompany={vi.fn()}
            />,
        );
        expect(
            screen.getByRole<HTMLButtonElement>("button", {
                name: "Preparing framing…",
            }).disabled,
        ).toBe(true);
        expect(
            screen.getByRole<HTMLButtonElement>("button", {
                name: "Back",
            }).disabled,
        ).toBe(true);
    });
});

function FramingFixture({
    onStart = () => {},
    needsContext = false,
}: {
    onStart?: () => void;
    needsContext?: boolean;
}) {
    const [showContext, setShowContext] = useState(needsContext);
    const [choice, setChoice] = useState("Photo-led claims");
    const [draft, setDraft] = useState("");
    const continueScope = () => {
        const answer = draft.trim() || choice;
        setScope(answer);
        setContext({ question: "Activity to examine", answer });
        setDraft("");
        setShowContext(false);
    };
    const [scope, setScope] = useState("Photo-led claims");
    const [context, setContext] = useState<{
        question: string;
        answer: string;
    }>();
    const [questions] = useState([
        {
            id: "q1",
            label: "Q1",
            text: "Who controls routing?",
            rationale: "Distinguish running the flow from deciding its rules.",
        },
        {
            id: "q2",
            label: "Q2",
            text: "What makes the data difficult to replace?",
            rationale: "Investigate what can be reproduced.",
        },
    ]);
    return (
        <FramingProposal
            introduction="Proposed scope"
            scope={scope}
            suppliedContext={context}
            clarification={
                showContext ? (
                    <FramingClarification
                        question={{
                            id: "activity",
                            prompt: "Which activity would you like to examine?",
                            reason: "The activity changes the research scope.",
                            proposedValue: "Photo-led claims",
                            choices: [
                                {
                                    value: "Photo-led claims",
                                    label: "Photo-led claims",
                                },
                                {
                                    value: "Repair network management",
                                    label: "Repair network management",
                                },
                            ],
                        }}
                        value={draft.trim() ? "" : choice}
                        onChange={(value) => {
                            setChoice(value);
                            setDraft("");
                        }}
                        onContinue={continueScope}
                    />
                ) : undefined
            }
            composer={
                showContext ? (
                    <div>
                        <input
                            aria-label="Or describe another scope"
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                        />
                        <button type="button" onClick={continueScope}>
                            Continue
                        </button>
                    </div>
                ) : undefined
            }
            onAdjustScope={() => setShowContext(true)}
            questions={questions}
            onStart={onStart}
        />
    );
}

it("keeps an unfinished question edit and launch guard when the pending program is folded", () => {
    sessionStorage.clear();
    render(
        <StartScreenPreview
            name="framing"
            theme="light"
            onNavigate={vi.fn()}
        />,
    );
    openFirstQuestion();
    fireEvent.click(screen.getByRole("button", { name: "Edit question" }));
    const editor = screen.getByRole("textbox", {
        name: "Edit research question",
    });
    fireEvent.change(editor, {
        target: { value: "Who can replace a service?" },
    });
    const disclosure = screen
        .getByText("Proposed research program", { selector: "summary span" })
        .closest("details");
    if (!disclosure) throw new Error("Missing pending program disclosure");
    fireEvent.click(
        screen.getByText("Proposed research program", {
            selector: "summary span",
        }),
    );
    expect(disclosure.open).toBe(false);
    expect(
        screen.getByRole<HTMLButtonElement>("button", {
            name: "Start research",
        }).disabled,
    ).toBe(true);
    fireEvent.click(
        screen.getByText("Proposed research program", {
            selector: "summary span",
        }),
    );
    expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Edit research question",
        }).value,
    ).toBe("Who can replace a service?");
});

it("lists every question of a prepared program and opens one at a time with its rationale", () => {
    const questions = [
        {
            id: "a",
            label: "Q1",
            shortLabel: "Position",
            text: "Who controls routing?",
            rationale: "Separate control from supply.",
        },
        {
            id: "b",
            label: "Q2",
            shortLabel: "Switching",
            text: "What would a customer rebuild?",
            rationale: "Examine dependencies.",
        },
    ];
    const start = vi.fn();
    render(
        <FramingProposal
            collapsible
            questions={questions}
            composer={<p>Conversation input</p>}
            onStart={start}
            onEditRequest={vi.fn()}
            onAddRequest={vi.fn()}
        />,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    const first = screen.getByRole("button", { name: "1 Position" });
    const second = screen.getByRole("button", { name: "2 Switching" });
    // Every question starts folded; the analyst opens the one to read.
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Separate control from supply.")).toBeNull();

    fireEvent.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(
        screen.getByRole("heading", { name: "Who controls routing?" }),
    ).toBeTruthy();
    expect(screen.getByText("Separate control from supply.")).toBeTruthy();
    expect(screen.queryByText("What would a customer rebuild?")).toBeNull();

    fireEvent.click(second);
    expect(second.getAttribute("aria-expanded")).toBe("true");
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(
        screen.getByRole("heading", { name: "What would a customer rebuild?" }),
    ).toBeTruthy();
    expect(screen.queryByText("Who controls routing?")).toBeNull();

    fireEvent.click(second);
    expect(second.getAttribute("aria-expanded")).toBe("false");
    expect(
        screen.queryByRole("region", { name: "Framing summary" }),
    ).toBeNull();

    fireEvent.click(screen.getByText("Hide questions"));
    expect(screen.queryByRole("button", { name: "1 Position" })).toBeNull();
    expect(screen.queryByText("Position · Switching")).toBeNull();
    expect(screen.getByText("2 questions")).toBeTruthy();
    expect(screen.getByText("Show questions")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start research" }));
    expect(start).toHaveBeenCalledOnce();
});

it("lets a clamped question reveal its full wording and rationale on request", () => {
    render(
        <FramingProposal
            questions={[
                {
                    id: "a",
                    label: "Q1",
                    shortLabel: "Position",
                    text: "Who controls routing?",
                    rationale: "Separate control from supply.",
                },
            ]}
            onStart={vi.fn()}
        />,
    );
    openFirstQuestion();
    const summary = screen.getByRole("region", { name: "Framing summary" });
    const more = within(summary).getByRole("button", {
        name: "Read more",
    });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(summary.hasAttribute("data-full")).toBe(false);
    fireEvent.click(more);
    expect(
        within(summary)
            .getByRole("button", { name: "Show less" })
            .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(summary.hasAttribute("data-full")).toBe(true);
});

it("keeps a conditional question collapsed beside clean, unmutated question text", () => {
    const hypothesis = "The analyst means the July 2024 reinspection launch.";
    const questions = [
        {
            id: "review",
            label: "1 Review",
            shortLabel: "Review",
            text: "Who controls estimate review?",
            rationale: "Identify workflow authority.",
            condition: hypothesis,
        },
        {
            id: "bypass",
            label: "2 Bypass",
            shortLabel: "Bypass",
            text: "How does the launch affect bypass?",
            rationale: "Test substitution.",
        },
    ];
    const { rerender } = render(<FramingProposal questions={questions} />);
    const first = screen.getByRole("button", { name: "1 Review" });
    expect(first.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Who controls estimate review?")).toBeTruthy();
    // The condition is available on demand and does not read as a description.
    const summary = screen.getByText("Condition", {
        selector: ".chat-question-condition > summary",
    });
    expect(summary.closest("details")?.open).toBe(false);
    fireEvent.click(summary);
    expect(summary.closest("details")?.open).toBe(true);
    expect(screen.getByText(hypothesis)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "2 Bypass" }));
    expect(screen.queryByText(hypothesis)).toBeNull();
    rerender(
        <FramingProposal
            questions={questions}
            editing={{
                questionId: "review",
                text: "Who controls estimate review?",
            }}
            onEditChange={vi.fn()}
            onEditCancel={vi.fn()}
            onEditSave={vi.fn()}
        />,
    );
    fireEvent.click(screen.getByRole("button", { name: "1 Review" }));
    expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Edit research question",
        }).value,
    ).toBe("Who controls estimate review?");
    const editingSummary = screen.getByText("Condition");
    expect(editingSummary.closest("details")?.open).toBe(false);
});

it("keeps full questions visible while their rationales open and close independently", () => {
    render(
        <FramingProposal
            questionTitles
            questions={[
                {
                    id: "a",
                    label: "Control",
                    text: "Who controls routing?",
                    rationale: "Locate the decision.",
                },
                {
                    id: "b",
                    label: "Cost",
                    text: "Who bears the cost?",
                    rationale: "Locate the expense.",
                },
            ]}
        />,
    );
    const first = screen.getByRole("button", {
        name: "Q1 Who controls routing?",
    });
    const second = screen.getByRole("button", {
        name: "Q2 Who bears the cost?",
    });
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Locate the decision.")).toBeNull();
    fireEvent.click(first);
    fireEvent.click(second);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(second.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(first);
    expect(screen.queryByText("Locate the decision.")).toBeNull();
    expect(screen.getByText("Locate the expense.")).toBeTruthy();
});

it("keeps a source without a reader inspectable and hides comparison when no candidate remains", () => {
    const source = "https://example.org/announcement";
    const view = render(
        <FramingProposal
            questions={[]}
            uncertainty={{
                eventPhrase: "recent change",
                sentence: "Which release do you mean?",
                candidates: [
                    {
                        id: "release",
                        questions: [],
                        label: "Release",
                        passages: [
                            {
                                excerpt: "The issuer announced a release.",
                                publishedAt: null,
                                publisher: "example.org",
                                originalUrl: source,
                            },
                        ],
                    },
                    {
                        id: "withdrawal",
                        questions: [],
                        label: "Withdrawal",
                        passages: [],
                    },
                ],
            }}
        />,
    );
    fireEvent.click(
        screen.getByRole("button", { name: /can mean two events/ }),
    );
    const sheet = within(screen.getByRole("radiogroup"));
    expect(
        sheet.getByRole("link", { name: /Open original/ }).getAttribute("href"),
    ).toBe(source);

    expect(sheet.getByText("No passage found")).toBeTruthy();
    expect(sheet.queryByRole("button", { name: "Read document" })).toBeNull();
    view.rerender(
        <FramingProposal
            questions={[]}
            uncertainty={{
                eventPhrase: "recent change",
                sentence: "The event is still open.",
                candidates: [],
            }}
        />,
    );
    expect(screen.getByText(/Event unidentified/)).toBeTruthy();
    expect(
        screen.queryByRole("button", { name: /possible events?/ }),
    ).toBeNull();
});

it("keeps candidate versions behind one disclosure and separates inspecting from choosing", () => {
    const choose = vi.fn();
    const qs = ["common", "sale", "launch"].map((id) => ({
        id,
        label: id,
        text: `Who controls ${id}?`,
        rationale: "Check decision rights.",
    }));
    render(
        <FramingProposal
            questions={qs}
            onChooseEvent={choose}
            uncertainty={{
                eventPhrase: "latest change",
                sentence: "",
                candidates: qs.slice(1).map((q) => ({
                    id: q.id,
                    label: q.id,
                    questions: [q],
                    passages: [],
                })),
            }}
        />,
    );
    expect(screen.queryByText("Who controls sale?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /\+1 question on/ }));
    const radios = screen.getAllByRole("radio");
    assert(radios[0] && radios[1]);
    fireEvent.keyDown(radios[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(radios[1]);
    expect(choose).not.toHaveBeenCalled();
    fireEvent.keyDown(radios[1], { key: " " });
    expect(choose).toHaveBeenCalledWith("launch");
});

it("Suggest questions submits from a program with spare capacity and disappears at capacity", () => {
    const suggest = vi.fn();
    const props = {
        questions: [
            {
                id: "a",
                label: "Q1",
                shortLabel: "Control",
                text: "Who sets prices?",
                rationale: "Assess pricing power.",
            },
        ],
        onAddRequest: vi.fn(),
        onSuggestQuestions: suggest,
    };
    const view = render(<FramingProposal {...props} questionLimit={2} />);
    fireEvent.click(
        screen.getByRole("button", { name: "Suggest research questions" }),
    );
    expect(suggest).toHaveBeenCalledTimes(1);
    view.rerender(<FramingProposal {...props} questionLimit={1} />);
    expect(
        screen.queryByRole("button", { name: "Suggest research questions" }),
    ).toBeNull();
});

it("a question shared by candidate events occupies one position and has one summary label", async () => {
    const { programSlots, programLabels } = await import(
        "@/components/workspace/start/program-slots"
    );
    const questions = [{ id: "shared", text: "Who decides?" }];
    const open = {
        eventPhrase: "the announcement",
        sentence: "",
        candidates: ["Launch", "Renewal"].map((label) => ({
            id: label,
            label,
            passages: [],
            questions,
        })),
    };
    expect(programSlots(questions, open).slots).toMatchObject([
        { versions: [{ event: "Launch or Renewal", question: questions[0] }] },
    ]);
    expect(programLabels(questions, open, (q) => q.text)).toEqual([
        { label: "Who decides?" },
    ]);
});

function ComposerFixture({
    value,
    onValueChange,
}: {
    value: string;
    onValueChange: (value: string) => void;
}) {
    const search = useCompanySearch({ search: async () => [], ready: true });
    return (
        <ResearchComposerView
            value={value}
            onValueChange={onValueChange}
            placeholder="Describe the resilience question (optional). Type @ to add the company."
            company={null}
            selectingCik={null}
            selectionError={null}
            search={search}
            onSelectCompany={async () => false}
            onRemoveCompany={() => undefined}
            slotOpen={false}
            onSlotOpenChange={() => undefined}
            toolbar={<span>Supplied toolbar</span>}
        />
    );
}
