import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import { readEffectiveDeploymentSettings } from "@convex/deploymentSettingsEffective";
import {
    formatResearchSummary,
    readResearchControlState,
} from "@convex/domain/researchState";
import type { ResearchState } from "@convex/domain/researchStateContracts";
import {
    readSourcesMission,
    sourcesContinuationAvailable,
} from "@convex/domain/sources";
import {
    isResumableResearchPause,
    supportsResearchControl,
} from "@convex/domain/transitions";
import { requireSupportedMissionBackend } from "@convex/execution/executionProtocol";
import { PERSISTENCE_PAGE_SIZE } from "@convex/resourcePolicy";
import { researchResumed, workflow } from "@convex/workflow";
import type { WorkflowId } from "@convex-dev/workflow";
import { getAgentDefinition } from "./agentCatalog";
import { raiseSystemApproval } from "./approvalCore";
import {
    executionFailureCode,
    recordMissionEvent,
    requireDossierAuthority,
    researchSlotBlock,
} from "./authority";
import { executionError } from "./errors";
import { recordContextObservation } from "./journal";
import { isRecoverableInterruption, isResumableStop } from "./missionData";
import type { ExecutionErrorCode } from "./refusalCodes";

async function recordControl(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
    kind: string,
) {
    await ctx.db.insert("agentExecutionEvents", {
        actor: run.ownerVisitorId
            ? { type: "visitor", visitorId: run.ownerVisitorId }
            : { type: "system" },
        runId: run._id,
        kind,
        cause: "explicit_analyst_control",
        occurredAt: Date.now(),
    });
    await recordResearchObservation(
        ctx,
        run._id,
        kind,
        run.ownerVisitorId
            ? { type: "visitor", visitorId: run.ownerVisitorId }
            : { type: "system" },
    );
}

const RESEARCH_STOPS = [
    "research_paused",
    "research_interrupted",
    "research_time_limit",
] as const;

/** Reads when a research mission actually worked. Its time runs from its start; each recorded stop suspends it until the next Resume, whatever is recorded in between. */
export async function readMissionWorkTime(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    working: boolean,
): Promise<{
    startedAt: number;
    finishedAt?: number;
    pausedMs: number;
    resumedAt?: number;
}> {
    const transitions = (
        await Promise.all(
            [...RESEARCH_STOPS, "research_resumed" as const].map((kind) =>
                ctx.db
                    .query("agentExecutionEvents")
                    .withIndex("by_run_and_kind", (q) =>
                        q
                            .eq("runId", mission.runId)
                            .eq("kind", kind)
                            .gte("_creationTime", mission._creationTime),
                    )
                    .collect(),
            ),
        )
    )
        .flat()
        .sort((a, b) => a._creationTime - b._creationTime);
    let pausedMs = 0;
    let stoppedAt: number | undefined;
    let resumedAt: number | undefined;
    for (const { kind, occurredAt } of transitions) {
        if (kind !== "research_resumed") stoppedAt ??= occurredAt;
        else if (stoppedAt !== undefined) {
            pausedMs += occurredAt - stoppedAt;
            stoppedAt = undefined;
            resumedAt = occurredAt;
        }
    }
    const time = {
        startedAt: mission.createdAt,
        pausedMs,
        ...(resumedAt !== undefined ? { resumedAt } : {}),
    };
    if (working) return time;
    if (stoppedAt !== undefined) return { ...time, finishedAt: stoppedAt };
    const events = () => ctx.db.query("agentExecutionEvents");
    const ended =
        (await events()
            .withIndex("by_mission_and_kind", (q) =>
                q
                    .eq("missionId", mission._id)
                    .eq("kind", `mission_${mission.status}`),
            )
            .order("desc")
            .first()) ??
        // A dossier can fail or end around a mission that recorded no end of its own.
        (await events()
            .withIndex("by_mission_and_sequence", (q) =>
                q.eq("missionId", mission._id),
            )
            .order("desc")
            .first());
    return { ...time, finishedAt: ended?.occurredAt };
}

