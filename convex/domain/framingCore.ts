import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import {
    attributedOpenEventInput,
    FRAMING_RECEIPT_OPERATION_VERSION,
    type framingContentValidator,
    framingEventBasis,
    framingRevisionResult,
    isMinimalAttributedOpenInput,
    type supportedProvisionalOpenEvent,
    unresolvedEventInput,
} from "@convex/domain/framingContracts";
import {
    requireFramingEditAuthority,
    researchQuestionCapacity,
} from "@convex/domain/framingEditAuthority";
import {
    companyProvisionalProgram,
    framingBasisAfterEdit,
    framingDocumentaryFieldIssues,
    prepareAttributedFraming,
    prepareProvisionalFraming,
    prepareUncertainFraming,
    prepareUnresolvedFraming,
    savedFramingReceipt,
    validateFramingPublicBasis,
} from "@convex/domain/framingProvenance";
import { MAX_RESEARCH_PLAN_QUESTIONS } from "@convex/domain/researchPlan";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import {
    supportsDirectedFraming,
    supportsFramingAttribution,
    supportsFramingContractCorrections,
    supportsFramingUncertainty,
} from "@convex/domain/workbenchContracts";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { renderedOutcomeFits } from "@convex/execution/agentDefinition";
import {
    requireDossierAuthority,
    requireMissionAuthority,
} from "@convex/execution/authority";
import { selectedEventRevision } from "@convex/execution/conversationBodies";
import {
    conversationInstructions,
    requireInstructionVersion,
} from "@convex/execution/conversationCore";
import {
    executionError,
    executionFailureCode,
    executionFailureIssues,
    protectedDiagnostic,
} from "@convex/execution/errors";
import { recordContextObservation } from "@convex/execution/journal";
import type { OperationAdvisory } from "@convex/execution/operationContracts";
import {
    prepareOperationEffect,
    retainOperationEffect,
} from "@convex/execution/operations";
import { turnFramingCitationPolicy } from "@convex/framingCitationPolicyCore";
import { framingAdvisoryReadLimits } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { validate } from "convex-helpers/validators";
import {
    dropPredicateForChoice,
    isCandidateOpenEvent,
    isUnresolvedEvent,
    supportsUnresolvedEventContract,
} from "./framingCondition";

export function validateFramingRequestKey(key: string) {
    if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(key))
        throw executionError("invalid_request_key");
}

/** Rejects a per-question or unexpected shape before the v14 boundary reads grouped fields. */
function requireAttributedOpenInput(basis: { kind: "open" }) {
    if (!validate(attributedOpenEventInput, basis))
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis",
                expected:
                    "On an open write, classify every question once across commonQuestionIds and group conditional questions by questionIds, hypothesis and a public basis.",
            },
        ]);
    return basis as Infer<typeof attributedOpenEventInput>;
}

type FramingSave = {
    runId: Id<"researchRuns">;
    expectedRevision: number;
    requestKey: string;
    content: Infer<typeof framingContentValidator>;
    eventChoice?: Doc<"framingRevisions">["eventChoice"];
    eventBasis?: Doc<"framingRevisions">["eventBasis"];
};

async function framingCapacityIssue(
    ctx: MutationCtx,
    run: Doc<"researchRuns">,
    previous: FramingSave["content"],
    content: FramingSave["content"],
) {
    // A draft left over capacity after a policy change may still be reduced or reworded.
    if (content.questions.length <= previous.questions.length) return;
    const capacity = await researchQuestionCapacity(ctx, run);
    if (capacity !== null && content.questions.length > capacity)
        return {
            path: "content.questions",
            expected: `At most ${capacity} research question${capacity === 1 ? "" : "s"}; documentary preparation cannot take on more in this workspace.`,
        };
}

