import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { preparedAnalystWording } from "@convex/domain/preparedAnalystWording";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import {
    MAX_OBSERVABLE_OUTPUT_BYTES,
    MAX_OPERATION_RESULT_BYTES,
    MAX_WORKING_NOTES_BYTES,
} from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";
import { ValidationError, validate } from "convex-helpers/validators";
import { getAgentDefinition } from "./agentCatalog";
import {
    type AgentCompletion,
    agentToolSchemas,
    renderCompletionToolRefusal,
} from "./agentDefinition";
import {
    canAdoptRetainedResponse,
    dossierAcceptsDiagnostics,
    executionError,
    executionFailureCode,
    recordMissionEvent,
    requireMissionAuthority,
    requireMissionObservationAuthority,
} from "./authority";
import { normalizeNativeHistoryInput } from "./commonOperations";
import {
    publishTurn,
    readPreparedTurnWording,
    requireInstructionVersion,
} from "./conversationCore";
import { executionFailureIssues, refusalIssues } from "./errors";
import {
    invocationResponseValidator,
    invocationStructureError,
    operationInputValidator,
    preparedSubmissionValidator,
} from "./executionProtocol";
import {
    preparedReplyValidator,
    preparedResultKey,
    preparedResultValidator,
    resolvePreparedReply,
} from "./invocationCompletionPreparation";
import {
    admittedInputHash,
    admittedInputJson,
    hasReceivedResponse,
    invocationEventObservation,
    matchInvocationResponse,
    retainInvocationRawOutput,
    retainInvocationResponse,
} from "./journal";
import {
    missionResultPatch,
    operationProgressKeys,
    textualMissionOutcomePatch,
} from "./missionData";
import {
    completionFeedbackValidator,
    operationInputFeedback,
    visibleCompletionFeedback,
} from "./operationContracts";
import { SUBMIT_COMPLETION_TOOL } from "./operationNames";
import {
    hasOutstandingOperations,
    persistOperationRequest,
} from "./operations";
import { clearReplyPreview } from "./piSession";
import { requireQualificationResultDeadline } from "./providerCallReceipts";
import { completeRetainedText } from "./retainedText";
import { retainTurnNote } from "./turnNotes";

export const finishArgsValidator = v.object({
    invocationId: v.id("agentInvocations"),
    expectedGeneration: v.number(),
    response: v.optional(invocationResponseValidator),
    preparedSubmission: v.optional(preparedSubmissionValidator),
    preparedReply: v.optional(preparedReplyValidator),
    preparedResult: v.optional(preparedResultValidator),
    correctionWording: v.optional(preparedAnalystWording),
    rawOutputJson: v.optional(v.string()),
});

export const invocationFinishOutcomeValidator = v.object({
    kind: v.union(
        v.literal("waiting"),
        v.literal("completed"),
        v.literal("blocked"),
    ),
    requestIds: v.array(v.id("agentOperationRequests")),
    code: v.optional(v.string()),
    correction: v.optional(completionFeedbackValidator),
});

/** Late diagnostic bytes may be retained, but never grant permission for more external work. */
function resolveWorkingNotes(
    existing: string,
    addition?: string,
): { ok: true; notes: string } | { ok: false } {
    const notes = [existing, addition].filter(Boolean).join("\n\n");
    return new TextEncoder().encode(notes).length > MAX_WORKING_NOTES_BYTES
        ? { ok: false }
        : { ok: true, notes };
}

