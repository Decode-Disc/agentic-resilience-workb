import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { publicSearchWireResult } from "@convex/domain/workbenchOperationResults";
import type { OperationOutcome } from "@convex/execution/agentDefinition";
import { readOperationCause } from "@convex/execution/authority";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { selectedEventRevision } from "@convex/execution/conversationBodies";
import {
    executionError,
    executionFailureCode,
    executionFailureIssues,
} from "@convex/execution/errors";
import type {
    AgentOperationDefinition,
    NamedAgentOperation,
} from "@convex/execution/executionProtocol";
import { defineOperation } from "@convex/execution/executionProtocol";
import { operationReuseIdentity } from "@convex/execution/missionData";
import { boundedOperationIssues } from "@convex/execution/operationContracts";
import {
    ADJUST_FRAMING,
    CHECK_RESPONSE_COHERENCE,
    CONSULT_PREPARED_MATERIAL,
    CONTROL_RESEARCH,
    READ_PUBLIC_CONTEXT,
    REQUEST_APPROVAL,
    SEARCH_PUBLIC_CONTEXT,
    TRANSMIT_SOURCE_REQUEST,
    VERIFY_PUBLIC_CONTEXT,
} from "@convex/execution/operationNames";
import {
    observeOperationOutcome,
    operationResultValidator,
    validateOperationValue,
} from "@convex/execution/operationResults";
import { guideToolParameters } from "@convex/execution/toolParameterGuidance";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import { validate } from "convex-helpers/validators";
import { documentaryRefusals } from "./documentaryRefusals";
import { isUnresolvedEvent } from "./framingCondition";
import {
    FRAMING_RECEIPT_OPERATION_VERSION,
    framingRevisionResult,
    framingWriteReceipt,
    legacyFramingWriteReceipt,
} from "./framingContracts";
import {
    persistWorkbenchFraming,
    prepareWorkbenchFraming,
} from "./framingCore";
import {
    framingConditionalReferences,
    framingPublicReferences,
} from "./framingProvenance";
import { savedMaterialOperations } from "./savedMaterialAgentOperations";
import { DISCOVERY_FOCUS_GUIDANCE, readPreparedNeed } from "./sources";
import { preparedNeedInspectionValidator } from "./sourcesContracts";
import { executionStatusValidator } from "./validators";
import {
    adjustFramingInput,
    consultPreparedMaterialInput,
    controlResearchInput,
    nativeAdjustFramingInput,
    nativeSourceRequestInput,
    publicContextInput,
    publicContextResultValidator,
    publicReadInput,
    publicReadResultValidator,
    publicSearchInput,
    publicSearchOutcomeValidator,
    requestApprovalInput,
    requestApprovalResultValidator,
    sourceRequestInput,
    workbenchInstructionTransmissionStatus,
} from "./workbenchContracts";
import { workbenchRefusals } from "./workbenchRefusals";
import {
    responseReviewInput,
    responseReviewResult,
} from "./workbenchResponseControlContracts";

function recoverableWorkbenchRefusal(
    error: unknown,
): Extract<OperationOutcome, { kind: "refused" }> | undefined {
    const code = executionFailureCode(error);
    if (!code) return undefined;
    const issues = executionFailureIssues(error);
    const extra = issues?.length
        ? { issues: boundedOperationIssues(issues, code) }
        : undefined;
    if (workbenchRefusals.has(code))
        return workbenchRefusals.refused(code, extra);
    if (code === "version_conflict" || code === "stale_instructions")
        return commonRefusals.refused(code, extra);
    return undefined;
}

function framingOperationResult(
    result: Awaited<ReturnType<typeof persistWorkbenchFraming>>,
) {
    return {
        outcome: observeOperationOutcome({
            kind: "success",
            ...(typeof result === "string" ? { valueJson: result } : result),
        }),
    };
}

const adjustFraming: Extract<
    AgentOperationDefinition,
    { effectKind: "atomic_effect" }
