import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import {
    internalMutation,
    internalQuery,
    type MutationCtx,
    type QueryCtx,
} from "@convex/_generated/server";
import { preparedAnalystWording } from "@convex/domain/preparedAnalystWording";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { assertPreparationExecutionFence } from "@convex/domain/sourcePreparationAuthority";
import {
    projectSourcesCompletionAdmission,
    projectSourcesOperationAdmission,
} from "@convex/domain/sourcesAgent";
import { projectWorkbenchCompletionAdmission } from "@convex/domain/workbenchCompletionAdmission";
import { workbenchInstructionMessageIds } from "@convex/domain/workbenchInstructions";
import {
    deliveryBodyHash,
    retainedDeliveryBody,
} from "@convex/execution/conversationBodies";
import {
    analystTurnDeliveries,
    readPreparedTurnWording,
    requireInstructionVersion,
} from "@convex/execution/conversationCore";
import {
    missionModel,
    pinMissionModel,
} from "@convex/execution/modelConfigurationCore";
import { pauseResearchAtBoundary } from "@convex/execution/researchControlCore";
import {
    agentToolSetKey,
    piInstructionSection,
} from "@convex/integrations/modelInput";
import { NATIVE_MODEL_SERIALIZER } from "@convex/integrations/modelRouting";
import { effectiveModelConfiguration } from "@convex/modelConfigurationSchema";
import { readWorkbenchQualificationDeadline } from "@convex/qualificationAccess";
import { patchQualificationReceipt } from "@convex/qualificationUsage";
import {
    HISTORY_PAGE_SIZE,
    MAX_OBSERVABLE_OUTPUT_BYTES,
    SOURCE_COMPARISON_MAX_OUTPUT_BYTES,
} from "@convex/resourcePolicy";
import {
    paginationOptsValidator,
    paginationResultValidator,
} from "convex/server";
import { type Infer, v } from "convex/values";
import { pick } from "convex-helpers";
import { validate } from "convex-helpers/validators";
import { getAgentDefinition } from "./agentCatalog";
import { agentToolSchemas } from "./agentDefinition";
import { agentCompletionValidator, agentResultValidator } from "./agentSchemas";
import {
    canAdoptRetainedResponse,
    dossierAcceptsDiagnostics,
    executionError,
    executionFailureCode,
    recordInvocationEvent,
    recordMissionEvent,
    requireMissionAuthority,
    requireMissionObservationAuthority,
} from "./authority";
import { buildMissionContext } from "./context";
import {
    AI_SDK_BACKEND,
    invocationReplyValidator,
    isOneShotPreparationOperation,
    ownsScheduledEpoch,
    requireSupportedMissionBackend,
    scheduledOperationArgs,
} from "./executionProtocol";
import {
    preparedReplyKey,
    preparedResultKey,
    replyPreparationArgs,
    replyPreparationBasis,
} from "./invocationCompletionPreparation";
import {
    adoptInvocationResponse,
    finishArgsValidator,
    invocationFinishOutcomeValidator,
    invocationProgressSettlement,
} from "./invocationResponseAdoption";
import {
    admittedInputFragment,
    admittedInputHash,
    admittedInputJson,
    admittedInputManifest,
    contextObservationSequence,
    hasKnownNonDispatch,
    hasReceivedResponse,
    invocationResponseManifest,
    latestNativeControl,
    matchInvocationResponse,
    receivedResponseDigest,
    retainInvocationPayload,
    retainInvocationRawOutput,
    retainInvocationResponse,
} from "./journal";
import { RELINQUISHED_CALL } from "./journalReads";
import { invocationScopeFields, missionScope } from "./missionData";
import { hasOutstandingOperations } from "./operations";
import {
    nextPendingOperation,
    requireRecoveryInvocation,
} from "./piControlReads";
import {
    type PiDispatchLease,
    piDispatchLeaseValidator,
    requirePiDispatchLease,
} from "./piSession";
import {
    requireQualificationResultDeadline,
    requireQualifiedBrowserMission,
} from "./providerCallReceipts";
import { providerAttemptValidator } from "./providerReceiptValidators";
import {
    appendRetainedText,
    finalizeRetainedTextStream,
    retainedTextFragment,
    retainedTextParts,
    stageRetainedText,
    textFragmentValidator,
} from "./retainedText";
import {
    invocationDocument,
    missionDocument,
    operationRequestDocument,
} from "./tableValidators";

export const appendVisibleOutput = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        sequence: v.number(),
        text: v.string(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const invocation = await ctx.db.get(args.invocationId);
        const receipt = invocation?.providerCallId
            ? await ctx.db.get(invocation.providerCallId)
            : null;
        if (
            !invocation ||
            invocation.missionId ||
            receipt?.invocationId !== invocation._id ||
            invocation.status !== "started"
        )
            throw executionError("invocation_unavailable");
        if (!(await dossierAcceptsDiagnostics(ctx, invocation.runId)))
            throw executionError("not_authorized");
        const textId = await appendRetainedText(
            ctx,
            `${invocation._id}:visible`,
            args.sequence,
            args.text,
        );
        if (!invocation.visibleOutput)
            await ctx.db.patch(invocation._id, {
                visibleOutput: { textId, complete: false },
            });
        return null;
    },
});

export const sealVisibleOutput = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        complete: v.boolean(),
        terminalReason: v.optional(v.string()),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const invocation = await ctx.db.get(args.invocationId);
        if (!invocation || invocation.missionId)
            throw executionError("invocation_unavailable");
        if (!(await dossierAcceptsDiagnostics(ctx, invocation.runId)))
            throw executionError("not_authorized");
        if (!invocation.visibleOutput) return null;
        if (
            invocation.visibleOutput.contentHash === undefined &&
            invocation.status !== "started"
        )
            throw executionError("invocation_unavailable");
        const text = await finalizeRetainedTextStream(
            ctx,
            invocation.visibleOutput.textId,
        );
        if (
            invocation.visibleOutput.contentHash !== undefined &&
            (invocation.visibleOutput.complete !== args.complete ||
                invocation.visibleOutput.terminalReason !== args.terminalReason)
        )
            throw executionError("invocation_result_conflict");
        await ctx.db.patch(invocation._id, {
            visibleOutput: {
                ...invocation.visibleOutput,
                complete: args.complete,
                terminalReason: args.terminalReason,
                contentHash: text.contentHash,
                sizeBytes: text.sizeBytes,
            },
        });
        return null;
    },
});

async function settleReceiptObservation(
    ctx: MutationCtx,
    invocation: Doc<"agentInvocations">,
    attempt: Infer<typeof providerAttemptValidator>,
    observableReplyJson?: string,
    observableReplyTextId?: Id<"retainedTexts">,
) {
    if (
        attempt.status === "started" ||
        attempt.runId !== invocation.runId ||
        attempt.executionGeneration !== invocation.generation
    )
        throw executionError("invocation_receipt_invalid");
    const settled = await ctx.runMutation(
        internal.providerCalls.recordAttempt,
        attempt,
    );
    if (settled.providerCallId !== invocation.providerCallId)
        throw executionError("invocation_receipt_invalid");
    if (!(await dossierAcceptsDiagnostics(ctx, invocation.runId))) return;
    if (attempt.dispatchOutcome === "not_dispatched") {
        const request = await ctx.db
            .query("agentInvocationPayloads")
            .withIndex("by_invocation_and_part", (q) =>
                q.eq("invocationId", invocation._id).eq("part", "request"),
            )
            .unique();
        if (!request)
            await retainInvocationPayload(
                ctx,
                invocation,
                "request",
                undefined,
                "not_dispatched",
            );
    }
    await retainInvocationPayload(
        ctx,
        invocation,
        "reply",
        observableReplyJson,
        attempt.dispatchOutcome === "unknown"
            ? "attempt_outcome_unknown"
            : attempt.dispatchOutcome === "not_dispatched"
              ? "not_dispatched"
              : "observable_reply_unavailable",
        { textId: observableReplyTextId },
    );
}