export async function adoptInvocationResponse(
    ctx: MutationCtx,
    args: Infer<typeof finishArgsValidator>,
): Promise<Infer<typeof invocationFinishOutcomeValidator>> {
    const invocation = await ctx.db.get(args.invocationId);
    if (
        !invocation?.missionId ||
        (invocation.adoptionGeneration ?? invocation.generation) !==
            args.expectedGeneration
    )
        throw executionError("invocation_unavailable");
    if (!(await dossierAcceptsDiagnostics(ctx, invocation.runId)))
        throw executionError("not_authorized");
    if (args.response && args.preparedSubmission)
        throw executionError("invocation_result_invalid");
    const response = args.response ?? args.preparedSubmission?.response;
    const prepared = args.preparedReply;
    const preparedResult = args.preparedResult;
    if (preparedResult && (prepared || response || args.correctionWording))
        throw executionError("invocation_result_invalid");
    const compact = response
        ? undefined
        : (prepared?.completion ?? preparedResult?.completion);
    if (
        (!response && !compact) ||
        (args.correctionWording && (!response || prepared))
    )
        throw executionError("invocation_result_invalid");
    const outputJson = args.response
        ? stableStringify(args.response)
        : undefined;
    const responseHash =
        outputJson === undefined
            ? (args.preparedSubmission?.responseHash ?? compact?.responseHash)
            : sha256Hex(outputJson);
    if (
        !responseHash ||
        (prepared && responseHash !== prepared.completion.responseHash)
    )
        throw executionError("invocation_result_conflict");
    const match = (part: "received" | "adopted") =>
        matchInvocationResponse(
            ctx,
            invocation,
            part,
            outputJson ?? { responseHash },
        );
    const received = await match("received");
    if (
        (compact || args.preparedSubmission || args.correctionWording) &&
        !received
    )
        throw executionError("invocation_result_conflict");
    const observation = args.response ?? {
        responseHash,
        ...(response?.kind === "operations"
            ? {
                  operationNames: response.requests.map(
                      (request) => request.name,
                  ),
              }
            : {}),
    };
    if (
        invocation.generationBackend?.id !== "pi-durable" &&
        new TextEncoder().encode(args.rawOutputJson ?? "").length >
            MAX_OBSERVABLE_OUTPUT_BYTES
    )
        throw executionError("response_capacity");
    const mission = await ctx.db.get(invocation.missionId);
    if (!mission) throw executionError("mission_unavailable");
    if (
        invocation.status === "returned" &&
        !(
            mission.executionRuntime === "pi-durable" &&
            invocation.blockCode === "pending_operations"
        )
    ) {
        if (!(await match("adopted")))
            throw executionError("invocation_result_conflict");
        return {
            kind: invocation.blockCode
                ? ("blocked" as const)
                : !response ||
                    response.kind === "complete" ||
                    response?.kind === "completion_submission" ||
                    response?.kind === "completion_correction" ||
                    response?.kind === "completion_refusal"
                  ? ("completed" as const)
                  : ("waiting" as const),
            requestIds: invocation.requestIds ?? [],
            ...(invocation.blockCode ? { code: invocation.blockCode } : {}),
            ...(invocation.correction
                ? {
                      correction: visibleCompletionFeedback(
                          invocation.correction,
                      ),
                  }
                : {}),
        };
    }
    const retainedResponse =
        received ??
        (outputJson === undefined
            ? null
            : await retainInvocationResponse(ctx, invocation, outputJson));
    if (!retainedResponse) throw executionError("invocation_result_conflict");
    const completionStructureError =
        response?.kind === "completion_submission" ||
        response?.kind === "completion_correction" ||
        response?.kind === "completion_refusal"
            ? invocationStructureError(
                  response,
                  mission.executionRuntime === "pi-durable",
              )
            : undefined;
    const callId =
        compact?.callId ??
        (response?.kind === "completion_correction" ||
        response?.kind === "completion_refusal"
            ? response.completion.callId
            : undefined) ??
        (response?.kind === "completion_submission"
            ? response.call?.callId
            : undefined);
    const returned = {
        status: "returned" as const,
        outputJson: retainedResponse.json,
        outputTextId: retainedResponse.textId,
        ...(callId && !completionStructureError
            ? { nativeCompletion: { callId, responseHash } }
            : {}),
        blockCode: undefined,
        ...(await retainInvocationRawOutput(
            ctx,
            invocation,
            args.rawOutputJson,
        )),
        completedAt: Date.now(),
    };
    const block = async (
        code: string,
        terminal = false,
        correction?: import("convex/values").Infer<
            typeof completionFeedbackValidator
        >,
    ) => {
        await ctx.db.patch(invocation._id, { blockCode: code });
        // Domain completion can discover pending work after the generic notes preparation.
        if (
            code === "pending_operations" &&
            mission.executionRuntime === "pi-durable"
        )
            await ctx.db.patch(mission._id, {
                workingNotes: mission.workingNotes,
            });
        if (terminal)
            await ctx.db.patch(mission._id, {
                status: "blocked",
                blockCode: code,
            });
        const observed = await invocationEventObservation(
            ctx,
            invocation,
            observation,
            args.rawOutputJson,
        );
        await recordMissionEvent(ctx, mission, {
            ...observed,
            observation: {
                ...observed.observation,
                ...(correction
                    ? { correction: visibleCompletionFeedback(correction) }
                    : {}),
            },
            kind: "invocation_refused",
            cause: invocation.taskKey,
            invocationId: invocation._id,
            code,
        });
        return { kind: "blocked" as const, requestIds: [], code };
    };
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    const rejectCompletionCorrection = async (code: string) => {
        await ctx.db.patch(mission._id, {
            workingNotes: mission.workingNotes,
        });
        return block(code, true);
    };
    const correctCompletion = async (
        feedback: Infer<typeof completionFeedbackValidator>,
    ) => {
        if (
            new TextEncoder().encode(JSON.stringify(feedback)).length >
            MAX_OPERATION_RESULT_BYTES
        )
            return rejectCompletionCorrection("operation_result_capacity");
        if (!validate(completionFeedbackValidator, feedback, { db: ctx.db }))
            return rejectCompletionCorrection("operation_contract_invalid");
        if (definition.completionTransport === "native_tool") {
            try {
                renderCompletionToolRefusal(
                    "completion_correction_required",
                    feedback,
                );
            } catch (error) {
                if (executionFailureCode(error) !== "operation_result_capacity")
                    throw error;
                return rejectCompletionCorrection("operation_result_capacity");
            }
        }
        const { noProgressTurns, recoveryRead } = invocationProgressSettlement(
            mission,
            invocation,
            [],
            true,
        );
        await ctx.db.patch(invocation._id, {
            correction: feedback,
        });
        await retainTurnNote(
            ctx,
            mission,
            { ...invocation, ...returned },
            feedback.code,
        );
        await ctx.db.patch(mission._id, {
            workingNotes: mission.workingNotes,
            lastSettledInvocationId: invocation._id,
            noProgressTurns,
            recoveryRead,
            status: "ready",
            blockCode: undefined,
        });
        const refused = await block(
            "completion_correction_required",
            false,
            feedback,
        );
        return { ...refused, correction: visibleCompletionFeedback(feedback) };
    };
    const receipt = invocation.providerCallId
        ? await ctx.db.get(invocation.providerCallId)
        : null;
    try {
        await requireMissionAuthority(
            ctx,
            mission._id,
            args.expectedGeneration,
        );
        if (receipt) await requireQualificationResultDeadline(ctx, receipt);
    } catch (error) {
        const code = executionFailureCode(error);
        if (!code) throw error;
        try {
            await requireMissionObservationAuthority(
                ctx,
                mission._id,
                args.expectedGeneration,
            );
        } catch (observationError) {
            if (!executionFailureCode(observationError)) throw observationError;
            await ctx.db.patch(invocation._id, returned);
        }
        return block(code);
    }
    await ctx.db.patch(invocation._id, returned);
    try {
        await requireInstructionVersion(
            ctx,
            mission,
            invocation.instructionVersion,
        );
    } catch (error) {
        const code = executionFailureCode(error);
        if (!code) throw error;
        return block(code);
    }
    if (
        hasReceivedResponse(invocation) &&
        !canAdoptRetainedResponse(mission, invocation)
    )
        return block("retained_response_not_reusable", true);
    if (response?.kind === "blocked") {
        if (
            response.code === "invalid_output" &&
            receipt?.invocationId === invocation._id &&
            receipt.status === "failed" &&
            receipt.dispatchOutcome === "response_received" &&
            receipt.errorCode === "invalid_output" &&
            receipt.diagnostic?.reason === "invalid_output"
        )
            return correctCompletion({
                code: "invalid_output",
                issues: [
                    {
                        path: "",
                        expected:
                            "A single JSON completion object matching the declared schema, without surrounding prose or Markdown fences.",
                    },
                ],
            });
        // A confirmed transient provider failure leaves the Pi run to its bounded durable retry; exhaustion blocks through the worker.
        const transientRetry =
            mission.executionRuntime === "pi-durable" &&
            response.code === "transport_unavailable" &&
            receipt?.invocationId === invocation._id &&
            receipt.status === "failed" &&
            receipt.dispatchOutcome === "response_received" &&
            receipt.retryable === true;
        return block(response.code, !transientRetry);
    }
    if (invocation.provenance === "live") {
        if (
            receipt?.status !== "succeeded" ||
            receipt.invocationId !== invocation._id ||
            receipt.dispatchOutcome !== "response_received"
        )
            return block("provider_receipt_required", true);
    }
    const recordCompleted = async (completed: typeof observation) => {
        await recordMissionEvent(ctx, mission, {
            ...(await invocationEventObservation(
                ctx,
                invocation,
                completed,
                args.rawOutputJson,
            )),
            historySource: "material",
            kind: "mission_completed",
            cause: invocation.taskKey,
            invocationId: invocation._id,
        });
    };
    const correctPreparedWording = async () => {
        if (
            !args.correctionWording ||
            !definition.preparedCompletion?.correction
        )
            throw executionError("invocation_result_invalid");
        const wording = await readPreparedTurnWording(
            ctx,
            mission,
            args.correctionWording,
        );
        if (!wording) return block("mission_context_changed");
        const correction = await definition.preparedCompletion.correction(
            ctx,
            mission,
            wording,
        );
        return correction.kind === "correct"
            ? correctCompletion(correction.feedback)
            : block(correction.code);
    };
    if (
        response?.kind === "completion_correction" ||
        response?.kind === "completion_refusal"
    ) {
        if (response.completion.responseHash !== responseHash)
            throw executionError("invocation_result_conflict");
        if (
            callId !== undefined &&
            (definition.completionTransport !== "native_tool" ||
                callId.length < 1 ||
                callId.length > 160)
        )
            return block("invalid_tool_correlation", true);
        const notes = resolveWorkingNotes(
            mission.workingNotes,
            response.completion.workingNotes,
        );
        if (!callId && (response.completion.workingNotesOversized || !notes.ok))
            return block("working_memory_capacity", true);
        if (await hasOutstandingOperations(ctx, mission._id))
            return block("pending_operations");
        if (response.completion.workingNotesOversized || !notes.ok)
            return block("working_memory_capacity", true);
        await ctx.db.patch(mission._id, { workingNotes: notes.notes });
        if (response.kind === "completion_refusal") return block(response.code);
        return correctPreparedWording();
    }
    if (!response) {
        if (
            !compact ||
            (!preparedResult &&
                (!prepared ||
                    !mission.conversationTurnId ||
                    !definition.preparedCompletion)) ||
            (preparedResult && !definition.preparedResult)
        )
            throw executionError("invocation_result_invalid");
        if (
            callId !== undefined &&
            (definition.completionTransport !== "native_tool" ||
                callId.length < 1 ||
                callId.length > 160)
        )
            return block("invalid_tool_correlation", true);
        const notes = resolveWorkingNotes(
            mission.workingNotes,
            compact.workingNotes,
        );
        const notesFit = !compact.workingNotesOversized && notes.ok;
        if (!callId && !notesFit) return block("working_memory_capacity", true);
        if (await hasOutstandingOperations(ctx, mission._id))
            return block("pending_operations");
        if (!notesFit) return block("working_memory_capacity", true);
        if (preparedResult) {
            const text = await completeRetainedText(ctx, preparedResult.textId);
            if (
                preparedResult.inputHash !== admittedInputHash(invocation) ||
                text.key !==
                    preparedResultKey(
                        invocation._id,
                        preparedResult.inputHash,
                        responseHash,
                        sha256Hex(stableStringify(preparedResult.proposal)),
                        text.contentHash,
                    )
            )
                throw executionError("invocation_result_invalid");
            const admitted =
                invocation.sourcesCompletionAdmission ??
                invocation.workbenchCompletionAdmission;
            if (!admitted) return block("mission_context_changed");
            await ctx.db.patch(mission._id, { workingNotes: notes.notes });
            const completion = await definition.complete(
                ctx,
                mission,
                preparedResult.proposal,
                admitted,
                invocation,
                undefined,
                text.contentHash,
            );
            if (completion.kind === "correct")
                return correctCompletion(completion.feedback);
            if (completion.kind === "continue")
                return block("mission_context_changed");
            if (completion.kind === "blocked") return block(completion.code);
            if (
                !validate(definition.resultValidator, completion.result, {
                    db: ctx.db,
                })
            )
                return block("invalid_completion", true);
            await ctx.db.patch(mission._id, {
                status: "completed",
                ...(await missionResultPatch(
                    ctx,
                    mission,
                    completion.result,
                    undefined,
                    text,
                )),
            });
            await recordCompleted(observation);
            return { kind: "completed", requestIds: [] };
        }
        if (!prepared || !definition.preparedCompletion)
            throw executionError("invocation_result_invalid");
        const instructionTexts = new Map<
            Id<"agentMessageDeliveries">,
            string
        >();
        const candidate = await resolvePreparedReply(
            ctx,
            invocation,
            mission,
            prepared,
            responseHash,
            instructionTexts,
        );
        if (!candidate) return block("mission_context_changed");
        await ctx.db.patch(mission._id, { workingNotes: notes.notes });
        const result = await candidate.adopt(
            ctx,
            invocation,
            prepared.reviewDraft,
            prepared.exactFactsRevision,
        );
        if (result.kind === "correct")
            return correctCompletion(result.feedback);
        if (result.kind === "continue") return block("mission_context_changed");
        if (result.kind === "blocked") return block(result.code);
        const publication = await publishTurn(
            ctx,
            mission,
            candidate.text,
            invocation.instructionVersion,
        );
        if (!publication.bodyTextId)
            throw executionError("publication_conflict");
        await ctx.db.patch(mission._id, {
            status: "completed",
            ...textualMissionOutcomePatch(
                definition.preparedCompletion.outcomeKind,
                publication.bodyTextId,
                publication.contentHash,
            ),
        });
        await recordCompleted(observation);
        return { kind: "completed", requestIds: [] };
    }
    const isCompletion =
        response.kind === "complete" ||
        response.kind === "completion_submission";
    if (response.kind === "completion_submission") {
        if (definition.completionTransport !== "native_tool")
            return block("invalid_output", true);
        if (completionStructureError)
            return block(completionStructureError, true);
    }
    const awaitingOperations =
        isCompletion && (await hasOutstandingOperations(ctx, mission._id));
    const admission = isCompletion
        ? (invocation.workbenchCompletionAdmission ??
          invocation.sourcesCompletionAdmission)
        : (invocation.workbenchOperationAdmission ??
          invocation.sourcesOperationAdmission);
    const snapshot: unknown = !["workbench_v1", "sources_v1"].includes(
        definition.id,
    )
        ? undefined
        : (admission ?? JSON.parse(admittedInputJson(invocation)));
    if (
        response.kind === "complete" ||
        response.kind === "completion_submission"
    ) {
        if (response.kind === "complete") {
            const resolvedNotes = resolveWorkingNotes(
                mission.workingNotes,
                response.workingNotes,
            );
            if (!resolvedNotes.ok)
                return block("working_memory_capacity", true);
            const notes = resolvedNotes.notes;
            if (
                !awaitingOperations ||
                mission.executionRuntime !== "pi-durable"
            )
                await ctx.db.patch(mission._id, { workingNotes: notes });
        }
        if (awaitingOperations) return block("pending_operations");
        let proposalValue: unknown;
        if (response.kind === "completion_submission") {
            if (response.call === null)
                return correctCompletion({
                    code: "invalid_completion",
                    issues: [
                        {
                            path: "",
                            expected: `Call ${SUBMIT_COMPLETION_TOOL} alone to submit the mission completion proposal.`,
                        },
                    ],
                });
            if ("feedback" in response.call && response.call.feedback)
                return correctCompletion(response.call.feedback);
            if ("blockCode" in response.call && response.call.blockCode)
                return block(response.call.blockCode, true);
            try {
                proposalValue = JSON.parse(response.call.inputJson ?? "");
            } catch {
                return correctCompletion({
                    code: "invalid_completion",
                    issues: [
                        {
                            path: "",
                            expected: `A single valid JSON object matching the ${SUBMIT_COMPLETION_TOOL} schema.`,
                        },
                    ],
                });
            }
        } else proposalValue = response;
        try {
            validate(definition.completionValidator, proposalValue, {
                db: ctx.db,
                throw: true,
            });
        } catch (error) {
            if (!(error instanceof ValidationError)) throw error;
            return correctCompletion({
                code: "invalid_completion",
                issues: operationInputFeedback(
                    definition.completionValidator,
                    error,
                    proposalValue,
                    ctx.db,
                ),
            });
        }
        const preparedText = prepared
            ? await resolvePreparedReply(
                  ctx,
                  invocation,
                  mission,
                  prepared,
                  responseHash,
              )
            : undefined;
        if (prepared && !preparedText) return block("mission_context_changed");
        const proposal = proposalValue as AgentCompletion;
        if (response.kind === "completion_submission") {
            const resolvedNotes = resolveWorkingNotes(
                mission.workingNotes,
                proposal.workingNotes,
            );
            if (!resolvedNotes.ok)
                return block("working_memory_capacity", true);
            const notes = resolvedNotes.notes;
            await ctx.db.patch(mission._id, { workingNotes: notes });
        }
        if (args.correctionWording) {
            return correctPreparedWording();
        }
        const completion = await definition.complete(
            ctx,
            mission,
            proposal,
            snapshot,
            invocation,
            prepared?.reviewDraft,
        );
        if (completion.kind === "correct")
            return correctCompletion(completion.feedback);
        if (completion.kind === "continue")
            return block("mission_context_changed");
        if (completion.kind === "blocked") return block(completion.code);
        if (
            !validate(definition.resultValidator, completion.result, {
                db: ctx.db,
            })
        )
            return block("invalid_completion", true);
        let publication: Awaited<ReturnType<typeof publishTurn>> | undefined;
        if (mission.conversationTurnId) {
            if (!definition.conversationReply)
                return block("conversation_reply_missing", true);
            publication = await publishTurn(
                ctx,
                mission,
                definition.conversationReply(completion.result),
                invocation.instructionVersion,
                preparedText?.text,
            );
        }
        await ctx.db.patch(mission._id, {
            status: "completed",
            ...(await missionResultPatch(
                ctx,
                mission,
                completion.result,
                publication,
            )),
        });
        await recordCompleted(observation);
        return { kind: "completed" as const, requestIds: [] };
    }
    const resolvedNotes = resolveWorkingNotes(
        mission.workingNotes,
        response.workingNotes,
    );
    if (!resolvedNotes.ok) return block("working_memory_capacity", true);
    const notes = resolvedNotes.notes;
    await ctx.db.patch(mission._id, { workingNotes: notes });
    const structureError = invocationStructureError(
        response,
        mission.executionRuntime === "pi-durable",
    );
    if (structureError) return block(structureError, true);
    const requestIds = [];
    const modelOperations = agentToolSchemas(definition, snapshot);
    if (Object.keys(modelOperations).length === 0)
        return block("operation_not_allowed", true);
    for (const request of response.requests) {
        const originalInput = args.preparedSubmission
            ? {
                  inputReference: {
                      invocationId: invocation._id,
                      responseHash,
                      callId: request.callId,
                  },
              }
            : { inputJson: request.inputJson ?? "" };
        if (
            definition.completionTransport === "native_tool" &&
            request.name === SUBMIT_COMPLETION_TOOL
        ) {
            requestIds.push(
                await persistOperationRequest(ctx, mission, {
                    invocationId: invocation._id,
                    actor: "agent",
                    cause: request.callId,
                    input: {
                        kind: "invalid" as const,
                        name: request.name,
                        ...originalInput,
                        refusalCode: "completion_must_be_sole_call",
                    },
                }),
            );
            continue;
        }
        let decoded: unknown;
        try {
            decoded =
                request.inputJson === undefined
                    ? null
                    : JSON.parse(request.inputJson);
        } catch {
            decoded = null;
        }
        let canonical = normalizeNativeHistoryInput(request.name, decoded);
        let normalizationRefusal: string | undefined =
            "refusalCode" in request ? request.refusalCode : undefined;
        let normalizationIssues:
            | { path: string; expected: string }[]
            | undefined;
        if (definition.normalizeOperationInput) {
            const operation = modelOperations[request.name];
            if (
                !operation ||
                !validate(operation.inputValidator, decoded, { db: ctx.db })
            )
                canonical = null;
            else {
                try {
                    canonical = definition.normalizeOperationInput(
                        request.name,
                        canonical as Record<string, unknown>,
                        snapshot,
                    );
                } catch (error) {
                    const code = executionFailureCode(error);
                    if (!code) throw error;
                    normalizationRefusal = code;
                    normalizationIssues = executionFailureIssues(error);
                    canonical = null;
                }
            }
        }
        const input =
            canonical &&
            typeof canonical === "object" &&
            !Array.isArray(canonical) &&
            !("kind" in canonical)
                ? { ...canonical, kind: request.name }
                : null;
        let issues: { path: string; expected: string }[] | undefined =
            normalizationIssues ??
            ("issues" in request || "validation" in request
                ? refusalIssues(request)
                : undefined);
        const operation = modelOperations[request.name];
        let fieldsValid = !!operation;
        if (operation && request.inputJson !== undefined) {
            try {
                validate(operation.inputValidator, decoded, {
                    db: ctx.db,
                    throw: true,
                });
            } catch (error) {
                if (!(error instanceof ValidationError)) throw error;
                fieldsValid = false;
                issues = operationInputFeedback(
                    operation.inputValidator,
                    error,
                    decoded,
                    ctx.db,
                );
            }
        }
        const valid =
            request.inputJson !== undefined &&
            fieldsValid &&
            validate(operationInputValidator, input, { db: ctx.db });
        requestIds.push(
            await persistOperationRequest(ctx, mission, {
                invocationId: invocation._id,
                actor: "agent",
                cause: request.callId,
                input: valid
                    ? input
                    : {
                          kind: "invalid" as const,
                          name: request.name,
                          ...originalInput,
                          ...(normalizationRefusal
                              ? { refusalCode: normalizationRefusal }
                              : {}),
                          ...(issues?.length ? { issues } : {}),
                      },
            }),
        );
    }
    await ctx.db.patch(invocation._id, {
        requestIds,
        ...(mission.executionRuntime === "pi-durable"
            ? {
                  nativeOperations: {
                      responseHash,
                      calls: response.requests.map((request) => ({
                          callId: request.callId,
                          ...(request.name === SUBMIT_COMPLETION_TOOL
                              ? { completion: true as const }
                              : {}),
                      })),
                  },
              }
            : {}),
    });
    await ctx.db.patch(mission._id, { status: "waiting" });
    // Prose beside operations is not shown; the application describes the steps itself.
    await clearReplyPreview(ctx, mission, invocation._id);
    await recordMissionEvent(ctx, mission, {
        ...(await invocationEventObservation(
            ctx,
            invocation,
            observation,
            retainedResponse.textId ? undefined : args.rawOutputJson,
            retainedResponse.textId ? responseHash : undefined,
        )),
        kind: "invocation_returned",
        cause: invocation.taskKey,
        invocationId: invocation._id,
    });
    return { kind: "waiting" as const, requestIds };
}

