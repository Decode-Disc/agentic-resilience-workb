import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type {
    ActionCtx,
    MutationCtx,
    QueryCtx,
} from "@convex/_generated/server";
import { readInContextResult } from "@convex/domain/savedMaterialOperationResults";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import {
    activatedSourcesEnvelope,
    readSourcesMission,
} from "@convex/domain/sources";
import { requireCampaignLot } from "@convex/qualificationCampaigns";
import {
    BROWSER_TEST_SLOT,
    requireBrowserFixtureContext,
    requireBrowserTestOwner,
    requireBrowserTestRunOwner,
} from "@convex/runWorkspace";
import { workflow } from "@convex/workflow";
import type { WorkflowId } from "@convex-dev/workflow";
import { validate } from "convex-helpers/validators";
import { type Infer, v } from "convex/values";
import { agentResultValidator } from "./agentSchemas";
import { agentBackendValidator } from "./executionProtocol";
import { requireLocalFixtureRun } from "./fixtureRunScope";
import { admittedInputHash, hasReceivedResponse } from "./journal";
import { retainedMissionResult } from "./missionData";
import {
    completeRetainedText,
    retainedTextFragment,
    verifyRetainedText,
} from "./retainedText";

export const campaignDossier = v.object({
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
    scenarioId: v.string(),
});

export function fixtureCompany(fixtureKey: string) {
    return {
        name: "Reactive Systems Test Company",
        cik: `e2e-${fixtureKey}`,
    };
}
export async function requireCampaignScenarios(
    ctx: QueryCtx,
    dossiers: {
        runId: Id<"researchRuns">;
        fixtureKey: string;
        scenarioId: string;
    }[],
) {
    const first = dossiers[0] ? await ctx.db.get(dossiers[0].runId) : null;
    const visitor = first
        ? await requireBrowserTestRunOwner(ctx, first)
        : await requireBrowserTestOwner(ctx, BROWSER_TEST_SLOT);
    const contextId = await requireBrowserFixtureContext(ctx, visitor);
    const context = await ctx.db.get(contextId);
    if (!context?.campaignLotId)
        throw new Error("Active campaign scenario scope required");
    const { campaign } = await requireCampaignLot(ctx, context.campaignLotId);
    const m = campaign.manifest;
    if (
        m.version === 1 ||
        dossiers.length !== m.scenarios.length ||
        new Set(dossiers.map((d) => d.runId)).size !== dossiers.length ||
        new Set(dossiers.map((d) => d.scenarioId)).size !== dossiers.length
    )
        throw new Error("Campaign scenario binding mismatch");
    for (const entry of dossiers) {
        const { run } = await requireLocalFixtureRun(ctx, entry);
        const scenario = m.scenarios.find((s) => s.id === entry.scenarioId);
        if (
            !scenario ||
            run.companySnapshot?.cik.replace(/^0+/, "") !==
                scenario.company.cik.replace(/^0+/, "") ||
            (scenario.coveragePreset !== undefined &&
                run.coveragePreset !== scenario.coveragePreset) ||
            run.researchStartedAt !== undefined ||
            run.lifecycleState !== "framing"
        )
            throw new Error("Campaign scenario binding mismatch");
    }
    return {
        context,
        manifest: m,
        bindings: dossiers.map((d) => ({ id: d.scenarioId, runId: d.runId })),
    };
}

/** Match exact decoded input strings, including nested JSON retained as message text. */
function inputContainsQuotation(input: string, quotation: string) {
    let pending: unknown[];
    try {
        pending = [JSON.parse(input)];
    } catch {
        throw new Error("Invalid retained simulation input");
    }
    const escaped = JSON.stringify(quotation).slice(1, -1);
    while (pending.length) {
        const value = pending.pop();
        if (typeof value === "string") {
            if (value.includes(quotation) || value.includes(escaped))
                return true;
        } else if (Array.isArray(value)) pending.push(...value);
        else if (value && typeof value === "object")
            pending.push(...Object.values(value));
    }
    return false;
}

export const simulationInspection = v.object({
    runId: v.id("researchRuns"),
    status: v.string(),
    blockCode: v.union(v.string(), v.null()),
    provenance: v.optional(v.union(v.literal("live"), v.literal("simulation"))),
    operations: v.array(v.string()),
    outcomes: v.array(v.union(v.string(), v.null())),
    generationBackends: v.array(v.union(agentBackendValidator, v.null())),
    backendStorageCount: v.number(),
    invocationCount: v.number(),
    observedInvocationCount: v.number(),
    contextIncludesReturnedQuotation: v.boolean(),
    providerCallCount: v.number(),
    completionCount: v.number(),
    runExecutionStatus: v.string(),
    conversationTurnStatus: v.union(v.string(), v.null()),
    conversationQueuedCount: v.number(),
});

