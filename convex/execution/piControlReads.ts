import type { Doc, Id } from "@convex/_generated/dataModel";
import { internalQuery, type QueryCtx } from "@convex/_generated/server";
import { SIMULATION_REPETITION_LIMITS } from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";
import {
    executionError,
    persistedExecutionError,
    requireDossierAuthority,
    requireMissionAuthority,
} from "./authority";
import {
    invocationResponseManifest,
    matchInvocationResponse,
    retainedNativeCalls,
} from "./journalReads";
import { completionFeedbackValidator } from "./operationContracts";
import {
    loadVerifiedNativeCompletionInvocation,
    requireNativeSession,
} from "./piControl";
import {
    needsNativeSettlement,
    piLeaseValidator,
    sessionForMission,
} from "./piSession";
import { retainedTextFragment } from "./retainedText";
import {
    invocationDocument,
    missionDocument,
    operationRequestDocument,
} from "./tableValidators";

/** Stable rendering: per-generation correlation ids never enter a refusal signature. */
function stableRequestInput(value: unknown): string {
    if (Array.isArray(value))
        return `[${value.map(stableRequestInput).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value)
            .filter(([key]) => key !== "invocationId" && key !== "callId")
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries
            .map(
                ([key, entry]) =>
                    `${JSON.stringify(key)}:${stableRequestInput(entry)}`,
            )
            .join(",")}}`;
    }
    return JSON.stringify(value) ?? "";
}

function stableOutputIdentity(raw: string): string {
    if (!raw) return "";
    try {
        return stableRequestInput(JSON.parse(raw));
    } catch {
        return raw;
    }
}

/** The refusal a settled invocation ended with, or empty when it did not end in refusal. */
async function invocationRefusalSignature(
    ctx: QueryCtx,
    invocation: Doc<"agentInvocations">,
) {
    if (invocation.correction) {
        let output =
            invocation.receivedOutputJson ??
            invocation.rawOutputJson ??
            invocation.outputJson ??
            "";
        if (!output) {
            const textId =
                invocation.receivedOutputTextId ?? invocation.rawOutputTextId;
            if (textId) output = (await ctx.db.get(textId))?.contentHash ?? "";
        }
        return `completion:${invocation.correction.fingerprint ?? invocation.correction.code}:${stableRequestInput(invocation.correction.issues)}:${stableOutputIdentity(output)}`;
    }
    if (!invocation.requestIds?.length) return "";
    const parts: string[] = [];
    for (const id of invocation.requestIds) {
        const request = await ctx.db.get(id);
        const outcome = request?.outcome;
        if (
            request?.missionId === invocation.missionId &&
            outcome?.kind === "success"
        )
            return "";
        if (
            request?.missionId === invocation.missionId &&
            outcome &&
            (outcome.kind === "refused" || outcome.kind === "unavailable")
        )
            parts.push(
                `${request.input.kind}:${outcome.kind}:${outcome.code}:${stableRequestInput(request.input)}:${stableRequestInput("issues" in outcome ? outcome.issues : "validation" in outcome ? outcome.validation : "")}`,
            );
    }
    return parts.sort().join("|");
}

/** In simulation only, settled invocations end in an identical refusal streak past the limit. */
export const simulationRepetition = internalQuery({
    args: { missionId: v.id("agentMissions"), expectedGeneration: v.number() },
    returns: v.boolean(),
    handler: async (ctx, args) => {
        const snapshot = await ctx.db.get(args.missionId);
        if (snapshot?.provenance !== "simulation") return false;
        if (["completed", "cancelled", "blocked"].includes(snapshot.status))
            return false;
        const { mission } = await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        const lastSettledId = mission.lastSettledInvocationId;
        if (!lastSettledId) return false;
        const invocations = await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
            .order("desc")
            .take(12);
        const lastIndex = invocations.findIndex(
            (invocation) => invocation._id === lastSettledId,
        );
        if (lastIndex < 0) return false;
        const settled = invocations
            .slice(lastIndex)
            .filter(
                (invocation) =>
                    invocation.purpose !== "compaction" &&
                    invocation.status !== "started",
            );
        const [last] = settled;
        if (!last) return false;
        const limit = last.correction
            ? SIMULATION_REPETITION_LIMITS.completions
            : SIMULATION_REPETITION_LIMITS.operations;
        const signature = await invocationRefusalSignature(ctx, last);
        if (!signature) return false;
        let streak = 0;
        for (const invocation of settled) {
            if (
                (await invocationRefusalSignature(ctx, invocation)) !==
                signature
            )
                break;
            if (++streak >= limit) return true;
        }
        return false;
    },
});