async function requireDispatchAuthority(
    ctx: QueryCtx,
    invocationId: Doc<"agentInvocations">["_id"],
    expectedGeneration: number,
    piLease?: PiDispatchLease,
) {
    const invocation = await ctx.db.get(invocationId);
    if (
        !invocation ||
        invocation.generation !== expectedGeneration ||
        invocation.status !== "started"
    )
        throw executionError("invocation_unavailable");
    if (invocation.missionId) {
        const { mission, run } = await requireMissionAuthority(
            ctx,
            invocation.missionId,
            expectedGeneration,
        );
        await requirePiDispatchLease(ctx, mission, expectedGeneration, piLease);
        if (invocation.provenance === "live")
            await requireQualifiedBrowserMission(ctx, run, mission);
        await requireInstructionVersion(
            ctx,
            mission,
            invocation.instructionVersion,
        );
    } else {
        const receipt = invocation.providerCallId
            ? await ctx.db.get(invocation.providerCallId)
            : null;
        if (
            !receipt?.preparationId ||
            receipt.invocationId !== invocation._id ||
            receipt.status !== "started"
        )
            throw executionError("provider_receipt_required");
        const run = receipt.runId ? await ctx.db.get(receipt.runId) : null;
        if (run?.purpose === "browser_test")
            await requireQualifiedBrowserMission(
                ctx,
                run,
                null,
                receipt.preparationId,
            );
        await assertPreparationExecutionFence(ctx.db, {
            preparationId: receipt.preparationId,
            sourceId: receipt.sourceId,
            now: Date.now(),
        });
    }
    return invocation;
}

/** Rechecks current authority after the request transaction has been acknowledged. */
export const authorizeDispatch = internalQuery({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
        piLease: v.optional(piDispatchLeaseValidator),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const invocation = await requireDispatchAuthority(
            ctx,
            args.invocationId,
            args.expectedGeneration,
            args.piLease,
        );
        const request = await ctx.db
            .query("agentInvocationPayloads")
            .withIndex("by_invocation_and_part", (q) =>
                q.eq("invocationId", invocation._id).eq("part", "request"),
            )
            .unique();
        if (request?.state !== "complete")
            throw executionError("journal_request_unavailable");
        if (!invocation.missionId && invocation.providerCallId) {
            const receipt = await ctx.db.get(invocation.providerCallId);
            if (
                receipt?.reservedMaxOutputTokens !== undefined &&
                (!Number.isSafeInteger(request.effectiveMaxOutputTokens) ||
                    (request.effectiveMaxOutputTokens ?? 0) < 1 ||
                    (request.effectiveMaxOutputTokens ?? Infinity) >
                        receipt.reservedMaxOutputTokens)
            )
                throw executionError("invalid_model_output_limit");
        }
        const preparation = invocation.nativePreparation;
        if (
            !invocation.purpose &&
            invocation.generationBackend?.id === "pi-durable" &&
            (invocation.provenance === "live" || preparation)
        ) {
            if (!preparation || !invocation.missionId)
                throw executionError("native_input_unprepared");
            const mission = await ctx.db.get(invocation.missionId);
            if (!mission) throw executionError("mission_unavailable");
            const definition = getAgentDefinition(
                mission.definitionId,
                mission.definitionVersion,
            );
            if (
                (preparation.observationSequence ?? 0) !==
                    (await contextObservationSequence(ctx, mission.runId)) ||
                (definition.nativeConversation &&
                    (preparation.controlSequence ?? 0) !==
                        ((await latestNativeControl(ctx, mission.runId))
                            ?.nativeInputSequence ?? 0)) ||
                preparation.inputHash !== admittedInputHash(invocation) ||
                preparation.serializer !== NATIVE_MODEL_SERIALIZER ||
                preparation.instructionsHash !==
                    sha256Hex(piInstructionSection(definition.instructions)) ||
                (!invocation.inputTextId &&
                    sha256Hex(invocation.inputJson) !== preparation.inputHash)
            )
                throw executionError("native_input_changed");
            // Admission already verified the tool schemas against this exact input digest.
            if (invocation.inputTextId)
                await admittedInputManifest(ctx, invocation);
        }
        return null;
    },
});

export const stageRequest = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
        piLease: v.optional(piDispatchLeaseValidator),
        fragment: textFragmentValidator,
    },
    returns: v.id("retainedTexts"),
    handler: async (ctx, args) => {
        const invocation = await requireDispatchAuthority(
            ctx,
            args.invocationId,
            args.expectedGeneration,
            args.piLease,
        );
        return stageRetainedText(
            ctx,
            `${invocation._id}:request`,
            args.fragment,
        );
    },
});

export const retainRequest = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
        piLease: v.optional(piDispatchLeaseValidator),
        requestJson: v.optional(v.string()),
        textId: v.optional(v.id("retainedTexts")),
        effectiveMaxOutputTokens: v.optional(v.number()),
    },
    returns: v.union(
        v.object({ kind: v.literal("ready") }),
        v.object({ kind: v.literal("blocked"), code: v.string() }),
    ),
    handler: async (ctx, args) => {
        const invocation = await requireDispatchAuthority(
            ctx,
            args.invocationId,
            args.expectedGeneration,
            args.piLease,
        );
        const payload = await retainInvocationPayload(
            ctx,
            invocation,
            "request",
            args.requestJson,
            "observable_request_unavailable",
            {
                textId: args.textId,
                effectiveMaxOutputTokens: args.effectiveMaxOutputTokens,
            },
        );
        return payload.state === "complete"
            ? { kind: "ready" as const }
            : {
                  kind: "blocked" as const,
                  code: payload.code ?? "journal_request_unavailable",
              };
    },
});

/** An explicit resume moves past calls that may have reached the provider without a known result, so the mission can go on without repeating them. */
export async function relinquishUnknownCalls(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
) {
    const started = await ctx.db
        .query("agentInvocations")
        .withIndex("by_mission_and_status", (q) =>
            q.eq("missionId", mission._id).eq("status", "started"),
        )
        .collect();
    for (const invocation of started) {
        if (!invocation.providerCallId || hasReceivedResponse(invocation))
            continue;
        const call = await ctx.db.get(invocation.providerCallId);
        if (call?.dispatchOutcome === "not_dispatched") continue;
        await ctx.db.patch(invocation._id, {
            status: "blocked",
            blockCode: RELINQUISHED_CALL,
        });
        await recordMissionEvent(ctx, mission, {
            kind: "invocation_relinquished",
            cause: "research_resume",
            invocationId: invocation._id,
            actor: { type: "system" },
        });
        if (mission.lastInvocationId === invocation._id)
            await ctx.db.patch(mission._id, { lastInvocationId: undefined });
    }
}