async function requireSimulationInspection(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
) {
    const mission = await ctx.db.get(missionId);
    const run = mission ? await ctx.db.get(mission.runId) : null;
    if (!mission || !run || run.purpose !== "browser_test")
        throw new Error("Local simulation scope required");
    const visitor = await requireBrowserTestRunOwner(ctx, run);
    const contextId = await requireBrowserFixtureContext(ctx, visitor);
    if (
        run.ownerVisitorId !== visitor._id ||
        run.browserTestContextId !== contextId ||
        ![
            "local-simulation",
            "local-validation",
            "local-conversation",
        ].includes(mission.requestKey)
    )
        throw new Error("Local simulation scope required");
    return { mission, run };
}

export async function simulationInspectionSnapshotHandler(
    ctx: QueryCtx,
    args: { missionId: Id<"agentMissions"> },
) {
    const { mission, run } = await requireSimulationInspection(
        ctx,
        args.missionId,
    );
    const invocations = await ctx.db
        .query("agentInvocations")
        .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
        .take(21);
    const requests = await ctx.db
        .query("agentOperationRequests")
        .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
        .take(21);
    const calls = await ctx.db
        .query("providerCalls")
        .withIndex("by_run", (q) => q.eq("runId", run._id))
        .take(2);
    if (invocations.length > 20 || requests.length > 20)
        throw new Error("Simulation inspection capacity exceeded");
    const quoted = requests.find(
        (request) => request.input.kind === "read_in_context",
    );
    let quotation: string | undefined;
    if (quoted?.outcome?.kind === "success") {
        try {
            const parsed = readInContextResult.parse(
                JSON.parse(quoted.outcome.valueJson),
            );
            quotation =
                "passage" in parsed ? parsed.passage.exactQuote : parsed.text;
        } catch {
            throw new Error("Invalid retained simulation result");
        }
    }
    const turn = mission.conversationTurnId
        ? await ctx.db.get(mission.conversationTurnId)
        : null;
    const conversation = turn ? await ctx.db.get(turn.conversationId) : null;
    const inspection =
        mission.definitionId === "saved_material_inspection_v1" &&
        "protocolVersion" in mission
            ? mission
            : undefined;
    const retainedResult = inspection?.resultTextId
        ? await retainedMissionResult(ctx, inspection, inspection.resultTextId)
        : undefined;
    return {
        resultHash: retainedResult?.contentHash,
        invocationIds: invocations.map((invocation) => invocation._id),
        quotation,
        snapshot: {
            runExecutionStatus: run.executionStatus,
            conversationTurnStatus: turn?.status ?? null,
            conversationQueuedCount: conversation?.queuedCount ?? 0,
            runId: run._id,
            status: mission.status,
            blockCode: mission.blockCode ?? null,
            provenance: mission.provenance,
            operations: requests.map((request) => request.input.kind),
            outcomes: requests.map((request) => request.outcome?.kind ?? null),
            generationBackends: invocations.map(
                (invocation) => invocation.generationBackend ?? null,
            ),
            backendStorageCount: invocations.filter(
                (invocation) => invocation.generationStorageRef !== undefined,
            ).length,
            invocationCount: invocations.length,
            observedInvocationCount: invocations.filter((invocation) =>
                hasReceivedResponse(invocation),
            ).length,
            contextIncludesReturnedQuotation: false,
            providerCallCount: calls.length,
            completionCount:
                "protocolVersion" in mission
                    ? inspection?.result?.kind ===
                      "saved_material_inspection_v1"
                        ? inspection.result.captureIds.length
                        : 0
                    : mission.completionRefs.length,
        },
    };
}