async function prepareFramingSave(
    ctx: MutationCtx,
    args: FramingSave,
    origin: "analyst" | "workbench",
    confirmedChoice?: Doc<"framingRevisions">["eventChoice"],
) {
    const { run } = await requireDossierAuthority(ctx, args.runId);
    if (run.startMode !== "framed" || run.lifecycleState !== "framing")
        throw executionError("framing_fixed");
    validateFramingRequestKey(args.requestKey);
    let content = args.content;
    if (
        content.questions.length > MAX_RESEARCH_PLAN_QUESTIONS ||
        new TextEncoder().encode(stableStringify(content)).length > 65536 ||
        content.questions.some(
            (q) =>
                !q.id.trim() ||
                !q.text.trim() ||
                !q.rationale.trim() ||
                !q.shortLabel.trim(),
        ) ||
        new Set(content.questions.map((q) => q.id)).size !==
            content.questions.length
    )
        throw executionError("framing_invalid");
    const previous = await ctx.db
        .query("framingRevisions")
        .withIndex("by_run_and_key", (q) =>
            q.eq("runId", run._id).eq("requestKey", args.requestKey),
        )
        .unique();
    const current = run.currentFramingRevisionId
        ? await ctx.db.get(run.currentFramingRevisionId)
        : null;
    const baseline = previous ?? current;
    if (origin === "analyst") {
        const retainMembership =
            !args.eventChoice &&
            baseline?.eventBasis?.kind === "unresolved_event" &&
            baseline.content.scope === content.scope;
        content = {
            ...content,
            questions: content.questions.map(
                ({ candidateIds: _, ...question }) => {
                    const prior = retainMembership
                        ? baseline.content.questions.find(
                              (q) =>
                                  q.id === question.id &&
                                  q.text === question.text,
                          )
                        : undefined;
                    return prior?.candidateIds
                        ? { ...question, candidateIds: prior.candidateIds }
                        : question;
                },
            ),
        };
    }
    const eventBasis =
        args.eventBasis ??
        (baseline ? framingBasisAfterEdit(baseline, content) : undefined);
    const hash = sha256Hex(
        stableStringify(eventBasis ? { content, eventBasis } : content),
    );
    if (previous) {
        if (previous.contentHash !== hash)
            throw executionError("framing_identity_conflict");
        return { kind: "retained" as const, revision: previous.revision };
    }
    if (!current || current.revision !== args.expectedRevision)
        throw executionError("framing_version_conflict");
    const capacityIssue = await framingCapacityIssue(
        ctx,
        run,
        current.content,
        content,
    );
    if (capacityIssue)
        throw executionError("framing_question_capacity", [capacityIssue]);
    const eventChoice =
        args.eventChoice ??
        (eventBasis?.kind === "analyst" ? undefined : current.eventChoice);
    const protectedChoice = confirmedChoice ?? eventChoice;
    if (protectedChoice && !args.eventChoice) {
        const original = await ctx.db.get(
            protectedChoice.alternativesRevisionId,
        );
        if (
            !isCandidateOpenEvent(original?.eventBasis) ||
            isUnresolvedEvent(eventBasis) ||
            (origin === "workbench" && eventBasis?.kind === "public") ||
            content.questions.some((q) => {
                const source = original.content.questions.find(
                    (prior) => prior.id === q.id,
                );
                return (
                    source &&
                    dropPredicateForChoice(
                        original.eventBasis,
                        protectedChoice.candidateId,
                    )(source)
                );
            })
        )
            throw executionError("framing_analyst_conflict");
    }
    return {
        kind: "ready" as const,
        run,
        previousRevision: current.revision,
        draft: {
            runId: run._id,
            revision: current.revision + 1,
            content,
            eventBasis,
            ...(eventChoice ? { eventChoice } : {}),
            contentHash: hash,
            requestKey: args.requestKey,
        },
    };
}