> & { readonly name: typeof ADJUST_FRAMING } = defineOperation(ADJUST_FRAMING, {
    effectKind: "atomic_effect",
    version: 1,
    description:
        "Update the proposed activity and framed questions before Start research. Read and preserve explicit analyst adjustments. Supply the currently observed revision; stale edits are refused.",
    inputValidator: adjustFramingInput,
    resultValidator: operationResultValidator(framingRevisionResult),
    identity: operationReuseIdentity,
    async pin(ctx, mission, input, _runId, effectPin) {
        if (input.kind !== "adjust_framing")
            return commonRefusals.unavailable("mission_required");
        const run = await ctx.db.get(mission.runId);
        if (effectPin?.kind === "framing_revision")
            return run?.currentFramingRevisionId === effectPin.revisionId
                ? { kind: "available", pin: effectPin }
                : workbenchRefusals.unavailable("framing_version_conflict");
        if (run?.lifecycleState !== "framing" || !run.currentFramingRevisionId)
            return workbenchRefusals.unavailable("framing_fixed");
        const revision = await ctx.db.get(run.currentFramingRevisionId);
        return revision?.revision === input.expectedRevision
            ? {
                  kind: "available",
                  pin: { kind: "framing_revision", revisionId: revision._id },
              }
            : workbenchRefusals.unavailable("framing_version_conflict");
    },
    async execute(ctx, args) {
        if (!args.requestId)
            return {
                outcome: commonRefusals.refused("request_unavailable"),
            };
        try {
            const result = await ctx.runMutation(
                internal.framing.applyFromWorkbench,
                {
                    requestId: args.requestId,
                    expectedGeneration: args.expectedGeneration,
                },
            );
            return framingOperationResult(result);
        } catch (error) {
            const refusal = recoverableWorkbenchRefusal(error);
            if (refusal) return { outcome: refusal };
            throw error;
        }
    },
    async executeInTransaction(ctx, args) {
        if (!args.requestId)
            return {
                outcome: commonRefusals.refused("request_unavailable"),
            };
        let prepared: Awaited<ReturnType<typeof prepareWorkbenchFraming>>;
        try {
            prepared = await prepareWorkbenchFraming(ctx, {
                requestId: args.requestId,
                expectedGeneration: args.expectedGeneration,
            });
        } catch (error) {
            const refusal = recoverableWorkbenchRefusal(error);
            if (refusal) return { outcome: refusal };
            throw error;
        }
        return framingOperationResult(
            await persistWorkbenchFraming(ctx, prepared),
        );
    },
    validateOutcome(_request, outcome) {
        return outcome;
    },
}) as Extract<AgentOperationDefinition, { effectKind: "atomic_effect" }> & {
    readonly name: typeof ADJUST_FRAMING;
};

const instructionBehavior: Pick<
    Extract<AgentOperationDefinition, { effectKind: "atomic_effect" }>,
    "effectKind" | "identity" | "pin" | "execute" | "validateOutcome"
