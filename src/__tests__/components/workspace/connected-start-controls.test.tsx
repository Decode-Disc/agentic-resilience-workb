import { api } from "@convex/_generated/api";
import {
    act,
    fireEvent,
    render,
    renderHook,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, expect, test, vi } from "vitest";
import {
    prepareConnectedStart,
    readySnapshot,
    runId,
    startMutations,
} from "@/__tests__/helpers/connected-start";
import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import { ConnectedStartWorkspace } from "@/components/workspace/start/connected-start-workspace";
import { useReplyStop } from "@/components/workspace/start/use-reply-stop";

vi.mock(
    "convex/react",
    async () =>
        (await import("@/__tests__/helpers/convex-react-harness"))
            .convexReactHarness.module,
);
vi.mock("@tanstack/react-router", async (original) => ({
    ...(await original<typeof import("@tanstack/react-router")>()),
    useNavigate: () => vi.fn(),
    // Launched dossiers show the section navigation; its links need no router here.
    Link: ({
        children,
        to,
        params: _params,
        search: _search,
        ...props
    }: React.ComponentProps<"a"> & {
        to: string;
        params?: unknown;
        search?: unknown;
    }) => (
        <a href={to} {...props}>
            {children}
        </a>
    ),
}));
const { pause, resumeResearch } = startMutations;
beforeEach(prepareConnectedStart);

const researchingSnapshot = (
    run: Record<string, unknown> = {},
    overrides: Record<string, unknown> = {},
) => ({
    ...readySnapshot,
    run: {
        ...readySnapshot.run,
        fixedFramingRevisionId: "framing-1",
        lifecycleState: "discovering_sources",
        executionStatus: "running",
        executionGeneration: 3,
        ...run,
    },
    sourcesWork: {
        missionId: "sources-mission",
        startedAt: 1,
        operations: [
            {
                id: "read-filing",
                title: "Read filing",
                status: "completed",
                succeeded: true,
                createdAt: 1,
            },
        ],
        operationsLimited: false,
    },
    ...overrides,
});
const sourcesRow = () =>
    within(
        screen.getByRole("region", {
            name: "Source researcher · Source preparation",
        }),
    );

test("the Source researcher's row pauses, withdraws the pause and resumes", async () => {
    const snapshot = convexReactHarness.query(api.workbench.snapshot);
    snapshot.returns(researchingSnapshot());
    const view = render(<ConnectedStartWorkspace runId={runId} />);
    fireEvent.click(
        sourcesRow().getByRole("button", { name: "Pause Source researcher" }),
    );
    await waitFor(() =>
        expect(pause).toHaveBeenCalledWith({ runId, expectedGeneration: 3 }),
    );
    snapshot.returns(researchingSnapshot({ researchPauseRequested: true }));
    view.rerender(<ConnectedStartWorkspace runId={runId} />);
    expect(sourcesRow().getByText("Finishing the current step")).toBeTruthy();
    fireEvent.click(
        sourcesRow().getByRole("button", {
            name: "Keep researching: Source researcher",
        }),
    );
    await waitFor(() => expect(resumeResearch).toHaveBeenCalledTimes(1));
    snapshot.returns(
        researchingSnapshot(
            { executionStatus: "paused", pauseReason: "analyst" },
            { sourcesPhase: "paused" },
        ),
    );
    view.rerender(<ConnectedStartWorkspace runId={runId} />);
    fireEvent.click(
        sourcesRow().getByRole("button", { name: "Resume Source researcher" }),
    );
    await waitFor(() => expect(resumeResearch).toHaveBeenCalledTimes(2));
});

test("a paused Source researcher offers what is prepared from its own row", async () => {
    const usePrepared = vi.fn().mockResolvedValue(undefined);
    convexReactHarness
        .mutation(api.execution.approvals.usePreparedSources)
        .uses(usePrepared);
    convexReactHarness
        .query(api.workbench.snapshot)
        .returns(
            researchingSnapshot(
                { executionStatus: "paused", pauseReason: "analyst" },
                { sourcesPhase: "paused", sourcesSettlementAvailable: true },
            ),
        );
    render(<ConnectedStartWorkspace runId={runId} />);
    fireEvent.click(
        sourcesRow().getByRole("button", { name: "Use what's prepared" }),
    );
    await waitFor(() =>
        expect(usePrepared).toHaveBeenCalledWith({
            runId,
            expectedGeneration: 3,
        }),
    );
});

const queuedMessage = (id = "waiting-message") => ({
    results: [
        {
            _id: id,
            runId,
            requestKey: "waiting",
            role: "user",
            delivery: "queue",
            status: "queued",
            text: "Inspect the existing material",
            createdAt: 1,
            work: null,
        },
    ],
    status: "Exhausted",
    loadMore: vi.fn(),
});
const conversationState = (execution?: string) => ({
    activeTurn: execution
        ? { _id: "turn-active", status: "active", createdAt: 1 }
        : null,
    execution: execution ? { status: execution } : null,
    queuedCount: execution ? 0 : 1,
    queuePaused: false,
});
const stopMutations = () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const remove = vi.fn().mockResolvedValue(undefined);
    convexReactHarness
        .mutation(api.execution.conversations.stopResponse)
        .uses(stop);
    convexReactHarness
        .mutation(api.execution.conversations.removeQueued)
        .uses(remove);
    return { stop, remove };
};

