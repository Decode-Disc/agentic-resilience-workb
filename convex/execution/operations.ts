import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import {
    type ActionCtx,
    env,
    internalAction,
    internalMutation,
    internalQuery,
    type MutationCtx,
    type QueryCtx,
} from "@convex/_generated/server";
import {
    isLoopbackDeployment,
    requireBrowserTestOwner,
} from "@convex/domain/browserFixtureAccess";
import {
    documentaryControlTargets,
    isDocumentaryControl,
} from "@convex/domain/documentaryControls";
import { readResearchState } from "@convex/domain/researchState";
import { consultedResearchState } from "@convex/domain/researchStateContracts";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { readSourcesMission } from "@convex/domain/sources";
import { documentarySubmissionValue } from "@convex/domain/sourcesContracts";
import { isSourcesHandoffDue } from "@convex/domain/sourcesSettlement";
import { refusedForBudgetBefore } from "@convex/domain/spendingLimit";
import { isResumableResearchPause } from "@convex/domain/transitions";
import { requireInstructionVersion } from "@convex/execution/conversationCore";
import { pauseResearchAtBoundary } from "@convex/execution/researchControlCore";
import {
    CONVEX_NODE_ACTION_TIMEOUT_MS,
    DOSSIER_PURGE_PARENT_SCAN_BYTES,
    MAX_CONCURRENT_DOCUMENTARY_CONTROLS,
    MAX_OPERATION_RESULT_BYTES,
} from "@convex/resourcePolicy";
import { workflow } from "@convex/workflow";
import type { EventId, WorkflowId } from "@convex-dev/workflow";
import { type Infer, v } from "convex/values";
import { validate } from "convex-helpers/validators";
import { getAgentDefinition } from "./agentCatalog";
import type { AgentProgress } from "./agentDefinition";
import { isAdmittedRefusalCode } from "./agentDefinition";
import {
    agentDefinitionIdValidator,
    operationPinValidator,
} from "./agentSchemas";
import {
    executionError,
    executionFailureCode,
    readOperationCause,
    recordMissionEvent,
    requireMissionAuthority,
    requireSettlementAuthority,
} from "./authority";
import { commonRefusals } from "./commonRefusals";
import {
    buildOperationRefusal,
    classifyDispatchFailure,
    executionFailureIssues,
    operationPinRefusalError,
    protectedDiagnostic,
    refusalIssues,
} from "./errors";
import {
    type AgentOperationDefinition,
    cancelPendingWake,
    type OperationExecutionResult,
    operationHasStarted,
    operationInputValidator,
    operationOutcomeValidator,
    type operationRefusalValidator,
    ownsScheduledEpoch,
    requestInputValidator,
    type ScheduledOperationArgs,
    scheduledJobIsOver,
    scheduledOperationArgs,
    validateOperationExecutionResult,
} from "./executionProtocol";
import {
    prepareMissionHistorySnapshot,
    verifyHistoryReadReceipt,
} from "./history";
import {
    operationEventObservation,
    retainExecutionEventPayload,
} from "./journal";
import { missionObjectiveKey, operationIdentityScope } from "./missionData";
import {
    dispatchFailureValidator,
    historyReadReceiptValidator,
    historySourceFor,
    isCommonConsultation,
    runStateResultValidator,
} from "./operationContracts";
import { validateOperationValue } from "./operationResults";
import { schedulePiMission } from "./piControl";
import {
    piDispatchLeaseValidator,
    requirePiDispatchLease,
    sessionForMission,
} from "./piSession";
import { adoptProgress, agentProgressValidator } from "./progress";
import { modelAttemptFitsBeside } from "./providerCallReceipts";
import { withWriteConflictRetry } from "./writeConflicts";

type Outcome = Infer<typeof operationOutcomeValidator>;
type Input = Infer<typeof requestInputValidator>;

export async function hasOutstandingOperations(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
) {
    for (const status of [
        "pending",
        "running",
        "waiting",
        "observed",
        "unknown",
    ] as const) {
        if (
            await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission_and_status", (q) =>
                    q.eq("missionId", missionId).eq("status", status),
                )
                .first()
        )
            return true;
    }
    return false;
}

/** Remove one bounded page of dossier-owned operation requests. */
export async function purgeDossierOperationBatch(
    ctx: MutationCtx,
    runId: Id<"researchRuns">,
    limit: number,
) {
    const { page: requests, isDone } = await ctx.db
        .query("agentOperationRequests")
        .withIndex("by_run_and_status", (q) => q.eq("runId", runId))
        .paginate({
            cursor: null,
            numItems: limit,
            maximumBytesRead: DOSSIER_PURGE_PARENT_SCAN_BYTES,
        });
    for (const request of requests) await ctx.db.delete(request._id);
    return !isDone;
}

/** Runs in the scheduled action itself; no parent action remains open to await another worker. */
export async function executeScheduledOperation(
    actionCtx: ActionCtx,
    args: ScheduledOperationArgs,
    execute: (ctx: ActionCtx) => Promise<Outcome>,
): Promise<Outcome | null> {
    const ctx = withWriteConflictRetry(actionCtx);
    let phase: Parameters<typeof classifyDispatchFailure>[1] =
        "before_callback";
    try {
        const started = await ctx.runMutation(
            internal.execution.operations.beginScheduledExecution,
            args,
        );
        if (!started) return null;
        phase = "effect_callback";
        const outcome = await execute(ctx);
        return await ctx.runMutation(
            internal.execution.operations.recordResult,
            {
                ...args,
                outcome,
            },
        );
    } catch (error) {
        return ctx.runMutation(
            internal.execution.operations.settleDispatchFailure,
            {
                ...args,
                failure: classifyDispatchFailure(error, phase),
            },
        );
    }
}

/** Binds settlement of an engaged operation to an authorized research workflow without redispatching it. */
export async function registerOperationWaitEvent(
    ctx: MutationCtx,
    args: {
        requestId: Id<"agentOperationRequests">;
        workflowId: WorkflowId;
        expectedGeneration: number;
    },
): Promise<EventId | null> {
    const request = await ctx.db.get(args.requestId);
    if (!request) throw executionError("operation_unavailable");
    const runId = request.runId;
    const { run } = await requireSettlementAuthority(
        ctx,
        runId,
        args.expectedGeneration,
    );
    if (run.workflowId !== args.workflowId)
        throw executionError("stale_execution");
    if (!["running", "waiting"].includes(request.status)) return null;
    if (request.waitEventId) return request.waitEventId as EventId;
    const eventId = await workflow.createEvent(ctx, {
        name: `operation:${request._id}`,
        workflowId: args.workflowId,
    });
    await ctx.db.patch(request._id, {
        waitEventId: eventId,
        waitNotified: false,
    });
    return eventId;
}

/** The pinned agent definition an operation is declared in. */
type DefinitionPin = Pick<
    Doc<"agentMissions">,
    "definitionId" | "definitionVersion"
>;

function declaredOperation(input: Input, mission: DefinitionPin) {
    return input.kind === "invalid"
        ? undefined
        : getAgentDefinition(mission.definitionId, mission.definitionVersion)
              .operations[input.kind];
}

function admittedInvalidRefusalCode(
    definition: ReturnType<typeof getAgentDefinition>,
    code: string | undefined,
): import("./refusalCodes").CatalogRefusalCode {
    return code && isAdmittedRefusalCode(definition, code)
        ? code
        : "invalid_operation_input";
}

function admittedOperationRefusalCode(
    mission: Doc<"agentMissions">,
    error: unknown,
) {
    const code = executionFailureCode(error);
    if (!code) return undefined;
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    if (isAdmittedRefusalCode(definition, code)) return code;
    if (
        (mission.status === "blocked" ||
            mission.status === "cancelled" ||
            mission.status === "completed") &&
        code === mission.blockCode
    )
        return mission.status === "cancelled"
            ? "mission_cancelled"
            : mission.status === "completed"
              ? "mission_completed"
              : "mission_blocked";
    return undefined;
}

function operationFor(input: Input, mission: DefinitionPin) {
    const operation = declaredOperation(input, mission);
    if (!operation) throw executionError("operation_not_allowed");
    return operation;
}
async function recordEvent(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    kind: string,
    code?: string,
    admissionOutcome?: Infer<typeof operationRefusalValidator>,
    options?: {
        historySource?: true;
        diagnostic?: Doc<"agentExecutionEvents">["protectedDiagnostic"];
    },
) {
    const event = {
        kind,
        cause: request.cause,
        invocationId: request.invocationId,
        requestId: request._id,
        code,
        protectedDiagnostic: options?.diagnostic,
        admissionOutcome,
        messageId: request.sourceMessageId,
        interpretedNeed: request.interpretedNeed,
        generation: request.expectedGeneration,
        instructionVersion: request.instructionVersion,
        actor:
            request.actor === "agent" && request.missionId
                ? { type: "agent" as const, missionId: request.missionId }
                : { type: "system" as const },
    };
    const mission = await ctx.db.get(request.missionId);
    if (!mission) throw executionError("mission_unavailable");
    const historySource =
        !isCommonConsultation(request.input.kind) &&
        (kind === "operation_effect_applied" ||
            options?.historySource === true);
    const eventId = await recordMissionEvent(ctx, mission, {
        ...event,
        historySource: historySource ? "material" : undefined,
    });
    const observation = operationEventObservation(
        request,
        kind,
        admissionOutcome,
    );
    if (observation !== undefined)
        await retainExecutionEventPayload(ctx, eventId, observation);
    return eventId;
}

