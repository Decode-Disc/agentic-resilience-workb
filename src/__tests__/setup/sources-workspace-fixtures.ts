import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";

type Overview = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.overview>
>;
type Run = NonNullable<FunctionReturnType<typeof api.researchRuns.getMine>>;

export const runId = "run-sources" as Id<"researchRuns">;
export const sourceId = "source-annual" as Id<"sources">;
export const otherId = "source-blog" as Id<"sources">;

/** Documentary tally shared by the Overview totals and the source rows that carry it. */
export const tally: Overview["contributions"] = {
    total: 2,
    kinds: {
        asserted_fact: 1,
        attributed_argument: 1,
        forecast: 0,
        context: 0,
    },
    supported: 1,
    conflict: 1,
    notEstablished: 0,
    unchecked: 0,
    restricted: 0,
    effectiveUses: {
        documentary: 1,
        attributed_argument_only: 0,
        context_only: 0,
        blocked: 1,
    },
    inspectionOnly: 1,
};

const unavailableAction: Overview["research"]["actions"]["resume"] = {
    actor: "analyst_or_authorized_workbench",
    applicable: false,
    reason: "unavailable",
};

/** One Overview need; prepared material with one document unless the test patches otherwise. */
export function overviewNeed(
    patch: Partial<Overview["needs"][number]> & { id: string },
): Overview["needs"][number] {
    return {
        information: patch.id,
        questionIds: [],
        outcome: "prepared",
        unperformed: [],
        documents: 1,
        sourceIds: [],
        contributions: 1,
        conflicts: 0,
        ...patch,
    };
}

/** Base Overview for Sources workspace tests; patch the fields a test exercises. */
export const overview: Overview = {
    research: {
        phase: "discovering_sources",
        status: "running",
        executionGeneration: 4,
        started: true,
        controlAvailable: true,
        pauseReason: null,
        pauseRequested: false,
        approvals: { pending: [], grants: [] },
        actions: {
            start: { ...unavailableAction, actor: "analyst_only" },
            pause: { ...unavailableAction, applicable: true, reason: null },
            resume: unavailableAction,
            continuePreparation: unavailableAction,
            usePrepared: unavailableAction,
        },
        sources: null,
        nextCapability: null,
    },
    researchSummary: "Research is running.",
    stopReasons: [],
    settlementNotes: [],
    preparationId: "prep-1" as Overview["preparationId"],
    preparationStatus: "started",
    missionStatus: "running",
    materialOutcome: null,
    questions: [
        { id: "q1", text: "Who controls coordination?", shortLabel: "Control" },
    ],
    needs: [
        overviewNeed({
            id: "workflow",
            information: "Where the platform sits in the claims workflow",
            questionIds: ["q1"],
            outcome: "in_progress",
            documents: 1,
            sourceIds: [sourceId],
            contributions: 2,
            conflicts: 1,
        }),
        overviewNeed({
            id: "context",
            information: "Company context: segments and periods",
            outcome: "in_progress",
            documents: 0,
            contributions: 0,
        }),
    ],
    collect: {
        searchResults: 2,
        searches: 1,
        acquisitions: 0,
    },
    reading: {
        captured: 1,
        full: 1,
        partial: 0,
        unknown: 0,
        unavailable: 0,
        capturing: 1,
        notCaptured: 0,
    },
    unreadSearchResults: [],
    unopenedSuppliedDocuments: [],
    contributions: tally,
    retainedContributions: tally,
    organize: {
        retained: 0,
        contextOnly: 0,
        notRetained: 0,
        notRetainedWithoutAvailableCapture: 0,
        excluded: 0,
        restricted: 0,
    },
};

/** Base run for Sources workspace tests; patch the fields a test exercises. */
export const run: Run = {
    runId,
    startMode: "framed",
    sourcesProtocol: "sources_mission_v1",
    company: null,
    lifecycleState: "discovering_sources",
    executionStatus: "running",
    pauseReason: undefined,
    coveragePreset: "balanced",
    framingScope: null,
    researchAngle: undefined,
    activeCorpusRevisionId: undefined,
    completionOutcome: undefined,
    updatedAt: 1,
    providerFailures: [],
    corpusRevisionStatus: undefined,
    canStartNewCorpusRevision: false,
    executionGeneration: 4,
    sourcesPhase: "collecting",
    sourcesDecisionRequestId: null,
    sourcesSettlementAvailable: false,
};
