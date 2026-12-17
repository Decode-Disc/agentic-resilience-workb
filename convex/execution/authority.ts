import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import {
    runMatchesWorkspace,
    workspaceForVisitor,
} from "@convex/domain/browserFixtureAccess";
import { sha256Hex, stableStringify } from "@convex/domain/hashing";
import {
    isResumableResearchPause,
    isSourcesSettlementPause,
} from "@convex/domain/transitions";
import { isAdmitted } from "@convex/domain/visitorAdmission";
import { RESOURCE_POLICY_VERSION } from "@convex/resourcePolicy";
import { validate } from "convex-helpers/validators";
import { currentVersions, getAgentAuthority } from "./agentAuthorityCatalog";
import { executionError, persistedExecutionError } from "./errors";
import { retainExecutionEventPayload } from "./journalPayloads";
import { missionScope, missionState } from "./missionData";

export {
    executionError,
    executionFailureCode,
    persistedExecutionError,
} from "./errors";

export function publicationControl(ctx: QueryCtx) {
    return ctx.db
        .query("piPublication")
        .withIndex("by_key", (q) => q.eq("key", "workers"))
        .unique();
}

/** Logical results may serve several callers; each retained cause must still belong to that request. */
export async function readOperationCause(
    ctx: QueryCtx,
    request: Doc<"agentOperationRequests">,
    eventId?: Id<"agentExecutionEvents">,
) {
    if (!eventId) return null;
    const cause = await ctx.db.get(eventId);
    if (
        !cause ||
        cause.requestId !== request._id ||
        cause.missionId !== request.missionId ||
        cause.runId !== request.runId ||
        ![
            "operation_requested",
            "operation_reused",
            "operation_refused",
        ].includes(cause.kind)
    )
        throw executionError("operation_correlation_invalid");
    return cause;
}

/** Restored authority cannot retroactively authorize an observation received while access was absent. */
export function canAdoptRetainedResponse(
    mission: Doc<"agentMissions">,
    invocation: Doc<"agentInvocations">,
) {
    return (
        invocation.receivedWhileAuthorized === true &&
        invocation.missionId === mission._id &&
        invocation.runId === mission.runId &&
        invocation.definitionVersion === mission.definitionVersion &&
        invocation.scopeKey !== undefined &&
        invocation.scopeKey ===
            sha256Hex(stableStringify(missionScope(mission)))
    );
}

/** Internal callers inherit the persisted run's authority, not a supplied principal or model argument. */
export async function requireDossierAuthority(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
) {
    const run = await ctx.db.get(runId);
    const visitor = run?.ownerVisitorId
        ? await ctx.db.get(run.ownerVisitorId)
        : null;
    const invitation = visitor ? await ctx.db.get(visitor.invitationId) : null;
    if (
        !run ||
        !isAdmitted(visitor, invitation) ||
        run.withdrawnAt !== undefined
    )
        throw executionError("not_authorized");
    if (!runMatchesWorkspace(run, await workspaceForVisitor(ctx, visitor)))
        throw executionError("not_authorized");
    if (run.executionStatus === "cancelled")
        throw executionError("stale_execution");
    return { run, visitor };
}

/** Start and Resume claim the same visitor-owned research slot. */
export async function researchSlotBlock(
    ctx: QueryCtx,
    visitorId: Id<"visitors">,
) {
    const active = await ctx.db
        .query("researchRuns")
        .withIndex("by_owner_and_execution_status", (q) =>
            q.eq("ownerVisitorId", visitorId).eq("executionStatus", "running"),
        )
        .first();
    return active ? "execution_slot_unavailable" : null;
}

export async function requireRunAuthority(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
    expectedGeneration: number,
) {
    const { run, visitor } = await requireDossierAuthority(ctx, runId);
    if (
        run.executionGeneration !== expectedGeneration ||
        run.executionStatus !== "running"
    )
        throw executionError("stale_execution");
    const active = await ctx.db
        .query("researchRuns")
        .withIndex("by_owner_and_execution_status", (q) =>
            q
                .eq("ownerVisitorId", visitor._id)
                .eq("executionStatus", "running"),
        )
        .take(2);
    if (active.length !== 1 || active[0]?._id !== runId)
        throw executionError("execution_slot_unavailable");
    return { run, visitor };
}

/** Settling retained Sources material runs no paid work: a run paused at its time limit settles without claiming the execution slot. */
export async function requireSettlementAuthority(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
    expectedGeneration: number,
) {
    const authority = await requireDossierAuthority(ctx, runId);
    if (isSourcesSettlementPause(authority.run)) {
        if (authority.run.executionGeneration !== expectedGeneration)
            throw executionError("stale_execution");
        return authority;
    }
    return requireRunAuthority(ctx, runId, expectedGeneration);
}