async function requestAtAdmission(
    ctx: QueryCtx,
    request: Doc<"agentOperationRequests">,
) {
    const cause = await readOperationCause(
        ctx,
        request,
        request.admissionEventId,
    );
    if (!cause) return request;
    return {
        ...request,
        actor:
            cause.actor?.type === "agent"
                ? ("agent" as const)
                : ("system" as const),
        cause: cause.cause,
        invocationId: cause.invocationId,
        sourceMessageId: cause.messageId,
        interpretedNeed: cause.interpretedNeed,
        instructionVersion: cause.instructionVersion,
    };
}
async function authority(
    ctx: QueryCtx,
    request: Doc<"agentOperationRequests">,
    expectedGeneration: number,
    options?: { skipPin?: boolean },
) {
    const admittedRequest = await requestAtAdmission(ctx, request);
    const { mission } = await requireMissionAuthority(
        ctx,
        request.missionId,
        expectedGeneration,
    );
    // Invalid inputs have a terminal admission receipt, not an executable operation.
    if (request.input.kind === "invalid") {
        await requireInstructionVersion(
            ctx,
            mission,
            admittedRequest.instructionVersion,
        );
        const definition = getAgentDefinition(
            mission.definitionId,
            mission.definitionVersion,
        );
        if (
            request.status !== "completed" ||
            !request.knownNotDispatched ||
            (request.outcome?.kind !== "refused" &&
                !(
                    request.outcome?.kind === "unavailable" &&
                    request.outcome.code === "prepared_material_unavailable"
                )) ||
            request.outcome.code !==
                admittedInvalidRefusalCode(
                    definition,
                    request.input.refusalCode,
                )
        )
            throw executionError("invalid_operation_input");
        return {
            mission,
            runId: mission.runId,
            admittedRequest,
            operation: undefined,
        };
    }
    const operation = operationFor(request.input, mission);
    if (operation.systemOnly && request.actor !== "system")
        throw executionError("operation_not_allowed");
    const runId = mission.runId;
    await requireInstructionVersion(
        ctx,
        mission,
        admittedRequest.instructionVersion,
    );
    const retiredDocumentaryOperation =
        request.operationVersion === 2 &&
        operation.version === 3 &&
        (request.input.kind === "submit_documentary_qualification" ||
            request.input.kind === "request_documentary_check");
    if (
        request.status === "completed" &&
        (isCommonConsultation(request.input.kind) ||
            (retiredDocumentaryOperation && request.outcome)) &&
        request.operationVersion !== operation.version
    )
        return { mission, runId };
    if (
        (request.status !== "completed" &&
            (request.adoptionGeneration ?? request.expectedGeneration) !==
                expectedGeneration) ||
        request.operationVersion !== operation.version
    )
        throw executionError(
            (isCommonConsultation(request.input.kind) ||
                retiredDocumentaryOperation) &&
                request.operationVersion !== operation.version
                ? "operation_version_conflict"
                : "stale_execution",
        );
    // Incident settlement must not re-run the pin whose uncoded failure caused it; every other authority check above still applies.
    if (options?.skipPin) return { mission, operation, runId, admittedRequest };
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    const expectedPin = request.effect?.pin ?? request.pin;
    let pin: Awaited<ReturnType<typeof operation.pin>>;
    try {
        pin = await operation.pin(
            ctx,
            mission,
            request.input,
            runId,
            // An acquisition reads the address its admission fixed; a search answers the need it was admitted for.
            isCommonConsultation(request.input.kind) ||
                request.input.kind === "acquire_document" ||
                request.input.kind === "discover_sources_for_need"
                ? request.pin
                : request.effect?.pin,
        );
    } catch (error) {
        const code = executionFailureCode(error);
        if (!code || !isAdmittedRefusalCode(definition, code)) throw error;
        throw operationPinRefusalError(code);
    }
    if (pin.kind !== "available") {
        if (!isAdmittedRefusalCode(definition, pin.code))
            throw executionError("mission_contract_invalid");
        throw operationPinRefusalError(pin.code);
    }
    if (stableStringify(pin.pin) !== stableStringify(expectedPin))
        throw operationPinRefusalError("version_conflict");
    return { mission, operation, runId, admittedRequest };
}

/** Validates the receipt before transactions that must preflight their domain write. */
export async function prepareOperationEffect(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    value: unknown,
    advisories?: import("./operationContracts").OperationAdvisory[],
) {
    const mission = await ctx.db.get(request.missionId);
    if (!mission) throw executionError("mission_unavailable");
    const operation = operationFor(request.input, mission);
    const valueJson = JSON.stringify(
        validateOperationValue(operation.resultValidator, value, ctx.db),
    );
    const outcome = await operation.validateOutcome(
        request,
        { kind: "success", valueJson, ...(advisories ? { advisories } : {}) },
        ctx,
    );
    if (
        outcome.kind !== "success" ||
        new TextEncoder().encode(outcome.valueJson).length >
            MAX_OPERATION_RESULT_BYTES
    )
        throw executionError("operation_result_capacity");
    return { valueJson, outcome };
}

/** Persists a native effect's receipt atomically with its domain write, without replacing its admission pin. */
export async function retainOperationEffect(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    pin: import("./agentDefinition").OperationPin,
    value: unknown,
    advisories?: import("./operationContracts").OperationAdvisory[],
    diagnostic?: Doc<"agentExecutionEvents">["protectedDiagnostic"],
) {
    const { valueJson, outcome } = await prepareOperationEffect(
        ctx,
        request,
        value,
        advisories,
    );
    const effect = { pin, outcome };
    if (request.effect) {
        if (stableStringify(request.effect) !== stableStringify(effect))
            throw executionError("operation_result_conflict");
        return valueJson;
    }
    if (!operationHasStarted(request))
        throw executionError("operation_not_dispatched");
    await ctx.db.patch(request._id, { effect });
    await recordEvent(
        ctx,
        { ...request, effect },
        "operation_effect_applied",
        undefined,
        undefined,
        { diagnostic },
    );
    return valueJson;
}

const UNAVAILABLE_RESULT_RETRY = "unavailable_result_retry";