> = {
    effectKind: "atomic_effect",
    identity: operationReuseIdentity,
    async pin(ctx, mission, input, _runId, effectPin) {
        if (
            input.kind !== "control_research" &&
            input.kind !== "request_approval" &&
            input.kind !== "transmit_source_request"
        )
            return commonRefusals.unavailable("operation_not_allowed");
        const run = await ctx.db.get(mission.runId);
        const message = await ctx.db.get(input.messageId);
        if (
            !run?.fixedFramingRevisionId ||
            message?.runId !== run._id ||
            message.role !== "user" ||
            (await selectedEventRevision(ctx, message)) ||
            message.turnId !== mission.conversationTurnId
        )
            return workbenchRefusals.unavailable("instruction_not_authorized");
        if (input.kind === "transmit_source_request")
            return {
                kind: "available",
                pin: {
                    kind: "framing_revision",
                    revisionId: run.fixedFramingRevisionId,
                },
            };
        const pin = {
            kind: "workbench_instruction" as const,
            generation: run.executionGeneration,
            framingId: run.fixedFramingRevisionId,
            ...(run.researchControlRevision !== undefined
                ? { controlRevision: run.researchControlRevision }
                : {}),
        };
        if (effectPin) {
            if (
                effectPin.kind !== "workbench_instruction" ||
                effectPin.framingId !== pin.framingId ||
                (effectPin.controlRevision ?? 0) !== (pin.controlRevision ?? 0)
            )
                return commonRefusals.unavailable("version_conflict");
            const ownPauseSettled =
                ((input.kind === "control_research" &&
                    input.action === "pause") ||
                    (input.kind === "request_approval" &&
                        input.action === "pause_research")) &&
                run.executionGeneration === effectPin.generation + 1 &&
                run.executionStatus === "paused" &&
                run.pauseReason === "analyst";
            if (effectPin.generation !== pin.generation && !ownPauseSettled)
                return commonRefusals.unavailable("version_conflict");
            return { kind: "available", pin: effectPin };
        }
        return { kind: "available", pin };
    },
    async execute(ctx, args) {
        if (!args.requestId)
            return {
                outcome: commonRefusals.refused("request_unavailable"),
            };
        try {
            const value = await ctx.runMutation(
                internal.workbench.performInstruction,
                {
                    requestId: args.requestId,
                    expectedGeneration: args.expectedGeneration,
                },
            );
            return { outcome: { kind: "success", value: JSON.parse(value) } };
        } catch (error) {
            const refusal = recoverableWorkbenchRefusal(error);
            if (refusal) return { outcome: refusal };
            throw error;
        }
    },
    validateOutcome(_request, outcome) {
        return outcome;
    },
};

const transmitSourceRequest: NamedAgentOperation<
    typeof TRANSMIT_SOURCE_REQUEST
> = defineOperation(TRANSMIT_SOURCE_REQUEST, {
    ...instructionBehavior,
    version: 1,
    inputValidator: sourceRequestInput,
    resultValidator: operationResultValidator(
        v.object({
            instructionId: v.id("workbenchInstructions"),
            status: workbenchInstructionTransmissionStatus,
            outcome: v.string(),
        }),
    ),
    description:
        "Register an analyst's forwarded request with its original message and your interpreted need. Supply a coverage role only for a supported targeted search within the fixed framing. Initial work or an analyst pause may defer transmission. Other requests receive an explicit limitation; this tool does not open another documentary phase.",
});

/** Host-owned assessment uses the shared durable operation lifecycle, never a model-visible tool. */
const responseCoherenceOperation: Extract<
    AgentOperationDefinition,
    { effectKind: "durable_effect" }
> & { readonly name: typeof CHECK_RESPONSE_COHERENCE } = defineOperation(
    CHECK_RESPONSE_COHERENCE,
    {
        systemOnly: true,
        effectKind: "durable_effect",
        unknownOutcome: commonRefusals.unavailable("operation_outcome_unknown"),
        version: 1,
        description:
            "Check a retained response against its frozen authoritative facts.",
        inputValidator: responseReviewInput,
        resultValidator: operationResultValidator(responseReviewResult),
        identity: operationReuseIdentity,
        async pin(ctx, mission, input) {
            if (
                input.kind !== "check_response_coherence" ||
                !mission.conversationTurnId
            )
                return commonRefusals.unavailable("operation_not_allowed");
            const turn = await ctx.db.get(mission.conversationTurnId);
            const requestHash = input.requestHash;
            const check = turn?.responseControl?.checks.find(
                (c) => c.requestHash === requestHash,
            );
            return check?.requestHash
                ? {
                      kind: "available",
                      pin: { kind: "response_review", hash: check.requestHash },
                  }
                : workbenchRefusals.unavailable("response_review_unavailable");
        },
        async execute(ctx, args) {
            if (!args.requestId)
                return {
                    outcome: commonRefusals.refused("request_unavailable"),
                };
            const value = await ctx.runAction(
                internal.responseControlActions.execute,
                {
                    requestId: args.requestId,
                    expectedGeneration: args.expectedGeneration,
                    piLease: args.piLease,
                },
            );
            return {
                outcome:
                    value.status === "unavailable"
                        ? commonRefusals.has(value.reason)
                            ? commonRefusals.unavailable(value.reason)
                            : workbenchRefusals.has(value.reason)
                              ? workbenchRefusals.unavailable(value.reason)
                              : documentaryRefusals.has(value.reason)
                                ? documentaryRefusals.unavailable(value.reason)
                                : workbenchRefusals.unavailable(
                                      "response_review_unavailable",
                                  )
                        : { kind: "success", value },
            };
        },
        validateOutcome(_request, outcome) {
            return outcome;
        },
    },
) as Extract<AgentOperationDefinition, { effectKind: "durable_effect" }> & {
    readonly name: typeof CHECK_RESPONSE_COHERENCE;
};