const retainedInvocationFields = [
    "_id",
    "status",
    "blockCode",
    "generation",
    "adoptionGeneration",
    "providerCallId",
    "receivedWhileAuthorized",
    "receivedOutputJson",
    "receivedOutputTextId",
    "rawOutputJson",
    "rawOutputTextId",
    "nativePreparation",
] as const;
const retainedInvocationValidator = v.object(
    pick(invocationDocument.fields, [...retainedInvocationFields]),
);
/** What an admitted worker needs to recover or generate, without the input body. */
export type RetainedInvocation = Infer<typeof retainedInvocationValidator>;

export const begin = internalMutation({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
        taskKey: v.string(),
        returnInputReference: v.optional(v.literal(true)),
        piLease: v.optional(piDispatchLeaseValidator),
        piSessionId: v.optional(v.id("piSessions")),
        preparedInputHash: v.optional(v.string()),
        preparedObservationSequence: v.optional(v.number()),
        preparedToolSetKey: v.optional(v.string()),
        preparedInstructionsHash: v.optional(v.string()),
        preparedSerializer: v.optional(v.string()),
        nativeInput: v.optional(
            v.object({
                messageIds: v.array(v.id("agentMessageDeliveries")),
                controlSequence: v.optional(v.number()),
                toolSetKey: v.string(),
            }),
        ),
        purpose: v.optional(v.literal("compaction")),
        provenance: v.union(v.literal("live"), v.literal("simulation")),
    },
    returns: v.union(
        v.object({
            kind: v.literal("ready"),
            invocationId: v.id("agentInvocations"),
            inputJson: v.string(),
        }),
        v.object({
            kind: v.literal("ready_reference"),
            invocationId: v.id("agentInvocations"),
            inputHash: v.string(),
            retained: v.optional(retainedInvocationValidator),
        }),
        v.object({ kind: v.literal("blocked"), code: v.string() }),
    ),
    handler: async (ctx, args) => {
        const { mission } = await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        await requirePiDispatchLease(
            ctx,
            mission,
            args.expectedGeneration,
            args.piLease,
        );
        const generationBackend = requireSupportedMissionBackend(mission);
        if (mission.provenance && mission.provenance !== args.provenance)
            throw executionError("invocation_identity_conflict");
        if (!/^[a-zA-Z0-9._:-]{1,160}$/.test(args.taskKey))
            throw executionError("invalid_task_key");
        if (args.piSessionId) {
            const session = await ctx.db.get(args.piSessionId);
            if (
                session?.missionId !== mission._id ||
                session.generation !== args.expectedGeneration
            )
                throw executionError("pi_writer_fenced");
        }
        let taskKey = `${args.piSessionId ?? mission._id}:${args.taskKey}`;
        const retainedInvocation = () =>
            ctx.db
                .query("agentInvocations")
                .withIndex("by_run_and_task_key", (q) =>
                    q.eq("runId", mission.runId).eq("taskKey", taskKey),
                )
                .unique();
        let existing = await retainedInvocation();
        if (existing?.blockCode === RELINQUISHED_CALL) {
            if (!args.purpose)
                return { kind: "blocked" as const, code: RELINQUISHED_CALL };
            // A turn can move past its relinquished call; a history summary is still needed, so it becomes a distinct call.
            taskKey = `${taskKey}:generation:${args.expectedGeneration}`;
            existing = await retainedInvocation();
        }
        if (existing) {
            if (
                existing.provenance !== args.provenance ||
                existing.missionId !== mission._id
            )
                throw executionError("invocation_identity_conflict");
            if (
                (existing.adoptionGeneration ?? existing.generation) !==
                args.expectedGeneration
            ) {
                if (
                    mission.executionRuntime !== "pi-durable" ||
                    !hasReceivedResponse(existing) ||
                    !canAdoptRetainedResponse(mission, existing)
                )
                    throw executionError("invocation_identity_conflict");
                await ctx.db.patch(existing._id, {
                    adoptionGeneration: args.expectedGeneration,
                });
            }
            if (args.returnInputReference || existing.inputTextId)
                return {
                    kind: "ready_reference" as const,
                    invocationId: existing._id,
                    inputHash: admittedInputHash(existing),
                    ...(args.returnInputReference
                        ? {
                              retained: pick(
                                  {
                                      ...existing,
                                      adoptionGeneration:
                                          (existing.adoptionGeneration ??
                                              existing.generation) ===
                                          args.expectedGeneration
                                              ? existing.adoptionGeneration
                                              : args.expectedGeneration,
                                  },
                                  [...retainedInvocationFields],
                              ),
                          }
                        : {}),
                };
            return {
                kind: "ready" as const,
                invocationId: existing._id,
                inputJson: admittedInputJson(existing),
            };
        }
        if (await pauseResearchAtBoundary(ctx, mission.runId, mission))
            return { kind: "blocked" as const, code: "research_paused" };
        if (!args.purpose && (await hasOutstandingOperations(ctx, mission._id)))
            return { kind: "blocked" as const, code: "pending_operations" };
        const previousInvocation = mission.lastInvocationId
            ? await ctx.db.get(mission.lastInvocationId)
            : null;
        if (!args.purpose && previousInvocation?.status === "started")
            return { kind: "blocked" as const, code: "invocation_pending" };
        if (args.provenance === "live") await pinMissionModel(ctx, mission);
        const context = await buildMissionContext(
            ctx,
            mission._id,
            args.expectedGeneration,
            args.returnInputReference,
        );
        if (context.kind === "blocked") {
            await ctx.db.patch(mission._id, {
                status: "blocked",
                blockCode: context.code,
            });
            await recordMissionEvent(ctx, mission, {
                kind: "invocation_blocked",
                cause: args.taskKey,
                code: context.code,
            });
            return context;
        }
        const snapshot = JSON.parse(context.inputJson);
        const inputHash = sha256Hex(context.inputJson);
        const preparedDefinition = getAgentDefinition(
            mission.definitionId,
            mission.definitionVersion,
        );
        if (
            args.preparedInputHash &&
            (args.preparedInputHash !== inputHash ||
                args.preparedToolSetKey !==
                    (await agentToolSetKey(
                        agentToolSchemas(
                            preparedDefinition,
                            context.workbenchOperationAdmission ?? snapshot,
                        ),
                    )) ||
                args.preparedInstructionsHash !==
                    sha256Hex(
                        piInstructionSection(preparedDefinition.instructions),
                    ) ||
                args.preparedSerializer !== NATIVE_MODEL_SERIALIZER)
        )
            return { kind: "blocked" as const, code: "native_input_changed" };
        const turn = mission.conversationTurnId
            ? await ctx.db.get(mission.conversationTurnId)
            : null;
        const definition = getAgentDefinition(
            mission.definitionId,
            mission.definitionVersion,
        );
        if (
            args.preparedInputHash &&
            !args.purpose &&
            (args.preparedObservationSequence ?? 0) !==
                (snapshot.nativeObservations?.throughSequence ?? 0)
        )
            return { kind: "blocked" as const, code: "native_input_changed" };
        if (definition.nativeConversation && !args.purpose) {
            // Delivery proves native messages and tools; the fresh context returned
            // by begin supplies business state, fenced by the invocation's version.
            const messageIds = context.nativeMessageIds;
            const native = args.nativeInput;
            if (
                !native ||
                (native.controlSequence ?? 0) !==
                    (snapshot.nativeObservations?.controlSequence ?? 0) ||
                !messageIds ||
                stableStringify([...native.messageIds].sort()) !==
                    stableStringify([...messageIds].sort()) ||
                native.toolSetKey !==
                    (await agentToolSetKey(
                        agentToolSchemas(
                            definition,
                            context.workbenchOperationAdmission ?? snapshot,
                        ),
                    ))
            )
                return {
                    kind: "blocked" as const,
                    code: "native_input_changed",
                };
        }
        const input = invocationInputStorage(context.inputJson);
        const nativePreparation =
            args.preparedInputHash &&
            args.preparedToolSetKey &&
            args.preparedInstructionsHash &&
            args.preparedSerializer
                ? {
                      ...(args.preparedObservationSequence !== undefined
                          ? {
                                observationSequence:
                                    args.preparedObservationSequence,
                            }
                          : {}),
                      ...(args.nativeInput?.controlSequence !== undefined
                          ? {
                                controlSequence:
                                    args.nativeInput.controlSequence,
                            }
                          : {}),
                      inputHash: args.preparedInputHash,
                      toolSetKey: args.preparedToolSetKey,
                      instructionsHash: args.preparedInstructionsHash,
                      serializer: args.preparedSerializer,
                  }
                : undefined;
        const invocationId = await ctx.db.insert("agentInvocations", {
            purpose: args.purpose,
            conversationTurnId: mission.conversationTurnId,
            instructionVersion: turn?.instructionVersion,
            generationBackend,
            journalVersion: 1,
            missionId: mission._id,
            runId: mission.runId,
            scopeKey: sha256Hex(stableStringify(missionScope(mission))),
            ...invocationScopeFields(mission),
            generation: mission.generation,
            definitionVersion: mission.definitionVersion,
            taskKey,
            provenance: args.provenance,
            status: "started",
            inputJson: input.inline,
            inputContentHash: inputHash,
            ...(definition.id === "workbench_v1" && !args.purpose
                ? {
                      workbenchOperationAdmission:
                          context.workbenchOperationAdmission,

                      workbenchCompletionAdmission:
                          projectWorkbenchCompletionAdmission(snapshot),
                  }
                : {}),
            ...(definition.id === "sources_v1" && !args.purpose
                ? {
                      sourcesCompletionAdmission:
                          projectSourcesCompletionAdmission(snapshot),
                      sourcesOperationAdmission:
                          projectSourcesOperationAdmission(snapshot),
                  }
                : {}),
            ...(nativePreparation ? { nativePreparation } : {}),
            progressCount: mission.progressKeys.length,
            createdAt: Date.now(),
        });
        await input.retainFragments(ctx, invocationId);
        if (!args.purpose)
            await ctx.db.patch(mission._id, {
                lastInvocationId: invocationId,
                status: "running",
                provenance: args.provenance,
            });
        await recordMissionEvent(ctx, mission, {
            kind: "invocation_started",
            cause: args.taskKey,
            invocationId,
        });
        if (args.returnInputReference)
            return {
                kind: "ready_reference" as const,
                invocationId,
                inputHash,
                retained: {
                    _id: invocationId,
                    status: "started" as const,
                    generation: mission.generation,
                    ...(nativePreparation ? { nativePreparation } : {}),
                },
            };
        return {
            kind: "ready" as const,
            invocationId,
            inputJson: context.inputJson,
        };
    },
});