/** One state projection owns the meaning of research transitions for native observation delivery. */
export async function recordResearchObservation(
    ctx: MutationCtx,
    runId: Id<"researchRuns">,
    event: string,
    actor: NonNullable<Doc<"agentExecutionEvents">["actor"]> = {
        type: "system",
    },
) {
    const current = await ctx.db.get(runId);
    if (!current) throw executionError("run_unavailable");
    const state = await readResearchControlState(ctx, current);
    await recordContextObservation(ctx, runId, {
        key: `research:${event}:${current.executionGeneration}:${current.researchControlRevision ?? 0}:${current.nextEventSequence}:${current.lifecycleState}:${current.executionStatus}`,
        topic: "research",
        actor,
        value: {
            event,
            ...state,
            sourcesProgress: {
                status: "not_loaded",
                reason: "control_transition",
            },
            summary: formatResearchSummary(state),
            framingRevisionId: current.fixedFramingRevisionId ?? null,
        },
    });
}

/** Settles an admitted analyst pause in the transaction that reaches a durable stopping point. */
export async function applyRequestedResearchPause(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
): Promise<Doc<"researchRuns">> {
    if (!run.researchPauseRequested) return run;
    await requireDossierAuthority(ctx, run._id);
    if (run.startMode !== "framed" || !supportsResearchControl(run))
        throw executionError("research_control_not_supported");
    if (run.executionStatus !== "running")
        throw executionError("human_prerequisite_required");
    const patch = {
        executionStatus: "paused" as const,
        pauseReason: "analyst" as const,
        researchPauseRequested: false,
        executionGeneration: run.executionGeneration + 1,
        updatedAt: Date.now(),
    };
    await ctx.db.patch(run._id, patch);
    await recordControl(ctx, run, "research_paused");
    return { ...run, ...patch };
}

/** Suspends new research admission immediately and settles the pause after engaged operations drain. */
export async function pauseResearchAtBoundary(
    ctx: MutationCtx,
    runId: Id<"researchRuns">,
    mission?: Doc<"agentMissions">,
) {
    if (
        mission &&
        getAgentDefinition(mission.definitionId, mission.definitionVersion)
            .executionScope === "conversation"
    )
        return false;
    const run = await ctx.db.get(runId);
    if (
        !run?.researchPauseRequested ||
        run.startMode !== "framed" ||
        !supportsResearchControl(run)
    )
        return false;
    for (const status of ["running", "waiting"] as const) {
        const engaged = await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", runId).eq("status", status),
            )
            .take(9);
        if (engaged.length > 8) return true;
        for (const request of engaged) {
            if (!request.missionId) continue;
            const owner = await ctx.db.get(request.missionId);
            if (!owner) continue;
            const definition = getAgentDefinition(
                owner.definitionId,
                owner.definitionVersion,
            );
            const operation =
                request.input.kind === "invalid"
                    ? null
                    : definition.operations[request.input.kind];
            const scope = definition.executionScope;
            if (
                scope === "research" &&
                !(
                    request.scheduledExecution?.phase === "waiting_provider" &&
                    operation?.effectKind === "durable_effect" &&
                    operation.scheduledAction &&
                    operation.scheduledRecovery === "structured_model_v1"
                )
            )
                return true;
        }
    }
    if (
        mission &&
        (await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_status", (q) =>
                q.eq("missionId", mission._id).eq("status", "running"),
            )
            .first())
    )
        return true;
    return (
        (await applyRequestedResearchPause(ctx, run)).executionStatus ===
        "paused"
    );
}