const consultPreparedMaterialOperation: NamedAgentOperation<
    typeof CONSULT_PREPARED_MATERIAL
> = defineOperation(CONSULT_PREPARED_MATERIAL, {
    effectKind: "read",
    version: 1,
    description:
        "Read the complete outcome of an observed documentary need, including its gap, unperformed-work reasons, contribution references and restrictions. Context previews are incomplete; this operation does not retrieve source passages or start research.",
    inputValidator: consultPreparedMaterialInput,
    inputZodSchema: guideToolParameters(
        convexToZod(consultPreparedMaterialInput),
        {
            needId: "An observed need identity from documentaryPreparation.needReferences.",
        },
    ),
    resultValidator: operationResultValidator(preparedNeedInspectionValidator),
    identity: operationReuseIdentity,
    async pin(ctx, mission, input, runId) {
        const id = mission?.runId ?? runId;
        const run = id ? await ctx.db.get(id) : null;
        if (!run || input.kind !== "consult_prepared_material")
            return commonRefusals.unavailable("not_authorized");
        const result = await readPreparedNeed(ctx, run, input.needId);
        return result.kind === "available"
            ? { kind: "available", pin: result.pin }
            : result;
    },
    async execute(ctx, args) {
        if (!args.requestId)
            return {
                outcome: commonRefusals.refused("request_unavailable"),
            };
        const result = await ctx.runQuery(
            internal.sourcesMission.inspectPreparedNeed,
            {
                requestId: args.requestId,
                expectedGeneration: args.expectedGeneration,
            },
        );
        return {
            outcome:
                result.kind === "available"
                    ? { kind: "success", value: result.value }
                    : result,
        };
    },
    validateOutcome(request, outcome) {
        if (outcome.kind !== "success") return outcome;
        const value = preparedNeedInspectionValidator;
        const parsed: unknown = JSON.parse(outcome.valueJson);
        if (
            !validate(value, parsed) ||
            request.input.kind !== "consult_prepared_material" ||
            request.pin?.kind !== "prepared_material" ||
            parsed.preparationId !== request.pin.preparationId ||
            parsed.need.id !== request.input.needId
        )
            return workbenchRefusals.refused(
                "prepared_material_identity_conflict",
            );
        return outcome;
    },
});

const controlResearchOperation: NamedAgentOperation<typeof CONTROL_RESEARCH> =
    defineOperation(CONTROL_RESEARCH, {
        ...instructionBehavior,
        version: 1,
        inputValidator: controlResearchInput,
        resultValidator: operationResultValidator(
            v.object({
                generation: v.number(),
                status: executionStatusValidator,
                pauseRequested: v.boolean(),
            }),
        ),
        description:
            "Pause or resume research only on an explicit, unambiguous analyst request in the supplied message. A pause request lets admitted work finish before suspension; never claim an effective pause before its persisted state confirms it.",
    });

