import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { vi } from "vitest";
import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";

/** The mutations every connected Start screen can reach. */
export const startMutations = {
    save: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    resumeResearch: vi.fn(),
    command: vi.fn(),
    setModel: vi.fn(),
    submitMessage: vi.fn(),
};
export const runId = "run-connected" as Id<"researchRuns">;
export const readySnapshot = {
    run: {
        _id: runId,
        startMode: "framed",
        lifecycleState: "framing",
        executionStatus: "idle",
        executionGeneration: 1,
        createdAt: 1,
    },
    company: {
        legalName: "Example Technology",
        ticker: "EX",
        exchange: "NASDAQ",
        cik: "123",
    },
    framing: {
        _id: "framing-1",
        revision: 2,
        content: {
            scope: "Claims coordination",
            questions: [
                {
                    id: "q1",
                    shortLabel: "Coordination",
                    text: "Who controls coordination?",
                    rationale: "Distinguish control from supply.",
                },
            ],
        },
    },
    researchStart: { block: null, questionCapacity: 3 },
    researchControlAvailable: true,
    researchResumeAvailable: true,
    sourcesSettlementAvailable: false,
    sourcesPhase: "collecting",
    sourcesDecisionRequestId: null,
    availableCommands: ["/pause", "/resume"],
    activeWork: null,
    preparation: null,
    instructions: [],
    sources: [],
};

/** Routes every query and mutation of a dossier still being framed; tests override what they exercise. */
export function prepareConnectedStart() {
    const {
        save,
        start,
        pause,
        resumeResearch,
        command,
        setModel,
        submitMessage,
    } = startMutations;
    convexReactHarness.reset();
    save.mockReset().mockResolvedValue(3);
    start.mockReset().mockResolvedValue(runId);
    pause.mockReset().mockResolvedValue(3);
    resumeResearch.mockReset().mockResolvedValue(4);
    convexReactHarness.query(api.workbench.snapshot).returns(readySnapshot);
    convexReactHarness.query(api.workbench.responsePreview).returns(null);
    convexReactHarness.query(api.deploymentReadiness.analyst).returns([]);
    convexReactHarness.query(api.workbench.models).returns({
        selectedId: "model-glm",
        effort: "low",
        effortChoices: ["low", "high", "max"],
        label: "GLM-5.3-Flash",
        available: true,
        revision: 0,
        choices: [
            { id: "model-glm", label: "GLM-5.3-Flash" },
            { id: "model-deepseek", label: "DeepSeek V4.1 Flash 1017" },
        ],
    });
    command.mockReset().mockResolvedValue({
        outcome: "refused",
        text: "Research has not started.",
    });
    setModel.mockReset().mockResolvedValue({ revision: 1 });
    convexReactHarness.mutation(api.workbench.command).uses(command);
    convexReactHarness.mutation(api.workbench.setModel).uses(setModel);
    submitMessage.mockReset().mockResolvedValue(undefined);
    convexReactHarness.query(api.execution.conversations.get).returns({
        activeTurn: null,
        execution: null,
        queuedCount: 0,
        queuePaused: false,
    });
    convexReactHarness
        .paginatedQuery(api.workbench.history)
        .returns({ results: [], status: "Exhausted", loadMore: vi.fn() });
    convexReactHarness.mutation(api.framing.chooseEvent).uses(vi.fn());
    convexReactHarness.mutation(api.framing.save).uses(save);
    convexReactHarness
        .mutation(api.execution.researchControl.pause)
        .uses(pause);
    convexReactHarness
        .mutation(api.execution.researchControl.resume)
        .uses(resumeResearch);
    convexReactHarness.mutation(api.framing.startResearch).uses(start);
    convexReactHarness.query(api.execution.approvals.listGrants).returns([]);
    convexReactHarness.query(api.execution.approvals.get).returns(undefined);
    convexReactHarness.mutation(api.execution.approvals.decide).uses(vi.fn());
    convexReactHarness
        .mutation(api.execution.approvals.revokeGrant)
        .uses(vi.fn());
    for (const ref of [
        api.execution.conversations.submit,
        api.execution.conversations.removeQueued,
        api.execution.conversations.promoteQueued,
        api.execution.conversations.stopResponse,
        api.execution.conversations.resumeQueue,
    ])
        convexReactHarness.mutation(ref).uses(vi.fn());
    convexReactHarness
        .mutation(api.execution.conversations.submit)
        .uses(submitMessage);
}
