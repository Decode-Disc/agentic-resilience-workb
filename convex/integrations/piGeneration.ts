"use node";

import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { isTransientProviderHttpStatus } from "@convex/domain/sourcePreparationAuthority";
import {
    type AgentDefinition,
    SUBMIT_COMPLETION_TOOL,
} from "@convex/execution/agentDefinition";
import {
    executionError,
    executionFailureCode,
    persistedExecutionError,
    protectedDiagnostic,
} from "@convex/execution/errors";
import type { AgentGenerationBackend } from "@convex/execution/executionProtocol";
import { invokeControlledGeneration } from "@convex/execution/invokeAgentModel";
import { retainProviderReasoning } from "@convex/execution/observedReply";
import { resolveGenerationAuthority } from "@convex/resourcePolicy";
import {
    type AssistantMessage,
    type AssistantMessageEvent,
    type FauxProviderHandle,
    fauxAssistantMessage,
    fauxText,
    fauxToolCall,
    type Model,
    type Provider,
    type SimpleStreamOptions,
    type TranscriptContext,
} from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import type { FunctionReturnType } from "convex/server";
import {
    preparePiModelPayload,
    preparePiSimulationRequest,
} from "./modelInput";
import type { modelCallSettings } from "./modelRouting";
import {
    createBoundedModelFetch,
    generationObservation,
    readReportedCost,
} from "./modelTransport";
import { visiblePiProgress } from "./piModelAdapter";
import type { PiSlice } from "./piSlice";
import type { PiConvexStorage } from "./piStorage";
import {
    createPiToolArgumentsCapture,
    piReasoningDelta,
} from "./piToolArguments";

type MissionScope = {
    missionId: Id<"agentMissions">;
    expectedGeneration: number;
};

/** The provider this mission is pinned to; `simulation` replaces the network with a scripted reply. */
export type PiModelConnection = {
    base: Provider;
    simulation: FauxProviderHandle | undefined;
    route: Parameters<typeof preparePiModelPayload>[1] | undefined;
    settings: ReturnType<typeof modelCallSettings>["generation"];
};

type ToolArguments = Map<
    string,
    ReturnType<ReturnType<typeof createPiToolArgumentsCapture>["forCall"]>
>;

/** The scripted reply that stands for the provider's answer in a simulation. */
function simulatedReply(
    response:
        | FunctionReturnType<typeof internal.execution.simulation.invoke>
        | undefined,
    {
        auxiliary,
        definition,
        invocationId,
    }: {
        auxiliary: boolean;
        definition: AgentDefinition;
        invocationId: Id<"agentInvocations">;
    },
) {
    return response?.kind === "operations"
        ? fauxAssistantMessage(
              response.requests.map((r) =>
                  fauxToolCall(r.name, JSON.parse(r.inputJson), {
                      id: r.callId,
                  }),
              ),
              { stopReason: "toolUse" },
          )
        : !auxiliary &&
            definition.completionTransport === "native_tool" &&
            response?.kind === "complete"
          ? fauxAssistantMessage(
                [
                    fauxToolCall(SUBMIT_COMPLETION_TOOL, response, {
                        id: `sim-complete:${invocationId}`,
                    }),
                ],
                { stopReason: "toolUse" },
            )
          : fauxAssistantMessage(
                fauxText(
                    auxiliary
                        ? "Working summary only. Retrieve exact prior entries; required state is supplied separately."
                        : definition.textCompletion &&
                            response?.kind === "complete" &&
                            "text" in response
                          ? response.text
                          : JSON.stringify(response),
                ),
            );
}