/** One retained logical request drives both system calls and deferred model tools. */
export async function persistOperationRequest(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
    args: {
        invocationId?: Id<"agentInvocations">;
        actor: "system" | "agent";
        cause: string;
        input: Input;
        sourceMessageId?: Id<"agentMessageDeliveries">;
        interpretedNeed?: string;
        /** The unavailable request this one repeats, as its owner admitted. */
        retryOf?: Id<"agentOperationRequests">;
    },
) {
    if (!args.cause || args.cause.length > 160)
        throw executionError("invalid_operation_cause");
    const runId = mission.runId;
    if (args.sourceMessageId) {
        const message = await ctx.db.get(args.sourceMessageId);
        if (
            message?.runId !== runId ||
            message.role !== "user" ||
            (mission.conversationTurnId &&
                message.turnId !== mission.conversationTurnId)
        )
            throw executionError("instruction_correlation_invalid");
    }
    if (
        args.interpretedNeed &&
        (!args.sourceMessageId ||
            new TextEncoder().encode(args.interpretedNeed).length > 16 * 1024)
    )
        throw executionError("instruction_capacity");
    let pin: import("./agentDefinition").OperationPin | undefined;
    let outcome: Infer<typeof operationRefusalValidator> | undefined;
    let operation: AgentOperationDefinition | undefined;
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    try {
        if (args.input.kind === "invalid") {
            throw executionError(
                admittedInvalidRefusalCode(definition, args.input.refusalCode),
            );
        }
        operation = operationFor(args.input, mission);
        if (operation.systemOnly && args.actor !== "system")
            throw executionError("operation_not_allowed");
        const pinMission =
            args.input.kind === "consult_mission_state" &&
            args.input.cursor === undefined
                ? await prepareMissionHistorySnapshot(ctx, mission)
                : mission;
        const scope = await operation.pin(ctx, pinMission, args.input, runId);
        if (scope.kind === "available") pin = scope.pin;
        else {
            if (!isAdmittedRefusalCode(definition, scope.code))
                throw executionError("mission_contract_invalid");
            outcome = scope;
        }
    } catch (error) {
        const code = executionFailureCode(error);
        if (!code || !isAdmittedRefusalCode(definition, code)) throw error;
        const failureIssues =
            args.input.kind === "invalid"
                ? refusalIssues(args.input)
                : executionFailureIssues(error);
        outcome =
            code === "prepared_material_unavailable"
                ? { kind: "unavailable" as const, code }
                : buildOperationRefusal("refused", code, failureIssues);
    }
    // Historical refusal keys included the first repair. Additional diagnostics are
    // observations of the same submitted bytes and cannot change replay identity.
    let identityInput = args.input;
    if (args.input.kind === "invalid" && args.input.issues) {
        const { issues, ...input } = args.input;
        identityInput = {
            ...input,
            ...(issues[0] ? { validation: issues[0] } : {}),
        };
    }
    const version = operation?.version ?? 1;
    const identity = operation
        ? operation.identity({
              mission,
              runId,
              version,
              input: identityInput,
              pin,
          })
        : {
              objective: mission.objectiveKey,
              version,
              ...operationIdentityScope(mission, pin),
              input: identityInput,
          };
    let logicalKey = sha256Hex(stableStringify(identity));
    const turn = mission.conversationTurnId
        ? await ctx.db.get(mission.conversationTurnId)
        : null;
    if (turn && !turn.hasOperations)
        await ctx.db.patch(turn._id, { hasOperations: true });
    const expectedGeneration = mission.generation;
    const requestByKey = (key: string) =>
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_logical_key", (q) =>
                q.eq("missionId", mission._id).eq("logicalKey", key),
            )
            .unique();
    let previous = await requestByKey(logicalKey);
    // Earlier observations stay immutable: asking again issues a new request instead of reopening them.
    while (!outcome && previous?.status === "completed") {
        const askedAfterBudget =
            args.actor === "agent" &&
            refusedForBudgetBefore(previous, expectedGeneration);
        const unavailable =
            !!operation?.retryUnavailable &&
            previous.outcome?.kind === "unavailable";
        const refusedToAnotherCall =
            operation?.effectKind === "atomic_effect" &&
            operation.reevaluateRefusal &&
            previous.outcome?.kind === "refused" &&
            !previous.knownNotDispatched &&
            !previous.adoptionRefusalCode &&
            // Provider call identifiers repeat between invocations, so neither one names a call alone.
            (previous.invocationId !== args.invocationId ||
                previous.cause !== args.cause);
        if (!unavailable && !refusedToAnotherCall && !askedAfterBudget) break;
        const retryKey = sha256Hex(
            stableStringify({ identity, retryOf: previous._id }),
        );
        const retry = await requestByKey(retryKey);
        if (
            unavailable &&
            !askedAfterBudget &&
            !retry &&
            previous._id !== args.retryOf &&
            !(
                previous.expectedGeneration < expectedGeneration &&
                (await operation?.retryUnavailable?.(ctx, mission, previous))
            )
        )
            break;
        logicalKey = retryKey;
        previous = retry;
    }
    if (previous) {
        const admissionEventId = await recordEvent(
            ctx,
            {
                ...previous,
                cause: args.cause,
                invocationId: args.invocationId,
                sourceMessageId: args.sourceMessageId,
                interpretedNeed: args.interpretedNeed,
                actor: args.actor,
                expectedGeneration,
                instructionVersion: turn?.instructionVersion,
            },
            "operation_reused",
            outcome?.code,
            outcome,
        );
        const reopenUndispatched = previous.knownNotDispatched && !outcome;
        await ctx.db.patch(previous._id, {
            admissionEventId,
            ...((previous.status === "pending" || reopenUndispatched) &&
            !outcome
                ? {
                      actor: args.actor,
                      cause: args.cause,
                      invocationId: args.invocationId,
                      sourceMessageId: args.sourceMessageId,
                      interpretedNeed: args.interpretedNeed,
                      instructionVersion: turn?.instructionVersion,
                      expectedGeneration,
                      adoptionGeneration: undefined,
                  }
                : previous.status !== "completed"
                  ? { adoptionGeneration: expectedGeneration }
                  : {}),
            ...(reopenUndispatched
                ? {
                      status: "pending" as const,
                      outcome: undefined,
                      completedAt: undefined,
                      knownNotDispatched: undefined,
                      adoptionRefusalCode: undefined,
                  }
                : {}),
            ...(previous.adoptionRefusalCode && previous.outcome && !outcome
                ? {
                      status: "observed" as const,
                      adoptionGeneration: expectedGeneration,
                      adoptionRefusalCode: undefined,
                  }
                : {}),
        });
        return previous._id;
    }
    const requestId = await ctx.db.insert("agentOperationRequests", {
        runId,
        missionId: mission._id,
        protocolVersion: 3,
        deadlineAt: mission.deadlineAt,
        instructionVersion: turn?.instructionVersion,
        sourceMessageId: args.sourceMessageId,
        interpretedNeed: args.interpretedNeed,
        actor: args.actor,
        cause: args.cause,
        invocationId: args.invocationId,
        input: args.input,
        pin,
        expectedGeneration,
        operationVersion: version,
        logicalKey,
        status: outcome ? "completed" : "pending",
        outcome,
        knownNotDispatched: outcome ? true : undefined,
        createdAt: Date.now(),
        completedAt: outcome ? Date.now() : undefined,
    });
    const request = await ctx.db.get(requestId);
    if (!request) throw executionError("request_unavailable");
    const admissionEventId = await recordEvent(
        ctx,
        request,
        outcome ? "operation_refused" : "operation_requested",
        outcome?.code,
        outcome,
    );
    await ctx.db.patch(requestId, { admissionEventId });
    return requestId;
}

/** Asks again for an unavailable result whose owner admits a retry. */
async function askAgain(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
    request: Doc<"agentOperationRequests">,
) {
    const input = await declaredOperation(
        request.input,
        mission,
    )?.retryUnavailable?.(ctx, mission, request);
    if (!input) return;
    await persistOperationRequest(ctx, mission, {
        actor: "system",
        cause: UNAVAILABLE_RESULT_RETRY,
        input,
        retryOf: request._id,
    });
}

/** Asks again, as research resumes, for what it left unavailable. */
export const retryUnavailable = internalMutation({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, { missionId, expectedGeneration }) => {
        const { mission } = await requireMissionAuthority(
            ctx,
            missionId,
            expectedGeneration,
        );
        const { operations } = getAgentDefinition(
            mission.definitionId,
            mission.definitionVersion,
        );
        for (const [kind, { retryUnavailable }] of Object.entries(operations)) {
            if (!retryUnavailable) continue;
            for await (const request of ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission_and_input_kind", (q) =>
                    q
                        .eq("missionId", mission._id)
                        .eq("input.kind", kind as Input["kind"]),
                ))
                if (
                    request.status === "completed" &&
                    request.outcome?.kind === "unavailable"
                )
                    await askAgain(ctx, mission, request);
        }
        return null;
    },
});
export const enqueue = internalMutation({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
        cause: v.string(),
        input: operationInputValidator,
        sourceMessageId: v.optional(v.id("agentMessageDeliveries")),
        interpretedNeed: v.optional(v.string()),
    },
    returns: v.id("agentOperationRequests"),
    handler: async (ctx, args) => {
        const { mission } = await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        return persistOperationRequest(ctx, mission, {
            cause: args.cause,
            input: args.input,
            sourceMessageId: args.sourceMessageId,
            interpretedNeed: args.interpretedNeed,
            actor: "system",
        });
    },
});
export const readRunState = internalQuery({
    args: {
        runId: v.id("researchRuns"),
        expectedGeneration: v.number(),
        missionId: v.id("agentMissions"),
    },
    returns: runStateResultValidator,
    handler: async (ctx, args) => {
        const { run } = await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        if (run._id !== args.runId) throw executionError("not_authorized");
        return {
            lifecycleState: run.lifecycleState,
            executionStatus: run.executionStatus,
            executionGeneration: run.executionGeneration,
            research: consultedResearchState(await readResearchState(ctx, run)),
        };
    },
});

const claimOperationInTxArgs = v.object({
    requestId: v.id("agentOperationRequests"),
    expectedGeneration: v.number(),
    piLease: v.optional(piDispatchLeaseValidator),
});

/** Whether a control may start beside the operations already engaged. Otherwise it stays pending and is offered again when one settles. */
async function documentaryControlMayJoin(
    ctx: MutationCtx,
    state: Awaited<ReturnType<typeof authority>>,
    request: Doc<"agentOperationRequests">,
    engaged: Doc<"agentOperationRequests">[],
) {
    if (!isDocumentaryControl(request.input.kind)) return false;
    const effects = engaged.filter(
        ({ input }) =>
            input.kind === "invalid" ||
            operationFor(input, state.mission)?.effectKind !== "read",
    );
    // Reads hold no budget a control could wait for.
    if (!effects.length) return true;
    const targets = new Set(documentaryControlTargets(request.input));
    return (
        effects.length < MAX_CONCURRENT_DOCUMENTARY_CONTROLS &&
        effects.every(
            ({ input }) =>
                isDocumentaryControl(input.kind) &&
                !documentaryControlTargets(input).some((t) => targets.has(t)),
        ) &&
        (await modelAttemptFitsBeside(ctx, state.mission, request, effects))
    );
}