async function executionInvocation(
    ctx: QueryCtx,
    args: { invocationId: Id<"agentInvocations">; expectedGeneration: number },
) {
    const invocation = await ctx.db.get(args.invocationId);
    if (
        !invocation?.missionId ||
        invocation.generation !== args.expectedGeneration ||
        invocation.status !== "started"
    )
        throw executionError("invocation_unavailable");
    const { mission, run } = await requireMissionAuthority(
        ctx,
        invocation.missionId,
        args.expectedGeneration,
    );
    return { invocation, mission, run };
}

const executionInvocationArgs = v.object({
    invocationId: v.id("agentInvocations"),
    expectedGeneration: v.number(),
});
const executionGrant = v.object({
    invocation: invocationDocument,
    mission: missionDocument,
    authority: v.object({
        resourcePolicy: v.string(),
        deadlineAt: v.number(),
    }),
});
const executionFragment = v.object({
    content: v.string(),
    contentHash: v.string(),
    sizeBytes: v.number(),
    characters: v.number(),
    fragmentCount: v.number(),
});

async function readExecutionGrant(
    ctx: QueryCtx,
    args: Infer<typeof executionInvocationArgs> & { inputHash?: string },
) {
    const { invocation, mission, run } = await executionInvocation(ctx, args);
    if (
        args.inputHash !== undefined &&
        args.inputHash !== admittedInputHash(invocation)
    )
        throw executionError("invocation_input_invalid");
    const qualificationDeadline =
        invocation.provenance === "live"
            ? await readWorkbenchQualificationDeadline(ctx, run)
            : undefined;
    return {
        invocation,
        mission,
        authority: {
            resourcePolicy: mission.resourcePolicy,
            deadlineAt: Math.min(
                mission.deadlineAt,
                qualificationDeadline ?? Infinity,
            ),
        },
    };
}

export const forExecution = internalQuery({
    args: {
        ...executionInvocationArgs.fields,
        inputHash: v.optional(v.string()),
    },
    returns: executionGrant,
    handler: readExecutionGrant,
});

export const forExecutionBundle = internalQuery({
    args: executionInvocationArgs.fields,
    returns: executionGrant.extend({
        configuredModel: v.union(effectiveModelConfiguration, v.null()),
        firstFragment: v.union(
            v.object({ kind: v.literal("ready"), fragment: executionFragment }),
            v.object({ kind: v.literal("error"), code: v.string() }),
        ),
    }),
    handler: async (ctx, args) => {
        const grant = await readExecutionGrant(ctx, args);
        const { invocation, mission } = grant;
        const configuredModel =
            invocation.provenance === "simulation"
                ? null
                : ((await missionModel(ctx, mission)) ?? null);
        let firstFragment:
            | { kind: "ready"; fragment: Infer<typeof executionFragment> }
            | { kind: "error"; code: string };
        try {
            const fragment = await admittedInputFragment(
                ctx,
                invocation,
                0,
                admittedInputHash(invocation),
            );
            firstFragment = { kind: "ready", fragment };
        } catch (error) {
            const code = executionFailureCode(error);
            if (!code) throw error;
            firstFragment = { kind: "error", code };
        }
        return { ...grant, configuredModel, firstFragment };
    },
});

export const executionInputFragment = internalQuery({
    args: {
        ...executionInvocationArgs.fields,
        index: v.number(),
        inputHash: v.string(),
    },
    returns: executionFragment,
    handler: async (ctx, args) => {
        const { invocation } = await executionInvocation(ctx, args);
        return admittedInputFragment(
            ctx,
            invocation,
            args.index,
            args.inputHash,
        );
    },
});

export const noteBackendInterruption = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const invocation = await ctx.db.get(args.invocationId);
        if (!invocation || invocation.generation !== args.expectedGeneration)
            throw executionError("invocation_unavailable");
        await recordInvocationEvent(ctx, invocation, {
            kind: "generation_backend_interrupted",
            code: "generation_backend_interrupted",
        });
        return null;
    },
});

const observedReplyPart = v.union(
    v.literal("reasoning"),
    v.literal("response"),
    v.literal("raw"),
    v.literal("reply"),
);