async function requireMissionAccess(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
    expectedGeneration: number,
    permission: "progression" | "observation",
) {
    const mission = await ctx.db.get(missionId);
    if (!mission) throw executionError("mission_unavailable");
    const definition = getAgentAuthority(mission.definitionId);
    const scopeKind = definition.executionScope;
    if (mission.executionScope && mission.executionScope !== scopeKind)
        throw executionError("mission_contract_invalid");
    const { run, visitor } =
        scopeKind === "conversation" || permission === "observation"
            ? await requireDossierAuthority(ctx, mission.runId)
            : await requireRunAuthority(ctx, mission.runId, expectedGeneration);
    if (
        scopeKind !== "conversation" &&
        permission === "observation" &&
        !(
            run.agentExecutionVersion === 3 &&
            isResumableResearchPause(run) &&
            run.executionGeneration === expectedGeneration + 1
        )
    )
        await requireRunAuthority(ctx, mission.runId, expectedGeneration);
    if (scopeKind === "conversation") {
        const turn = mission.conversationTurnId
            ? await ctx.db.get(mission.conversationTurnId)
            : null;
        if (
            !turn ||
            turn.missionId !== mission._id ||
            turn.runId !== run._id ||
            turn.generation !== mission.generation ||
            turn.status !== "active"
        )
            throw executionError("active_turn_required");
    }
    if (
        mission.ownerVisitorId !== visitor._id ||
        mission.generation !== expectedGeneration
    )
        throw executionError("stale_execution");
    if (
        permission === "progression" &&
        mission.definitionVersion !== currentVersions[mission.definitionId]
    )
        throw executionError("definition_version_conflict");
    if (
        permission === "progression" &&
        mission.resourcePolicy !== RESOURCE_POLICY_VERSION
    )
        throw executionError("resource_policy_unsupported");
    const scope = missionScope(mission);
    const state = missionState(mission);
    if (
        scope.kind !== definition.id ||
        state.kind !== definition.id ||
        !validate(definition.scopeValidator, scope, { db: ctx.db }) ||
        !validate(definition.stateValidator, state, { db: ctx.db })
    )
        throw executionError("mission_contract_invalid");
    await definition.requireAuthority(ctx, mission, run);
    if (mission.deadlineAt <= Date.now())
        throw executionError("execution_deadline");
    if (["blocked", "cancelled", "completed"].includes(mission.status)) {
        const statusFallback =
            mission.status === "cancelled"
                ? "mission_cancelled"
                : mission.status === "completed"
                  ? "mission_completed"
                  : "mission_blocked";
        throw persistedExecutionError(mission.blockCode, statusFallback);
    }
    return { mission, run };
}

export function requireMissionAuthority(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
    expectedGeneration: number,
) {
    return requireMissionAccess(
        ctx,
        missionId,
        expectedGeneration,
        "progression",
    );
}

/** Analyst suspension permits retaining engaged work, without granting progression authority. */
export function requireMissionObservationAuthority(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
    expectedGeneration: number,
) {
    return requireMissionAccess(
        ctx,
        missionId,
        expectedGeneration,
        "observation",
    );
}

/** The event sequence and its transition commit together, without a second event-sourced state owner. */
export async function recordMissionEvent(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
    event: {
        kind: string;
        cause: string;
        invocationId?: Id<"agentInvocations">;
        requestId?: Id<"agentOperationRequests">;
        code?: string;
        admissionOutcome?: Doc<"agentExecutionEvents">["admissionOutcome"];
        messageId?: Id<"agentMessageDeliveries">;
        actor?: Doc<"agentExecutionEvents">["actor"];
        interpretedNeed?: string;
        generation?: number;
        instructionVersion?: number;
        historySource?: "material" | "observation";
        invocationPayloadId?: Id<"agentInvocationPayloads">;
        observation?: unknown;
        protectedDiagnostic?: Doc<"agentExecutionEvents">["protectedDiagnostic"];
    },
) {
    const current = await ctx.db.get(mission._id);
    if (!current) throw executionError("mission_unavailable");
    const { historySource, observation, ...details } = event;
    const source =
        historySource ??
        (["mission_started", "mission_completed"].includes(event.kind)
            ? "material"
            : undefined);
    const eventId = await ctx.db.insert("agentExecutionEvents", {
        ...details,
        historySourceSequence: source ? current.nextEventSequence : undefined,
        actor:
            event.actor ??
            (event.invocationId
                ? { type: "agent", missionId: mission._id }
                : { type: "system" }),
        parentRequestId: mission.parentRequestId,
        missionId: mission._id,
        runId: mission.runId,
        conversationTurnId: mission.conversationTurnId,
        sequence: current.nextEventSequence,
        occurredAt: Date.now(),
    });
    await ctx.db.patch(mission._id, {
        nextEventSequence: current.nextEventSequence + 1,
        ...(source === "material"
            ? { historyMaterialSequence: current.nextEventSequence }
            : {}),
        updatedAt: Date.now(),
    });
    if (observation !== undefined)
        await retainExecutionEventPayload(ctx, eventId, observation);
    return eventId;
}

/** Invocation events share mission ordering when applicable; one-shot calls only need dossier ordering. */
export async function recordInvocationEvent(
    ctx: MutationCtx,
    invocation: Doc<"agentInvocations">,
    event: { kind: string; code?: string },
) {
    const fields = {
        ...event,
        invocationId: invocation._id,
        cause: invocation.taskKey,
    };
    if (invocation.missionId) {
        const mission = await ctx.db.get(invocation.missionId);
        if (!mission || mission.runId !== invocation.runId)
            throw executionError("mission_unavailable");
        await recordMissionEvent(ctx, mission, fields);
    } else {
        await ctx.db.insert("agentExecutionEvents", {
            ...fields,
            runId: invocation.runId,
            occurredAt: Date.now(),
        });
    }
}

/** Cancellation can retain engaged diagnostics. Withdrawal starts permanent ownership removal. */
export async function dossierAcceptsDiagnostics(
    ctx: QueryCtx,
    runId: Doc<"researchRuns">["_id"],
) {
    const run = await ctx.db.get(runId);
    return !!run && run.withdrawnAt === undefined;
}
