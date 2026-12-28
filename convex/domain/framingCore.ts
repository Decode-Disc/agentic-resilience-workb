import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import {
    type UnreadResult,
    unhandledResultIssues,
} from "@convex/domain/framingAdvisories";
import {
    type framingContentValidator,
    type undatedResultsNotOpened,
    unresolvedEventInput,
} from "@convex/domain/framingContracts";
import {
    requireFramingEditAuthority,
    researchQuestionCapacity,
} from "@convex/domain/framingEditAuthority";
import { holdProgramForReply } from "@convex/domain/framingPresentation";
import {
    framingBasisAfterEdit,
    framingDocumentaryFieldIssues,
    prepareUnresolvedFraming,
    savedFramingReceipt,
    validateFramingPublicBasis,
} from "@convex/domain/framingProvenance";
import { MAX_RESEARCH_PLAN_QUESTIONS } from "@convex/domain/researchPlan";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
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
    persistedExecutionError,
    protectedDiagnostic,
} from "@convex/execution/errors";
import { recordContextObservation } from "@convex/execution/journal";
import type { OperationAdvisory } from "@convex/execution/operationContracts";
import {
    prepareOperationEffect,
    retainOperationEffect,
} from "@convex/execution/operations";
import type { ExecutionErrorCode } from "@convex/execution/refusalCodes";
import { turnFramingCitationPolicy } from "@convex/framingCitationPolicyCore";
import { framingAdvisoryReadLimits } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { validate } from "convex-helpers/validators";
import { dropPredicateForChoice, isUnresolvedEvent } from "./framingCondition";

export function validateFramingRequestKey(key: string) {
    if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(key))
        throw executionError("invalid_request_key");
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
            expected: `At most ${capacity} framed question${capacity === 1 ? "" : "s"}; documentary preparation cannot take on more in this workspace.`,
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
            !isUnresolvedEvent(original?.eventBasis) ||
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