/** Keeps an interrupted research owner waiting while authorized work remains; otherwise its domain may settle the retained result. */
export async function suspendInterruptedResearch(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
) {
    const run = await ctx.db.get(mission.runId);
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    if (
        !run ||
        mission.blockCode === "operation_outcome_unknown" ||
        definition.executionScope !== "research" ||
        run.startMode !== "framed" ||
        !supportsResearchControl(run)
    )
        return false;
    if (
        definition.continuationAfterDeadline &&
        !(await definition.continuationAfterDeadline(ctx, mission))
    )
        return false;
    if (isResumableResearchPause(run)) return true;
    if (
        run.executionStatus !== "running" ||
        run.executionGeneration !== mission.generation
    )
        return false;
    try {
        await requireDossierAuthority(ctx, run._id);
    } catch (error) {
        const code = executionFailureCode(error);
        if (!code) throw error;
        await recordMissionEvent(ctx, mission, {
            kind: "research_recovery_refused",
            cause: "execution_interrupted",
            code,
        });
        return false;
    }
    if (run.researchPauseRequested) {
        await applyRequestedResearchPause(ctx, run);
        return true;
    }
    await ctx.db.patch(run._id, {
        executionStatus: "paused",
        pauseReason: "execution_interrupted",
        executionGeneration: run.executionGeneration + 1,
        researchPauseRequested: false,
        researchControlRevision: (run.researchControlRevision ?? 0) + 1,
        updatedAt: Date.now(),
    });
    await ctx.db.insert("agentExecutionEvents", {
        actor: { type: "system" },
        runId: run._id,
        missionId: mission._id,
        kind: "research_interrupted",
        cause: "execution_interrupted",
        occurredAt: Date.now(),
    });
    await recordResearchObservation(ctx, run._id, "research_interrupted");
    if (!isRecoverableInterruption(mission, run)) {
        const paused = await ctx.db.get(run._id);
        if (!paused) throw executionError("run_unavailable");
        await raiseSystemApproval(ctx, {
            run: paused,
            action: "settle_sources_preparation",
        });
    }
    return true;
}

/** A research mission stopped by its deadline while its domain still admits work waits for the analyst to continue or settle; it is never handed off as complete. */
export async function suspendResearchAtTimeLimit(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
) {
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    if (
        mission.status !== "blocked" ||
        (mission.blockCode !== "execution_deadline" &&
            mission.blockCode !== "operation_outcome_unknown" &&
            !isResumableStop(mission.blockCode)) ||
        mission.deadlineAt > Date.now() ||
        definition.executionScope !== "research" ||
        !definition.continuationAfterDeadline
    )
        return false;
    const run = await ctx.db.get(mission.runId);
    if (
        !run ||
        run.withdrawnAt ||
        run.startMode !== "framed" ||
        !supportsResearchControl(run)
    )
        return false;
    const active =
        run.executionStatus === "running" &&
        run.executionGeneration === mission.generation;
    if (!active && !isResumableResearchPause(run)) return false;
    try {
        await requireDossierAuthority(ctx, run._id);
    } catch (error) {
        if (!executionFailureCode(error)) throw error;
        return false;
    }
    if (!(await definition.continuationAfterDeadline(ctx, mission)))
        return false;
    if (!active && run.pauseReason !== "execution_interrupted") {
        await ctx.db.patch(mission._id, { blockCode: "execution_time_limit" });
        await recordMissionEvent(ctx, mission, {
            kind: "mission_blocked",
            cause: "execution_deadline",
            code: "execution_time_limit",
        });
        return true;
    }
    if (run.researchPauseRequested) {
        await ctx.db.patch(mission._id, { blockCode: "execution_time_limit" });
        await recordMissionEvent(ctx, mission, {
            kind: "mission_blocked",
            cause: "execution_deadline",
            code: "execution_time_limit",
        });
        await applyRequestedResearchPause(ctx, run);
        return true;
    }
    await ctx.db.patch(mission._id, { blockCode: "execution_time_limit" });
    await recordMissionEvent(ctx, mission, {
        kind: "mission_blocked",
        cause: "execution_deadline",
        code: "execution_time_limit",
    });
    const executionGeneration = run.executionGeneration + (active ? 1 : 0);
    await ctx.db.patch(run._id, {
        executionStatus: "paused",
        pauseReason: "sources_time_limit",
        executionGeneration,
        researchPauseRequested: false,
        researchControlRevision: (run.researchControlRevision ?? 0) + 1,
        updatedAt: Date.now(),
    });
    await ctx.db.insert("agentExecutionEvents", {
        actor: { type: "system" },
        runId: run._id,
        missionId: mission._id,
        kind: "research_time_limit",
        cause: "execution_deadline",
        occurredAt: Date.now(),
    });
    await recordResearchObservation(ctx, run._id, "research_time_limit");
    const pausedRun = await ctx.db.get(run._id);
    if (!pausedRun) throw executionError("run_unavailable");
    await raiseSourcesTimeLimitDecision(ctx, pausedRun);
    return true;
}