async function claimOperationInTx(
    ctx: MutationCtx,
    args: Infer<typeof claimOperationInTxArgs>,
    atomicLocal = false,
) {
    const request = await ctx.db.get(args.requestId);
    if (!request) throw executionError("request_unavailable");
    const retainedMission = await ctx.db.get(request.missionId);
    if (!retainedMission) throw executionError("mission_unavailable");
    if (
        (request.status !== "completed" &&
            (request.adoptionGeneration ?? request.expectedGeneration) !==
                args.expectedGeneration) ||
        retainedMission.generation !== args.expectedGeneration
    ) {
        if (retainedMission.executionRuntime !== "pi-durable")
            await recordEvent(
                ctx,
                request,
                "dispatch_refused",
                "stale_execution",
            );
        return {
            kind: "outcome" as const,
            outcome: commonRefusals.refused("stale_execution"),
        };
    }
    await requirePiDispatchLease(
        ctx,
        retainedMission,
        args.expectedGeneration,
        args.piLease,
    );
    let state: Awaited<ReturnType<typeof authority>>;
    try {
        state = await authority(ctx, request, args.expectedGeneration);
    } catch (error) {
        const code = admittedOperationRefusalCode(retainedMission, error);
        if (!code) throw error;
        // Known native effects still enter result observation; adoption below retains every authority fence.
        if (request.effect && !request.outcome)
            return {
                kind: "adopt" as const,
                outcome: request.effect.outcome,
            };
        const outcome =
            code === "prepared_material_unavailable"
                ? { kind: "unavailable" as const, code }
                : { kind: "refused" as const, code };
        if (request.status === "pending")
            await ctx.db.patch(request._id, {
                status: "completed",
                outcome,
                knownNotDispatched: true,
                completedAt: Date.now(),
            });
        await recordEvent(
            ctx,
            await requestAtAdmission(ctx, request),
            "dispatch_refused",
            code,
            outcome,
        );
        return { kind: "outcome" as const, outcome };
    }
    if (request.adoptionRefusalCode)
        return {
            kind: "outcome" as const,
            outcome: {
                kind: "refused" as const,
                code: request.adoptionRefusalCode,
            },
        };
    if (request.outcome)
        return request.status === "observed"
            ? { kind: "adopt" as const, outcome: request.outcome }
            : { kind: "outcome" as const, outcome: request.outcome };
    if (request.effect && !request.outcome)
        return { kind: "adopt" as const, outcome: request.effect.outcome };
    if (request.status === "waiting") {
        if (!request.waitReference)
            throw executionError("wait_reference_unavailable");
        const interrupted = await settleInterruptedExecution(
            ctx,
            request,
            state,
        );
        if (interrupted)
            return { kind: "outcome" as const, outcome: interrupted };
        return {
            kind: "outcome" as const,
            outcome: {
                kind: "waiting" as const,
                reference: request.waitReference,
            },
        };
    }
    if (request.status === "running" || request.status === "unknown") {
        const unavailable = unknownObservationOutcome(state.operation);
        if (unavailable) {
            await markOperationUnknown(ctx, request);
            return { kind: "outcome" as const, outcome: unavailable };
        }
        await blockUncertainOperation(
            ctx,
            state.mission,
            "operation_outcome_unknown",
        );
        await recordEvent(
            ctx,
            request,
            "operation_unknown",
            "operation_outcome_unknown",
        );
        return {
            kind: "outcome" as const,
            outcome: commonRefusals.refused("operation_outcome_unknown"),
        };
    }
    if (await pauseResearchAtBoundary(ctx, state.runId, state.mission))
        return {
            kind: "outcome" as const,
            outcome: commonRefusals.unavailable("research_paused"),
        };
    if (state.operation?.effectKind !== "read") {
        const missionId = state.mission._id;
        const engaged: Doc<"agentOperationRequests">[] = [];
        for (const status of ["running", "waiting"] as const)
            for (const row of await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission_and_status", (q) =>
                    q.eq("missionId", missionId).eq("status", status),
                )
                .collect())
                if (row._id !== request._id) engaged.push(row);
        if (
            engaged.length > 0 &&
            !(await documentaryControlMayJoin(ctx, state, request, engaged))
        )
            return {
                kind: "outcome" as const,
                outcome: commonRefusals.unavailable("operation_in_progress"),
            };
    }
    if (atomicLocal && !state.operation?.executeInTransaction)
        throw executionError("operation_not_allowed");
    const waitEventId =
        request.waitEventId ??
        (!atomicLocal && state.mission.workflowId
            ? await workflow.createEvent(ctx, {
                  name: `operation:${request._id}`,
                  workflowId: state.mission.workflowId as WorkflowId,
              })
            : undefined);
    const deadlineAt = state.mission.deadlineAt;
    const expiryJobId = atomicLocal
        ? undefined
        : await ctx.scheduler.runAt(
              deadlineAt,
              internal.execution.operations.expire,
              {
                  requestId: request._id,
                  expectedGeneration: request.expectedGeneration,
              },
          );
    const scheduledJobId = state.operation?.scheduledAction
        ? await ctx.scheduler.runAfter(0, state.operation.scheduledAction, {
              requestId: args.requestId,
              expectedGeneration: args.expectedGeneration,
              epoch: 1,
          })
        : undefined;
    const waitReference = scheduledJobId
        ? `operation:${request._id}`
        : undefined;
    await ctx.db.patch(request._id, {
        status: scheduledJobId ? "waiting" : "running",
        scheduledExecution: scheduledJobId
            ? {
                  phase: "queued",
                  epoch: 1,
                  dispatchGeneration: args.expectedGeneration,
                  jobId: scheduledJobId,
              }
            : undefined,
        waitReference,
        waitEventId,
        expiryJobId,
    });
    await recordEvent(ctx, request, "operation_dispatched");
    if (waitReference) {
        await recordEvent(ctx, request, "operation_waiting");
        return {
            kind: "outcome" as const,
            outcome: { kind: "waiting" as const, reference: waitReference },
        };
    }
    if (request.input.kind === "invalid")
        throw executionError("invalid_operation_input");
    return {
        kind: "execute" as const,
        missionId: state.mission._id,
        runId: state.runId,
        input: request.input,
        agent: {
            definitionId: state.mission.definitionId,
            definitionVersion: state.mission.definitionVersion,
        },
    };
}

export const claim = internalMutation({
    args: claimOperationInTxArgs.fields,
    returns: v.union(
        v.object({
            kind: v.literal("execute"),
            missionId: v.optional(v.id("agentMissions")),
            runId: v.id("researchRuns"),
            input: operationInputValidator,
            agent: v.object({
                definitionId: agentDefinitionIdValidator,
                definitionVersion: v.number(),
            }),
        }),
        v.object({
            kind: v.literal("outcome"),
            outcome: operationOutcomeValidator,
        }),
        v.object({
            kind: v.literal("adopt"),
            outcome: operationOutcomeValidator,
        }),
    ),
    handler: (ctx, args) => claimOperationInTx(ctx, args),
});

async function ownedStructuredAttempt(
    ctx: QueryCtx,
    request: Doc<"agentOperationRequests">,
) {
    const execution = request.scheduledExecution;
    if (!execution) return null;
    const call =
        execution.phase === "waiting_provider"
            ? await ctx.db.get(execution.callId)
            : await ctx.db
                  .query("providerCalls")
                  .withIndex("by_operation_request_and_attempt", (q) =>
                      q.eq("operationRequestId", request._id),
                  )
                  .order("desc")
                  .first();
    return call?.operationRequestId === request._id &&
        call.runId === request.runId &&
        call.operationEpoch === execution.epoch &&
        call.executionGeneration === execution.dispatchGeneration &&
        call.service === "model"
        ? call
        : null;
}

/** A paid answer refused only because its run was suspended stays waiting, for the resumed generation to adopt. */
async function paidAnswerAwaitsResume(
    ctx: QueryCtx,
    request: Doc<"agentOperationRequests">,
) {
    const execution = request.scheduledExecution;
    if (execution?.phase !== "running" || request.status !== "waiting")
        return false;
    const call = await ownedStructuredAttempt(ctx, request);
    if (call?.status !== "succeeded" || !call.preparationId) return false;
    const run = await ctx.db.get(request.runId);
    // A later generation of a live or resumably paused run means a suspension took the authority away.
    if (
        !run ||
        run.withdrawnAt !== undefined ||
        run.executionGeneration <= execution.dispatchGeneration ||
        (run.executionStatus !== "running" && !isResumableResearchPause(run))
    )
        return false;
    const preparation = await ctx.db.get(call.preparationId);
    return (
        preparation?.kind === "preparation" && preparation.status === "started"
    );
}

async function deferStructuredExecution(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    call: Doc<"providerCalls">,
) {
    const execution = request.scheduledExecution;
    if (execution?.phase !== "running" || !call.invocationId)
        throw executionError("operation_not_dispatched");
    if (execution.wakeId) await cancelPendingWake(ctx, execution.wakeId);
    const args = {
        requestId: request._id,
        expectedGeneration: execution.dispatchGeneration,
        epoch: execution.epoch,
    };
    const wakeId = await ctx.scheduler.runAfter(
        0,
        internal.execution.operations.wakeStructuredExecution,
        args,
    );
    const scheduledExecution = {
        phase: "waiting_provider" as const,
        epoch: execution.epoch,
        dispatchGeneration: execution.dispatchGeneration,
        wakeId,
        callId: call._id,
        firstInvocationId: execution.firstInvocationId ?? call.invocationId,
    };
    await ctx.db.patch(request._id, { scheduledExecution });
    await pauseResearchAtBoundary(ctx, request.runId);
    return scheduledExecution;
}

/** Binds paused waiting work to a generation whose slot has been reclaimed. */
export const authorizeStructuredResume = internalMutation({
    args: { runId: v.id("researchRuns"), generation: v.number() },
    returns: v.null(),
    handler: async (ctx, { runId, generation }) => {
        const run = await ctx.db.get(runId);
        if (
            run?.executionStatus !== "running" ||
            run.executionGeneration !== generation
        )
            throw executionError("stale_execution");
        const requests = await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", runId).eq("status", "waiting"),
            )
            .take(9);
        for (const request of requests) {
            const phase = request.scheduledExecution?.phase;
            // A call still in flight at Resume is deferred later, and must then wake in this generation.
            if (phase === "waiting_provider" || phase === "running")
                await ctx.db.patch(request._id, {
                    structuredResumeGeneration: generation,
                });
        }
        return null;
    },
});