/** Record each invocation's progress and restoration once; admission owns execution limits. */
export function invocationProgressSettlement(
    mission: Doc<"agentMissions">,
    invocation: Doc<"agentInvocations">,
    requests: Doc<"agentOperationRequests">[],
    rejectedCompletion = false,
) {
    if (mission.lastSettledInvocationId === invocation._id)
        return {
            noProgressTurns: mission.noProgressTurns,
            recoveryRead: mission.recoveryRead,
        };
    if (mission.progressKeys.length > (invocation.progressCount ?? 0))
        return { noProgressTurns: 0, recoveryRead: undefined };
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    const consultedContext =
        requests.length > 0 &&
        requests.every(
            (request) =>
                request.outcome?.kind === "success" &&
                !request.adoptionRefusalCode &&
                request.invocationId === invocation._id &&
                definition.operations[request.input.kind]?.contextRead,
        );
    const restored =
        !!mission.recoveryRead &&
        !mission.recoveryRead.restorationInvocationId &&
        requests.length > 0 &&
        requests.every(
            (request) =>
                request.outcome?.kind === "success" &&
                !request.adoptionRefusalCode &&
                ((request.historyRead &&
                    request.historyRead.restorable !== false &&
                    request.historyRead.fragmentIds.length > 0) ||
                    (definition.operations[request.input.kind]?.materialRead &&
                        operationProgressKeys(request.outcome).length > 0)),
        );
    const refusal =
        rejectedCompletion ||
        requests.some(
            (request) =>
                request.outcome?.kind === "refused" ||
                request.outcome?.kind === "unavailable",
        );
    const recoveryRead =
        restored && mission.recoveryRead
            ? {
                  ...mission.recoveryRead,
                  restorationInvocationId: invocation._id,
              }
            : (mission.recoveryRead ??
              (refusal ? { refusalInvocationId: invocation._id } : undefined));
    const noProgressTurns =
        mission.noProgressTurns + (restored || consultedContext ? 0 : 1);
    return {
        noProgressTurns,
        recoveryRead,
    };
}