async function persistFramingSave(
    ctx: MutationCtx,
    prepared: Extract<
        Awaited<ReturnType<typeof prepareFramingSave>>,
        { kind: "ready" }
    >,
    origin: "analyst" | "workbench",
    actor?: Doc<"agentExecutionEvents">["actor"],
) {
    const { run, draft, previousRevision } = prepared;
    const { revision, content, eventBasis } = draft;
    const id = await ctx.db.insert("framingRevisions", {
        ...draft,
        origin,
        createdAt: Date.now(),
    });
    await ctx.db.patch(run._id, {
        currentFramingRevisionId: id,
        updatedAt: Date.now(),
    });
    await recordContextObservation(ctx, run._id, {
        key: `framing:${id}`,
        topic: "framing",
        actor:
            actor ??
            (origin === "analyst" && run.ownerVisitorId
                ? { type: "visitor", visitorId: run.ownerVisitorId }
                : { type: "system" }),
        value: {
            revision,
            previousRevision,
            origin,
            content,
            ...(eventBasis ? { eventBasis } : {}),
            ...(draft.eventChoice ? { eventChoice: draft.eventChoice } : {}),
            fixed: false,
        },
    });
    if (origin === "analyst") {
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", run._id))
            .unique();
        const turn = conversation?.activeTurnId
            ? await ctx.db.get(conversation.activeTurnId)
            : null;
        if (turn?.status === "active")
            await ctx.db.patch(turn._id, {
                instructionVersion: turn.instructionVersion + 1,
            });
    }
    return id;
}

/** Persists a single versioned draft for direct analyst edits. */
export async function saveFraming(
    ctx: MutationCtx,
    args: FramingSave,
    origin: "analyst" | "workbench",
    actor?: Doc<"agentExecutionEvents">["actor"],
): Promise<number> {
    const prepared = await prepareFramingSave(ctx, args, origin);
    if (prepared.kind === "retained") return prepared.revision;
    await persistFramingSave(ctx, prepared, origin, actor);
    return prepared.draft.revision;
}

type WorkbenchFramingScope = {
    requestId: Id<"agentOperationRequests">;
    expectedGeneration: number;
};