const requestApprovalOperation: NamedAgentOperation<typeof REQUEST_APPROVAL> =
    defineOperation(REQUEST_APPROVAL, {
        ...instructionBehavior,
        version: 1,
        inputValidator: requestApprovalInput,
        inputZodSchema: guideToolParameters(convexToZod(requestApprovalInput), {
            action: "The research action you inferred from the person's message.",
        }),
        resultValidator: operationResultValidator(
            requestApprovalResultValidator,
        ),
        description:
            "Ask the person to approve a research action you inferred from their message. The requested action takes effect only once they approve it, unless it is already allowed for this dossier. An exact pause or resume command applies immediately. If a request covering the same action is already pending, it is shown again.",
    });

const workbenchOperations: Record<string, AgentOperationDefinition> = {
    [CONSULT_PREPARED_MATERIAL]: consultPreparedMaterialOperation,
    [CHECK_RESPONSE_COHERENCE]: responseCoherenceOperation,
    [ADJUST_FRAMING]: adjustFraming,
    ...savedMaterialOperations,
    [CONTROL_RESEARCH]: controlResearchOperation,
    [REQUEST_APPROVAL]: requestApprovalOperation,
    [TRANSMIT_SOURCE_REQUEST]: transmitSourceRequest,
};

const publicContextOperation: Extract<
    AgentOperationDefinition,
    { effectKind: "durable_effect" }
> & { readonly name: typeof VERIFY_PUBLIC_CONTEXT } = defineOperation(
    VERIFY_PUBLIC_CONTEXT,
    {
        effectKind: "durable_effect",
        unknownOutcome: commonRefusals.unavailable("operation_outcome_unknown"),
        version: 1,
        description:
            "Read dated public context about the confirmed company while framing. Search for the unresolved event or context. Only returned excerpts are readings.",
        inputValidator: publicContextInput,
        resultValidator: operationResultValidator(publicContextResultValidator),
        identity: operationReuseIdentity,
        async pin(ctx, mission, input, _runId, effectPin) {
            if (
                input.kind !== "verify_public_context" &&
                input.kind !== "search_public_context" &&
                input.kind !== "read_public_context"
            )
                return commonRefusals.unavailable("mission_required");
            const run = await ctx.db.get(mission.runId);
            if (
                run?.lifecycleState !== "framing" ||
                !run.currentFramingRevisionId
            )
                return workbenchRefusals.unavailable("framing_fixed");
            if (
                effectPin &&
                (effectPin.kind !== "framing_revision" ||
                    effectPin.revisionId !== run.currentFramingRevisionId)
            )
                return workbenchRefusals.unavailable(
                    "framing_version_conflict",
                );
            return {
                kind: "available",
                pin: {
                    kind: "framing_revision",
                    revisionId: run.currentFramingRevisionId,
                },
            };
        },
        async execute(ctx, args) {
            if (!args.requestId)
                return {
                    outcome: commonRefusals.refused("request_unavailable"),
                };
            return {
                outcome: observeOperationOutcome(
                    await ctx.runAction(
                        internal.workbenchPublicContextActions.execute,
                        {
                            requestId: args.requestId,
                            expectedGeneration: args.expectedGeneration,
                            piLease: args.piLease,
                        },
                    ),
                ),
            };
        },
        validateOutcome(_request, outcome) {
            return outcome;
        },
    },
) as Extract<AgentOperationDefinition, { effectKind: "durable_effect" }> & {
    readonly name: typeof VERIFY_PUBLIC_CONTEXT;
};

const nativeAdjustFraming: Extract<
    AgentOperationDefinition,
    { effectKind: "atomic_effect" }
> & { readonly name: typeof ADJUST_FRAMING } = defineOperation(ADJUST_FRAMING, {
    ...adjustFraming,
    version: 2,
    inputValidator: nativeAdjustFramingInput,
}) as Extract<AgentOperationDefinition, { effectKind: "atomic_effect" }> & {
    readonly name: typeof ADJUST_FRAMING;
};