export async function simulationInputFragmentHandler(
    ctx: QueryCtx,
    args: {
        missionId: Id<"agentMissions">;
        invocationId: Id<"agentInvocations">;
        part: "admitted" | "request";
        index: number;
        contentHash?: string;
    },
) {
    const { mission, run } = await requireSimulationInspection(
        ctx,
        args.missionId,
    );
    const invocation = await ctx.db.get(args.invocationId);
    if (
        !invocation ||
        invocation.missionId !== mission._id ||
        invocation.runId !== run._id
    )
        throw new Error("Local simulation scope required");
    let textId = invocation.inputTextId;
    let inline = invocation.inputJson;
    let hash: string | undefined = admittedInputHash(invocation);
    let sizeBytes: number | undefined;
    let key = `${invocation._id}:input`;
    if (args.part === "request") {
        const request = await ctx.db
            .query("agentInvocationPayloads")
            .withIndex("by_invocation_and_part", (q) =>
                q.eq("invocationId", invocation._id).eq("part", "request"),
            )
            .unique();
        if (request?.state !== "complete") return null;
        if (request.runId !== run._id)
            throw new Error("Local simulation scope required");
        textId = request.textId;
        inline = request.json ?? "";
        hash = request.contentHash;
        sizeBytes = request.sizeBytes;
        key = `${invocation._id}:request`;
    }
    if (!hash || (args.contentHash !== undefined && args.contentHash !== hash))
        throw new Error("Invalid retained simulation input");
    if (textId) {
        const text = await completeRetainedText(ctx, textId);
        if (
            text.key !== key ||
            text.contentHash !== hash ||
            (sizeBytes !== undefined && text.sizeBytes !== sizeBytes)
        )
            throw new Error("Invalid retained simulation input");
        return {
            content: await retainedTextFragment(ctx, text, args.index),
            contentHash: hash,
            sizeBytes: text.sizeBytes,
            characters: text.characters,
            fragmentCount: text.fragmentHashes.length,
        };
    }
    if (args.index !== 0 || sha256Hex(inline) !== hash)
        throw new Error("Invalid retained simulation input");
    return {
        content: inline,
        contentHash: hash,
        sizeBytes: new TextEncoder().encode(inline).length,
        characters: inline.length,
        fragmentCount: 1,
    };
}

async function simulationInput(
    ctx: ActionCtx,
    args: {
        missionId: Id<"agentMissions">;
        invocationId: Id<"agentInvocations">;
        part: "admitted" | "request";
    },
) {
    const reader = internal.execution.fixtures.simulationInputFragment;
    const first = await ctx.runQuery(reader, { ...args, index: 0 });
    if (!first) return null;
    const fragments = [first.content];
    for (let index = 1; index < first.fragmentCount; index++) {
        const next = await ctx.runQuery(reader, {
            ...args,
            index,
            contentHash: first.contentHash,
        });
        if (!next) throw new Error("Invalid retained simulation input");
        fragments.push(next.content);
    }
    return verifyRetainedText(first, fragments.join(""));
}

export async function simulationInspectionResultFragmentHandler(
    ctx: QueryCtx,
    args: {
        missionId: Id<"agentMissions">;
        contentHash: string;
        index: number;
    },
) {
    const { mission } = await requireSimulationInspection(ctx, args.missionId);
    if (
        mission.definitionId !== "saved_material_inspection_v1" ||
        !("protocolVersion" in mission) ||
        !mission.resultTextId
    )
        throw new Error("Invalid retained simulation result");
    const text = await retainedMissionResult(
        ctx,
        mission,
        mission.resultTextId,
    );
    if (text.contentHash !== args.contentHash)
        throw new Error("Invalid retained simulation result");
    return {
        content: await retainedTextFragment(ctx, text, args.index),
        contentHash: text.contentHash,
        sizeBytes: text.sizeBytes,
        characters: text.characters,
        fragmentCount: text.fragmentHashes.length,
    };
}

export async function inspectSimulationHandler(
    ctx: ActionCtx,
    args: { missionId: Id<"agentMissions"> },
): Promise<Infer<typeof simulationInspection>> {
    const { snapshot, invocationIds, quotation, resultHash } =
        await ctx.runQuery(
            internal.execution.fixtures.simulationInspectionSnapshot,
            args,
        );
    if (resultHash) {
        const read =
            internal.execution.fixtures.simulationInspectionResultFragment;
        const scope = { ...args, contentHash: resultHash };
        const first = await ctx.runQuery(read, { ...scope, index: 0 });
        const fragments = [first.content];
        for (let index = 1; index < first.fragmentCount; index++)
            fragments.push(
                (await ctx.runQuery(read, { ...scope, index })).content,
            );
        const result: unknown = JSON.parse(
            verifyRetainedText(first, fragments.join("")),
        );
        if (!validate(agentResultValidator, result))
            throw new Error("Invalid retained simulation result");
        snapshot.completionCount =
            result.kind === "saved_material_inspection_v1"
                ? result.captureIds.length
                : 0;
    }
    if (!quotation) return snapshot;
    let contextIncludesReturnedQuotation = false;
    for (const invocationId of invocationIds) {
        for (const part of ["admitted", "request"] as const) {
            const input = await simulationInput(ctx, {
                ...args,
                invocationId,
                part,
            });
            if (input !== null && inputContainsQuotation(input, quotation))
                contextIncludesReturnedQuotation = true;
        }
    }
    return { ...snapshot, contextIncludesReturnedQuotation };
}

