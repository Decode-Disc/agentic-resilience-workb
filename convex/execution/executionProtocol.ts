import type { Doc, Id } from "@convex/_generated/dataModel";
import type {
    ActionCtx,
    MutationCtx,
    QueryCtx,
} from "@convex/_generated/server";
import type { SpendingLimit } from "@convex/domain/spendingLimit";
import type { ModelRoute } from "@convex/integrations/modelRouting";
import type { FunctionReference } from "convex/server";
import {
    type Infer,
    type PropertyValidators,
    type VObject,
    v,
} from "convex/values";
import { validate } from "convex-helpers/validators";
import type { z } from "zod";
import {
    agentCompletionValidator,
    agentOperationSuccessValidator,
    operationInputValidator,
} from "./agentSchemas";
import { executionError } from "./errors";
import {
    commonOperationSuccessValidator,
    completionFeedbackValidator,
    historyReadReceiptValidator,
    historySourceFor,
    type protectedDiagnosticValidator,
    validationFeedbackValidator,
} from "./operationContracts";
import type { OperationName } from "./operationNames";
import type { CatalogRefusalCode } from "./refusalCodes";

export { isOneShotPreparationOperation } from "@convex/domain/sourcePreparationAuthority";

export {
    agentDefinitionIdValidator,
    agentDefinitionVersionValidator,
    operationInputValidator,
} from "./agentSchemas";

export const generationAuthorityValidator = v.object({
    resourcePolicy: v.string(),
    deadlineAt: v.number(),
});

export const executionScopeValidator = v.union(
    v.literal("research"),
    v.literal("conversation"),
);
export type ExecutionScope = Infer<typeof executionScopeValidator>;
type AgentOperationContract = {
    /** System operations are never offered to or admitted from model tool calls. */
    systemOnly?: true;
    /** A successful result can restore exact retained material after a refusal, without inventing progress. */
    materialRead?: true;
    /** A newly admitted successful context page can inform the next action without claiming domain progress. Replayed pages do not defer repetition settlement. */
    contextRead?: true;
    identity(context: {
        mission: Doc<"agentMissions">;
        runId: Id<"researchRuns">;
        version: number;
        input: Infer<typeof requestInputValidator>;
        pin?: import("./agentDefinition").OperationPin;
    }): unknown;
    pin(
        ctx: QueryCtx,
        mission: Doc<"agentMissions">,
        input: Infer<typeof requestInputValidator>,
        runId?: Id<"researchRuns">,
        effectPin?: import("./agentDefinition").OperationPin,
    ): Promise<
        | { kind: "available"; pin: import("./agentDefinition").OperationPin }
        | {
              kind: "unavailable";
              code: import("./refusalCodes").CatalogRefusalCode;
              issues?: Infer<typeof validationFeedbackValidator>[];
          }
    >;
    validateOutcome(
        request: Doc<"agentOperationRequests">,
        outcome: Infer<typeof operationOutcomeValidator>,
        context: Pick<QueryCtx, "db">,
    ):
        | Infer<typeof operationOutcomeValidator>
        | Promise<Infer<typeof operationOutcomeValidator>>;
    resultValidator: z.ZodType;
    /**
     * Rewrites a successful value for the model only; the retained outcome keeps the full value. It is selected by the
     * value's `kind`, so the results of a declaring operation carry its name there.
     */
    modelValue?(value: unknown): unknown;
    version: number;
    description: string;
    inputZodSchema?: z.ZodObject;
    inputValidator: VObject<Record<string, unknown>, PropertyValidators>;
};

export type SettledOperationOutcome = Exclude<
    Infer<typeof operationOutcomeValidator>,
    { kind: "waiting" }
>;
export type OperationObservationOutcome =
    | Exclude<Infer<typeof operationOutcomeValidator>, { kind: "success" }>
    | {
          kind: "success";
          value: unknown;
          captureId?: Id<"sourceCaptures">;
          progressKey?: string;
          progressKeys?: string[];
          advisories?: import("./operationContracts").OperationAdvisory[];
      };