export const stageObservedReply = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
        part: observedReplyPart,
        fragment: textFragmentValidator,
    },
    returns: v.id("retainedTexts"),
    handler: async (ctx, args) => {
        const invocation = await ctx.db.get(args.invocationId);
        if (
            !invocation ||
            invocation.generation !== args.expectedGeneration ||
            (invocation.generationBackend?.id !== "pi-durable" &&
                (invocation.missionId !== undefined || args.part === "raw"))
        )
            throw executionError("invocation_unavailable");
        if (!(await dossierAcceptsDiagnostics(ctx, invocation.runId)))
            throw executionError("not_authorized");
        if (invocation.providerCallId) {
            const receipt = await ctx.db.get(invocation.providerCallId);
            if (
                receipt?.invocationId !== invocation._id ||
                receipt.executionGeneration !== invocation.generation ||
                (!invocation.missionId && !receipt.preparationId)
            )
                throw executionError("invocation_receipt_invalid");
        } else if (
            invocation.provenance !== "simulation" ||
            !invocation.missionId
        ) {
            throw executionError("invocation_unavailable");
        }
        if (args.part === "reasoning") {
            if (invocation.status !== "started")
                throw executionError("invocation_unavailable");
            const id = await stageRetainedText(
                ctx,
                `${invocation._id}:reasoning`,
                args.fragment,
            );
            if (!invocation.reasoningTextId)
                await ctx.db.patch(invocation._id, { reasoningTextId: id });
            return id;
        }
        const key =
            args.part === "response"
                ? `${invocation._id}:response:${args.fragment.contentHash}`
                : `${invocation._id}:${args.part === "raw" ? "raw_output" : "reply"}`;
        return stageRetainedText(ctx, key, args.fragment);
    },
});

const receivedOutputArgs = {
    responseJson: v.optional(v.string()),
    responseTextId: v.optional(v.id("retainedTexts")),
    rawOutputJson: v.optional(v.string()),
    rawOutputTextId: v.optional(v.id("retainedTexts")),
};

export const retainOutput = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
        ...receivedOutputArgs,
        piLease: v.optional(piDispatchLeaseValidator),
        observableReplyJson: v.optional(v.string()),
        observableReplyTextId: v.optional(v.id("retainedTexts")),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const invocation = await ctx.db.get(args.invocationId);
        if (!invocation || invocation.generation !== args.expectedGeneration)
            throw executionError("invocation_unavailable");
        if (!(await dossierAcceptsDiagnostics(ctx, invocation.runId)))
            throw executionError("not_authorized");
        if (
            invocation.generationBackend?.id !== "pi-durable" &&
            new TextEncoder().encode(args.rawOutputJson ?? "").length >
                MAX_OBSERVABLE_OUTPUT_BYTES
        )
            throw executionError("response_capacity");
        if (
            (args.responseJson === undefined) ===
                (args.responseTextId === undefined) ||
            (args.rawOutputJson !== undefined &&
                args.rawOutputTextId !== undefined)
        )
            throw executionError("invocation_result_invalid");
        const response =
            args.responseJson === undefined
                ? undefined
                : JSON.parse(args.responseJson);
        if (
            response?.kind === "blocked" &&
            response.code === "pi_writer_fenced"
        )
            throw executionError("pi_writer_fenced");
        const mission = invocation.missionId
            ? await ctx.db.get(invocation.missionId)
            : null;
        if (mission && (!invocation.providerCallId || args.piLease))
            await requirePiDispatchLease(
                ctx,
                mission,
                args.expectedGeneration,
                args.piLease,
            );
        const receivedOutputJson =
            args.responseJson === undefined
                ? undefined
                : stableStringify(response);
        const responseText = args.responseTextId
            ? await invocationResponseManifest(
                  ctx,
                  invocation,
                  args.responseTextId,
                  "response",
              )
            : undefined;
        const expected = responseText
            ? { responseHash: responseText.contentHash }
            : receivedOutputJson;
        if (expected === undefined)
            throw executionError("invocation_result_invalid");
        const previous = await matchInvocationResponse(
            ctx,
            invocation,
            "received",
            expected,
        );
        const rawText = args.rawOutputTextId
            ? await invocationResponseManifest(
                  ctx,
                  invocation,
                  args.rawOutputTextId,
                  "raw",
              )
            : undefined;
        if (
            rawText &&
            (invocation.generationBackend?.id !== "pi-durable" ||
                (invocation.rawOutputTextId &&
                    invocation.rawOutputTextId !== rawText._id) ||
                (invocation.rawOutputJson !== undefined &&
                    sha256Hex(invocation.rawOutputJson) !==
                        rawText.contentHash))
        )
            throw executionError("invocation_result_conflict");
        const receipt = invocation.providerCallId
            ? await ctx.db.get(invocation.providerCallId)
            : null;
        if (
            invocation.providerCallId &&
            (receipt?.invocationId !== invocation._id ||
                receipt.status === "started")
        )
            throw executionError("provider_receipt_required");
        if (invocation.provenance === "simulation") {
            if (
                args.observableReplyTextId &&
                args.observableReplyJson !== undefined
            )
                throw executionError("journal_payload_conflict");
            const envelope =
                args.observableReplyJson ??
                (args.observableReplyTextId
                    ? undefined
                    : receivedOutputJson !== undefined
                      ? JSON.stringify({
                            version: 1,
                            provenance: "simulation",
                            response: JSON.parse(receivedOutputJson),
                        })
                      : undefined);
            if (envelope === undefined && !args.observableReplyTextId)
                throw executionError("journal_payload_unavailable");
            await retainInvocationPayload(
                ctx,
                invocation,
                "reply",
                envelope,
                "observable_reply_unavailable",
                { textId: args.observableReplyTextId },
            );
        } else if (
            hasKnownNonDispatch({
                ...invocation,
                receivedOutputJson,
                receivedOutputTextId: responseText?._id,
            })
        ) {
            for (const part of ["request", "reply"] as const) {
                const existing = await ctx.db
                    .query("agentInvocationPayloads")
                    .withIndex("by_invocation_and_part", (q) =>
                        q.eq("invocationId", invocation._id).eq("part", part),
                    )
                    .unique();
                if (existing) continue;
                await retainInvocationPayload(
                    ctx,
                    invocation,
                    part,
                    undefined,
                    "not_dispatched",
                );
            }
        }
        let receivedWhileAuthorized = invocation.receivedWhileAuthorized;
        if (!hasReceivedResponse(invocation) && invocation.missionId) {
            try {
                await requireMissionObservationAuthority(
                    ctx,
                    invocation.missionId,
                    args.expectedGeneration,
                );
                if (receipt)
                    await requireQualificationResultDeadline(ctx, receipt);
                receivedWhileAuthorized = true;
            } catch (error) {
                if (!executionFailureCode(error)) throw error;
                receivedWhileAuthorized = false;
            }
        }
        const retainedResponse =
            previous ??
            (responseText
                ? { json: undefined, textId: responseText._id }
                : receivedOutputJson !== undefined
                  ? await retainInvocationResponse(
                        ctx,
                        invocation,
                        receivedOutputJson,
                    )
                  : null);
        if (!retainedResponse)
            throw executionError("invocation_result_invalid");
        await ctx.db.patch(invocation._id, {
            receivedOutputJson: retainedResponse.json,
            receivedOutputTextId: retainedResponse.textId,
            ...(receivedWhileAuthorized !== undefined
                ? { receivedWhileAuthorized }
                : {}),
            ...(rawText
                ? { rawOutputTextId: rawText._id, rawOutputJson: undefined }
                : await retainInvocationRawOutput(
                      ctx,
                      invocation,
                      args.rawOutputJson,
                  )),
        });
        if (mission && !hasReceivedResponse(invocation))
            await recordMissionEvent(ctx, mission, {
                kind: "invocation_output_observed",
                cause: invocation.taskKey,
                invocationId: invocation._id,
            });
        return null;
    },
});