/** Closes a fenced worker's observation and schedules only a still-authorized successor. */
export const wakeStructuredExecution = internalMutation({
    args: scheduledOperationArgs,
    returns: v.null(),
    handler: async (ctx, args): Promise<null> => {
        const request = await ctx.db.get(args.requestId);
        if (
            request?.status !== "waiting" ||
            request.outcome ||
            !ownsScheduledEpoch(request, args.expectedGeneration, args.epoch)
        )
            return null;
        const mission = await ctx.db.get(request.missionId);
        if (!mission) throw executionError("mission_unavailable");
        const operation = operationFor(request.input, mission);
        if (
            operation.effectKind !== "durable_effect" ||
            !operation.scheduledAction ||
            operation.scheduledRecovery !== "structured_model_v1"
        )
            return null;
        const call = await ownedStructuredAttempt(ctx, request);
        let execution = request.scheduledExecution;
        if (
            !call?.invocationId ||
            !call.preparationId ||
            !call.sourceId ||
            !call.inputHash ||
            !execution
        )
            return null;
        if (execution.phase === "running") {
            if (
                Date.now() < execution.platformDeadlineAt &&
                !(await scheduledJobIsOver(ctx, execution.jobId))
            )
                return null;
            execution = await deferStructuredExecution(ctx, request, call);
        }
        if (execution.phase !== "waiting_provider") return null;
        await pauseResearchAtBoundary(ctx, request.runId);
        const run = await ctx.db.get(request.runId);
        const preparation = await ctx.db.get(call.preparationId);
        if (!preparation) return null;
        const deadlineAt = Math.min(
            request.deadlineAt ?? Infinity,
            mission.deadlineAt,
            preparation.deadlineAt ?? Infinity,
        );
        if (call.status === "started" && call.providerObservation?.termination)
            await ctx.runMutation(
                internal.execution.invocationLifecycle
                    .closeAbandonedStructuredAttempt,
                args,
            );
        if (run && isSourcesHandoffDue(run, preparation)) {
            await closeParkedExecution(ctx, request);
            return null;
        }
        if (
            !run ||
            run.withdrawnAt ||
            run.executionStatus !== "running" ||
            run.researchPauseRequested
        )
            return null;
        if (
            request.adoptionGeneration !== run.executionGeneration &&
            request.expectedGeneration !== run.executionGeneration
        )
            return null;
        const finish = async (outcome: Outcome) => {
            await ctx.runMutation(internal.execution.operations.recordResult, {
                ...args,
                expectedGeneration: run.executionGeneration,
                recovery: "owned_wake",
                outcome,
            });
            return null;
        };
        if (deadlineAt <= Date.now())
            return finish(commonRefusals.unavailable("execution_deadline"));
        if (
            run.executionGeneration !== execution.dispatchGeneration &&
            request.structuredResumeGeneration !== run.executionGeneration
        )
            return null;
        try {
            await authority(ctx, request, run.executionGeneration);
        } catch (error) {
            const code = admittedOperationRefusalCode(mission, error);
            if (!code) throw error;
            return finish({ kind: "refused" as const, code });
        }
        if (call.status === "succeeded") {
            const recovered = await operation.recoverScheduledResult?.(
                ctx,
                {
                    ...request,
                    scheduledExecution: execution,
                },
                run.executionGeneration,
            );
            return recovered ? finish(recovered) : null;
        }
        if (!call.providerObservation?.termination) return null;
        const plan = await ctx.runQuery(
            internal.providerCalls.nextPreparationAttemptForInput,
            {
                preparationId: call.preparationId,
                sourceId: call.sourceId,
                inputHash: call.inputHash,
                operation: call.operation,
                now: Date.now(),
            },
        );
        if (
            plan.errorCode === "recovery_cooldown" &&
            plan.retryAt &&
            plan.retryAt < deadlineAt
        ) {
            const wakeId = await ctx.scheduler.runAt(
                plan.retryAt,
                internal.execution.operations.wakeStructuredExecution,
                args,
            );
            await ctx.db.patch(request._id, {
                scheduledExecution: { ...execution, wakeId },
            });
            return null;
        }
        if (!plan.attempt) {
            const definition = getAgentDefinition(
                mission.definitionId,
                mission.definitionVersion,
            );
            const code =
                plan.errorCode &&
                isAdmittedRefusalCode(definition, plan.errorCode)
                    ? plan.errorCode
                    : "documentary_control_unperformed";
            const issues = call.diagnostic?.reason
                ? [
                      {
                          path: "documentaryControl",
                          expected: `A complete documentary examination matching the submitted contribution identities (${call.diagnostic.reason}).`,
                      },
                  ]
                : undefined;
            return finish({
                kind: "unavailable" as const,
                code,
                ...(issues ? { issues } : {}),
            });
        }
        const dispatchGeneration = run.executionGeneration;
        const epoch = (execution.lastIssuedEpoch ?? execution.epoch) + 1;
        const jobId = await ctx.scheduler.runAfter(
            0,
            operation.scheduledAction,
            {
                requestId: request._id,
                expectedGeneration: dispatchGeneration,
                epoch,
            },
        );
        await ctx.db.patch(request._id, {
            scheduledExecution: {
                phase: "queued",
                epoch,
                dispatchGeneration,
                jobId,
                firstInvocationId: execution.firstInvocationId,
            },
        });
        return null;
    },
});

/** Only the first delivery of an owned scheduled operation may enter its external work. */
export const beginScheduledExecution = internalMutation({
    args: scheduledOperationArgs,
    returns: v.boolean(),
    handler: async (ctx, args) => {
        const request = await ctx.db.get(args.requestId);
        const scheduled = request?.scheduledExecution;
        if (
            !request ||
            scheduled?.phase !== "queued" ||
            !ownsScheduledEpoch(request, args.expectedGeneration, args.epoch) ||
            request.status !== "waiting" ||
            request.outcome
        )
            return false;
        if (
            scheduled.firstInvocationId &&
            (await ctx.db.get(request.runId))?.researchPauseRequested
        ) {
            const prior = await ctx.db
                .query("providerCalls")
                .withIndex("by_operation_request_and_attempt", (q) =>
                    q.eq("operationRequestId", request._id),
                )
                .order("desc")
                .first();
            if (
                prior?.operationEpoch !== undefined &&
                prior.operationEpoch < scheduled.epoch &&
                prior.executionGeneration !== undefined
            ) {
                await ctx.db.patch(request._id, {
                    scheduledExecution: {
                        phase: "waiting_provider",
                        epoch: prior.operationEpoch,
                        lastIssuedEpoch: scheduled.epoch,
                        dispatchGeneration: prior.executionGeneration,
                        callId: prior._id,
                        firstInvocationId: scheduled.firstInvocationId,
                    },
                });
                await pauseResearchAtBoundary(ctx, request.runId);
            }
            return false;
        }
        const state = await authority(ctx, request, args.expectedGeneration);
        if (!state.operation?.scheduledAction)
            throw executionError("operation_not_dispatched");
        const startedAt = Date.now();
        const platformDeadlineAt = startedAt + CONVEX_NODE_ACTION_TIMEOUT_MS;
        const wakeId = state.operation.scheduledRecovery
            ? await ctx.scheduler.runAt(
                  platformDeadlineAt,
                  internal.execution.operations.wakeStructuredExecution,
                  args,
              )
            : undefined;
        await ctx.db.patch(request._id, {
            scheduledExecution: {
                ...scheduled,
                phase: "running",
                startedAt,
                platformDeadlineAt,
                wakeId,
            },
        });
        await recordEvent(ctx, request, "operation_execution_started");
        return true;
    },
});

const recordResultInTxArgs = v.object({
    requestId: v.id("agentOperationRequests"),
    expectedGeneration: v.number(),
    outcome: operationOutcomeValidator,
    epoch: v.optional(v.number()),
    recovery: v.optional(v.literal("owned_wake")),
    historyRead: v.optional(historyReadReceiptValidator),
});

/** A waiting request contributes one wake only when the mission can still consume its result. */
async function notifyPiOperationResult(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    mission: Doc<"agentMissions">,
) {
    if (
        mission.executionRuntime !== "pi-durable" ||
        request.status !== "waiting" ||
        request.outcome
    )
        return;
    const session = mission.piActiveWriter
        ? await sessionForMission(ctx, mission)
        : null;
    const active =
        session &&
        session.writer === mission.piActiveWriter &&
        session.generation === mission.generation &&
        session.leaseUntil > Date.now();
    await ctx.db.patch(mission._id, {
        piResultWakeVersion: (mission.piResultWakeVersion ?? 0) + 1,
        ...(!active ? { piResultWakePending: true } : {}),
    });
    if (!active) await schedulePiMission(ctx, mission._id, mission.generation);
}