export type OperationExecutionResult = {
    outcome: OperationObservationOutcome;
    historyRead?: import("./operationContracts").HistoryReadReceipt;
};
export type OperationExecuteArgs = {
    piLease?: import("./piSession").PiDispatchLease;
    missionId: Id<"agentMissions">;
    runId?: Id<"researchRuns">;
    requestId?: Id<"agentOperationRequests">;
    expectedGeneration: number;
    input: Infer<typeof requestInputValidator>;
};
type ReadExecutor = (
    ctx: Pick<ActionCtx, "runQuery">,
    args: OperationExecuteArgs,
) => Promise<{
    outcome: Exclude<OperationObservationOutcome, { kind: "waiting" }>;
    historyRead?: import("./operationContracts").HistoryReadReceipt;
}>;
type EffectExecutor = (
    ctx: ActionCtx,
    args: OperationExecuteArgs,
) => Promise<OperationExecutionResult>;
/** Effect classification controls capabilities and the settlement policy for every binding. */
export type AgentOperationDefinition = AgentOperationContract &
    (
        | {
              effectKind: "read";
              reevaluateRefusal?: never;
              childMission?: never;
              scheduledAction?: never;
              retryUnavailable?: never;
              execute: ReadExecutor;
              executeInTransaction?: ReadExecutor;
          }
        | {
              effectKind: "atomic_effect";
              /** A refused effect saved nothing, and later evidence can make the same input acceptable, so a new call is evaluated again. */
              reevaluateRefusal?: true;
              childMission?: never;
              scheduledAction?: never;
              retryUnavailable?: never;
              executeInTransaction?: (
                  ctx: MutationCtx,
                  args: OperationExecuteArgs,
              ) => Promise<OperationExecutionResult>;
              execute: EffectExecutor;
          }
        | ({
              effectKind: "durable_effect";
              reevaluateRefusal?: never;
              executeInTransaction?: never;
              /** Only advisory observations may finish unavailable after an uncertain call; no effect is retried. */
              unknownOutcome?: {
                  kind: "unavailable";
                  code: CatalogRefusalCode;
              };
              childMission?: never;
          } & (
              | {
                    execute: EffectExecutor;
                    scheduledAction?: never;
                    retryUnavailable?: never;
                }
              | ({
                    execute?: never;
                    scheduledAction: FunctionReference<
                        "action",
                        "internal",
                        {
                            requestId: Id<"agentOperationRequests">;
                            expectedGeneration: number;
                            epoch: number;
                        },
                        unknown
                    >;
                } & /** A scheduled result its process may lose is recovered or reported, never left to block the mission. */ (
                    | {
                          scheduledRecovery: "structured_model_v1";
                          recoverScheduledResult: (
                              ctx: MutationCtx,
                              request: Doc<"agentOperationRequests">,
                              generation: number,
                          ) => Promise<Infer<
                              typeof operationOutcomeValidator
                          > | null>;
                          /** The system never pays for the same model call again on its own. */
                          retryUnavailable?: never;
                          resumeInterrupted?: never;
                      }
                    | {
                          scheduledRecovery?: never;
                          recoverScheduledResult?: never;
                          unknownOutcome: {
                              kind: "unavailable";
                              code: CatalogRefusalCode;
                          };
                          /** Admits one more run of this same request after its process died; absent when the lost outcome is only reported. */
                          resumeInterrupted?: (
                              ctx: MutationCtx,
                              request: Doc<"agentOperationRequests">,
                          ) => Promise<boolean>;
                          /** Names the input that asks again for an unavailable result, or null when its owner's policy admits no retry. */
                          retryUnavailable?: (
                              ctx: QueryCtx,
                              mission: Doc<"agentMissions">,
                              request: Doc<"agentOperationRequests">,
                          ) => Promise<Infer<
                              typeof operationInputValidator
                          > | null>;
                      }
                ))
          ))
        | {
              effectKind: "delegation";
              reevaluateRefusal?: never;
              executeInTransaction?: never;
              scheduledAction?: never;
              retryUnavailable?: never;
              execute: EffectExecutor;
              childMission(request: Doc<"agentOperationRequests">): {
                  definitionId: Doc<"agentMissions">["definitionId"];
                  scope: import("./agentDefinition").AgentScope;
                  maxRequests: number;
              };
          }
    );

/** An operation definition bound to its canonical name from `./operationNames`. */
export type NamedAgentOperation<Name extends OperationName = OperationName> =
    AgentOperationDefinition & { readonly name: Name };

/**
 * Binds a canonical name to an operation definition. Intentionally
 * non-generic in `def`: inferring from `scheduledAction: internal.*` would
 * leak generated API types into inferred signatures and close a `fullApi`
 * type cycle.
 */
export function defineOperation<const Name extends OperationName>(
    name: Name,
    def: AgentOperationDefinition,
): NamedAgentOperation<Name> {
    return { ...def, name };
}