/** Sends provider requests through the qualification relay when this mission is bound to one. */
function relayedFetch({
    ctx,
    args,
    invocationId,
    onNotDispatched,
}: {
    ctx: ActionCtx;
    args: MissionScope;
    invocationId: Id<"agentInvocations">;
    onNotDispatched: (correlation: string) => Promise<void>;
}): typeof fetch {
    return async (input, init) => {
        const relay = await ctx.runQuery(
            internal.execution.fixtures.workbenchRelay,
            args,
        );
        if (!relay) return fetch(input, init);
        const request = new Request(input, init);
        if (request.url !== "https://openrouter.ai/api/v1/chat/completions")
            throw executionError("evaluation_dossier_not_authorized");
        request.headers.delete("authorization");
        request.headers.set("x-workbench-fixture", relay.fixtureKey);
        const body = await request.text();
        const correlation = JSON.stringify({
            invocationId,
            generation: args.expectedGeneration,
            bodyHash: sha256Hex(body),
        });
        request.headers.set("x-workbench-relay-dispatch", correlation);
        const response = await fetch(`${relay.origin}/chat/completions`, {
            method: request.method,
            headers: Object.fromEntries(request.headers),
            body,
            signal: request.signal,
            redirect: "error",
        });
        if (
            response.status === 400 &&
            response.headers.get("x-workbench-relay-not-dispatched") ===
                correlation
        ) {
            await onNotDispatched(correlation);
        }
        return response;
    };
}

/** Names why a provider stream ended without a confirmed result. */
function interruptedStreamCause(
    received: AssistantMessage,
    responseTooLarge: boolean,
    signal: AbortSignal,
) {
    const cause = new Error(
        received.errorMessage ??
            "Native generation ended without a confirmed result",
    );
    if (responseTooLarge) {
        cause.name = "ResponseCapacityError";
        cause.message = `Provider response exceeded its byte bound: ${cause.message}`;
    } else if (signal.aborted) {
        const reason: unknown = signal.reason;
        if (reason && typeof reason === "object") {
            if ("name" in reason && typeof reason.name === "string")
                cause.name = reason.name;
            if ("message" in reason && typeof reason.message === "string")
                cause.message = `${reason.message}: ${cause.message}`;
        }
    }
    return cause;
}

/** The reply as Pi retains it: known fields only, with error text Pi can classify. */
function sanitizedMessage(
    received: AssistantMessage,
    toolArguments: ToolArguments,
    httpStatus: number | undefined,
): AssistantMessage {
    return {
        role: "assistant",
        api: received.api,
        model: received.model,
        ...(received.responseModel
            ? { responseModel: received.responseModel }
            : {}),
        provider: received.provider,
        timestamp: received.timestamp,
        usage: received.usage,
        stopReason: received.stopReason,
        ...(received.rawStopReason
            ? { rawStopReason: received.rawStopReason }
            : {}),
        content: received.content.flatMap<AssistantMessage["content"][number]>(
            (c) => {
                if (c.type === "text") return [{ type: "text", text: c.text }];
                if (c.type === "thinking")
                    return [
                        {
                            type: "thinking",
                            thinking: c.thinking,
                            ...(c.thinkingSignature !== undefined
                                ? {
                                      thinkingSignature: c.thinkingSignature,
                                  }
                                : {}),
                            ...(c.redacted !== undefined
                                ? { redacted: c.redacted }
                                : {}),
                        },
                    ];
                if (c.type !== "toolCall") return [];
                const argumentsError =
                    toolArguments.get(c.id)?.argumentsError ?? c.argumentsError;
                return [
                    {
                        type: "toolCall",
                        id: c.id,
                        name: c.name,
                        arguments: c.arguments,
                        ...(argumentsError ? { argumentsError } : {}),
                        ...(c.namespace ? { namespace: c.namespace } : {}),
                    },
                ];
            },
        ),
        ...(received.stopReason === "error"
            ? {
                  // Pi retries only error text it classifies as transient; the confirmed status decides it here.
                  errorMessage: isContextOverflow(received)
                      ? "maximum context length exceeded"
                      : isTransientProviderHttpStatus(httpStatus)
                        ? "model_request_failed: service temporarily unavailable"
                        : "model_request_failed",
              }
            : {}),
    };
}