/** Original task identity survives worker restart; reading a terminal tail grants no progression authority. */
export const nativeInvocation = internalQuery({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
        sessionId: v.id("piSessions"),
        taskKey: v.string(),
        missionScoped: v.optional(v.literal(true)),
    },
    returns: v.union(invocationDocument, v.null()),
    handler: async (ctx, args) => {
        const mission = await requireNativeSession(
            ctx,
            args.missionId,
            args.sessionId,
            args.expectedGeneration,
        );
        const invocation = await ctx.db
            .query("agentInvocations")
            .withIndex("by_run_and_task_key", (q) =>
                q
                    .eq("runId", mission.runId)
                    .eq(
                        "taskKey",
                        `${args.missionScoped ? mission._id : args.sessionId}:${args.taskKey}`,
                    ),
            )
            .unique();
        if (invocation && invocation.missionId !== mission._id)
            throw executionError("pi_task_mission_conflict");
        return invocation;
    },
});

export const state = internalQuery({
    args: { missionId: v.id("agentMissions"), expectedGeneration: v.number() },
    returns: missionDocument,
    handler: async (ctx, args) => {
        const mission = await ctx.db.get(args.missionId);
        if (
            mission &&
            mission.generation === args.expectedGeneration &&
            ["completed", "cancelled"].includes(mission.status) &&
            needsNativeSettlement(
                mission,
                await sessionForMission(ctx, mission),
            )
        ) {
            await requireDossierAuthority(ctx, mission.runId);
            return mission;
        }
        return (
            await requireMissionAuthority(
                ctx,
                args.missionId,
                args.expectedGeneration,
            )
        ).mission;
    },
});

const historicalCorrelation = v.object({
    kind: v.literal("historical"),
    invocation: invocationDocument,
});

export const operation = internalQuery({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
        callId: v.string(),
        historical: v.optional(
            v.object({
                invocationId: v.id("agentInvocations"),
                responseHash: v.string(),
                index: v.number(),
            }),
        ),
    },
    returns: v.union(operationRequestDocument, historicalCorrelation, v.null()),
    handler: async (ctx, args) => {
        const { mission } = await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        const invocation = mission.lastInvocationId
            ? await ctx.db.get(mission.lastInvocationId)
            : null;
        if (!invocation) throw executionError("invocation_unavailable");
        if (invocation.missionId !== mission._id)
            throw executionError("operation_correlation_invalid");
        const recovered = args.historical;
        if (
            recovered &&
            (recovered.invocationId !== invocation._id ||
                !(await matchInvocationResponse(
                    ctx,
                    invocation,
                    "adopted",
                    recovered,
                )))
        )
            throw executionError("operation_correlation_invalid");
        const calls = await retainedNativeCalls(ctx, invocation);
        if (calls) {
            const index = calls.findIndex(
                (call) => call.callId === args.callId,
            );
            const requestId = invocation.requestIds?.[index];
            const request = requestId ? await ctx.db.get(requestId) : null;
            if (request && request.missionId !== mission._id)
                throw executionError("operation_correlation_invalid");
            return request;
        }
        if (!invocation.requestIds?.length) return null;
        // Retained historical responses must be reconstructed outside this transaction.
        if (!recovered && invocation.outputTextId)
            return { kind: "historical" as const, invocation };
        const response =
            !recovered && invocation.outputJson
                ? JSON.parse(invocation.outputJson)
                : null;
        const index =
            recovered?.index ??
            (response?.kind === "operations"
                ? response.requests.findIndex(
                      (r: { callId: string }) => r.callId === args.callId,
                  )
                : -1);
        if (!Number.isSafeInteger(index) || index < -1)
            throw executionError("operation_correlation_invalid");
        const id = invocation.requestIds[index];
        if (id) {
            const request = await ctx.db.get(id);
            if (request && request.missionId !== mission._id)
                throw executionError("operation_correlation_invalid");
            return request;
        }
        for (const requestId of invocation.requestIds) {
            const request = await ctx.db.get(requestId);
            if (
                request?.cause === args.callId &&
                request.missionId === mission._id
            )
                return request;
        }
        return null;
    },
});