/** Builds an operations registry keyed by canonical name; duplicate names are a definition error. */
export function operationsRegistry<
    const Ops extends readonly NamedAgentOperation[],
>(ops: Ops): Record<Ops[number]["name"], AgentOperationDefinition> {
    const registry: Record<string, AgentOperationDefinition> = {};
    const seen = new Set<string>();
    for (const op of ops) {
        if (seen.has(op.name))
            throw executionError("operation_definition_conflict");
        seen.add(op.name);
        registry[op.name] = op;
    }
    return registry as Record<Ops[number]["name"], AgentOperationDefinition>;
}

export const scheduledOperationArgs = {
    requestId: v.id("agentOperationRequests"),
    expectedGeneration: v.number(),
    epoch: v.number(),
};
export type ScheduledOperationArgs = Infer<
    VObject<
        {
            requestId: Id<"agentOperationRequests">;
            expectedGeneration: number;
            epoch: number;
        },
        typeof scheduledOperationArgs
    >
>;

export function ownsScheduledEpoch(
    request: Doc<"agentOperationRequests">,
    generation: number,
    epoch: number,
) {
    return (
        request.scheduledExecution?.epoch === epoch &&
        request.scheduledExecution.dispatchGeneration === generation
    );
}

/** Past its first epoch, a scheduled execution without model recovery is the one resumption of a lost run. */
export function isResumedExecution(request: Doc<"agentOperationRequests">) {
    return (request.scheduledExecution?.epoch ?? 1) > 1;
}

/** A scheduled mutation sees its own wake as in progress, and Convex rejects self-cancellation. */
export async function cancelPendingWake(
    ctx: MutationCtx,
    id: Id<"_scheduled_functions">,
) {
    const job = await ctx.db.system.get(id);
    if (job?.state.kind === "pending") await ctx.scheduler.cancel(id);
}

/** Convex runs a scheduled job at most once: one that is no longer pending or in progress will never run again. */
export async function scheduledJobIsOver(
    ctx: QueryCtx,
    id: Id<"_scheduled_functions">,
) {
    const job = await ctx.db.system.get(id);
    return job?.state.kind !== "pending" && job?.state.kind !== "inProgress";
}

/** Waiting is executable only after the scheduler's worker has claimed its retained job. */
export function operationHasStarted(request: Doc<"agentOperationRequests">) {
    return (
        request.status === "running" ||
        (request.status === "waiting" &&
            request.scheduledExecution?.phase === "running")
    );
}

export const agentBackendValidator = v.object({
    id: v.string(),
    version: v.number(),
});
export type AgentBackendIdentity = Infer<typeof agentBackendValidator>;
export const AI_SDK_BACKEND: AgentBackendIdentity = {
    id: "ai-sdk",
    version: 1,
};
export const DEFAULT_AGENT_BACKEND: AgentBackendIdentity = {
    id: "pi-durable",
    version: 1,
};

/** Retained work must explicitly identify its generation backend and runtime. */
export function requireSupportedMissionBackend({
    generationBackend,
    executionRuntime,
}: Pick<Doc<"agentMissions">, "generationBackend" | "executionRuntime">) {
    if (
        generationBackend?.id !== DEFAULT_AGENT_BACKEND.id ||
        generationBackend.version !== DEFAULT_AGENT_BACKEND.version ||
        executionRuntime !== "pi-durable"
    )
        throw executionError("generation_backend_unknown");
    return generationBackend;
}

export type ModelAttemptReceipt = {
    termination?: Extract<
        NonNullable<Doc<"providerCalls">["providerObservation"]>["termination"],
        { kind: "finished" }
    >;
    observableReplyJson?: string;
    backendOutputJson?: string;
    model: string;
    resolvedModel?: string;
    provider?: string;
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    cachedInputTokens?: number;
    reportedCost?: number;
    latencyMs: number;
    dispatchOutcome?: "not_dispatched" | "response_received" | "unknown";
    httpStatus?: number;
    retryAfterAt?: number;
    spendingLimit?: SpendingLimit;
    outputDiagnostic?: Doc<"providerCalls">["diagnostic"];
};
export type AgentModelRoute = ModelRoute &
    Readonly<{ authorizedForAgent: true }>;
