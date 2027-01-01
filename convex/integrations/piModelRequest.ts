"use node";

import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { SPENDING_LIMIT_REACHED } from "@convex/domain/spendingLimit";
import type { AgentDefinition } from "@convex/execution/agentDefinition";
import {
    executionError,
    executionFailureCode,
    persistedExecutionError,
} from "@convex/execution/errors";
import type { RetainedInvocation } from "@convex/execution/invocationLifecycle";
import { RELINQUISHED_CALL } from "@convex/execution/journalReads";
import { generationInterruption } from "@convex/execution/missionData";
import {
    type AssistantMessage,
    type AssistantMessageEvent,
    createAssistantMessageEventStream,
    fauxAssistantMessage,
    type Model,
    type Provider,
    type SimpleStreamOptions,
    type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { Harness } from "@earendil-works/pi-durable";
import type { createPiGeneration } from "./piGeneration";
import {
    preparePiReply,
    preparePiResult,
    preparePiSubmission,
    recoverPiInvocationBody,
} from "./piInvocation";
import type { createPiRetainedOperations } from "./piRetainedOperations";
import type { PiSlice } from "./piSlice";
import type { PiConvexStorage } from "./piStorage";
import type { createPiTurnPreparation } from "./piTurnPreparation";

type InvocationArgs = {
    invocationId: Id<"agentInvocations">;
    expectedGeneration: number;
};

/** A phase either ends the request with `answer`, or hands its values to the next one. */
type Answer = { answer: AssistantMessage };

/** What admission hands to recovery, generation and adoption. */
type Admitted = {
    invocationArgs: InvocationArgs;
    retained: RetainedInvocation;
    retainedResponseJson: string | undefined;
};

/** A completion the application refused: decides whether Pi may see the reply or the request fails. */
function refusedAdoption(
    adopted: { code?: string; correction?: unknown },
    currentResponse: { kind?: string; call?: unknown },
    message: AssistantMessage,
    requireContinuation: () => void,
): AssistantMessage {
    if (adopted.code === "pending_operations")
        throw executionError("pi_slice_complete");
    const isToolCompletion =
        currentResponse.kind === "completion_submission" &&
        currentResponse.call !== null;
    if (
        isToolCompletion &&
        [
            "completion_correction_required",
            "mission_context_changed",
            "stale_instructions",
        ].includes(adopted.code ?? "")
    )
        return message;
    if (
        adopted.code === "completion_correction_required" &&
        "correction" in adopted &&
        adopted.correction
    ) {
        requireContinuation();
        return message;
    }
    if (adopted.code === "mission_context_changed") {
        requireContinuation();
        return message;
    }
    // An attempt refused before dispatch has no model output; an error turn would end the loop before onYield resumes with the newer instructions.
    if (adopted.code === "stale_instructions")
        return message.stopReason === "error"
            ? fauxAssistantMessage([])
            : message;
    // A confirmed transient provider failure returns Pi's error turn so its bounded durable retry decides.
    if (
        adopted.code === "transport_unavailable" &&
        message.stopReason === "error"
    )
        return message;
    throw persistedExecutionError(adopted.code, "continuation_unavailable");
}

/** One model request for Pi, from admission to adoption. */
export function createPiModelRequest({
    ctx,
    args,
    definition,
    terminal,
    simulated,
    storage,
    piLease,
    slice,
    harness,
    turn,
    operations,
    generation,
}: {
    ctx: ActionCtx;
    args: { missionId: Id<"agentMissions">; expectedGeneration: number };
    definition: AgentDefinition;
    terminal: boolean;
    simulated: boolean;
    storage: PiConvexStorage;
    piLease: Pick<
        NonNullable<PiConvexStorage["lease"]>,
        "sessionId" | "writer" | "epoch"
    >;
    slice: PiSlice;
    /** Read on use: the harness is opened with the provider this owner builds. */
    harness: () => Harness;
    turn: ReturnType<typeof createPiTurnPreparation>;
    operations: Pick<ReturnType<typeof createPiRetainedOperations>, "drain">;
    generation: Pick<ReturnType<typeof createPiGeneration>, "generate">;
}) {
    const { context } = slice;
    const sessionScopedInvocations =
        definition.nativeConversation ||
        definition.completionTransport === "native_tool";
    let publicInvocation:
        | { invocationId: Id<"agentInvocations">; afterSequence: number }
        | undefined;

    /** The identity under which a Pi task attempt is admitted, stable across workers. */
    const taskKeyOf = (taskId: unknown, attempt: unknown, cutoff: unknown) =>
        `pi:${taskId}:${attempt}:${cutoff}`;

    async function identify() {
        if (slice.isOver()) throw executionError("pi_slice_complete");
        const inspection = await harness().inspect(context);
        const task = inspection.tasks.find(
            (t) =>
                t.state.kind === "running" &&
                (t.record.kind === "pi.generation" ||
                    t.record.kind === "pi.compaction"),
        );
        if (!task) throw executionError("pi_request_task_unavailable");
        const auxiliary = task.record.kind === "pi.compaction";
        if (
            simulated &&
            !auxiliary &&
            (await ctx.runQuery(
                internal.execution.piControlReads.simulationRepetition,
                args,
            ))
        )
            throw executionError("repetition_stop");
        const state = task.record.state;
        const checkpoint = "checkpoint" in state ? state.checkpoint : null;
        const attempt =
            checkpoint &&
            typeof checkpoint === "object" &&
            "attempt" in checkpoint
                ? checkpoint.attempt
                : 1;
        const taskKey = taskKeyOf(
            task.record.id,
            attempt,
            checkpoint &&
                typeof checkpoint === "object" &&
                "cutoff" in checkpoint
                ? checkpoint.cutoff
                : "summary",
        );
        return { task, auxiliary, checkpoint, taskKey };
    }

    /** A finished mission answers from its retained reply and never dispatches. */
    async function replayTerminal(
        taskKey: string,
    ): Promise<AssistantMessage | undefined> {
        const original =
            terminal && sessionScopedInvocations && storage.sessionId
                ? await ctx.runQuery(
                      internal.execution.piControlReads.nativeInvocation,
                      { ...args, sessionId: storage.sessionId, taskKey },
                  )
                : null;
        if (
            terminal &&
            original?.status === "returned" &&
            !original.blockCode &&
            (original.receivedOutputJson || original.receivedOutputTextId) &&
            storage.sessionId
        ) {
            const authority = {
                expectedGeneration: args.expectedGeneration,
                sessionId: storage.sessionId,
            };
            const received = await recoverPiInvocationBody(
                ctx,
                original,
                "received",
                authority,
                context.abortSignal,
            );
            const rawJson = received
                ? await recoverPiInvocationBody(
                      ctx,
                      original,
                      "raw",
                      authority,
                      context.abortSignal,
                  )
                : undefined;
            const raw = rawJson ? JSON.parse(rawJson) : null;
            if (raw?.backendOutputJson)
                return JSON.parse(raw.backendOutputJson);
        }
        return undefined;
    }

    async function admit(
        {
            task,
            auxiliary,
            checkpoint,
            taskKey,
        }: Awaited<ReturnType<typeof identify>>,
        transcript: TranscriptContext,
    ): Promise<Answer | Admitted> {
        const { prepared, preparedObservationSequence, nativeInput } =
            await turn.prepareRequest({ auxiliary, transcript, checkpoint });
        const begun = await ctx.runMutation(
            internal.execution.invocations.begin,
            {
                ...args,
                taskKey,
                piLease,
                returnInputReference: true,
                ...(prepared
                    ? {
                          preparedInputHash: prepared.inputHash,
                          preparedToolSetKey: prepared.toolSetKey,
                          preparedInstructionsHash: prepared.instructionsHash,
                          preparedSerializer: prepared.serializer,
                          preparedObservationSequence,
                      }
                    : {}),
                ...(definition.nativeConversation
                    ? {
                          piSessionId: storage.sessionId,
                          ...(!auxiliary
                              ? {
                                    nativeInput,
                                }
                              : {}),
                      }
                    : sessionScopedInvocations
                      ? {
                            piSessionId: storage.sessionId,
                        }
                      : {}),
                provenance: simulated ? "simulation" : "live",
                ...(auxiliary ? { purpose: "compaction" as const } : {}),
            },
        );
        if (begun.kind === "blocked") {
            if (begun.code === "native_input_changed")
                return { answer: turn.changedPreparation() };
            if (begun.code === RELINQUISHED_CALL) {
                turn.requireContinuation(
                    "The preceding model call ended without a confirmed result and was not sent again. Do not repeat completed operations.",
                );
                return { answer: fauxAssistantMessage([]) };
            }
            throw persistedExecutionError(begun.code, "mission_blocked");
        }
        if (begun.kind !== "ready_reference" || !begun.retained)
            throw executionError("native_state_unavailable");
        turn.admitted();
        const invocationArgs = {
            invocationId: begun.invocationId,
            expectedGeneration: args.expectedGeneration,
        };
        const retained: RetainedInvocation = begun.retained;
        const retainedResponseJson = await recoverPiInvocationBody(
            ctx,
            retained,
            "received",
            args,
            context.abortSignal,
        );
        if (
            !auxiliary &&
            task.record.restarts !== undefined &&
            !retainedResponseJson
        )
            throw executionError("attempt_outcome_unknown");
        if (
            !auxiliary &&
            !retainedResponseJson &&
            !retained.providerCallId &&
            (!retained.nativePreparation ||
                prepared?.inputHash !== begun.inputHash ||
                prepared.toolSetKey !== retained.nativePreparation.toolSetKey ||
                prepared.instructionsHash !==
                    retained.nativePreparation.instructionsHash)
        ) {
            await ctx.runMutation(internal.execution.invocations.retainOutput, {
                ...invocationArgs,
                piLease,
                responseJson: JSON.stringify({
                    kind: "blocked",
                    code: "native_input_changed",
                }),
            });
            await ctx.runMutation(
                internal.execution.piControl.retireForRepreparation,
                invocationArgs,
            );
            return { answer: turn.changedPreparation() };
        }
        publicInvocation =
            !auxiliary && definition.nativeConversation
                ? {
                      invocationId: begun.invocationId,
                      afterSequence: storage.committedSequence,
                  }
                : undefined;
        return { invocationArgs, retained, retainedResponseJson };
    }

    async function recoverOrGenerate(
        { invocationArgs, retained, retainedResponseJson }: Admitted,
        {
            auxiliary,
            model,
            transcript,
            options,
            onProgress,
        }: {
            auxiliary: boolean;
            model: Model<string>;
            transcript: TranscriptContext;
            options: SimpleStreamOptions | undefined;
            onProgress: (event: AssistantMessageEvent) => void;
        },
    ): Promise<Answer | { message: AssistantMessage }> {
        const resumableStop =
            generationInterruption(retained.blockCode) !== undefined ||
            retained.blockCode === SPENDING_LIMIT_REACHED;
        if (
            !auxiliary &&
            ["blocked", "returned"].includes(retained.status) &&
            resumableStop &&
            retainedResponseJson &&
            retained.receivedWhileAuthorized === true &&
            retained.generation !== args.expectedGeneration &&
            retained.adoptionGeneration === args.expectedGeneration
        ) {
            // Resume authorizes a new continuation, not adoption or dispatch of the refused generation.
            turn.requireContinuation(
                retained.blockCode === SPENDING_LIMIT_REACHED
                    ? "Work has resumed after the spending budget was reached. Operations refused for that reason can be requested again."
                    : "The preceding response was refused and remains recorded. Correct the response from the current required state and do not repeat completed operations.",
            );
            return { answer: fauxAssistantMessage([]) };
        }
        if (retainedResponseJson)
            return retainedReply(retained, retainedResponseJson);
        // Task identity is stable on reopen; a changed context never admits a second unknown attempt.
        if (retained.providerCallId)
            throw executionError("attempt_outcome_unknown");
        return {
            message: await generation.generate({
                invocationArgs,
                auxiliary,
                model,
                transcript,
                options,
                onProgress,
            }),
        };
    }

    /** The reply already received for this invocation, without dispatching again. */
    async function retainedReply(
        retained: RetainedInvocation,
        retainedResponseJson: string,
    ): Promise<Answer | { message: AssistantMessage }> {
        const response = JSON.parse(retainedResponseJson);
        if (
            response.kind === "blocked" &&
            response.code === "native_input_changed" &&
            retained.blockCode === "native_input_changed"
        )
            // A retired preparation ends the request: there is no reply to adopt.
            return { answer: turn.changedPreparation() };
        if (response.kind === "blocked" && response.code !== "context_capacity")
            throw executionError(response.code);
        const rawJson = await recoverPiInvocationBody(
            ctx,
            retained,
            "raw",
            args,
            context.abortSignal,
        );
        const raw = rawJson ? JSON.parse(rawJson) : null;
        const message: AssistantMessage | undefined = raw?.backendOutputJson
            ? JSON.parse(raw.backendOutputJson)
            : undefined;
        if (!message) throw executionError("retained_response_invalid");
        return { message };
    }

    async function adopt(
        invocationArgs: InvocationArgs,
        message: AssistantMessage,
        auxiliary: boolean,
    ): Promise<AssistantMessage> {
        await operations.drain();
        const current = await ctx.runQuery(
            internal.execution.piControlReads.invocation,
            invocationArgs,
        );
        const responseJson = await recoverPiInvocationBody(
            ctx,
            current,
            "received",
            args,
            context.abortSignal,
        );
        if (!responseJson || !message)
            throw executionError("retained_response_invalid");
        const currentResponse = JSON.parse(responseJson);
        const refusalCode = currentResponse.code;
        if (
            ["context_capacity", "native_input_changed"].includes(
                refusalCode,
            ) &&
            message.stopReason === "error"
        ) {
            await ctx.runMutation(
                internal.execution.piControl.retireForRepreparation,
                invocationArgs,
            );
            if (refusalCode === "native_input_changed") {
                return turn.changedPreparation();
            }
            return message;
        }
        if (auxiliary) {
            await ctx.runMutation(
                internal.execution.piControl.finishAuxiliary,
                {
                    ...invocationArgs,
                    recovered: {
                        responseHash: sha256Hex(responseJson),
                        refusalCode:
                            currentResponse.kind === "blocked"
                                ? currentResponse.code
                                : undefined,
                    },
                },
            );
        } else {
            const resultPreparation = await preparePiResult(
                ctx,
                invocationArgs,
                currentResponse,
                responseJson,
                definition,
                context.abortSignal,
            );
            const preparedResult = resultPreparation?.preparedResult;
            const replyPreparation = await preparePiReply(
                ctx,
                invocationArgs,
                currentResponse,
                responseJson,
                definition,
                context.abortSignal,
            );
            const preparedReply =
                replyPreparation && "textId" in replyPreparation
                    ? replyPreparation
                    : undefined;
            const useReference =
                preparedResult ||
                (preparedReply &&
                    (definition.id === "conversation_validation_v1" ||
                        current.workbenchCompletionAdmission));
            const preparedSubmission = useReference
                ? undefined
                : (resultPreparation?.refusal ??
                  (replyPreparation && "correctionWording" in replyPreparation
                      ? {
                            responseHash: sha256Hex(responseJson),
                            response: {
                                kind: "completion_correction" as const,
                                completion: replyPreparation.completion,
                            },
                        }
                      : preparePiSubmission(
                            currentResponse,
                            responseJson,
                            definition,
                            current.workbenchOperationAdmission ??
                                current.sourcesOperationAdmission ??
                                (current.inputJson
                                    ? JSON.parse(current.inputJson)
                                    : undefined),
                        )));
            const adopted = await ctx.runMutation(
                internal.execution.invocations.finish,
                {
                    ...invocationArgs,
                    ...(useReference
                        ? {}
                        : preparedSubmission
                          ? { preparedSubmission }
                          : { response: currentResponse }),
                    ...(preparedReply ? { preparedReply } : {}),
                    ...(preparedResult ? { preparedResult } : {}),
                    ...(replyPreparation &&
                    "correctionWording" in replyPreparation
                        ? {
                              correctionWording:
                                  replyPreparation.correctionWording,
                          }
                        : {}),
                },
            );
            if (adopted.kind === "blocked")
                return refusedAdoption(
                    adopted,
                    currentResponse,
                    message,
                    turn.requireContinuation,
                );
        }
        return message;
    }

    async function request(
        model: Model<string>,
        transcript: TranscriptContext,
        options: SimpleStreamOptions | undefined,
        onProgress: (event: AssistantMessageEvent) => void,
    ): Promise<AssistantMessage> {
        const identity = await identify();
        const replayed = await replayTerminal(identity.taskKey);
        if (replayed !== undefined) return replayed;
        if (terminal) throw executionError("pi_terminal_dispatch_forbidden");
        const admitted = await admit(identity, transcript);
        if ("answer" in admitted) return admitted.answer;
        const received = await recoverOrGenerate(admitted, {
            auxiliary: identity.auxiliary,
            model,
            transcript,
            options,
            onProgress,
        });
        if ("answer" in received) return received.answer;
        return adopt(
            admitted.invocationArgs,
            received.message,
            identity.auxiliary,
        );
    }

    function guarded(
        model: Model<string>,
        transcript: TranscriptContext,
        options?: SimpleStreamOptions,
    ) {
        const stream = createAssistantMessageEventStream();
        void request(model, transcript, options, (event) =>
            stream.push(event),
        ).then(
            (message) => stream.end(message),
            (error) => {
                slice.stop(error);
                const end = () =>
                    stream.end(
                        fauxAssistantMessage([], {
                            stopReason: "error",
                            errorMessage: "execution_interrupted",
                        }),
                    );
                if (
                    executionFailureCode(error) === "pi_slice_complete" &&
                    options?.signal &&
                    !options.signal.aborted
                ) {
                    // Close the native task before ending the stream: a planned yield
                    // must retain its checkpoint, not commit a terminal model error.
                    options.signal.addEventListener("abort", end, {
                        once: true,
                    });
                } else end();
            },
        );
        return stream;
    }

    return {
        /** `base` with every generation run through this request. */
        provider(base: Provider, maxRetries: number): Provider {
            return {
                ...base,
                streamSimple: guarded,
                stream: (m, t, o) => {
                    const toolChoice =
                        o && "toolChoice" in o ? o.toolChoice : undefined;
                    if (
                        toolChoice !== undefined &&
                        toolChoice !== "auto" &&
                        toolChoice !== "none"
                    )
                        throw executionError("unsupported_native_tool_choice");
                    return guarded(m, t, { ...o, toolChoice, maxRetries });
                },
            };
        },
        /** Whether this attempt can be answered without sending its request. */
        async hasRetainedResponse(
            taskId: unknown,
            attempt: number,
            cutoff: unknown,
        ): Promise<boolean> {
            if (!storage.sessionId) return false;
            const invocation = await ctx.runQuery(
                internal.execution.piControlReads.nativeInvocation,
                {
                    ...args,
                    sessionId: storage.sessionId,
                    taskKey: taskKeyOf(taskId, attempt, cutoff),
                    ...(!sessionScopedInvocations
                        ? { missionScoped: true as const }
                        : {}),
                },
            );
            // A relinquished call is answered locally, without sending its request again.
            return Boolean(
                invocation?.receivedOutputJson ||
                    invocation?.receivedOutputTextId ||
                    invocation?.blockCode === RELINQUISHED_CALL,
            );
        },
        /** The reply currently generated for the analyst, if any. */
        generating: () => publicInvocation,
    };
}