const completionDispositionValidator = v.union(
    v.object({ kind: v.literal("accepted") }),
    v.object({
        kind: v.literal("operation"),
        requestId: v.id("agentOperationRequests"),
    }),
    v.object({ kind: v.literal("pending") }),
    v.object({
        kind: v.literal("refused"),
        code: v.string(),
        correction: v.optional(completionFeedbackValidator),
    }),
);

/** Resolves the retained disposition of a submit_completion tool call without re-running domain completion. */
export const completionDisposition = internalQuery({
    args: {
        ...piLeaseValidator.fields,
        callId: v.string(),
    },
    returns: v.union(completionDispositionValidator, historicalCorrelation),
    handler: async (ctx, args) => {
        const { callId, ...lease } = args;
        const verified = await loadVerifiedNativeCompletionInvocation(
            ctx,
            lease,
        );
        if (!verified) throw executionError("completion_correlation_invalid");
        if (verified.kind === "historical") return verified;
        const { mission, invocation, requests } = verified;
        if (requests) {
            await requireMissionAuthority(ctx, mission._id, lease.generation);
            const index = requests.findIndex(
                (request) => request.callId === callId && request.completion,
            );
            const requestId =
                index >= 0 ? invocation.requestIds?.[index] : undefined;
            const request = requestId ? await ctx.db.get(requestId) : null;
            if (!request || request.missionId !== mission._id)
                throw executionError("completion_correlation_invalid");
            return { kind: "operation" as const, requestId: request._id };
        }
        if (verified.callId === undefined || verified.callId !== callId)
            throw executionError("completion_correlation_invalid");
        if (mission.status === "completed" && !invocation.blockCode)
            return { kind: "accepted" as const };
        if (invocation.blockCode === "pending_operations")
            return { kind: "pending" as const };
        await requireMissionAuthority(ctx, mission._id, lease.generation);
        if (
            invocation.blockCode === "completion_correction_required" ||
            invocation.blockCode === "mission_context_changed" ||
            invocation.blockCode === "stale_instructions"
        )
            return {
                kind: "refused" as const,
                code: invocation.blockCode,
                ...(invocation.correction
                    ? { correction: invocation.correction }
                    : {}),
            };
        throw persistedExecutionError(
            invocation.blockCode,
            "completion_correlation_invalid",
        );
    },
});

/** Confirms an accepted sole native completion from retained state for afterTools tail settlement. */
const recoveryInvocationValidator = v.object({
    invocationId: v.id("agentInvocations"),
    expectedGeneration: v.number(),
});

async function requireRecoveryInvocation(
    ctx: QueryCtx,
    {
        invocationId,
        expectedGeneration,
    }: Infer<typeof recoveryInvocationValidator>,
    sessionId?: Id<"piSessions">,
) {
    const invocation = await ctx.db.get(invocationId);
    if (!invocation?.missionId) throw executionError("invocation_unavailable");
    if (sessionId)
        await requireNativeSession(
            ctx,
            invocation.missionId,
            sessionId,
            expectedGeneration,
        );
    else {
        if (
            (invocation.adoptionGeneration ?? invocation.generation) !==
            expectedGeneration
        )
            throw executionError("invocation_unavailable");
        await requireMissionAuthority(
            ctx,
            invocation.missionId,
            expectedGeneration,
        );
    }
    return invocation;
}

export const invocation = internalQuery({
    args: recoveryInvocationValidator.fields,
    returns: invocationDocument,
    handler: (ctx, args) => requireRecoveryInvocation(ctx, args),
});