export type AgentGenerationInput = {
    route?: AgentModelRoute;
    instructions: string;
    prompt: string;
    operations: Record<
        string,
        Pick<
            AgentOperationDefinition,
            "description" | "inputValidator" | "inputZodSchema"
        > & {
            resultContractKey?: string;
        }
    >;
};
export type AgentGenerationObservation = ModelAttemptReceipt &
    (
        | {
              status: "succeeded";
              finishReason: "stop" | "tool-calls";
              assistantOutput: string;
              requests: { callId: string; name: string; inputJson: string }[];
          }
        | { status: "failed"; errorCode: string; retryable: boolean }
    );
export type AgentGenerationResult =
    | AgentGenerationObservation
    | {
          status: "blocked";
          reason:
              | "missing_authorized_route"
              | "tool_callbacks_not_allowed"
              | "generation_backend_unknown";
      };

export type AgentGenerationLifecycle = {
    beforeDispatch(
        requestJson: string,
        metadata?: { effectiveMaxOutputTokens?: number },
    ): Promise<void>;
    observeProvider?(observation: {
        generationId?: string;
        httpStatus?: number;
        requestId?: string;
        diagnostic?: Infer<typeof protectedDiagnosticValidator>;
    }): Promise<void>;
    observe(observation: AgentGenerationObservation): Promise<void>;
    signal?: AbortSignal;
};
export type AgentGenerationRuntime = {
    authority: Pick<Doc<"agentMissions">, "resourcePolicy" | "deadlineAt">;
    ctx: ActionCtx;
    invocationId: Id<"agentInvocations">;
    expectedGeneration: number;
    transport: { apiKey: string; fetch?: typeof fetch };
};

/** Backends generate observations; the harness owns every effect, reservation and adoption. */
export type AgentGenerationBackend = AgentBackendIdentity & {
    generate(
        input: AgentGenerationInput,
        lifecycle: AgentGenerationLifecycle,
        runtime: AgentGenerationRuntime,
    ): Promise<AgentGenerationResult>;
};

export const MAX_BATCH_REQUESTS = 4;

export const invocationResponseValidator = v.union(
    v.object({
        kind: v.literal("operations"),
        requests: v.array(
            v.object({
                callId: v.string(),
                name: v.string(),
                inputJson: v.string(),
            }),
        ),
        workingNotes: v.optional(v.string()),
    }),
    v.object({
        kind: v.literal("completion_submission"),
        call: v.union(
            v.null(),
            v.object({
                callId: v.string(),
                inputJson: v.string(),
            }),
        ),
    }),
    agentCompletionValidator,
    v.object({ kind: v.literal("blocked"), code: v.string() }),
);

export { successfulAuxiliaryResponse } from "./auxiliaryResponse";

export const invocationReplyValidator = v.object({
    response: invocationResponseValidator,
    rawOutputJson: v.optional(v.string()),
});

/** Correlation and bounded notes shared by prepared publication and correction. */
export const preparedCompletionValidator = v.object({
    responseHash: v.string(),
    callId: v.optional(v.string()),
    workingNotes: v.optional(v.string()),
    workingNotesOversized: v.optional(v.literal(true)),
});

/** Action-prepared arguments; original bytes remain in the digest-bound invocation receipt. */
export const preparedSubmissionValidator = v.object({
    responseHash: v.string(),
    response: v.union(
        v.object({
            kind: v.literal("operations"),
            requests: v.array(
                v.object({
                    callId: v.string(),
                    name: v.string(),
                    inputJson: v.optional(v.string()),
                    refusalCode: v.optional(
                        v.literal("operation_input_capacity"),
                    ),
                    issues: v.optional(v.array(validationFeedbackValidator)),
                    validation: v.optional(validationFeedbackValidator),
                }),
            ),
            workingNotes: v.optional(v.string()),
        }),
        v.object({
            kind: v.literal("completion_submission"),
            call: v.union(
                v.null(),
                v.object({
                    callId: v.string(),
                    inputJson: v.optional(v.string()),
                    feedback: v.optional(completionFeedbackValidator),
                    blockCode: v.optional(v.literal("working_memory_capacity")),
                }),
            ),
        }),
        v.object({
            kind: v.literal("completion_correction"),
            completion: preparedCompletionValidator,
        }),
        v.object({
            kind: v.literal("completion_refusal"),
            completion: preparedCompletionValidator,
            code: v.string(),
        }),
        v.object({ kind: v.literal("blocked"), code: v.string() }),
    ),
});