async function recordResultInTx(
    ctx: MutationCtx,
    args: Infer<typeof recordResultInTxArgs>,
    authorityOptions?: { skipPin?: boolean },
): Promise<Outcome> {
    const request = await ctx.db.get(args.requestId);
    if (
        !request ||
        (request.status !== "completed" &&
            request.expectedGeneration !== args.expectedGeneration &&
            request.adoptionGeneration !== args.expectedGeneration)
    )
        throw executionError("request_unavailable");
    const mission = await ctx.db.get(request.missionId);
    if (!mission) throw executionError("mission_unavailable");
    if (
        request.status === "unknown" &&
        request.scheduledExecution &&
        mission.executionScope === "research" &&
        request.deadlineAt !== undefined &&
        request.deadlineAt <= Date.now()
    ) {
        try {
            await authority(
                ctx,
                request,
                args.expectedGeneration,
                authorityOptions,
            );
        } catch (error) {
            const code = admittedOperationRefusalCode(mission, error);
            if (!code) throw error;
            return { kind: "refused" as const, code };
        }
    }
    if (
        request.scheduledExecution &&
        ((args.epoch !== undefined &&
            !(args.recovery &&
            request.scheduledExecution.phase === "waiting_provider"
                ? request.scheduledExecution.epoch === args.epoch
                : ownsScheduledEpoch(
                      request,
                      args.expectedGeneration,
                      args.epoch,
                  ))) ||
            (args.epoch === undefined && !request.outcome && !request.effect) ||
            (request.scheduledExecution.phase === "waiting_provider" &&
                !args.recovery))
    )
        return commonRefusals.refused("stale_execution");
    if (
        request.outcome &&
        stableStringify(request.outcome) !== stableStringify(args.outcome) &&
        args.outcome.kind !== "waiting"
    )
        throw executionError("operation_result_conflict");
    if (request.status === "completed") {
        try {
            await authority(
                ctx,
                request,
                args.expectedGeneration,
                authorityOptions,
            );
        } catch (error) {
            const code = admittedOperationRefusalCode(mission, error);
            if (!code) throw error;
            return { kind: "refused" as const, code };
        }
        if (!request.outcome)
            throw executionError("operation_result_unavailable");
        if (request.adoptionRefusalCode)
            return {
                kind: "refused" as const,
                code: request.adoptionRefusalCode,
            };
        return request.outcome;
    }
    const operation = operationFor(request.input, mission);
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    if (
        request.effect &&
        stableStringify(request.effect.outcome) !==
            stableStringify(args.outcome)
    )
        throw executionError("operation_result_conflict");
    if (
        (args.outcome.kind === "refused" ||
            args.outcome.kind === "unavailable") &&
        !isAdmittedRefusalCode(definition, args.outcome.code)
    )
        throw executionError("operation_contract_invalid");
    let outcome = args.outcome;
    if (
        (outcome.kind === "refused" || outcome.kind === "unavailable") &&
        operation.effectKind === "durable_effect" &&
        operation.scheduledAction &&
        operation.scheduledRecovery === "structured_model_v1" &&
        (await paidAnswerAwaitsResume(ctx, request))
    )
        outcome = { kind: "waiting", reference: `operation:${request._id}` };
    const missingEffectReceipt =
        operation.effectKind === "atomic_effect" &&
        outcome.kind === "success" &&
        !request.effect;
    let adoptionRefusalCode: string | undefined;
    let diagnostic: Doc<"agentExecutionEvents">["protectedDiagnostic"];
    if (outcome.kind === "success") {
        try {
            validateOperationValue(
                operation.resultValidator,
                JSON.parse(outcome.valueJson),
                ctx.db,
            );
            const validated = await operation.validateOutcome(
                request,
                outcome,
                ctx,
            );
            if (
                !validate(operationOutcomeValidator, validated, {
                    db: ctx.db,
                }) ||
                (operation.effectKind === "read" &&
                    validated.kind === "waiting")
            )
                throw executionError("operation_contract_invalid");
            if ("code" in validated) {
                if (!isAdmittedRefusalCode(definition, validated.code))
                    throw executionError("operation_contract_invalid");
                adoptionRefusalCode = validated.code;
            } else outcome = validated;
        } catch (error) {
            // Preserve the known observation; only pure domain callbacks are guarded here.
            adoptionRefusalCode = "operation_adoption_failed";
            diagnostic = protectedDiagnostic(error, "validate_outcome");
        }
    }
    if (
        outcome.kind === "success" &&
        new TextEncoder().encode(outcome.valueJson).length >
            MAX_OPERATION_RESULT_BYTES
    )
        outcome = commonRefusals.unavailable("operation_result_capacity");
    const historyRead = args.historyRead ?? request.historyRead;
    if (
        historyRead &&
        request.historyRead &&
        stableStringify(historyRead) !== stableStringify(request.historyRead)
    )
        throw executionError("operation_result_conflict");
    if (
        outcome.kind === "success" &&
        historySourceFor(request.input.kind) &&
        request.operationVersion >= 2
    ) {
        if (!historyRead) throw executionError("history_receipt_invalid");
        verifyHistoryReadReceipt(
            request,
            historyRead,
            args.expectedGeneration,
            outcome.valueJson,
        );
    } else if (historyRead) throw executionError("history_receipt_invalid");
    if (outcome.kind === "waiting") {
        if (!outcome.reference || outcome.reference.length > 160)
            throw executionError("invalid_wait_reference");
        if (request.outcome) return request.outcome;
        if (
            operation.effectKind === "durable_effect" &&
            operation.scheduledAction &&
            operation.scheduledRecovery
        ) {
            const call = await ownedStructuredAttempt(ctx, request);
            if (!call) throw executionError("operation_not_dispatched");
            await deferStructuredExecution(ctx, request, call);
        }
        await ctx.db.patch(request._id, {
            status: "waiting",
            waitReference: outcome.reference,
        });
        await recordEvent(ctx, request, "operation_waiting");
        return outcome;
    }
    if (!["running", "waiting", "observed", "unknown"].includes(request.status))
        throw executionError("operation_not_dispatched");
    if (!request.outcome) {
        const execution = request.scheduledExecution;
        if (
            (execution?.phase === "running" ||
                execution?.phase === "waiting_provider") &&
            execution.wakeId
        )
            await cancelPendingWake(ctx, execution.wakeId);
        if (request.expiryJobId)
            await ctx.scheduler.cancel(request.expiryJobId);
        await ctx.db.patch(request._id, {
            outcome,
            historyRead,
            status: "observed",
            ...(request.scheduledExecution
                ? {
                      scheduledExecution: {
                          phase: "finished" as const,
                          epoch: request.scheduledExecution.epoch,
                          dispatchGeneration:
                              request.scheduledExecution.dispatchGeneration,
                      },
                  }
                : {}),
            completedAt: Date.now(),
        });
        await recordEvent(
            ctx,
            { ...request, outcome },
            "operation_observed",
            undefined,
            undefined,
            { diagnostic },
        );
        if (request.waitEventId && !request.waitNotified) {
            await workflow.sendEvent(ctx, {
                id: request.waitEventId as EventId,
                value: null,
            });
            await ctx.db.patch(request._id, { waitNotified: true });
        }
    }
    try {
        await authority(
            ctx,
            request,
            args.expectedGeneration,
            authorityOptions,
        );
    } catch (error) {
        const code = admittedOperationRefusalCode(mission, error);
        if (!code) throw error;
        let missionCode: string | undefined;
        try {
            await requireMissionAuthority(
                ctx,
                mission._id,
                args.expectedGeneration,
            );
        } catch (missionError) {
            missionCode = executionFailureCode(missionError);
            if (!missionCode) throw missionError;
        }
        if (!missionCode)
            await ctx.db.patch(request._id, {
                status: "completed",
                adoptionRefusalCode: code,
            });
        // This result cancelled the operation's expiry, so a mission whose window has ended must still be woken to settle it.
        if (!missionCode || missionCode === "execution_deadline")
            await notifyPiOperationResult(ctx, request, mission);
        await recordEvent(ctx, request, "late_operation_result_refused", code);
        return { kind: "refused" as const, code };
    }
    await notifyPiOperationResult(ctx, request, mission);
    let advancedDomainProgress = false;
    let progress: AgentProgress = {};
    let accounting: ReturnType<typeof adoptProgress> = {
        kind: "ready",
        keys: mission.progressKeys,
        added: 0,
    };
    if (!adoptionRefusalCode && !missingEffectReceipt) {
        try {
            const {
                progressKeys: _keys,
                noProgressTurns: _turns,
                lastSettledInvocationId: _settled,
                recoveryRead: _recoveryRead,
                ...domainMission
            } = mission;
            progress =
                outcome.kind === "success" &&
                !isCommonConsultation(request.input.kind)
                    ? definition.progress(domainMission, outcome)
                    : {};
            if (
                !validate(agentProgressValidator, progress, {
                    db: ctx.db,
                }) ||
                (progress.state &&
                    !validate(definition.stateValidator, progress.state, {
                        db: ctx.db,
                    }))
            )
                throw executionError("mission_state_invalid");
            accounting = adoptProgress(
                mission.progressKeys,
                outcome.kind === "success"
                    ? [
                          ...(progress.facts ?? []),
                          ...(historyRead?.restorable === false
                              ? []
                              : (historyRead?.fragmentIds ?? [])),
                      ]
                    : [],
            );
        } catch (error) {
            adoptionRefusalCode = "operation_adoption_failed";
            diagnostic = protectedDiagnostic(error, "reduce_progress");
        }
    }
    let code = missingEffectReceipt
        ? "operation_effect_receipt_missing"
        : (adoptionRefusalCode ??
          (accounting.kind === "blocked"
              ? accounting.code
              : progress.blockCode));
    if (code && !isAdmittedRefusalCode(definition, code))
        code = "operation_adoption_failed";
    if (code) {
        await ctx.db.patch(mission._id, {
            status: "blocked",
            blockCode: code,
        });
        await ctx.db.patch(request._id, {
            status: "completed",
            adoptionRefusalCode: code,
        });
        await recordEvent(
            ctx,
            { ...request, outcome },
            "operation_adoption_failed",
            code,
            undefined,
            { diagnostic },
        );
        if (adoptionRefusalCode || missingEffectReceipt)
            return { kind: "refused" as const, code };
        return outcome;
    }
    if (accounting.kind !== "ready")
        throw executionError("progress_contract_invalid");
    advancedDomainProgress =
        !isCommonConsultation(request.input.kind) && accounting.added > 0;
    await ctx.db.patch(mission._id, {
        ...(progress.state ? { state: progress.state } : {}),
        progressKeys: accounting.keys,
        ...(progress.obligations ? { obligations: progress.obligations } : {}),
    });
    await ctx.db.patch(request._id, {
        status: "completed",
        adoptedAt: Date.now(),
        adoptionRefusalCode: undefined,
    });
    await recordEvent(
        ctx,
        {
            ...(await requestAtAdmission(ctx, request)),
            expectedGeneration: args.expectedGeneration,
            outcome,
        },
        "operation_completed",
        outcome.kind === "success" ? undefined : outcome.code,
        undefined,
        { historySource: advancedDomainProgress ? true : undefined },
    );
    await pauseResearchAtBoundary(ctx, mission.runId, mission);
    return outcome;
}