const nativeTransmitSourceRequest: NamedAgentOperation<
    typeof TRANSMIT_SOURCE_REQUEST
> = defineOperation(TRANSMIT_SOURCE_REQUEST, {
    ...transmitSourceRequest,
    version: 2,
    inputValidator: nativeSourceRequestInput,
    description: `${transmitSourceRequest.description} Choose the matching coverageRole explicitly, or null if no supported role matches; never omit this choice. Public commercial terms use official_commercial_terms.`,
});

const nativeWorkbenchOperations: Record<string, AgentOperationDefinition> = {
    ...workbenchOperations,
    [VERIFY_PUBLIC_CONTEXT]: publicContextOperation,
    [ADJUST_FRAMING]: nativeAdjustFraming,
    [TRANSMIT_SOURCE_REQUEST]: nativeTransmitSourceRequest,
};

export const adjustFramingWithReceipt: NamedAgentOperation<
    typeof ADJUST_FRAMING
> = defineOperation(ADJUST_FRAMING, {
    ...nativeAdjustFraming,
    version: FRAMING_RECEIPT_OPERATION_VERSION,
    resultValidator: operationResultValidator(legacyFramingWriteReceipt),
    description:
        "Save the proposed activity and framed questions before Start. The result reports the saved event basis and public citations for the event and individual questions.",
});

/** v5 separates discovery from reading; retained v4 keeps its combined operation object. */
const readPublicContextOperation: NamedAgentOperation<
    typeof READ_PUBLIC_CONTEXT
> = defineOperation(READ_PUBLIC_CONTEXT, {
    ...publicContextOperation,
    description: `Read a publication selected by index from an adopted ${SEARCH_PUBLIC_CONTEXT} search, or a public HTTPS reference supplied by the active analyst. Only the returned extent was read. If continuation is returned, repeat the same target with that continuation to read the next passage from the exact retained representation without another external acquisition. Acquisition completeness and remaining retained text are separate. Only returned passages are readings.`,
    inputValidator: publicReadInput,
    resultValidator: operationResultValidator(publicReadResultValidator),
});

const searchPublicContextOperation: NamedAgentOperation<
    typeof SEARCH_PUBLIC_CONTEXT
> = defineOperation(SEARCH_PUBLIC_CONTEXT, {
    ...publicContextOperation,
    effectKind: "durable_effect",
    description:
        "Discover public search results about the confirmed company without reading publications. Inspect dates and titles, reformulate if useful, and select a publication separately. Search results are not evidence.",
    inputValidator: publicSearchInput,
    inputZodSchema: guideToolParameters(convexToZod(publicSearchInput), {
        query: "Public web search terms about the confirmed company.",
        focus: DISCOVERY_FOCUS_GUIDANCE,
    }),
    resultValidator: operationResultValidator(publicSearchOutcomeValidator),
    async validateOutcome(request, outcome, ctx) {
        if (outcome.kind !== "success") return outcome;
        const mission = await ctx.db.get(request.missionId);
        if (!mission)
            return commonRefusals.refused("operation_contract_invalid");
        validateOperationValue(
            publicSearchWireResult,
            JSON.parse(outcome.valueJson),
            ctx.db,
        );
        return outcome;
    },
});

export const directedWorkbenchOperations: Record<
    string,
    AgentOperationDefinition
> = {
    ...Object.fromEntries(
        Object.entries(nativeWorkbenchOperations).filter(
            ([name]) => name !== VERIFY_PUBLIC_CONTEXT,
        ),
    ),
    [READ_PUBLIC_CONTEXT]: readPublicContextOperation,
    [SEARCH_PUBLIC_CONTEXT]: searchPublicContextOperation,
};