export async function reachSourcesTimeLimitHandler(
    ctx: MutationCtx,
    args: { runId: Id<"researchRuns">; fixtureKey: string },
): Promise<null> {
    const { run } = await requireLocalFixtureRun(ctx, args);
    if (run.sourcePreparationId) {
        if (run.executionStatus !== "running") return null;
        const mission = await readSourcesMission(ctx, run);
        if (!mission) throw new Error("Sources mission required");
        if (mission.workflowId)
            await workflow.cancel(ctx, mission.workflowId as WorkflowId);
        const expired = Date.now() - 1;
        await ctx.db.patch(run.sourcePreparationId, {
            deadlineAt: expired,
            leaseExpiresAt: expired,
        });
        await ctx.db.patch(run._id, {
            executionHarnessDeadlineAt: expired,
        });
        await ctx.db.patch(mission._id, {
            deadlineAt: expired,
            generation: run.executionGeneration,
            status: "blocked",
            blockCode: "operation_outcome_unknown",
            workflowId: undefined,
        });
        await ctx.runMutation(internal.execution.handoffs.finishChild, {
            missionId: mission._id,
        });
        return null;
    }
    const envelope = activatedSourcesEnvelope();
    if (
        run.startMode !== "framed" ||
        !run.currentFramingRevisionId ||
        !run.activeCorpusRevisionId ||
        !envelope
    )
        throw new Error(
            "An unlaunched START fixture with active Sources configuration is required",
        );
    await ctx.db.patch(run._id, {
        fixedFramingRevisionId: run.currentFramingRevisionId,
        agentExecutionVersion: 3,
        sourcesProtocol: "sources_mission_v1",
        sourcesEnvelope: envelope,
        researchStartedAt: Date.now(),
        lifecycleState: "discovering_sources",
        executionStatus: "running",
        pauseReason: undefined,
    });
    await ctx.runMutation(internal.researchPlanning.createForRun, {
        runId: run._id,
        expectedExecutionGeneration: run.executionGeneration,
    });
    const preparationId = await ctx.runMutation(internal.sourcesMission.claim, {
        runId: run._id,
        corpusRevisionId: run.activeCorpusRevisionId,
        expectedGeneration: run.executionGeneration,
        envelope,
    });
    const missionId = await ctx.runMutation(internal.execution.missions.start, {
        runId: run._id,
        expectedGeneration: run.executionGeneration,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: `${args.fixtureKey}:sources`,
    });
    // The window closes with an operation in flight, as observed on 2026-11-15.
    const expired = Date.now() - 1;
    await ctx.db.patch(preparationId, {
        deadlineAt: expired,
        leaseExpiresAt: expired,
    });
    await ctx.db.patch(run._id, { executionHarnessDeadlineAt: expired });
    await ctx.db.patch(missionId, {
        deadlineAt: expired,
        status: "blocked",
        blockCode: "operation_outcome_unknown",
    });
    await ctx.runMutation(internal.execution.handoffs.finishChild, {
        missionId,
    });
    return null;
}

export async function settleSourcesFixtureHandler(
    ctx: MutationCtx,
    args: { runId: Id<"researchRuns">; fixtureKey: string },
): Promise<null> {
    const { run } = await requireLocalFixtureRun(ctx, args);
    const mission = await readSourcesMission(ctx, run);
    if (!run.sourcePreparationId || !mission)
        throw new Error("A Sources time-limit fixture is required");
    const state = await ctx.runMutation(
        internal.execution.researchControl.checkpoint,
        { runId: run._id },
    );
    if (state.waiting) throw new Error("No settlement was requested");
    await ctx.runMutation(internal.sourcesMission.finish, {
        preparationId: run.sourcePreparationId,
        missionId: mission._id,
        expectedGeneration: state.generation,
    });
    return null;
}

export async function skillFixtureSnapshot(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
): Promise<string> {
    const run = await ctx.db.get(runId);
    if (!run) throw new Error("Fixture run required");
    return sha256Hex(
        stableStringify({
            corpus: run.activeCorpusRevisionId
                ? await ctx.db.get(run.activeCorpusRevisionId)
                : null,
            preparation: run.sourcePreparationId
                ? await ctx.db.get(run.sourcePreparationId)
                : null,
            sources: await ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) => q.eq("runId", runId))
                .take(9),
        }),
    );
}