/** Raises the time-limit decision for a run paused at its Sources time limit; a standing permission may apply it at once. */
export async function raiseSourcesTimeLimitDecision(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
) {
    return raiseSystemApproval(ctx, {
        run,
        action: "continue_sources_preparation",
        alternative: "settle_sources_preparation",
    });
}

/** Registers the durable wait before suspension, so an early Resume is retained by the Workflow component. */
export async function awaitResearchControl(
    step: import("@convex-dev/workflow").WorkflowCtx,
    runId: import("@convex/_generated/dataModel").Id<"researchRuns">,
    preparationId?: import("@convex/_generated/dataModel").Id<"sourceSelectionProposalRebuilds">,
): Promise<number> {
    let state = await step.runMutation(
        internal.execution.researchControl.checkpoint,
        {
            runId,
            preparationId,
            workflowId: step.workflowId,
        },
    );
    while (state.waiting) {
        await step.awaitEvent(researchResumed);
        state = await step.runMutation(
            internal.execution.researchControl.checkpoint,
            {
                runId,
                preparationId,
                workflowId: step.workflowId,
            },
        );
    }
    return state.generation;
}

/** Reports the actual control transition without performing it; commands recheck in their transaction. */
export async function readResearchControlReadiness(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    action: "pause" | "resume",
): Promise<{
    block: ExecutionErrorCode | null;
    transition:
        | "cancel_pause"
        | "human_review"
        | "time_limit"
        | "renew_window"
        | "execute"
        | null;
}> {
    if (!supportsResearchControl(run))
        return { block: "research_control_not_supported", transition: null };
    if (action === "pause")
        return {
            block:
                run.executionStatus === "running"
                    ? null
                    : "action_not_applicable",
            transition: null,
        };
    if (
        run.startMode === "framed" &&
        run.executionStatus === "running" &&
        run.researchPauseRequested
    )
        return { block: null, transition: "cancel_pause" };
    if (!isResumableResearchPause(run))
        return {
            block:
                run.executionStatus === "paused"
                    ? "human_prerequisite_required"
                    : "action_not_applicable",
            transition: null,
        };
    if (
        run.startMode === "framed" &&
        run.lifecycleState === "awaiting_source_review"
    ) {
        const preparation = run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null;
        if (run.sourcePreparationId && !preparation)
            return { block: "stale_execution", transition: null };
        if (preparation?.status !== "started")
            return { block: null, transition: "human_review" };
    }
    const slotBlock = run.ownerVisitorId
        ? await researchSlotBlock(ctx, run.ownerVisitorId)
        : "not_authorized";
    const preparation =
        run.startMode === "framed" &&
        run.sourcesProtocol === "sources_mission_v1" &&
        run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null;
    if (preparation?.status === "started") {
        if (preparation.settlementRequestedAt !== undefined)
            return { block: "sources_settlement_requested", transition: null };
        const mission = await readSourcesMission(ctx, run);
        if (mission) {
            try {
                requireSupportedMissionBackend(mission);
            } catch (error) {
                const code = executionFailureCode(error);
                if (code !== "generation_backend_unknown") throw error;
                return { block: code, transition: null };
            }
        }
        if (
            mission?.status === "blocked" &&
            !isRecoverableInterruption(mission, run) &&
            mission.blockCode !== "execution_deadline" &&
            sourcesContinuationAvailable(run, preparation)
        )
            return { block: "human_prerequisite_required", transition: null };
    }
    if (
        run.pauseReason === "execution_interrupted" &&
        preparation?.status === "started" &&
        (preparation.deadlineAt ?? 0) <= Date.now()
    )
        return { block: slotBlock, transition: "time_limit" };
    // An analyst pause may explicitly renew its window; a technical interruption uses the existing time-limit decision.
    if (
        preparation?.status === "started" &&
        (run.pauseReason === "sources_time_limit" ||
            (preparation.deadlineAt ?? 0) <= Date.now())
    ) {
        if (preparation.settlementRequestedAt !== undefined)
            return {
                block: "sources_settlement_requested",
                transition: null,
            };
        const paidWork = await ctx.db
            .query("paidWorkControls")
            .withIndex("by_key", (q) => q.eq("key", "global"))
            .unique();
        return {
            block:
                slotBlock ??
                (paidWork?.enabled === false ? "paid_work_disabled" : null),
            transition: "renew_window",
        };
    }
    return { block: slotBlock, transition: "execute" };
}