/** A handoff leaves nothing to wake a call parked for a retry or a Resume: it ends with what the suspension reports. */
export async function closeParkedExecution(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
) {
    const execution = request.scheduledExecution;
    if (execution?.phase !== "waiting_provider") return;
    await recordResultInTx(ctx, {
        requestId: request._id,
        expectedGeneration: request.expectedGeneration,
        epoch: execution.epoch,
        recovery: "owned_wake",
        outcome: commonRefusals.unavailable("execution_interrupted"),
    });
    // The pause refuses adoption, which leaves the result merely observed, and nothing will return to it.
    await ctx.db.patch(request._id, { status: "completed" });
}

export const recordResult = internalMutation({
    args: recordResultInTxArgs.fields,
    returns: operationOutcomeValidator,
    handler: (ctx, args) => recordResultInTx(ctx, args),
});
export const dispatch = internalAction({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
        piLease: v.optional(piDispatchLeaseValidator),
    },
    returns: operationOutcomeValidator,
    handler: async (actionCtx, { piLease, ...args }): Promise<Outcome> => {
        const ctx = withWriteConflictRetry(actionCtx);
        const claimed = await ctx.runMutation(
            internal.execution.operations.claim,
            { ...args, piLease },
        );
        if (claimed.kind === "outcome") return claimed.outcome;
        if (claimed.kind === "adopt")
            return ctx.runMutation(internal.execution.operations.recordResult, {
                ...args,
                outcome: claimed.outcome,
            });
        let phase: Parameters<typeof classifyDispatchFailure>[1] =
            "before_callback";
        let outcome: Outcome;
        let historyRead:
            | import("./operationContracts").HistoryReadReceipt
            | undefined;
        try {
            const operation = operationFor(claimed.input, claimed.agent);
            if (!operation.execute)
                throw executionError("operation_not_dispatched");
            const executeArgs = {
                ...args,
                piLease,
                missionId: claimed.missionId,
                runId: claimed.runId,
                input: claimed.input,
            };
            phase =
                operation.effectKind === "read"
                    ? "read_callback"
                    : "effect_callback";
            const result =
                operation.effectKind === "read"
                    ? await operation.execute(
                          { runQuery: ctx.runQuery.bind(ctx) },
                          executeArgs,
                      )
                    : await operation.execute(ctx, executeArgs);
            const observed = validateOperationExecutionResult(
                operation,
                result,
                claimed.input.kind,
            );
            outcome = observed.outcome;
            historyRead = observed.historyRead;
        } catch (error) {
            return ctx.runMutation(
                internal.execution.operations.settleDispatchFailure,
                {
                    ...args,
                    failure: classifyDispatchFailure(error, phase),
                },
            );
        }
        return ctx.runMutation(internal.execution.operations.recordResult, {
            ...args,
            outcome,
            historyRead,
        });
    },
});

function unknownObservationOutcome(operation?: AgentOperationDefinition) {
    return operation?.effectKind === "durable_effect"
        ? operation.unknownOutcome
        : undefined;
}

/** Expired uncertainty must notify the research owner; uncertainty inside the window keeps its existing disposition. */
async function blockUncertainOperation(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
    blockCode: "operation_outcome_unknown" | "execution_deadline",
) {
    if (["cancelled", "completed"].includes(mission.status)) return;
    await ctx.db.patch(mission._id, { status: "blocked", blockCode });
    if (
        mission.deadlineAt <= Date.now() &&
        (mission.parentRequestId || mission.completionEventId)
    )
        await ctx.runMutation(internal.execution.handoffs.finishChild, {
            missionId: mission._id,
        });
}

async function markOperationUnknown(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
) {
    const mission = await ctx.db.get(request.missionId);
    if (!mission) throw executionError("mission_unavailable");
    const unavailable = unknownObservationOutcome(
        declaredOperation(request.input, mission),
    );
    if (request.status === "unknown" && !unavailable) {
        await blockUncertainOperation(
            ctx,
            mission,
            "operation_outcome_unknown",
        );
        return;
    }
    await ctx.db.patch(
        request._id,
        unavailable
            ? {
                  status: "completed",
                  outcome: unavailable,
                  completedAt: Date.now(),
              }
            : { status: "unknown" },
    );
    if (unavailable && request.status === "waiting") {
        // Keep the factual non-retryable outcome even if permission to resume has ended.
        let active: Doc<"agentMissions"> | null = null;
        try {
            active = (
                await requireMissionAuthority(
                    ctx,
                    mission._id,
                    request.adoptionGeneration ?? request.expectedGeneration,
                )
            ).mission;
        } catch (error) {
            if (!executionFailureCode(error)) throw error;
        }
        if (active) await notifyPiOperationResult(ctx, request, active);
    }
    if (
        !unavailable ||
        (mission.deadlineAt <= Date.now() &&
            (mission.parentRequestId || mission.completionEventId))
    )
        await blockUncertainOperation(
            ctx,
            mission,
            "operation_outcome_unknown",
        );
    if (request.waitEventId && !request.waitNotified) {
        await workflow.sendEvent(ctx, {
            id: request.waitEventId as EventId,
            value: null,
        });
        await ctx.db.patch(request._id, { waitNotified: true });
    }
    await recordEvent(
        ctx,
        request,
        "operation_unknown",
        "operation_outcome_unknown",
    );
}

/** Runs a lost execution once more under the same request, where its owner admits it. */
async function resumeLostExecution(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    operation: AgentOperationDefinition,
) {
    const execution = request.scheduledExecution;
    if (
        operation.effectKind !== "durable_effect" ||
        !operation.scheduledAction ||
        !operation.resumeInterrupted ||
        execution?.epoch !== 1 ||
        (await ctx.db.get(request.runId))?.researchPauseRequested ||
        !(await operation.resumeInterrupted(ctx, request))
    )
        return false;
    const epoch = execution.epoch + 1;
    const jobId = await ctx.scheduler.runAfter(0, operation.scheduledAction, {
        requestId: request._id,
        expectedGeneration: execution.dispatchGeneration,
        epoch,
    });
    await ctx.db.patch(request._id, {
        scheduledExecution: {
            phase: "queued",
            epoch,
            dispatchGeneration: execution.dispatchGeneration,
            jobId,
        },
    });
    return true;
}

/** Settles a scheduled execution whose job ended without a result, instead of waiting for the mission's deadline: it runs once more, or is reported and asked for again, as its owner admits. */
async function settleInterruptedExecution(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    {
        mission,
        operation,
    }: Pick<Awaited<ReturnType<typeof authority>>, "mission" | "operation">,
) {
    const execution = request.scheduledExecution;
    const unavailable = unknownObservationOutcome(operation);
    if (
        !unavailable ||
        !execution ||
        !("jobId" in execution) ||
        !(await scheduledJobIsOver(ctx, execution.jobId))
    )
        return null;
    if (operation && (await resumeLostExecution(ctx, request, operation)))
        return null;
    await markOperationUnknown(ctx, request);
    if (request.cause !== UNAVAILABLE_RESULT_RETRY)
        await askAgain(ctx, mission, request);
    return unavailable;
}

/** Settles observed callback failures; an unacknowledged transaction still relies on expiry. */
const settleDispatchFailureInTxArgs = v.object({
    requestId: v.id("agentOperationRequests"),
    expectedGeneration: v.number(),
    failure: dispatchFailureValidator,
    epoch: v.optional(v.number()),
});