/** Receipt settlement and its observation commit together; business adoption remains a separate authority check. */
export const recordModelReply = internalMutation({
    args: {
        attempt: providerAttemptValidator,
        reply: v.optional(invocationReplyValidator),
        prepared: v.optional(v.object(receivedOutputArgs)),
        observableReplyTextId: v.optional(v.id("retainedTexts")),
        observableReplyJson: v.optional(v.string()),
    },
    returns: v.null(),
    handler: async (
        ctx,
        {
            attempt,
            reply,
            prepared,
            observableReplyJson,
            observableReplyTextId,
        },
    ): Promise<null> => {
        if (
            !attempt.missionId ||
            !attempt.invocationId ||
            attempt.executionGeneration === undefined ||
            attempt.status === "started" ||
            Boolean(reply) === Boolean(prepared) ||
            (observableReplyJson !== undefined &&
                observableReplyTextId !== undefined)
        )
            throw executionError("invocation_receipt_invalid");
        const invocation = await ctx.db.get(attempt.invocationId);
        if (!invocation) throw executionError("invocation_unavailable");
        await settleReceiptObservation(
            ctx,
            invocation,
            attempt,
            observableReplyJson,
            observableReplyTextId,
        );
        await ctx.runMutation(
            internal.execution.invocationLifecycle.retainOutput,
            {
                invocationId: attempt.invocationId,
                expectedGeneration: attempt.executionGeneration,
                ...(prepared ??
                    (reply
                        ? {
                              responseJson: JSON.stringify(reply.response),
                              rawOutputJson: reply.rawOutputJson,
                          }
                        : {})),
            },
        );
        return null;
    },
});

/** Inputs above one observable page are retained as verified fragments instead of inline on the invocation document. */
function invocationInputStorage(inputJson: string) {
    const fragmented =
        new TextEncoder().encode(inputJson).length >
        MAX_OBSERVABLE_OUTPUT_BYTES;
    return {
        inline: fragmented ? "" : inputJson,
        async retainFragments(
            ctx: MutationCtx,
            invocationId: Id<"agentInvocations">,
        ) {
            if (!fragmented) return;
            const { manifest, parts } = retainedTextParts(inputJson);
            let inputTextId: Id<"retainedTexts"> | undefined;
            for (const [index, content] of parts.entries())
                inputTextId = await stageRetainedText(
                    ctx,
                    `${invocationId}:input`,
                    { ...manifest, index, content },
                );
            await ctx.db.patch(invocationId, { inputTextId });
        },
    };
}

export const beginOneShot = internalMutation({
    args: { providerCallId: v.id("providerCalls"), inputJson: v.string() },
    returns: v.id("agentInvocations"),
    handler: async (ctx, args) => {
        const receipt = await ctx.db.get(args.providerCallId);
        if (
            receipt?.service !== "model" ||
            !receipt.preparationId ||
            !receipt.runId ||
            !receipt.corpusRevisionId ||
            receipt.executionGeneration === undefined ||
            receipt.status !== "started" ||
            !isOneShotPreparationOperation(receipt.operation)
        )
            throw executionError("one_shot_not_authorized");
        await assertPreparationExecutionFence(ctx.db, {
            preparationId: receipt.preparationId,
            sourceId: receipt.sourceId,
            now: Date.now(),
        });
        const runId = receipt.runId;
        const existing = await ctx.db
            .query("agentInvocations")
            .withIndex("by_run_and_task_key", (q) =>
                q.eq("runId", runId).eq("taskKey", receipt.operationKey),
            )
            .unique();
        const inputContentHash = sha256Hex(args.inputJson);
        if (existing) {
            if (
                existing.inputContentHash !== inputContentHash ||
                existing.providerCallId !== receipt._id
            )
                throw executionError("invocation_identity_conflict");
            return existing._id;
        }
        const input = invocationInputStorage(args.inputJson);
        const id = await ctx.db.insert("agentInvocations", {
            generationBackend: AI_SDK_BACKEND,
            journalVersion: 1 as const,
            runId: receipt.runId,
            corpusRevisionId: receipt.corpusRevisionId,
            generation: receipt.executionGeneration,
            definitionVersion: receipt.workflowVersion ?? 1,
            taskKey: receipt.operationKey,
            provenance: "live" as const,
            status: "started" as const,
            inputJson: input.inline,
            inputContentHash,
            preparationInputHash: receipt.inputHash,
            structuredOutputPolicy: receipt.structuredOutputPolicy,
            providerCallId: receipt._id,
            createdAt: Date.now(),
        });
        await input.retainFragments(ctx, id);
        await ctx.db.patch(receipt._id, { invocationId: id });
        const invocation = await ctx.db.get(id);
        if (!invocation) throw executionError("invocation_unavailable");
        await recordInvocationEvent(ctx, invocation, {
            kind: "invocation_started",
        });
        return id;
    },
});

/** Settles a started receipt only after its local worker was fenced and provider termination proved. */
export const closeAbandonedStructuredAttempt = internalMutation({
    args: scheduledOperationArgs,
    returns: v.null(),
    handler: async (ctx, args) => {
        const request = await ctx.db.get(args.requestId);
        const execution = request?.scheduledExecution;
        if (
            !request ||
            execution?.phase !== "waiting_provider" ||
            !ownsScheduledEpoch(request, args.expectedGeneration, args.epoch)
        )
            return null;
        const call = await ctx.db.get(execution.callId);
        if (
            !call?.invocationId ||
            call.status !== "started" ||
            !call.providerObservation?.termination ||
            call.operationRequestId !== request._id ||
            call.operationEpoch !== args.epoch ||
            call.executionGeneration !== args.expectedGeneration
        )
            return null;
        const invocation = await ctx.db.get(call.invocationId);
        if (
            invocation?.status !== "started" ||
            invocation.providerCallId !== call._id ||
            invocation.preparationInputHash !== call.inputHash ||
            invocation.generation !== call.executionGeneration
        )
            return null;
        await patchQualificationReceipt(ctx, call, {
            status: "failed",
            errorCode: "structured_result_unavailable",
            dispatchOutcome: "response_received",
            completedAt: Date.now(),
        });
        await ctx.db.patch(invocation._id, {
            status: "blocked",
            blockCode: "structured_result_unavailable",
            completedAt: Date.now(),
        });
        return null;
    },
});