/** What the application records about a received response. */
function observedGeneration({
    message,
    received,
    toolArguments,
    upstreamProvider,
    reportedCost,
    transport,
}: {
    message: AssistantMessage;
    received: AssistantMessage;
    toolArguments: ToolArguments;
    upstreamProvider: string | undefined;
    reportedCost: number | undefined;
    transport: { httpStatus?: number; retryAfterAt?: number };
}) {
    const validateOriginalArguments =
        toolArguments.size > 0 &&
        [...toolArguments.values()].every((call) => call.rawArguments !== null);
    return generationObservation(
        {
            model: message.model,
            resolvedModel: received.responseModel,
            provider: upstreamProvider,
            reportedCost,
            inputTokens:
                message.usage.input +
                message.usage.cacheRead +
                message.usage.cacheWrite,
            cachedInputTokens: message.usage.cacheRead,
            outputTokens: message.usage.output,
            reasoningTokens: message.usage.reasoning,
            latencyMs: received.durationMs ?? 0,
            dispatchOutcome: "response_received",
            httpStatus: transport.httpStatus,
            retryAfterAt: transport.retryAfterAt,
            observableReplyJson: [...toolArguments.values()].every(
                (call) => call.rawArguments !== null,
            )
                ? JSON.stringify({
                      ...message,
                      content: message.content
                          .filter((c) => c.type !== "thinking")
                          .map((c) =>
                              c.type === "toolCall"
                                  ? {
                                        ...c,
                                        ...toolArguments.get(c.id),
                                    }
                                  : c,
                          ),
                  })
                : undefined,
            backendOutputJson: JSON.stringify(message),
        },
        {
            argumentsError: validateOriginalArguments
                ? undefined
                : message.content
                      .flatMap((c) =>
                          c.type === "toolCall" && c.argumentsError
                              ? [c.argumentsError]
                              : [],
                      )
                      .join("\n") || undefined,
            finishReason:
                message.stopReason === "toolUse"
                    ? "tool-calls"
                    : message.stopReason === "error" ||
                        message.stopReason === "aborted"
                      ? (received.rawStopReason ?? message.stopReason)
                      : message.stopReason,
            assistantOutput: message.content
                .flatMap((c) => (c.type === "text" ? [c.text] : []))
                .join(""),
            requests: message.content.flatMap((c) => {
                if (c.type !== "toolCall") return [];
                let inputJson = JSON.stringify(c.arguments);
                if (validateOriginalArguments) {
                    const originalCall = toolArguments.get(c.id);
                    const original = originalCall?.rawArguments;
                    if (typeof original !== "string")
                        throw executionError(
                            "native_tool_arguments_unavailable",
                        );
                    // Trim only validated JSON; invalid originals must reach canonical refusal unchanged.
                    inputJson = originalCall?.argumentsError
                        ? original
                        : original.trim();
                }
                return [{ callId: c.id, name: c.name, inputJson }];
            }),
        },
    );
}