/** Reads one fragment of the response pinned by the invocation and recovery authority. */
export const invocationFragment = internalQuery({
    args: {
        ...recoveryInvocationValidator.fields,
        sessionId: v.optional(v.id("piSessions")),
        part: v.union(
            v.literal("received"),
            v.literal("adopted"),
            v.literal("raw"),
        ),
        textId: v.id("retainedTexts"),
        index: v.number(),
    },
    returns: v.object({
        content: v.string(),
        fragmentCount: v.number(),
        contentHash: v.string(),
        characters: v.number(),
        sizeBytes: v.number(),
    }),
    handler: async (ctx, args) => {
        const invocation = await requireRecoveryInvocation(
            ctx,
            args,
            args.sessionId,
        );
        const expected =
            args.part === "raw"
                ? invocation.rawOutputTextId
                : args.part === "adopted"
                  ? invocation.outputTextId
                  : invocation.receivedOutputTextId;
        if (expected !== args.textId)
            throw executionError("invocation_result_conflict");
        const text = await invocationResponseManifest(
            ctx,
            invocation,
            args.textId,
            args.part === "raw" ? "raw" : "response",
        );
        return {
            content: await retainedTextFragment(ctx, text, args.index),
            fragmentCount: text.fragmentHashes.length,
            contentHash: text.contentHash,
            characters: text.characters,
            sizeBytes: text.sizeBytes,
        };
    },
});

/** The retained operations a mission still has to see through, oldest unsettled state first. */
async function unsettledOperations(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
    limit: number,
) {
    const requests: Doc<"agentOperationRequests">[] = [];
    for (const status of [
        "observed",
        "waiting",
        "running",
        "pending",
        "unknown",
    ] as const) {
        if (requests.length >= limit) break;
        requests.push(
            ...(await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission_and_status", (q) =>
                    q.eq("missionId", missionId).eq("status", status),
                )
                .take(limit - requests.length)),
        );
    }
    return requests;
}

async function nextPendingOperation(
    ctx: QueryCtx,
    missionId: Id<"agentMissions">,
) {
    return (await unsettledOperations(ctx, missionId, 1))[0] ?? null;
}

export const nextOperation = internalQuery({
    args: { missionId: v.id("agentMissions"), expectedGeneration: v.number() },
    returns: v.union(operationRequestDocument, v.null()),
    handler: async (ctx, args) => {
        await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        return nextPendingOperation(ctx, args.missionId);
    },
});

export const pendingOperations = internalQuery({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
        limit: v.number(),
    },
    returns: v.array(operationRequestDocument),
    handler: async (ctx, args) => {
        await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        return unsettledOperations(ctx, args.missionId, args.limit);
    },
});

/**
 * What ends a tool round, from one read: the next operation still to run, or the last invocation when its adopted response asked for operations.
 * A query, because most rounds of a starting worker have nothing to settle and a mutation loads its whole module closure; `invocations.settle` rechecks everything it writes.
 * A response retained as a text reference cannot be read here, so its invocation is returned for the worker to read.
 */
export const settlement = internalQuery({
    args: { missionId: v.id("agentMissions"), expectedGeneration: v.number() },
    returns: v.union(
        v.object({
            kind: v.literal("pending"),
            request: operationRequestDocument,
        }),
        v.object({
            kind: v.literal("returned"),
            invocationId: v.id("agentInvocations"),
        }),
        v.object({
            kind: v.literal("reference"),
            invocation: invocationDocument,
        }),
        v.object({ kind: v.literal("settled") }),
    ),
    handler: async (ctx, args) => {
        const { mission } = await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        const request = await nextPendingOperation(ctx, mission._id);
        if (request) return { kind: "pending" as const, request };
        if (!mission.lastInvocationId) return { kind: "settled" as const };
        const invocation = await requireRecoveryInvocation(ctx, {
            invocationId: mission.lastInvocationId,
            expectedGeneration: args.expectedGeneration,
        });
        if (
            invocation.status !== "returned" ||
            mission.lastSettledInvocationId === invocation._id
        )
            return { kind: "settled" as const };
        if (invocation.outputTextId)
            return { kind: "reference" as const, invocation };
        return invocation.outputJson &&
            JSON.parse(invocation.outputJson).kind === "operations"
            ? { kind: "returned" as const, invocationId: invocation._id }
            : { kind: "settled" as const };
    },
});

export const terminalCompletionAccepted = internalQuery({
    args: piLeaseValidator.fields,
    returns: v.union(v.boolean(), historicalCorrelation),
    handler: async (ctx, lease) => {
        const verified = await loadVerifiedNativeCompletionInvocation(
            ctx,
            lease,
            { requireCompleted: true, requireNoBlock: true },
        );
        if (verified?.kind === "historical") return verified;
        return verified?.callId !== undefined;
    },
});