/** Retained effect and admission order distinguish the latest attempt from the last committed write. */
export async function framingTurnReceipt(
    ctx: QueryCtx,
    requests: readonly Doc<"agentOperationRequests">[],
    run: Doc<"researchRuns">,
    _definitionVersion: number,
) {
    let latest:
        | { request: Doc<"agentOperationRequests">; sequence: number }
        | undefined;
    let committed: typeof latest;
    for (const request of requests) {
        if (
            request.status !== "completed" ||
            (request.input.kind !== "adjust_framing" &&
                !(
                    request.input.kind === "invalid" &&
                    request.input.name === ADJUST_FRAMING
                ))
        )
            continue;
        const cause = await readOperationCause(
            ctx,
            request,
            request.admissionEventId,
        );
        if (cause?.sequence === undefined)
            throw executionError("framing_receipt_unavailable");
        const attempt = { request, sequence: cause.sequence };
        if (!latest || attempt.sequence > latest.sequence) latest = attempt;
        if (
            request.effect?.outcome.kind === "success" &&
            (!committed || attempt.sequence > committed.sequence)
        )
            committed = attempt;
    }
    if (!latest) return;
    const last = latest.request;
    const failed =
        last.effect?.outcome.kind !== "success" &&
        (last.outcome?.kind !== "success" || !!last.adoptionRefusalCode);
    if (
        failed &&
        last.outcome?.kind !== "refused" &&
        last.outcome?.kind !== "unavailable" &&
        !last.adoptionRefusalCode
    )
        throw executionError("framing_receipt_unavailable");
    const refusal =
        "The proposed framing change was not saved. No framing change from this response is waiting to run.";
    if (!committed) {
        if (!failed) throw executionError("framing_receipt_unavailable");
        return { confirmation: refusal, latestAttempt: "refused" as const };
    }

    const effect = committed.request.effect;
    if (
        effect?.outcome.kind !== "success" ||
        effect.pin.kind !== "framing_revision"
    )
        throw executionError("framing_receipt_unavailable");
    const saved: unknown = JSON.parse(effect.outcome.valueJson);
    const revision = await ctx.db.get(effect.pin.revisionId);
    if (
        !validate(framingWriteReceipt, saved) ||
        revision?.runId !== run._id ||
        revision.revision !== saved.revision
    )
        throw executionError("framing_receipt_unavailable");
    const current = revision._id === run.currentFramingRevisionId;
    const { event } = saved.publicCitations;
    const groups =
        "candidates" in saved.publicCitations
            ? saved.publicCitations.candidates
            : saved.publicCitations.conditions;
    const conditionReferences = new Set(
        groups.flatMap(({ references }) => references),
    );
    const hasPublicCitations = event.length > 0 || conditionReferences.size > 0;
    const basis = revision.eventBasis;
    const citationsUnavailable =
        basis?.kind === "public"
            ? (await framingPublicReferences(ctx, basis)).length < event.length
            : isUnresolvedEvent(basis) &&
              conditionReferences.size > 0 &&
              (await framingConditionalReferences(ctx, basis)).length <
                  conditionReferences.size;
    const confirmation = [
        failed
            ? "The latest proposed framing change was not saved. An earlier change was saved."
            : "Framing saved.",
        ...(saved.eventBasis === "open" ||
        saved.eventBasis === "unresolved_event"
            ? [
                  current
                      ? "The event remains open."
                      : "The event was left open in that revision.",
              ]
            : []),
        ...(hasPublicCitations
            ? [
                  ...(event.length
                      ? ["Public citation recorded for the event."]
                      : []),
                  ...(conditionReferences.size
                      ? [
                            "candidates" in saved.publicCitations
                                ? "Public citation recorded for candidate events."
                                : "Public citation recorded for conditional questions.",
                        ]
                      : []),
                  ...(citationsUnavailable
                      ? ["Some recorded passages are currently unavailable."]
                      : []),
              ]
            : ["No public citation was recorded."]),
        ...(!current ? ["The saved revision has since been superseded."] : []),
    ].join(" ");
    return {
        confirmation,
        latestAttempt: failed ? ("refused" as const) : ("saved" as const),
        saved,
        current,
        citationsUnavailable,
    };
}