async function settleDispatchFailureInTx(
    ctx: MutationCtx,
    args: Infer<typeof settleDispatchFailureInTxArgs>,
): Promise<Outcome> {
    const request = await ctx.db.get(args.requestId);
    if (
        !request ||
        (request.expectedGeneration !== args.expectedGeneration &&
            request.adoptionGeneration !== args.expectedGeneration)
    )
        throw executionError("request_unavailable");
    if (
        request.scheduledExecution &&
        (args.epoch === undefined ||
            !ownsScheduledEpoch(request, args.expectedGeneration, args.epoch))
    )
        return commonRefusals.refused("stale_execution");
    const retained = request.outcome ?? request.effect?.outcome;
    if (
        args.failure.diagnostic &&
        request.status !== "completed" &&
        request.status !== "unknown"
    )
        await recordEvent(
            ctx,
            request,
            "operation_execution_incident",
            args.failure.code,
            undefined,
            { diagnostic: args.failure.diagnostic },
        );
    if (retained)
        return recordResultInTx(ctx, {
            requestId: args.requestId,
            expectedGeneration: args.expectedGeneration,
            epoch: args.epoch,
            outcome: retained,
        });
    if (request.status === "unknown")
        return commonRefusals.unavailable("operation_outcome_unknown");
    if (
        request.status === "waiting" &&
        request.scheduledExecution?.phase === "waiting_provider" &&
        request.waitReference
    )
        return {
            kind: "waiting",
            reference: request.waitReference,
        };
    if (!["running", "waiting"].includes(request.status))
        throw executionError("operation_not_dispatched");
    if (args.failure.category === "uncertain_effect") {
        const mission = await ctx.db.get(request.missionId);
        if (!mission) throw executionError("mission_unavailable");
        const operation = operationFor(request.input, mission);
        if (
            operation.effectKind === "durable_effect" &&
            operation.scheduledAction &&
            operation.scheduledRecovery === "structured_model_v1"
        ) {
            const run = await ctx.db.get(request.runId);
            const recovered = run?.researchPauseRequested
                ? null
                : await operation.recoverScheduledResult?.(
                      ctx,
                      request,
                      args.expectedGeneration,
                  );
            if (recovered)
                return recordResultInTx(ctx, {
                    requestId: args.requestId,
                    expectedGeneration: args.expectedGeneration,
                    epoch: args.epoch,
                    outcome: recovered,
                });
            const call = await ownedStructuredAttempt(ctx, request);
            if (
                call?.invocationId &&
                request.scheduledExecution?.phase === "running"
            )
                return recordResultInTx(ctx, {
                    requestId: args.requestId,
                    expectedGeneration: args.expectedGeneration,
                    epoch: args.epoch,
                    outcome: {
                        kind: "waiting",
                        reference: `operation:${request._id}`,
                    },
                });
        }
        await markOperationUnknown(ctx, request);
        return commonRefusals.unavailable("operation_outcome_unknown");
    }
    if (args.failure.category === "incident" && !args.failure.diagnostic)
        await recordEvent(
            ctx,
            request,
            "operation_execution_incident",
            "operation_execution_failed",
        );
    const failureOutcome =
        args.failure.category === "authority"
            ? { kind: "refused" as const, code: args.failure.code }
            : commonRefusals.unavailable("operation_execution_failed");
    return recordResultInTx(
        ctx,
        {
            requestId: args.requestId,
            expectedGeneration: args.expectedGeneration,
            epoch: args.epoch,
            outcome: failureOutcome,
        },
        // Only the incident outcome settles without re-running the pin; refusals, retained and recovered outcomes keep the full recheck.
        args.failure.category === "incident" ? { skipPin: true } : undefined,
    );
}

export const settleDispatchFailure = internalMutation({
    args: settleDispatchFailureInTxArgs.fields,
    returns: operationOutcomeValidator,
    handler: (ctx, args) => settleDispatchFailureInTx(ctx, args),
});

/** Claims, executes and adopts an operation without an action or intermediate persisted dispatch. */
export const executeLocal = internalMutation({
    args: claimOperationInTxArgs.fields,
    returns: operationOutcomeValidator,
    handler: async (ctx, args): Promise<Outcome> => {
        const claimed = await claimOperationInTx(ctx, args, true);
        if (claimed.kind === "outcome") return claimed.outcome;
        const { piLease: _lease, ...scope } = args;
        if (claimed.kind === "adopt")
            return recordResultInTx(ctx, {
                ...scope,
                outcome: claimed.outcome,
            });
        const { agent, ...claim } = claimed;
        const operation = operationFor(claim.input, agent);
        const input = { ...scope, ...claim };
        const validateResult = (result: OperationExecutionResult) =>
            validateOperationExecutionResult(
                operation,
                result,
                claimed.input.kind,
            );
        if (
            operation.effectKind === "atomic_effect" &&
            operation.executeInTransaction
        ) {
            // Any exception rolls back the framing write and the request claim together.
            const result = validateResult(
                await operation.executeInTransaction(ctx, input),
            );
            return recordResultInTx(ctx, { ...scope, ...result });
        }
        if (operation.effectKind !== "read" || !operation.executeInTransaction)
            throw executionError("operation_not_allowed");
        let result: ReturnType<typeof validateOperationExecutionResult>;
        try {
            result = validateResult(
                await operation.executeInTransaction(
                    { runQuery: ctx.runQuery.bind(ctx) },
                    input,
                ),
            );
        } catch (error) {
            return settleDispatchFailureInTx(ctx, {
                ...scope,
                failure: classifyDispatchFailure(error, "read_callback"),
            });
        }
        return recordResultInTx(ctx, { ...scope, ...result });
    },
});

/** Settles an atomic operation after its transaction has rolled back. */
export const settleLocalRollback = internalMutation({
    args: {
        ...claimOperationInTxArgs.fields,
        failure: v.optional(dispatchFailureValidator),
    },
    returns: operationOutcomeValidator,
    handler: async (ctx, { failure, ...args }): Promise<Outcome> => {
        const request = await ctx.db.get(args.requestId);
        if (request?.status !== "pending" && request?.status !== "completed")
            throw executionError("operation_not_dispatched");
        const claimed = await claimOperationInTx(ctx, args, true);
        if (claimed.kind === "outcome") return claimed.outcome;
        if (claimed.kind !== "execute")
            throw executionError("operation_not_dispatched");
        await ctx.db.patch(args.requestId, { knownNotDispatched: true });
        return settleDispatchFailureInTx(ctx, {
            requestId: args.requestId,
            expectedGeneration: args.expectedGeneration,
            failure:
                failure?.category === "authority" ||
                failure?.category === "incident"
                    ? failure
                    : {
                          category: "incident",
                          code: "operation_execution_failed",
                      },
        });
    },
});

export const expire = internalMutation({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const request = await ctx.db.get(args.requestId);
        if (
            !request ||
            request.expectedGeneration !== args.expectedGeneration ||
            request.outcome ||
            !["running", "waiting", "unknown"].includes(request.status)
        )
            return null;
        const mission = await ctx.db.get(request.missionId);
        if (!mission) throw executionError("mission_unavailable");
        if (mission.deadlineAt > Date.now()) return null;
        if (request.effect) {
            await ctx.db.patch(request._id, { expiryJobId: undefined });
            await blockUncertainOperation(ctx, mission, "execution_deadline");
            await ctx.runMutation(internal.execution.operations.recordResult, {
                ...args,
                outcome: request.effect.outcome,
            });
            return null;
        }
        await markOperationUnknown(ctx, request);
        return null;
    },
});

export const readScheduledInput = internalQuery({
    args: scheduledOperationArgs,
    returns: v.object({
        input: requestInputValidator,
        pin: operationPinValidator,
        binding: v.optional(
            v.object({ id: agentDefinitionIdValidator, version: v.number() }),
        ),
    }),
    handler: async (ctx, args) => {
        const request = await ctx.db.get(args.requestId);
        if (
            !request ||
            !operationHasStarted(request) ||
            !ownsScheduledEpoch(request, args.expectedGeneration, args.epoch) ||
            request.status === "completed"
        )
            throw executionError("operation_not_dispatched");
        const admitted = await authority(ctx, request, args.expectedGeneration);
        if (!admitted.operation?.scheduledAction || !request.pin)
            throw executionError("operation_not_dispatched");
        return {
            input: request.input,
            pin: request.pin,
            binding: {
                id: admitted.mission.definitionId,
                version: admitted.mission.definitionVersion,
            },
        };
    },
});

/** E2E-only completed operation request for retained-receipt fixtures; never reachable without the local flag. */
export const seedFixtureReceipt = internalMutation({
    args: {
        runId: v.id("researchRuns"),
        sourceId: v.id("sources"),
        captureId: v.id("sourceCaptures"),
        expectedTaskId: v.union(v.id("aiTaskResults"), v.null()),
        slotKey: v.string(),
        logicalKey: v.string(),
        valueJson: v.string(),
    },
    returns: v.id("agentOperationRequests"),
    handler: async (ctx, args) => {
        if (env.E2E_FIXTURES_ENABLED !== "true" || !isLoopbackDeployment())
            throw new Error("E2E fixtures are disabled");
        const visitor = await requireBrowserTestOwner(ctx, args.slotKey.trim());
        const run = await ctx.db.get(args.runId);
        if (!run || run.ownerVisitorId !== visitor._id)
            throw new Error("Fixture run belongs to another visitor");
        let value: unknown;
        try {
            value = JSON.parse(args.valueJson);
        } catch {
            throw new Error("Invalid retained receipt payload");
        }
        if (!validate(documentarySubmissionValue, value, { db: ctx.db }))
            throw new Error("Invalid retained receipt payload");
        let mission = await readSourcesMission(ctx, run);
        if (!mission) {
            const capture = await ctx.db.get(args.captureId);
            const preparationId = capture?.preparationId;
            if (preparationId) {
                mission = await ctx.db
                    .query("agentMissions")
                    .withIndex("by_run_and_objective_key", (q) =>
                        q.eq("runId", args.runId).eq(
                            "objectiveKey",
                            missionObjectiveKey({
                                kind: "sources_v1",
                                preparationId,
                            }),
                        ),
                    )
                    .order("desc")
                    .first();
                if (
                    mission &&
                    (!("scope" in mission) ||
                        mission.scope.kind !== "sources_v1" ||
                        mission.scope.preparationId !== preparationId)
                )
                    mission = null;
            }
        }
        if (!mission)
            throw new Error("Fixture run has no owning sources mission");
        return ctx.db.insert("agentOperationRequests", {
            missionId: mission._id,
            runId: args.runId,
            protocolVersion: 3,
            actor: "system",
            cause: "e2e-retained-documentary-receipt",
            logicalKey: args.logicalKey,
            expectedGeneration: 1,
            operationVersion: 1,
            status: "completed",
            createdAt: Date.now(),
            completedAt: Date.now(),
            adoptedAt: Date.now(),
            input: {
                kind: "submit_documentary_qualification",
                sourceId: args.sourceId,
                captureId: args.captureId,
                expectedTaskId: args.expectedTaskId,
                changes: [],
            },
            outcome: { kind: "success", valueJson: args.valueJson },
        });
    },
});