/** Resolves authorization, framing validation and receipt capacity before a Workbench write. */
export async function prepareWorkbenchFraming(
    ctx: MutationCtx,
    args: WorkbenchFramingScope,
) {
    const request = await ctx.db.get(args.requestId);
    if (!request?.missionId || request.input.kind !== "adjust_framing")
        throw executionError("operation_not_allowed");
    const { mission, run } = await requireMissionAuthority(
        ctx,
        request.missionId,
        args.expectedGeneration,
    );
    if (mission.definitionId !== "workbench_v1")
        throw executionError("operation_not_allowed");
    await requireInstructionVersion(ctx, mission, request.instructionVersion);
    const citationPolicy = await turnFramingCitationPolicy(ctx, mission);
    const reportsCitations =
        request.operationVersion === FRAMING_RECEIPT_OPERATION_VERSION;
    if (request.effect?.outcome.kind === "success") {
        const { valueJson } = request.effect.outcome;
        if (reportsCitations) {
            const retained = request.effect.outcome;
            return {
                kind: "retained" as const,
                result:
                    "advisories" in retained && retained.advisories
                        ? { valueJson, advisories: retained.advisories }
                        : valueJson,
            };
        }
        const retained: unknown = JSON.parse(valueJson);
        if (!validate(framingRevisionResult, retained))
            throw executionError("operation_result_conflict");
        return { kind: "retained" as const, result: retained.revision };
    }
    const currentRevision = run.currentFramingRevisionId
        ? await ctx.db.get(run.currentFramingRevisionId)
        : null;
    if (
        !currentRevision ||
        currentRevision.revision !== request.input.expectedRevision
    )
        throw executionError("framing_version_conflict");
    const { messageId: causingMessageId } = request.input;
    const attributed = supportsFramingAttribution(mission.definitionVersion);
    let content: FramingSave["content"] = request.input.content;
    const uncertainty = supportsFramingUncertainty(mission.definitionVersion);
    const v20 = supportsUnresolvedEventContract(mission.definitionVersion);
    const inputBasis = request.input.eventBasis;
    const savedBasis = currentRevision.eventBasis;
    let confirmedChoice: Doc<"framingRevisions">["eventChoice"];
    if (savedBasis?.kind === "analyst" && savedBasis.clarifiedRevisionId) {
        const message = await ctx.db.get(savedBasis.messageId);
        const selectionId =
            message && (await selectedEventRevision(ctx, message));
        if (selectionId)
            confirmedChoice = (await ctx.db.get(selectionId))?.eventChoice;
    }
    const carryChoice =
        confirmedChoice &&
        (!inputBasis || inputBasis.kind === "none") &&
        savedBasis?.kind === "analyst"
            ? savedBasis
            : undefined;
    const unresolved =
        inputBasis?.kind === "unresolved_event" ? inputBasis : undefined;
    if ((unresolved && !v20) || (v20 && inputBasis?.kind === "open"))
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.kind",
                expected: v20
                    ? "Use unresolved_event for an ambiguous event."
                    : "Use the historical open event contract.",
            },
        ]);
    const candidateInput =
        inputBasis?.kind === "open" && "candidates" in inputBasis
            ? inputBasis
            : undefined;
    let proposedBasis =
        inputBasis?.kind === "unresolved_event" ||
        (inputBasis?.kind === "open" && "candidates" in inputBasis)
            ? undefined
            : inputBasis;
    if (candidateInput && !uncertainty)
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.candidates",
                expected: "Candidate events require Workbench version 16.",
            },
        ]);
    if (
        uncertainty &&
        proposedBasis?.kind === "open" &&
        !isMinimalAttributedOpenInput(requireAttributedOpenInput(proposedBasis))
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis",
                expected:
                    "Supply eventPhrase, commonQuestionIds and candidates for an open program.",
            },
        ]);
    const inheritSavedOpenBasis = () => {
        const saved = currentRevision.eventBasis;
        if (
            v20 &&
            (saved?.kind !== "unresolved_event" ||
                !currentRevision.content.scope.trim() ||
                stableStringify(currentRevision.content) !==
                    stableStringify(content))
        )
            throw executionError("framing_event_basis_invalid", [
                {
                    path: "eventBasis",
                    expected:
                        "Supply a full unresolved_event basis with activityExcerpt, eventPhrase and candidates, or declare none for ordinary framing. Only unchanged unresolved_event revisions allow carry-forward.",
                },
            ]);
        if (!currentRevision.content.scope.trim() || !isUnresolvedEvent(saved))
            throw executionError("framing_event_basis_invalid", [
                {
                    path: "eventBasis",
                    expected: uncertainty
                        ? "Declare none for ordinary framing, or supply eventPhrase, commonQuestionIds and candidates for an open program."
                        : "Declare the event basis explicitly on an established write: none for ordinary framing, or a full open partition (commonQuestionIds plus conditions). Omitting it only repeats an unchanged open program.",
                },
            ]);
        if (
            stableStringify(currentRevision.content) !==
            stableStringify(content)
        )
            throw executionError("framing_event_basis_invalid", [
                {
                    path: "eventBasis",
                    expected: uncertainty
                        ? "Supply eventPhrase, commonQuestionIds and candidates for a changed open program."
                        : "A changed program requires a full open write: classify every question once in commonQuestionIds or a condition group, and supply the public references for each condition.",
                },
            ]);
        return saved;
    };
    let inheritedOpenBasis:
        | ReturnType<typeof inheritSavedOpenBasis>
        | undefined;
    if (!carryChoice && (attributed || uncertainty)) {
        // A minimal open round-trip is resolved against the raw request before any stored basis is considered.
        const basis =
            proposedBasis?.kind === "open"
                ? requireAttributedOpenInput(proposedBasis)
                : undefined;
        if (
            (!candidateInput &&
                proposedBasis === undefined &&
                (!unresolved || !("candidates" in unresolved))) ||
            (basis !== undefined && isMinimalAttributedOpenInput(basis))
        ) {
            inheritedOpenBasis = inheritSavedOpenBasis();
        }
    } else {
        if (
            !proposedBasis &&
            currentRevision.eventBasis?.kind === "open" &&
            !isCandidateOpenEvent(currentRevision.eventBasis) &&
            currentRevision.content.scope === content.scope
        )
            proposedBasis = currentRevision.eventBasis;
        if (
            supportsDirectedFraming(mission.definitionVersion) &&
            proposedBasis?.kind === "open" &&
            proposedBasis.activityExcerpt === undefined &&
            proposedBasis.conditions === undefined &&
            currentRevision.content.scope.trim()
        ) {
            if (
                currentRevision.eventBasis?.kind !== "open" ||
                isCandidateOpenEvent(currentRevision.eventBasis) ||
                stableStringify(currentRevision.content) !==
                    stableStringify(content)
            )
                throw executionError("framing_open_preserve_program");
            proposedBasis = currentRevision.eventBasis;
        }
    }
    if (
        proposedBasis?.kind === "open" &&
        !supportsDirectedFraming(mission.definitionVersion) &&
        (proposedBasis.activityExcerpt !== undefined ||
            proposedBasis.conditions !== undefined)
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis",
                expected:
                    "This Workbench version accepts only the open event kind without activity or conditions.",
            },
        ]);
    if (
        !attributed &&
        proposedBasis?.kind === "open" &&
        "commonQuestionIds" in proposedBasis &&
        proposedBasis.commonQuestionIds !== undefined
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.commonQuestionIds",
                expected:
                    "Classified common questions require Workbench version 14 or later. Classify each conditional question with its own condition.",
            },
        ]);
    if (
        !attributed &&
        proposedBasis?.kind === "open" &&
        proposedBasis.conditions?.some(
            (condition) => "questionIds" in condition,
        )
    )
        throw executionError("framing_event_basis_invalid", [
            {
                path: "eventBasis.conditions",
                expected:
                    "Grouped conditions require Workbench version 14 or later. Classify each conditional question with its own questionId.",
            },
        ]);
    if (!inheritedOpenBasis && attributed && proposedBasis?.kind === "open") {
        const prepared = await prepareAttributedFraming(ctx, {
            basis: requireAttributedOpenInput(proposedBasis),
            content,
            current: currentRevision,
            mission,
            request,
            messageId: causingMessageId,
            citationPolicy,
        });
        content = prepared.content;
        proposedBasis = prepared.basis;
    } else if (
        !attributed &&
        proposedBasis?.kind === "open" &&
        supportsDirectedFraming(mission.definitionVersion) &&
        (supportsFramingContractCorrections(mission.definitionVersion) ||
            proposedBasis.activityExcerpt !== undefined ||
            proposedBasis.conditions !== undefined ||
            currentRevision.content.scope.trim())
    ) {
        const prepared = await prepareProvisionalFraming(ctx, {
            basis: proposedBasis as Infer<typeof supportedProvisionalOpenEvent>,
            content,
            current: currentRevision,
            mission,
            request,
            messageId: causingMessageId,
            citationPolicy,
        });
        content = prepared.content;
        proposedBasis = prepared.basis;
    } else if (!inheritedOpenBasis && proposedBasis?.kind === "open") {
        if (
            currentRevision.origin !== "initial" &&
            (currentRevision.origin !== "workbench" ||
                currentRevision.eventBasis?.kind !== "open")
        )
            throw executionError("framing_open_preserve_program");
        // The proposed wording may already assume an answer to the clarification.
        const company =
            run.companySnapshot?.legalName ?? "the selected company";
        content = companyProvisionalProgram(company);
    }
    if (request.operationVersion === 2 || reportsCitations)
        await requireFramingEditAuthority(ctx, mission, {
            messageId: causingMessageId,
            proposed: content,
        });
    if (
        !candidateInput &&
        !unresolved &&
        !proposedBasis &&
        request.input.eventBasisRequired &&
        currentRevision.content.scope !== content.scope
    )
        throw executionError("framing_event_basis_required");
    let eventBasis: Doc<"framingRevisions">["eventBasis"];
    const fieldIssues = reportsCitations
        ? framingDocumentaryFieldIssues(content)
        : [];
    let contentCode = "framing_documentary_reference_in_text";
    if (v20) {
        if (!unresolved && inheritedOpenBasis?.kind !== "unresolved_event") {
            for (const [i, question] of content.questions.entries()) {
                if (question.candidateIds === undefined) continue;
                if (!fieldIssues.length)
                    contentCode = "framing_event_basis_invalid";
                fieldIssues.push({
                    path: `content.questions[${i}].candidateIds`,
                    expected:
                        "Omit candidateIds when there are no unresolved candidate events.",
                });
            }
        }
        const capacityIssue = await framingCapacityIssue(
            ctx,
            run,
            currentRevision.content,
            content,
        );
        if (capacityIssue) {
            if (!fieldIssues.length) contentCode = "framing_question_capacity";
            fieldIssues.push(capacityIssue);
        }
    }
    try {
        if (carryChoice) eventBasis = carryChoice;
        else if (unresolved && validate(unresolvedEventInput, unresolved)) {
            eventBasis = await prepareUnresolvedFraming(ctx, {
                basis: unresolved,
                content,
                current: currentRevision,
                mission,
                request,
                messageId: causingMessageId,
                citationPolicy,
            });
        } else if (candidateInput) {
            eventBasis = await prepareUncertainFraming(ctx, {
                basis: candidateInput,
                content,
                current: currentRevision,
                mission,
                request,
                messageId: causingMessageId,
                citationPolicy,
            });
        } else if (inheritedOpenBasis) {
            eventBasis = inheritedOpenBasis;
        } else if (proposedBasis?.kind === "analyst") {
            const instructions = await conversationInstructions(ctx, mission);
            const message = instructions?.messages.find(
                ({ messageId }) => messageId === causingMessageId,
            );
            const selectedRevision = message?.eventSelectionRevisionId
                ? await ctx.db.get(message.eventSelectionRevisionId)
                : null;
            const selectedChoice = selectedRevision?.eventChoice;
            if (
                !message ||
                !proposedBasis.excerpt.trim() ||
                (message.eventSelectionRevisionId
                    ? !selectedChoice ||
                      selectedRevision?.runId !== run._id ||
                      selectedChoice.label !== proposedBasis.excerpt
                    : !message.text.includes(proposedBasis.excerpt))
            )
                throw executionError("framing_event_basis_invalid", [
                    {
                        path: "eventBasis.excerpt",
                        expected:
                            "Copy a nonblank exact excerpt identifying the event from the active analyst message without surrounding quotation marks. Otherwise keep the event open or use adopted public readings.",
                    },
                ]);
            const choice = currentRevision.eventChoice ?? confirmedChoice;
            if (choice) {
                const delivery = await ctx.db.get(message.messageId);
                const observed = delivery?.framingBaseRevisionId
                    ? await ctx.db.get(delivery.framingBaseRevisionId)
                    : null;
                const beforeChoice = await ctx.db.get(choice.baseRevisionId);
                if (
                    !observed ||
                    !beforeChoice ||
                    observed.runId !== run._id ||
                    beforeChoice.runId !== run._id ||
                    observed.revision <= beforeChoice.revision
                )
                    throw executionError("framing_analyst_conflict");
            }
            if (
                selectedChoice &&
                !(
                    currentRevision.eventBasis?.kind === "analyst" &&
                    currentRevision.eventBasis.messageId ===
                        message.messageId &&
                    currentRevision.eventBasis.excerpt === selectedChoice.label
                )
            ) {
                if (
                    !choice ||
                    choice.candidateId !== selectedChoice.candidateId ||
                    choice.alternativesRevisionId !==
                        selectedChoice.alternativesRevisionId
                )
                    throw executionError("framing_analyst_conflict");
                confirmedChoice = choice;
            }
            if (
                !selectedChoice &&
                (savedBasis?.kind !== "analyst" ||
                    message.messageId !== savedBasis.messageId)
            )
                confirmedChoice = undefined;
            const previous = currentRevision.eventBasis;
            const clarifiedRevisionId =
                choice?.alternativesRevisionId ??
                (uncertainty &&
                isCandidateOpenEvent(previous) &&
                Date.parse(message.receivedAt) > currentRevision.createdAt &&
                proposedBasis.excerpt.trim().toLowerCase() !==
                    previous.eventPhrase.trim().toLowerCase()
                    ? currentRevision._id
                    : previous?.kind === "analyst" &&
                        previous.messageId === message.messageId &&
                        previous.excerpt === proposedBasis.excerpt
                      ? previous.clarifiedRevisionId
                      : undefined);
            eventBasis = {
                ...proposedBasis,
                messageId: message.messageId,
                ...(clarifiedRevisionId ? { clarifiedRevisionId } : {}),
            };
        } else if (proposedBasis?.kind === "public") {
            eventBasis = await validateFramingPublicBasis(ctx, {
                basis: proposedBasis,
                current: currentRevision,
                scope: content.scope,
                mission,
                request,
                messageId: causingMessageId,
                citationPolicy,
            });
        } else if (proposedBasis === undefined) {
            eventBasis = undefined;
        } else if (validate(framingEventBasis, proposedBasis)) {
            // Every remaining basis must already be a stored per-question revision shape.
            eventBasis = proposedBasis as Doc<"framingRevisions">["eventBasis"];
        } else {
            throw executionError("framing_event_basis_invalid", [
                {
                    path: "eventBasis",
                    expected:
                        "Save only an event basis the revision format supports; grouped v14 input is unfolded before storage.",
                },
            ]);
        }
    } catch (error) {
        const issues = executionFailureIssues(error);
        if (!v20 || !issues || !fieldIssues.length) throw error;
        throw executionError(executionFailureCode(error) ?? contentCode, [
            ...issues,
            ...fieldIssues,
        ]);
    }
    if (fieldIssues.length)
        throw executionError(
            contentCode,
            v20 ? fieldIssues : fieldIssues.slice(0, 1),
        );
    const prepared = await prepareFramingSave(
        ctx,
        {
            runId: mission.runId,
            expectedRevision: request.input.expectedRevision,
            requestKey: `operation:${request._id}`,
            content,
            eventBasis,
        },
        "workbench",
        confirmedChoice,
    );
    if (prepared.kind !== "ready")
        throw executionError("operation_result_conflict");
    const value = reportsCitations
        ? savedFramingReceipt(prepared.draft)
        : { revision: prepared.draft.revision };
    await prepareOperationEffect(ctx, request, value);
    return {
        kind: "ready" as const,
        prepared,
        missionId: mission._id,
        request,
        value,
        reportsCitations,
        definitionVersion: mission.definitionVersion,
    };
}

