import { api } from "@convex/_generated/api";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import {
    prepareConnectedStart,
    readySnapshot,
    runId,
} from "@/__tests__/helpers/connected-start";
import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import { openFirstQuestion } from "@/__tests__/helpers/research-questions";
import { ConnectedStartWorkspace } from "@/components/workspace/start/connected-start-workspace";
import {
    FINISHING_REPLY_COPY,
    PROGRAM_UPDATE_HELD_COPY,
} from "@/lib/presentation/workbench";

vi.mock(
    "convex/react",
    async () =>
        (await import("@/__tests__/helpers/convex-react-harness"))
            .convexReactHarness.module,
);
vi.mock("@tanstack/react-router", async (original) => ({
    ...(await original<typeof import("@tanstack/react-router")>()),
    useNavigate: () => vi.fn(),
}));
beforeEach(prepareConnectedStart);

const turnId = "turn-program";
const operation = (id: string, framingStep: object, values: object = {}) => ({
    id,
    name: "operation",
    title: `Recorded ${id}`,
    summary: "",
    status: "completed",
    succeeded: true,
    createdAt: 2,
    framingStep,
    ...values,
});
const search = operation("search", {
    kind: "search",
    query: "Example Technology claims routing",
});
const page = operation("page", {
    kind: "page",
    title: "How claims are routed",
    url: "https://www.claims.example/routing",
});
const saved = operation("save", { kind: "program" });
const activeWork = (operations: object[]) => ({
    turn: { _id: turnId, status: "active", createdAt: 1 },
    missionStatus: "running",
    notes: [],
    operations,
    operationsLimited: false,
});
const withoutProgram = {
    ...readySnapshot,
    framing: {
        ...readySnapshot.framing,
        revision: 1,
        content: { scope: "", questions: [] },
    },
};
function show(snapshot: object, running = true) {
    convexReactHarness.query(api.workbench.snapshot).returns(snapshot);
    convexReactHarness.query(api.execution.conversations.get).returns({
        activeTurn: running ? { _id: turnId, status: "active" } : null,
        execution: running ? { status: "running" } : null,
        queuedCount: 0,
        queuePaused: false,
    });
}
const workspace = () => <ConnectedStartWorkspace runId={runId} />;
const steps = () =>
    within(screen.getByRole("list", { name: "Work on the research program" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent);

test("the opening wait names each search and page in the program's place, and not again in the conversation", () => {
    show({
        ...withoutProgram,
        programUpdate: "preparing",
        activeWork: activeWork([
            search,
            { ...page, status: "pending", succeeded: undefined },
        ]),
    });
    const view = render(workspace());
    const program = screen.getByRole("region", { name: "Pending action" });
    // The context card says it too, instead of counting zero questions.
    expect(screen.queryByText("0 questions")).toBeNull();
    // Open, the steps carry the state; folded, one short summary does.
    expect(within(program).queryByText("In preparation")).toBeNull();
    fireEvent.click(within(program).getByText("Hide steps"));
    expect(within(program).getByText("In preparation")).toBeTruthy();
    fireEvent.click(within(program).getByText("Show steps"));
    expect(steps()).toEqual([
        "Searched the webExample Technology claims routing",
        "ReadingHow claims are routedclaims.example",
    ]);
    expect(screen.queryByText("Recorded search")).toBeNull();
    expect(screen.queryByRole("button", { name: /Start research/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add/ })).toBeNull();

    show({
        ...withoutProgram,
        programUpdate: "ready",
        activeWork: activeWork([
            search,
            page,
            { ...saved, id: "refused", succeeded: false },
            saved,
        ]),
    });
    view.rerender(workspace());
    expect(steps().slice(2)).toEqual([
        "Research program drafted",
        FINISHING_REPLY_COPY,
    ]);
    expect(view.container.textContent).not.toMatch(
        /adjust_framing|acquire_document|search_public_context|programUpdate/,
    );
});

test("a page that could not be read says so, and nothing claims the program is being saved before it is", () => {
    show({
        ...withoutProgram,
        programUpdate: "preparing",
        activeWork: activeWork([{ ...page, succeeded: false }]),
    });
    render(workspace());
    expect(steps()).toEqual([
        "Could not readHow claims are routedclaims.example",
        "Working on the research program",
    ]);
});

test("the first program opens when it arrives, even if its steps were folded", () => {
    show({
        ...withoutProgram,
        programUpdate: "ready",
        activeWork: activeWork([saved]),
    });
    const view = render(workspace());
    fireEvent.click(screen.getByText("Hide steps"));
    expect(screen.getByText("Show steps")).toBeTruthy();
    show({
        ...readySnapshot,
        programUpdate: null,
        activeWork: activeWork([saved]),
    });
    view.rerender(workspace());
    expect(screen.getByText("Hide questions")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Framed questions" })).toBeTruthy();
});

test("an updated program keeps the analyst's folded view", () => {
    show({
        ...readySnapshot,
        programUpdate: "updating",
        activeWork: activeWork([saved]),
    });
    const view = render(workspace());
    fireEvent.click(screen.getByText("Hide questions"));
    show({ ...readySnapshot, programUpdate: null, activeWork: null }, false);
    view.rerender(workspace());
    expect(screen.getByText("Show questions")).toBeTruthy();
});

test("while an update waits, the current questions stay readable but cannot be changed or started", () => {
    show({
        ...readySnapshot,
        questionTitles: true,
        programUpdate: "updating",
        activeWork: activeWork([saved]),
    });
    render(workspace());
    expect(screen.getByText(/Updating/)).toBeTruthy();
    expect(
        screen.getByRole("status", { name: "Research partner response status" })
            .textContent,
    ).toBe(FINISHING_REPLY_COPY);
    openFirstQuestion();
    expect(screen.getByText("Distinguish control from supply.")).toBeTruthy();
    expect(
        screen.getByRole("button", { name: /^Edit/ }).hasAttribute("disabled"),
    ).toBe(true);
    const start = screen.getByRole("button", { name: /Start research/ });
    expect(start.hasAttribute("disabled")).toBe(true);
    // Assistive technology hears why; the visible header already says the program is updating.
    const reason = start.getAttribute("aria-describedby");
    expect(reason && document.getElementById(reason)?.textContent).toBe(
        PROGRAM_UPDATE_HELD_COPY,
    );
});

test("a wording the analyst is editing survives the wait and the arrival of an update", () => {
    show(
        { ...readySnapshot, questionTitles: true, programUpdate: null },
        false,
    );
    const view = render(workspace());
    openFirstQuestion();
    fireEvent.click(screen.getByRole("button", { name: /^Edit/ }));
    const field = () =>
        screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Edit framed question",
        });
    fireEvent.change(field(), { target: { value: "My own wording?" } });
    for (const programUpdate of ["updating", null]) {
        show({
            ...readySnapshot,
            questionTitles: true,
            programUpdate,
            activeWork: activeWork([saved]),
        });
        view.rerender(workspace());
        expect(field().value).toBe("My own wording?");
        expect(document.activeElement).toBe(field());
    }
});