export const finishOneShot = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        captureFailure: v.optional(v.string()),
        outputJson: v.optional(v.string()),
        outputTextId: v.optional(v.id("retainedTexts")),
        attempt: v.optional(providerAttemptValidator),
        observableReplyJson: v.optional(v.string()),
        observableReplyTextId: v.optional(v.id("retainedTexts")),
    },
    returns: v.union(v.null(), v.string()),
    handler: async (ctx, args) => {
        const invocation = await ctx.db.get(args.invocationId);
        if (!invocation || invocation.missionId)
            throw executionError("invocation_unavailable");
        const withdrawn = !(await dossierAcceptsDiagnostics(
            ctx,
            invocation.runId,
        ));
        const captureFailure = withdrawn
            ? "not_authorized"
            : args.captureFailure;
        if (captureFailure !== undefined) {
            if (withdrawn && invocation.status === "returned")
                return captureFailure;
            if (
                !args.attempt ||
                (args.captureFailure !== undefined &&
                    (args.outputJson !== undefined ||
                        args.outputTextId !== undefined ||
                        args.observableReplyJson !== undefined ||
                        args.observableReplyTextId !== undefined)) ||
                (invocation.status !== "started" &&
                    invocation.status !== "blocked")
            )
                throw executionError("invocation_result_invalid");
            await settleReceiptObservation(ctx, invocation, args.attempt);
            if (invocation.status === "started")
                await ctx.db.patch(invocation._id, {
                    status: "blocked",
                    blockCode: captureFailure,
                    completedAt: Date.now(),
                });
            await ctx.runMutation(
                internal.execution.providerCallReceipts.requestBilling,
                {
                    invocationId: invocation._id,
                },
            );
            return invocation.blockCode ?? captureFailure;
        }
        if (invocation.status === "blocked")
            throw executionError("invocation_result_invalid");
        if (
            (args.outputJson === undefined) ===
                (args.outputTextId === undefined) ||
            (args.observableReplyJson !== undefined &&
                args.observableReplyTextId !== undefined)
        )
            throw executionError("invocation_result_invalid");
        const output = args.outputTextId
            ? await invocationResponseManifest(
                  ctx,
                  invocation,
                  args.outputTextId,
                  "response",
              )
            : undefined;
        const outputBytes =
            output?.sizeBytes ??
            new TextEncoder().encode(args.outputJson ?? "").length;
        if (outputBytes > SOURCE_COMPARISON_MAX_OUTPUT_BYTES + 1024)
            throw executionError("response_capacity");
        const expected = output
            ? { responseHash: output.contentHash }
            : args.outputJson;
        if (expected === undefined)
            throw executionError("invocation_result_invalid");
        const previous = await matchInvocationResponse(
            ctx,
            invocation,
            "adopted",
            expected,
        );
        if (args.attempt)
            await settleReceiptObservation(
                ctx,
                invocation,
                args.attempt,
                args.observableReplyJson,
                args.observableReplyTextId,
            );
        const receipt = invocation?.providerCallId
            ? await ctx.db.get(invocation.providerCallId)
            : null;
        if (
            !invocation ||
            invocation.missionId ||
            receipt?.invocationId !== invocation._id ||
            receipt.status === "started"
        )
            throw executionError("provider_receipt_required");
        if (!previous)
            await ctx.db.patch(invocation._id, {
                outputJson: args.outputJson,
                outputTextId: output?._id,
                status: "returned",
                completedAt: Date.now(),
            });
        await ctx.runMutation(
            internal.execution.providerCallReceipts.requestBilling,
            {
                invocationId: invocation._id,
            },
        );
        return null;
    },
});

const settlementResult = v.object({
    kind: v.union(v.literal("ready"), v.literal("waiting")),
});

/** Makes the mission ready to continue once every operation of its last returned invocation has completed. */
async function settleReturnedInvocation(
    ctx: MutationCtx,
    invocation: Doc<"agentInvocations"> | null,
    expectedGeneration: number,
): Promise<Infer<typeof settlementResult>> {
    if (!invocation?.missionId || invocation.status !== "returned")
        throw executionError("invocation_pending");
    const { mission } = await requireMissionAuthority(
        ctx,
        invocation.missionId,
        expectedGeneration,
    );
    if (mission.lastInvocationId !== invocation._id)
        throw executionError("stale_invocation");
    if (mission.lastSettledInvocationId === invocation._id)
        return { kind: "ready" };
    const requests: Doc<"agentOperationRequests">[] = [];
    for (const id of invocation.requestIds ?? []) {
        const request = await ctx.db.get(id);
        if (
            !request ||
            request.missionId !== mission._id ||
            request.status !== "completed"
        )
            return { kind: "waiting" };
        requests.push(request);
    }
    const { noProgressTurns, recoveryRead } = invocationProgressSettlement(
        mission,
        invocation,
        requests,
    );
    await ctx.db.patch(mission._id, {
        lastSettledInvocationId: invocation._id,
        noProgressTurns,
        recoveryRead,
        status: "ready",
        blockCode: undefined,
    });
    await recordMissionEvent(ctx, mission, {
        kind: "continuation_ready",
        cause: invocation.taskKey,
        invocationId: invocation._id,
        ...(recoveryRead?.restorationInvocationId === invocation._id
            ? { observation: { recoveryRead, noProgressTurns } }
            : {}),
    });
    return { kind: "ready" };
}

export const settle = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
    },
    returns: settlementResult,
    handler: async (ctx, args) =>
        settleReturnedInvocation(
            ctx,
            await ctx.db.get(args.invocationId),
            args.expectedGeneration,
        ),
});

/**
 * One transaction for the worker's end of a tool round: hands back the next operation still to run, or settles the last invocation whose adopted response asked for operations.
 * A response retained as a text reference cannot be read here, so its invocation is returned for the worker to read and settle.
 */
export const settleStep = internalMutation({
    args: { missionId: v.id("agentMissions"), expectedGeneration: v.number() },
    returns: v.union(
        v.object({
            kind: v.literal("pending"),
            request: operationRequestDocument,
        }),
        v.object({
            kind: v.literal("reference"),
            invocation: invocationDocument,
        }),
        v.object({ kind: v.literal("done") }),
    ),
    handler: async (ctx, args) => {
        const { mission } = await requireMissionAuthority(
            ctx,
            args.missionId,
            args.expectedGeneration,
        );
        const request = await nextPendingOperation(ctx, mission._id);
        if (request) return { kind: "pending" as const, request };
        if (!mission.lastInvocationId) return { kind: "done" as const };
        const invocation = await requireRecoveryInvocation(ctx, {
            invocationId: mission.lastInvocationId,
            expectedGeneration: args.expectedGeneration,
        });
        if (invocation.status !== "returned") return { kind: "done" as const };
        if (invocation.outputTextId)
            return { kind: "reference" as const, invocation };
        if (
            !invocation.outputJson ||
            JSON.parse(invocation.outputJson).kind !== "operations"
        )
            return { kind: "done" as const };
        const settled = await settleReturnedInvocation(
            ctx,
            invocation,
            args.expectedGeneration,
        );
        if (settled.kind !== "ready")
            throw executionError("pending_operations");
        return { kind: "done" as const };
    },
});

async function currentCompletionPreparation(
    ctx: QueryCtx,
    args: {
        invocationId: Id<"agentInvocations">;
        expectedGeneration: number;
        responseHash: string;
    },
) {
    const invocation = await ctx.db.get(args.invocationId);
    if (
        !invocation?.missionId ||
        (invocation.adoptionGeneration ?? invocation.generation) !==
            args.expectedGeneration
    )
        return null;
    const mission = await ctx.db.get(invocation.missionId);
    if (
        !mission ||
        mission.generation !== args.expectedGeneration ||
        !(await dossierAcceptsDiagnostics(ctx, mission.runId))
    )
        return null;
    if (
        invocation.status === "returned" &&
        invocation.blockCode !== "pending_operations"
    )
        return null;
    try {
        await requireInstructionVersion(
            ctx,
            mission,
            invocation.instructionVersion,
        );
    } catch (error) {
        if (executionFailureCode(error) === "stale_instructions") return null;
        throw error;
    }
    const receivedHash = await receivedResponseDigest(ctx, invocation);
    if (receivedHash !== args.responseHash) return null;
    return { invocation, mission };
}

const replyInstructionReference = v.object({
    messageId: v.id("agentMessageDeliveries"),
    contentHash: v.string(),
});