/** Structural batch failures are incidents before receipt settlement and remain fenced at adoption. */
export function invocationStructureError(
    response:
        | Infer<typeof invocationResponseValidator>
        | Infer<typeof preparedSubmissionValidator>["response"],
    pi = false,
) {
    if (
        response.kind === "completion_submission" ||
        response.kind === "completion_correction" ||
        response.kind === "completion_refusal"
    ) {
        const callId =
            response.kind === "completion_submission"
                ? response.call?.callId
                : response.completion.callId;
        if (callId !== undefined && (callId.length < 1 || callId.length > 160))
            return "invalid_tool_correlation";
        return undefined;
    }
    if (response.kind !== "operations") return undefined;
    if (!pi && response.requests.length > MAX_BATCH_REQUESTS)
        return "operation_batch_limit";
    const callIds = response.requests.map((request) => request.callId);
    if (
        callIds.some((id) => id.length < 1 || id.length > 160) ||
        new Set(callIds).size !== callIds.length
    )
        return "invalid_tool_correlation";
    return undefined;
}

export const requestInputValidator = v.union(
    operationInputValidator,
    v.object({
        kind: v.literal("invalid"),
        name: v.string(),
        inputJson: v.string(),
        refusalCode: v.optional(v.string()),
        issues: v.optional(v.array(validationFeedbackValidator)),
        validation: v.optional(validationFeedbackValidator),
    }),
    v.object({
        kind: v.literal("invalid"),
        name: v.string(),
        inputReference: v.object({
            invocationId: v.id("agentInvocations"),
            responseHash: v.string(),
            callId: v.string(),
        }),
        refusalCode: v.optional(v.string()),
        issues: v.optional(v.array(validationFeedbackValidator)),
        validation: v.optional(validationFeedbackValidator),
    }),
);

export const operationRefusalValidator = v.union(
    v.object({
        kind: v.literal("unavailable"),
        code: v.string(),
        issues: v.optional(v.array(validationFeedbackValidator)),
        validation: v.optional(validationFeedbackValidator),
    }),
    v.object({
        kind: v.literal("refused"),
        code: v.string(),
        issues: v.optional(v.array(validationFeedbackValidator)),
        validation: v.optional(validationFeedbackValidator),
    }),
);

export const operationOutcomeValidator = v.union(
    v.object({ kind: v.literal("waiting"), reference: v.string() }),
    commonOperationSuccessValidator,
    agentOperationSuccessValidator,
    operationRefusalValidator,
);

export const historyReadResultValidator = v.object({
    outcome: v.union(
        commonOperationSuccessValidator,
        operationRefusalValidator,
    ),
    historyRead: v.optional(historyReadReceiptValidator),
});

const operationExecutionResultValidator = v.object({
    outcome: operationOutcomeValidator,
    historyRead: v.optional(historyReadReceiptValidator),
});

/** Runtime peers must obey the same result contract as typed operation callbacks. */
export function validateOperationExecutionResult(
    operation: AgentOperationDefinition,
    result: unknown,
    operationName?: string,
): {
    outcome: Infer<typeof operationOutcomeValidator>;
    historyRead?: import("./operationContracts").HistoryReadReceipt;
} {
    if (!result || typeof result !== "object" || !("outcome" in result))
        throw executionError("operation_contract_invalid");
    const raw = result.outcome;
    if (
        raw &&
        typeof raw === "object" &&
        "kind" in raw &&
        raw.kind === "success"
    ) {
        if (!("value" in raw) || "valueJson" in raw)
            throw executionError("operation_contract_invalid");
        const { value, ...metadata } = raw;
        result = {
            ...result,
            outcome: { ...metadata, valueJson: JSON.stringify(value) },
        };
    }
    if (
        !validate(operationExecutionResultValidator, result) ||
        (operation.effectKind === "read" && result.outcome.kind === "waiting")
    )
        throw executionError("operation_contract_invalid");
    const historySource = operationName
        ? historySourceFor(operationName)
        : undefined;
    if (
        (result.historyRead &&
            (!historySource ||
                operation.effectKind !== "read" ||
                result.outcome.kind !== "success")) ||
        (historySource &&
            operation.version >= 2 &&
            result.outcome.kind === "success" &&
            !result.historyRead)
    )
        throw executionError("operation_contract_invalid");
    return result;
}

export const missionStatusValidator = v.union(
    v.literal("ready"),
    v.literal("running"),
    v.literal("waiting"),
    v.literal("completed"),
    v.literal("blocked"),
    v.literal("cancelled"),
);