/** Sends one admitted request to the model and records what came back. */
export function createPiGeneration({
    ctx,
    args,
    definition,
    connection: { base, simulation, route, settings },
    slice,
    piLease,
    executionDeadlineAt,
}: {
    ctx: ActionCtx;
    args: MissionScope;
    definition: AgentDefinition;
    connection: PiModelConnection;
    slice: PiSlice;
    piLease: Pick<
        NonNullable<PiConvexStorage["lease"]>,
        "sessionId" | "writer" | "epoch"
    >;
    executionDeadlineAt: number;
}) {
    const responseState: {
        responseTooLarge: boolean;
        httpStatus?: number;
        retryAfterAt?: number;
    } = { responseTooLarge: false };

    async function generate({
        invocationArgs,
        auxiliary,
        model,
        transcript,
        options,
        onProgress,
    }: {
        invocationArgs: {
            invocationId: Id<"agentInvocations">;
            expectedGeneration: number;
        };
        auxiliary: boolean;
        model: Model<string>;
        transcript: TranscriptContext;
        options: SimpleStreamOptions | undefined;
        onProgress: ((event: AssistantMessageEvent) => void) | undefined;
    }): Promise<AssistantMessage> {
        let message: AssistantMessage | undefined;
        const native: AgentGenerationBackend = {
            id: "pi-durable",
            version: 1,
            async generate(_input, lifecycle, runtime) {
                const reject = async (code: string) => {
                    message = fauxAssistantMessage([], {
                        stopReason: "error",
                        errorMessage:
                            code === "context_capacity"
                                ? "maximum context length exceeded"
                                : "model_request_failed",
                    });
                    const result = {
                        status: "failed" as const,
                        errorCode: code,
                        retryable: false,
                        dispatchOutcome: "not_dispatched" as const,
                        model: model.id,
                        provider: base.id,
                        latencyMs: 0,
                        backendOutputJson: JSON.stringify(message),
                        httpStatus: responseState.httpStatus,
                        retryAfterAt: responseState.retryAfterAt,
                    };
                    await lifecycle.observe(result);
                    return result;
                };
                const expandedMessages = auxiliary
                    ? definition.compactionInstructions
                        ? [
                              {
                                  role: "system" as const,
                                  content: definition.compactionInstructions,
                                  timestamp: Date.now(),
                              },
                              ...transcript.messages,
                          ]
                        : transcript.messages
                    : transcript.messages;
                const simulationRequest = simulation
                    ? preparePiSimulationRequest(expandedMessages)
                    : undefined;
                const messages =
                    simulationRequest?.messages ?? expandedMessages;
                if (simulation && simulationRequest) {
                    await lifecycle.beforeDispatch(simulationRequest.json, {
                        effectiveMaxOutputTokens:
                            simulationRequest.effectiveMaxOutputTokens,
                    });
                    const response = auxiliary
                        ? undefined
                        : await ctx.runAction(
                              internal.execution.simulation.invoke,
                              invocationArgs,
                          );
                    if (
                        definition.nativeConversation &&
                        response?.kind === "blocked"
                    )
                        return reject(response.code);
                    simulation.appendResponses([
                        simulatedReply(response, {
                            auxiliary,
                            definition,
                            invocationId: invocationArgs.invocationId,
                        }),
                    ]);
                }
                let preparationCode: string | undefined;
                let upstreamProvider: string | undefined;
                let reportedCost: number | undefined;
                let generationId: string | undefined;
                const reasoning: string[] = [];
                const argumentCapture = createPiToolArgumentsCapture(model.api);
                responseState.httpStatus = undefined;
                responseState.responseTooLarge = false;
                const authority = resolveGenerationAuthority(
                    runtime.authority,
                    Date.now(),
                );
                if (authority.kind === "blocked")
                    throw executionError(authority.code);
                const nativeFetch = createBoundedModelFetch(
                    {
                        fetch: relayedFetch({
                            ctx,
                            args,
                            invocationId: invocationArgs.invocationId,
                            onNotDispatched: async (correlation) => {
                                await lifecycle.observeProvider?.({
                                    diagnostic: protectedDiagnostic(
                                        new Error(
                                            `relay_not_dispatched ${correlation}`,
                                        ),
                                        "provider_transport",
                                    ),
                                });
                                preparationCode = "qualification_relay_refused";
                            },
                        }),
                        onHeaders: async ({
                            status,
                            generationId,
                            requestId,
                        }) => {
                            await lifecycle.observeProvider?.({
                                httpStatus: status,
                                generationId,
                                requestId,
                            });
                        },
                    },
                    responseState,
                );
                const generationSignal = AbortSignal.any([
                    slice.signal,
                    ...(lifecycle.signal ? [lifecycle.signal] : []),
                    AbortSignal.timeout(authority.timeoutMs),
                ]);
                const stream = base.streamSimple(
                    model,
                    { ...transcript, messages },
                    {
                        ...options,
                        fetch: nativeFetch,
                        apiKey: simulation
                            ? "local-fixture"
                            : process.env.OPENROUTER_API_KEY,
                        maxRetries: settings.maxRetries,
                        maxTokens:
                            options?.maxTokens === undefined
                                ? undefined
                                : Math.min(options.maxTokens, model.maxTokens),
                        temperature: settings.temperature,
                        timeoutMs: authority.timeoutMs,
                        signal: generationSignal,
                        onProviderStreamEvent: async (data, eventModel) => {
                            const delta = piReasoningDelta(data);
                            if (delta) reasoning.push(delta);
                            argumentCapture.observe(data);
                            await options?.onProviderStreamEvent?.(
                                data,
                                eventModel,
                            );
                            if (!data || typeof data !== "object") return;
                            if (
                                "id" in data &&
                                typeof data.id === "string" &&
                                data.id !== generationId
                            ) {
                                await lifecycle.observeProvider?.({
                                    generationId: data.id,
                                    httpStatus: responseState.httpStatus,
                                });
                                generationId = data.id;
                            }
                            if (
                                "provider" in data &&
                                typeof data.provider === "string" &&
                                data.provider.length > 0
                            )
                                upstreamProvider = data.provider;
                            if ("usage" in data)
                                reportedCost =
                                    readReportedCost(data.usage) ??
                                    reportedCost;
                        },
                        onPayload: async (payload) => {
                            if (!payload || typeof payload !== "object")
                                throw executionError("invalid_model_request");
                            if (!route)
                                throw executionError(
                                    "missing_authorized_route",
                                );
                            const prepared = preparePiModelPayload(
                                payload,
                                route,
                                { explicitMaxTokens: options?.maxTokens },
                            );
                            try {
                                const json = prepared.json;
                                await lifecycle.beforeDispatch(json, {
                                    effectiveMaxOutputTokens:
                                        prepared.effectiveMaxOutputTokens,
                                });
                            } catch (error) {
                                preparationCode =
                                    executionFailureCode(error) ??
                                    "model_request_refused";
                                throw error;
                            }
                            return prepared.payload;
                        },
                    },
                );
                try {
                    for await (const event of stream) {
                        const visible = visiblePiProgress(event);
                        if (visible) onProgress?.(visible);
                    }
                } finally {
                    await retainProviderReasoning(
                        ctx,
                        {
                            invocationId: invocationArgs.invocationId,
                            expectedGeneration: args.expectedGeneration,
                        },
                        reasoning,
                    );
                }
                const received = await stream.result();
                if (preparationCode === "pi_writer_fenced")
                    throw executionError("pi_writer_fenced");
                if (preparationCode) return reject(preparationCode);
                if (
                    received.stopReason === "error" ||
                    received.stopReason === "aborted"
                ) {
                    const cause = interruptedStreamCause(
                        received,
                        responseState.responseTooLarge,
                        generationSignal,
                    );
                    await lifecycle.observeProvider?.({
                        httpStatus: responseState.httpStatus,
                        diagnostic: protectedDiagnostic(
                            cause,
                            "provider_transport",
                        ),
                    });
                }
                const toolArguments = new Map(
                    received.content.flatMap((c) =>
                        !simulation && c.type === "toolCall"
                            ? [[c.id, argumentCapture.forCall(c.id)] as const]
                            : [],
                    ),
                );
                message = sanitizedMessage(
                    received,
                    toolArguments,
                    responseState.httpStatus,
                );
                if (
                    (message.stopReason === "error" ||
                        message.stopReason === "aborted") &&
                    !received.rawStopReason &&
                    !(
                        responseState.httpStatus !== undefined &&
                        responseState.httpStatus >= 400
                    )
                ) {
                    const error = executionError(
                        !generationSignal.aborted ||
                            Date.now() < runtime.authority.deadlineAt
                            ? "attempt_outcome_unknown"
                            : runtime.authority.deadlineAt ===
                                executionDeadlineAt
                              ? "node_action_deadline"
                              : "execution_deadline",
                    );
                    slice.stop(error);
                    throw error;
                }
                let observation = observedGeneration({
                    message,
                    received,
                    toolArguments,
                    upstreamProvider,
                    reportedCost,
                    transport: responseState,
                });
                if (
                    observation.status === "failed" &&
                    observation.dispatchOutcome === "response_received" &&
                    !preparationCode &&
                    isContextOverflow(received)
                )
                    observation = {
                        ...observation,
                        errorCode: "context_capacity",
                        retryable: false,
                    };
                await lifecycle.observe(observation);
                return observation;
            },
        };
        const reply = await invokeControlledGeneration(
            ctx,
            invocationArgs,
            executionDeadlineAt,
            native,
            piLease,
        );
        if (
            !message &&
            reply.response.kind === "blocked" &&
            reply.response.code === "stale_instructions"
        )
            message = fauxAssistantMessage([]);
        if (!message)
            throw persistedExecutionError(
                reply.response.kind === "blocked"
                    ? reply.response.code
                    : undefined,
                "retained_response_invalid",
            );
        return message;
    }

    return {
        generate,
        /** The provider's latest Retry-After, which postpones the next wake. */
        retryAfterAt: () => responseState.retryAfterAt,
    };
}