function replyInstructionIdentity(delivery: Doc<"agentMessageDeliveries">) {
    return {
        messageId: delivery._id,
        contentHash: deliveryBodyHash(delivery),
    };
}

/** Cheaper metadata lookup for active wording and the retained originals used in review facts. */
export const replyInstructionPage = internalQuery({
    args: { ...replyPreparationArgs, paginationOpts: paginationOptsValidator },
    returns: v.union(
        v.null(),
        paginationResultValidator(replyInstructionReference).extend({
            transmitted: v.optional(v.array(replyInstructionReference)),
        }),
    ),
    handler: async (ctx, args) => {
        const scope = await currentCompletionPreparation(ctx, args);
        if (!scope?.mission.conversationTurnId) return null;
        const turn = await ctx.db.get(scope.mission.conversationTurnId);
        if (!turn) return null;
        const page = await analystTurnDeliveries(ctx, turn._id).paginate({
            ...args.paginationOpts,
            numItems: Math.min(args.paginationOpts.numItems, HISTORY_PAGE_SIZE),
            maximumRowsRead: HISTORY_PAGE_SIZE,
        });
        const transmitted =
            args.paginationOpts.cursor === null
                ? await Promise.all(
                      (
                          await workbenchInstructionMessageIds(
                              ctx,
                              scope.mission.runId,
                          )
                      ).map(async (id) => {
                          const delivery = await ctx.db.get(id);
                          if (
                              delivery?.role !== "user" ||
                              delivery.runId !== scope.mission.runId ||
                              delivery.conversationId !== turn.conversationId
                          )
                              throw executionError(
                                  "conversation_message_unavailable",
                              );
                          return replyInstructionIdentity(delivery);
                      }),
                  )
                : undefined;
        return {
            ...page,
            page: page.page.map(replyInstructionIdentity),
            transmitted,
        };
    },
});

/** Rechecks invocation, active turn and retained identity on every fragment read. */
export const replyInstructionFragment = internalQuery({
    args: {
        ...replyPreparationArgs,
        messageId: v.id("agentMessageDeliveries"),
        contentHash: v.string(),
        index: v.number(),
    },
    returns: v.object({
        content: v.string(),
        characters: v.number(),
        sizeBytes: v.number(),
        fragmentCount: v.number(),
    }),
    handler: async (ctx, args) => {
        const scope = await currentCompletionPreparation(ctx, args);
        const turn = scope?.mission.conversationTurnId
            ? await ctx.db.get(scope.mission.conversationTurnId)
            : null;
        const delivery = await ctx.db.get(args.messageId);
        if (
            !scope ||
            !turn ||
            !delivery ||
            delivery.runId !== scope.mission.runId ||
            delivery.conversationId !== turn.conversationId ||
            delivery.role !== "user" ||
            deliveryBodyHash(delivery) !== args.contentHash
        )
            throw executionError("conversation_message_unavailable");
        if (
            delivery.turnId !== turn._id &&
            !(
                await workbenchInstructionMessageIds(ctx, scope.mission.runId)
            ).includes(delivery._id)
        )
            throw executionError("conversation_message_unavailable");
        const text = await retainedDeliveryBody(ctx, delivery);
        return {
            content: await retainedTextFragment(ctx, text, args.index),
            characters: text.characters,
            sizeBytes: text.sizeBytes,
            fragmentCount: text.fragmentHashes.length,
        };
    },
});

export const replyPreparation = internalQuery({
    args: {
        ...replyPreparationArgs,
        wording: v.optional(preparedAnalystWording),
    },
    returns: v.union(
        v.null(),
        v.object({
            confirmationOnly: v.boolean(),
            confirmations: v.array(v.string()),
            basisHash: v.string(),
            factsRevisionTemplate: v.optional(v.string()),
        }),
    ),
    handler: async (ctx, args) => {
        const scope = await currentCompletionPreparation(ctx, args);
        if (!scope) return null;
        const { invocation, mission } = scope;
        const wording = args.wording
            ? await readPreparedTurnWording(ctx, mission, args.wording)
            : undefined;
        if (wording === null) return null;
        const basis = await replyPreparationBasis(
            ctx,
            invocation,
            mission,
            args.responseHash,
            undefined,
            wording,
        );
        if (!basis) return null;
        const { adopt, ...prepared } = basis;
        return prepared;
    },
});

export const stagePreparedReply = internalMutation({
    args: {
        invocationId: v.id("agentInvocations"),
        expectedGeneration: v.number(),
        basisHash: v.string(),
        fragment: textFragmentValidator,
    },
    returns: v.id("retainedTexts"),
    handler: async (ctx, args) => {
        const invocation = await ctx.db.get(args.invocationId);
        if (
            !invocation?.missionId ||
            (invocation.adoptionGeneration ?? invocation.generation) !==
                args.expectedGeneration
        )
            throw executionError("invocation_unavailable");
        await requireMissionObservationAuthority(
            ctx,
            invocation.missionId,
            args.expectedGeneration,
        );
        if (!(await dossierAcceptsDiagnostics(ctx, invocation.runId)))
            throw executionError("not_authorized");
        if (!/^[0-9a-f]{64}$/.test(args.basisHash))
            throw executionError("invocation_result_invalid");
        return stageRetainedText(
            ctx,
            preparedReplyKey(
                invocation._id,
                args.basisHash,
                args.fragment.contentHash,
            ),
            args.fragment,
        );
    },
});

export const resultPreparation = internalQuery({
    args: { ...replyPreparationArgs, proposal: agentCompletionValidator },
    returns: v.union(
        v.null(),
        v.object({ result: agentResultValidator, inputHash: v.string() }),
    ),
    handler: async (ctx, args) => {
        const scope = await currentCompletionPreparation(ctx, args);
        if (!scope) return null;
        const { invocation, mission } = scope;
        const definition = getAgentDefinition(
            mission.definitionId,
            mission.definitionVersion,
        );
        if (!definition.preparedResult) return null;
        const admitted =
            invocation.sourcesCompletionAdmission ??
            invocation.workbenchCompletionAdmission;
        if (!admitted) return null;
        const result = await definition.preparedResult.preview(
            ctx,
            mission,
            args.proposal,
            admitted,
            invocation,
        );
        if (
            !result ||
            !validate(definition.resultValidator, result, { db: ctx.db })
        )
            return null;
        return { result, inputHash: admittedInputHash(invocation) };
    },
});

export const stagePreparedResult = internalMutation({
    args: {
        ...replyPreparationArgs,
        inputHash: v.string(),
        proposalHash: v.string(),
        fragment: textFragmentValidator,
    },
    returns: v.id("retainedTexts"),
    handler: async (ctx, args) => {
        const scope = await currentCompletionPreparation(ctx, args);
        if (
            !scope ||
            admittedInputHash(scope.invocation) !== args.inputHash ||
            !/^[0-9a-f]{64}$/.test(args.proposalHash)
        )
            throw executionError("invocation_result_invalid");
        await requireMissionObservationAuthority(
            ctx,
            scope.mission._id,
            args.expectedGeneration,
        );
        return stageRetainedText(
            ctx,
            preparedResultKey(
                scope.invocation._id,
                args.inputHash,
                args.responseHash,
                args.proposalHash,
                args.fragment.contentHash,
            ),
            args.fragment,
        );
    },
});

export const finish = internalMutation({
    args: finishArgsValidator.fields,
    returns: invocationFinishOutcomeValidator,
    handler: (ctx, args) => adoptInvocationResponse(ctx, args),
});