export async function pauseResearch(
    ctx: MutationCtx,
    args: { runId: Id<"researchRuns">; expectedGeneration: number },
): Promise<number> {
    const { run } = await requireDossierAuthority(ctx, args.runId);
    if (!supportsResearchControl(run))
        throw executionError("research_control_not_supported");
    if (
        run.executionStatus === "paused" &&
        run.pauseReason === "analyst" &&
        run.executionGeneration === args.expectedGeneration + 1
    )
        return run.executionGeneration;
    if (run.executionGeneration !== args.expectedGeneration)
        throw executionError("stale_execution");
    const { block } = await readResearchControlReadiness(ctx, run, "pause");
    if (block) throw executionError(block);
    if (run.startMode === "framed") {
        await ctx.db.patch(run._id, {
            researchPauseRequested: true,
            researchControlRevision: (run.researchControlRevision ?? 0) + 1,
            updatedAt: Date.now(),
        });
        await recordControl(ctx, run, "research_pause_requested");
        const waiting = await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", run._id).eq("status", "waiting"),
            )
            .take(9);
        if (
            waiting.some(
                (request) =>
                    request.scheduledExecution?.phase === "waiting_provider",
            )
        ) {
            await pauseResearchAtBoundary(ctx, run._id);
            return (
                (await ctx.db.get(run._id))?.executionGeneration ??
                run.executionGeneration
            );
        }
        return run.executionGeneration;
    }
    await ctx.db.patch(run._id, {
        executionStatus: "paused",
        researchControlRevision: (run.researchControlRevision ?? 0) + 1,
        pauseReason: "analyst",
        executionGeneration: run.executionGeneration + 1,
        updatedAt: Date.now(),
    });
    await recordControl(ctx, run, "research_paused");
    return run.executionGeneration + 1;
}