export async function persistWorkbenchFraming(
    ctx: MutationCtx,
    state: Awaited<ReturnType<typeof prepareWorkbenchFraming>>,
): Promise<
    number | string | { valueJson: string; advisories: OperationAdvisory[] }
> {
    if (state.kind === "retained") return state.result;
    const { prepared, missionId, request, value, reportsCitations } = state;
    const revisionId = await persistFramingSave(ctx, prepared, "workbench", {
        type: "agent",
        missionId,
    });
    let advisories: OperationAdvisory[] | undefined;
    let diagnostic: ReturnType<typeof protectedDiagnostic> | undefined;
    const definition = getAgentDefinition(
        "workbench_v1",
        state.definitionVersion,
    );
    const basis = prepared.draft.eventBasis;
    if (
        basis &&
        (supportsUnresolvedEventContract(state.definitionVersion)
            ? basis?.kind === "unresolved_event" || basis?.kind === "public"
            : basis?.kind === "open") &&
        definition.advisoryMethods?.unread_competing_leads
    ) {
        try {
            const limits = framingAdvisoryReadLimits(
                await ctx.meta.getTransactionMetrics(),
            );
            const advisory: OperationAdvisory | null = Object.values(
                limits,
            ).every((limit) => limit > 0)
                ? await ctx.runQuery(
                      internal.framingAdvisories.competingLeadAdvisory,
                      { requestId: request._id, basis },
                      { transactionLimits: limits },
                  )
                : null;
            if (
                advisory &&
                renderedOutcomeFits(definition, {
                    kind: "success",
                    valueJson: JSON.stringify(value),
                    advisories: [advisory],
                })
            ) {
                advisories = [advisory];
            }
        } catch (error) {
            diagnostic = protectedDiagnostic(error, "effect_callback");
        }
    }
    const valueJson = await retainOperationEffect(
        ctx,
        request,
        { kind: "framing_revision", revisionId },
        value,
        advisories,
        diagnostic,
    );
    if (advisories) return { valueJson, advisories };
    return reportsCitations ? valueJson : prepared.draft.revision;
}

/** Applies a retained Workbench framing request inside the caller's transaction. */
export async function applyFromWorkbenchInTx(
    ctx: MutationCtx,
    args: WorkbenchFramingScope,
) {
    return persistWorkbenchFraming(
        ctx,
        await prepareWorkbenchFraming(ctx, args),
    );
}