test("a reply waiting on its own steps can still be stopped, and says so until it ends", async () => {
    const { stop } = stopMutations();
    const state = convexReactHarness.query(api.execution.conversations.get);
    state.returns(conversationState("waiting"));
    const view = render(<ConnectedStartWorkspace runId={runId} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
    await waitFor(() =>
        expect(stop).toHaveBeenCalledWith({ runId, turnId: "turn-active" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Stopping…" }));
    expect(stop).toHaveBeenCalledTimes(1);
    state.returns({ ...conversationState(), queuedCount: 0 });
    view.rerender(<ConnectedStartWorkspace runId={runId} />);
    await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Stopping…" })).toBeNull(),
    );
});

test("a queued message stored apart from the page shows its text in the queue", async () => {
    convexReactHarness
        .query(api.execution.conversations.readMessageBody)
        .returns({
            content: "Compare it with the Q2 filing.",
            offset: 0,
            totalCharacters: 30,
            nextIndex: null,
        });
    convexReactHarness
        .query(api.execution.conversations.get)
        .returns({ ...conversationState("running"), queuedCount: 1 });
    const page = queuedMessage();
    convexReactHarness.paginatedQuery(api.workbench.history).returns({
        ...page,
        results: page.results.map((message) => ({
            ...message,
            text: "",
            body: { contentHash: "queued-body" },
        })),
    });
    render(<ConnectedStartWorkspace runId={runId} />);
    expect(
        await within(
            screen.getByRole("region", { name: "Queued messages" }),
        ).findByText("Compare it with the Q2 filing."),
    ).toBeTruthy();
});

test("a second click on Stop never sends the text it just returned to the field", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(10_000);
        stopMutations();
        convexReactHarness
            .query(api.execution.conversations.get)
            .returns(conversationState());
        const history = convexReactHarness.paginatedQuery(
            api.workbench.history,
        );
        history.returns(queuedMessage());
        const view = render(<ConnectedStartWorkspace runId={runId} />);
        fireEvent.click(
            screen.getByRole("button", { name: "Stop generation" }),
        );
        await screen.findByDisplayValue("Inspect the existing material");
        history.returns({
            results: [],
            status: "Exhausted",
            loadMore: vi.fn(),
        });
        view.rerender(<ConnectedStartWorkspace runId={runId} />);
        const send = await screen.findByRole("button", {
            name: "Send refinement",
        });
        fireEvent.click(send);
        vi.setSystemTime(10_600);
        expect(startMutations.submitMessage).not.toHaveBeenCalled();
        fireEvent.click(send);
        await waitFor(() =>
            expect(startMutations.submitMessage).toHaveBeenCalledTimes(1),
        );
    } finally {
        vi.useRealTimers();
    }
});

test("Stop is offered again when the reply has not ended after ten seconds, and never carries over to the next reply", () => {
    vi.useFakeTimers();
    try {
        const stopTurn = vi.fn().mockResolvedValue(undefined);
        const { result, rerender } = renderHook(
            ({ turnId }) =>
                useReplyStop({
                    turnId,
                    messageId: undefined,
                    awaiting: true,
                    stopTurn,
                    withdraw: vi.fn(),
                    onFailure: vi.fn(),
                }),
            { initialProps: { turnId: "first" } },
        );
        act(() => result.current.stop());
        act(() => vi.advanceTimersByTime(9_999));
        expect(result.current.stopping).toBe(true);
        act(() => vi.advanceTimersByTime(1));
        expect(result.current.stopping).toBe(false);
        act(() => result.current.stop());
        expect(stopTurn).toHaveBeenCalledTimes(2);
        rerender({ turnId: "second" });
        expect(result.current.stopping).toBe(false);
        expect(stopTurn).toHaveBeenCalledTimes(2);
    } finally {
        vi.useRealTimers();
    }
});

test("stopping before the reply starts withdraws the message and returns its text to the field", async () => {
    const { stop, remove } = stopMutations();
    convexReactHarness
        .query(api.execution.conversations.get)
        .returns(conversationState());
    const history = convexReactHarness.paginatedQuery(api.workbench.history);
    // The provisional entry has no server identity to withdraw yet.
    history.returns(queuedMessage("optimistic:waiting"));
    const view = render(<ConnectedStartWorkspace runId={runId} />);
    expect(screen.getByText("Starting…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
    expect(remove).not.toHaveBeenCalled();
    history.returns(queuedMessage());
    view.rerender(<ConnectedStartWorkspace runId={runId} />);
    await waitFor(() =>
        expect(remove).toHaveBeenCalledWith({
            runId,
            messageId: "waiting-message",
        }),
    );
    await waitFor(() =>
        expect(
            screen.getByRole<HTMLTextAreaElement>("textbox", {
                name: "Refine the framing in your own words",
            }).value,
        ).toBe("Inspect the existing material"),
    );
    expect(stop).not.toHaveBeenCalled();
});

test("a message admitted while it is being withdrawn has its reply stopped instead", async () => {
    const { stop, remove } = stopMutations();
    remove.mockRejectedValue(new ConvexError({ code: "message_not_queued" }));
    const state = convexReactHarness.query(api.execution.conversations.get);
    state.returns(conversationState());
    convexReactHarness
        .paginatedQuery(api.workbench.history)
        .returns(queuedMessage());
    const view = render(<ConnectedStartWorkspace runId={runId} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
    await waitFor(() => expect(remove).toHaveBeenCalled());
    state.returns(conversationState("running"));
    view.rerender(<ConnectedStartWorkspace runId={runId} />);
    await waitFor(() =>
        expect(stop).toHaveBeenCalledWith({ runId, turnId: "turn-active" }),
    );
    expect(screen.queryByText(/could not be stopped/)).toBeNull();
});

test("a refused stop is reported and can be tried again", async () => {
    const { stop } = stopMutations();
    stop.mockRejectedValueOnce(new Error("internal_stop_failure"));
    convexReactHarness
        .query(api.execution.conversations.get)
        .returns(conversationState("running"));
    render(<ConnectedStartWorkspace runId={runId} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
    expect(
        await screen.findByText("The reply could not be stopped. Try again."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("internal_stop_failure");
    fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
});