/** A save whose evidence cannot be read within the transaction is kept, with a protected diagnostic. */
async function reviewEvidence(
    ctx: MutationCtx,
    requestId: Id<"agentOperationRequests">,
    basis: Doc<"framingRevisions">["eventBasis"],
) {
    const unreviewed = {
        unhandled: [],
        undated: null,
        advisory: null,
        diagnostic: undefined,
    };
    if (basis?.kind !== "unresolved_event" && basis?.kind !== "public")
        return unreviewed;
    try {
        const limits = framingAdvisoryReadLimits(
            await ctx.meta.getTransactionMetrics(),
        );
        if (!Object.values(limits).every((limit) => limit > 0))
            return unreviewed;
        const review: {
            unhandled: UnreadResult[];
            undated: Infer<typeof undatedResultsNotOpened> | null;
            advisory: OperationAdvisory | null;
        } = await ctx.runQuery(
            internal.framingAdvisories.reviewFramingEvidence,
            { requestId, basis },
            { transactionLimits: limits },
        );
        return { ...review, diagnostic: undefined };
    } catch (error) {
        return {
            ...unreviewed,
            diagnostic: protectedDiagnostic(error, "effect_callback"),
        };
    }
}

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
    if (request.effect?.outcome.kind === "success") {
        const retained = request.effect.outcome;
        return {
            kind: "retained" as const,
            result:
                "advisories" in retained && retained.advisories
                    ? {
                          valueJson: retained.valueJson,
                          advisories: retained.advisories,
                      }
                    : retained.valueJson,
        };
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
    // An empty list names no candidate, exactly like an omitted one.
    const content: FramingSave["content"] = {
        ...request.input.content,
        questions: request.input.content.questions.map(
            ({ candidateIds, ...question }) =>
                candidateIds?.length ? { ...question, candidateIds } : question,
        ),
    };
    const savedBasis = currentRevision.eventBasis;
    const inputBasis =
        request.input.eventBasis ??
        (savedBasis?.kind === "none" &&
        currentRevision.content.scope === content.scope
            ? savedBasis
            : undefined);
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
    const proposedBasis =
        inputBasis?.kind === "unresolved_event" ? undefined : inputBasis;
    const inheritSavedUnresolvedBasis = () => {
        const saved = currentRevision.eventBasis;
        if (
            saved?.kind !== "unresolved_event" ||
            !currentRevision.content.scope.trim() ||
            stableStringify(currentRevision.content) !==
                stableStringify(content)
        )
            throw executionError("framing_event_basis_invalid", [
                {
                    path: "eventBasis",
                    expected:
                        "Supply a full unresolved_event basis with activityExcerpt, eventPhrase and candidates, or declare none for ordinary framing. Only unchanged unresolved_event revisions allow carry-forward.",
                },
            ]);
        return saved;
    };
    let inheritedUnresolvedBasis:
        | ReturnType<typeof inheritSavedUnresolvedBasis>
        | undefined;
    if (
        !carryChoice &&
        !proposedBasis &&
        !(unresolved && "candidates" in unresolved)
    )
        inheritedUnresolvedBasis = inheritSavedUnresolvedBasis();
    await requireFramingEditAuthority(ctx, mission, {
        messageId: causingMessageId,
        proposed: content,
    });
    if (
        !unresolved &&
        !proposedBasis &&
        request.input.eventBasisRequired &&
        currentRevision.content.scope !== content.scope
    )
        throw executionError("framing_event_basis_required");
    let eventBasis: Doc<"framingRevisions">["eventBasis"];
    const fieldIssues = framingDocumentaryFieldIssues(content);
    let contentCode: ExecutionErrorCode =
        "framing_documentary_reference_in_text";
    if (!unresolved && !inheritedUnresolvedBasis) {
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
        } else if (inheritedUnresolvedBasis) {
            eventBasis = inheritedUnresolvedBasis;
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
                (isUnresolvedEvent(previous) &&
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
        } else {
            // Only `none`, or no basis, remains.
            eventBasis = proposedBasis;
        }
    } catch (error) {
        const issues = executionFailureIssues(error);
        if (!issues || !fieldIssues.length) throw error;
        throw persistedExecutionError(
            executionFailureCode(error),
            contentCode,
            [...issues, ...fieldIssues],
        );
    }
    const review = await reviewEvidence(ctx, request._id, eventBasis);
    const unhandledIssues = unhandledResultIssues(review.unhandled);
    if (fieldIssues.length)
        throw executionError(contentCode, [...fieldIssues, ...unhandledIssues]);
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
    // Thrown after every other check so that their refusal codes keep priority.
    if (unhandledIssues.length)
        throw executionError(
            "framing_search_results_unhandled",
            unhandledIssues,
        );
    const value = {
        ...savedFramingReceipt(prepared.draft),
        ...(review.undated ? { undatedResultsNotOpened: review.undated } : {}),
    };
    await prepareOperationEffect(ctx, request, value);
    return {
        kind: "ready" as const,
        prepared,
        missionId: mission._id,
        request,
        value,
        advisory: review.advisory,
        diagnostic: review.diagnostic,
        definitionVersion: mission.definitionVersion,
    };
}

export async function persistWorkbenchFraming(
    ctx: MutationCtx,
    state: Awaited<ReturnType<typeof prepareWorkbenchFraming>>,
): Promise<string | { valueJson: string; advisories: OperationAdvisory[] }> {
    if (state.kind === "retained") return state.result;
    const { prepared, missionId, request, value } = state;
    const revisionId = await persistFramingSave(ctx, prepared, "workbench", {
        type: "agent",
        missionId,
    });
    await holdProgramForReply(
        ctx,
        missionId,
        prepared.run.currentFramingRevisionId,
    );
    const { advisory, diagnostic } = state;
    const advisories =
        advisory &&
        renderedOutcomeFits(
            getAgentDefinition("workbench_v1", state.definitionVersion),
            request._id,
            {
                kind: "success",
                valueJson: JSON.stringify(value),
                advisories: [advisory],
            },
        )
            ? [advisory]
            : undefined;
    const valueJson = await retainOperationEffect(
        ctx,
        request,
        { kind: "framing_revision", revisionId },
        value,
        advisories,
        diagnostic,
    );
    if (advisories) return { valueJson, advisories };
    return valueJson;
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