export async function resumeResearch(
    ctx: MutationCtx,
    args: { runId: Id<"researchRuns">; expectedGeneration: number },
): Promise<number> {
    const { run } = await requireDossierAuthority(ctx, args.runId);
    if (!supportsResearchControl(run))
        throw executionError("research_control_not_supported");
    if (
        run.executionStatus === "running" &&
        run.executionGeneration === args.expectedGeneration + 1
    )
        return run.executionGeneration;
    if (run.executionGeneration !== args.expectedGeneration)
        throw executionError("human_prerequisite_required");
    const readiness = await readResearchControlReadiness(ctx, run, "resume");
    if (readiness.block) throw executionError(readiness.block);
    if (readiness.transition === "cancel_pause") {
        await ctx.db.patch(run._id, {
            researchPauseRequested: false,
            researchControlRevision: (run.researchControlRevision ?? 0) + 1,
            updatedAt: Date.now(),
        });
        await recordControl(ctx, run, "research_pause_cancelled");
        return run.executionGeneration;
    }
    if (readiness.transition === "human_review") {
        const generation = run.executionGeneration + 1;
        await ctx.db.patch(run._id, {
            executionGeneration: generation,
            researchControlRevision: (run.researchControlRevision ?? 0) + 1,
            pauseReason: "source_review",
            researchPauseRequested: false,
            updatedAt: Date.now(),
        });
        await ctx.scheduler.runAfter(
            0,
            internal.workbench.processInstructions,
            { runId: run._id },
        );
        await recordControl(ctx, run, "research_resumed");
        return generation;
    }
    if (readiness.transition === "time_limit") {
        const mission = await readSourcesMission(ctx, run);
        if (!mission || !(await suspendResearchAtTimeLimit(ctx, mission)))
            throw executionError("sources_time_limit_decision");
        const current = await ctx.db.get(run._id);
        if (!current) throw executionError("run_unavailable");
        return current.executionGeneration;
    }
    const generation = run.executionGeneration + 1;
    const renewedDeadlineAt =
        readiness.transition === "renew_window"
            ? Date.now() +
              (await readEffectiveDeploymentSettings(ctx))
                  .sourcesPreparationWindowMinutes *
                  60_000
            : undefined;
    if (renewedDeadlineAt !== undefined && run.sourcePreparationId)
        await ctx.db.patch(run.sourcePreparationId, {
            deadlineAt: renewedDeadlineAt,
            leaseExpiresAt: renewedDeadlineAt,
        });
    await ctx.db.patch(run._id, {
        executionStatus: "running",
        researchControlRevision: (run.researchControlRevision ?? 0) + 1,
        pauseReason: undefined,
        executionGeneration: generation,
        ...(renewedDeadlineAt !== undefined
            ? { executionHarnessDeadlineAt: renewedDeadlineAt }
            : {}),
        updatedAt: Date.now(),
    });
    await ctx.runMutation(
        internal.execution.operations.authorizeStructuredResume,
        { runId: run._id, generation },
    );
    if (run.startMode === "framed" && run.sourcePreparationId)
        await ctx.runMutation(internal.execution.researchControl.checkpoint, {
            runId: run._id,
            preparationId: run.sourcePreparationId,
        });
    await ctx.scheduler.runAfter(
        0,
        internal.execution.researchControl.resumeMissions,
        {
            runId: run._id,
            generation,
            paginationOpts: {
                numItems: PERSISTENCE_PAGE_SIZE.researchResumeRequests,
                cursor: null,
            },
        },
    );
    await notifyResearchControlWaits(ctx, run._id);
    if (run.startMode === "framed")
        await ctx.scheduler.runAfter(
            0,
            internal.workbench.processInstructions,
            { runId: run._id },
        );
    await recordControl(ctx, run, "research_resumed");
    return generation;
}

/** Wakes durable control checkpoints; each waiter rechecks persisted authority before advancing. */
export async function notifyResearchControlWaits(
    ctx: MutationCtx,
    runId: Id<"researchRuns">,
): Promise<void> {
    const run = await ctx.db.get(runId);
    if (run?.startMode !== "framed") return;
    const preparation = run.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    const ids = new Set(
        [
            run.workflowId,
            preparation?.status === "started"
                ? preparation.workflowId
                : undefined,
        ].filter((id): id is string => !!id),
    );
    for (const workflowId of ids)
        await workflow.sendEvent(ctx, {
            ...researchResumed,
            workflowId: workflowId as WorkflowId,
            value: { generation: run.executionGeneration },
        });
}

/** Confirms only persisted research state and an observed control effect. */
export function researchControlConfirmation(
    action: "start" | "pause" | "resume",
    executed: boolean,
    state: ResearchState,
): string {
    const summary = formatResearchSummary(state);
    if (
        state.phase === "framing" ||
        state.status === "completed" ||
        state.status === "cancelled" ||
        state.status === "failed" ||
        (state.pauseReason && state.pauseReason !== "analyst")
    )
        return summary;
    if (action === "start")
        return state.status === "running"
            ? "Research has already started. Inspect the current research progress."
            : summary;
    if (
        executed &&
        action === "resume" &&
        state.status === "running" &&
        !state.pauseRequested
    )
        return "Research has resumed.";
    if (
        executed &&
        action === "pause" &&
        state.status !== "paused" &&
        !state.pauseRequested
    )
        return "The pause request was recorded. Research is not currently paused.";
    if (executed) return summary;
    return `${action === "pause" ? "No pause was executed." : "No resume was executed."} ${summary}`;
}
