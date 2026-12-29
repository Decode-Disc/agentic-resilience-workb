import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import { requireDossierAuthority } from "@convex/execution/authority";
import { readConversationWording } from "@convex/execution/conversationBodies";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import { recordContextObservation } from "@convex/execution/journal";
import { SOURCES_HANDOFF_READ_CAPACITY } from "@convex/resourcePolicy";
import { agentName, phaseName } from "./agentIdentities";
import { copiedFilingDocument, sourceStandingFor } from "./filingCopies";
import { messageLinks } from "./framingUrls";
import { insertPendingManualSource } from "./pendingManualSource";
import { readSourceCandidateCapacity } from "./sourceCandidateCapacity";
import { sha256Hex, stableStringify } from "./sourcePassages";
import { preparationFailureCode } from "./sourcePreparationAuthority";
import { SourceReviewReads } from "./sourceReviewReads";
import { sourcesInstructionTreatment } from "./sources";
import {
    assertSourcesCompletionCapacity,
    engagedSourcesControls,
} from "./sourcesCompletionCapacity";
import { addressTitle } from "./sourceTitle";
import { type SuppliedLink, unopenedLinksStatement } from "./suppliedLinks";
import {
    isResumableResearchPause,
    isSourcesSettlementPause,
} from "./transitions";

/** Most recent analyst instruction rows delivered in one context window. */
const WORKBENCH_INSTRUCTION_WINDOW = 20;

/**
 * Reads one row beyond the delivery window so this owner can report whether
 * older requests exist without returning the extra row.
 */
async function recentInstructionWindow(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
) {
    const rows = await ctx.db
        .query("workbenchInstructions")
        .withIndex("by_run", (q) => q.eq("runId", runId))
        .order("desc")
        .take(WORKBENCH_INSTRUCTION_WINDOW + 1);
    return {
        requests: rows.slice(0, WORKBENCH_INSTRUCTION_WINDOW),
        complete: rows.length <= WORKBENCH_INSTRUCTION_WINDOW,
    };
}

/** Original messages represented by the existing Workbench facts projection. */
export async function workbenchInstructionMessageIds(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
) {
    const { requests } = await recentInstructionWindow(ctx, runId);
    return [...new Set(requests.map((request) => request.messageId))];
}

/** The delivered instruction rows and whether the window contains every stored request. */
export async function readWorkbenchInstructionWindow(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
) {
    const { requests, complete } = await recentInstructionWindow(ctx, runId);
    const preparationIds = [
        ...new Set(
            requests.flatMap((request) =>
                request.preparationId ? [request.preparationId] : [],
            ),
        ),
    ];
    const preparations = new Map(
        preparationIds.map((id) => [id, ctx.db.get(id)] as const),
    );
    return {
        complete,
        requests: await Promise.all(
            requests.map(async (request) => {
                const preparation = request.preparationId
                    ? await preparations.get(request.preparationId)
                    : null;
                const finished =
                    preparation && preparation.status !== "started";
                const needOutcome = request.needId
                    ? preparation?.sourcesMission?.result?.needs.find(
                          (n) => n.needId === request.needId,
                      )
                    : undefined;
                const requestFinished = preparation?.sourcesMission
                    ? !!needOutcome && needOutcome.unperformed.length === 0
                    : preparation?.status === "complete";
                const unopenedLinks = finished
                    ? unopenedLinksStatement(
                          request.links ?? [],
                          preparation.sourcesMission?.result
                              ?.unopenedSuppliedDocuments ?? [],
                      )
                    : undefined;
                const ended =
                    "This preparation has ended. Inspect Documents for the retained material, limitations and any unperformed work.";
                return {
                    ...request,
                    transmissionStatus: request.status,
                    status: finished
                        ? requestFinished && !unopenedLinks
                            ? ("completed" as const)
                            : ("limited" as const)
                        : request.status,
                    outcome: finished
                        ? unopenedLinks
                            ? `${unopenedLinks} ${ended}`
                            : ended
                        : request.outcome,
                };
            }),
        ),
    };
}

export async function readWorkbenchInstructions(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
) {
    return (await readWorkbenchInstructionWindow(ctx, runId)).requests;
}

/** Model-facing requests preserve actual analyst wording and treatment without persistence metadata. */
export async function projectWorkbenchInstructions(
    ctx: QueryCtx,
    requests: Awaited<ReturnType<typeof readWorkbenchInstructions>>,
    loaded?: Map<Id<"agentMessageDeliveries">, string>,
    wordingReferences?: ReadonlyMap<Id<"agentMessageDeliveries">, string>,
) {
    const messageIds = [
        ...new Set(requests.map((request) => request.messageId)),
    ];
    const messages = await Promise.all(messageIds.map((id) => ctx.db.get(id)));
    const texts = new Map<Id<"agentMessageDeliveries">, string>();
    const conversationIds = [
        ...new Set(
            messages.flatMap((message) =>
                message ? [message.conversationId] : [],
            ),
        ),
    ];
    for (const conversationId of conversationIds) {
        const conversation = await ctx.db.get(conversationId);
        if (!conversation)
            throw executionError("conversation_message_unavailable");
        const group = messages.filter(
            (message) => message?.conversationId === conversationId,
        );
        const selected = group.flatMap((message) => (message ? [message] : []));
        if (
            selected.some(
                (message) =>
                    message.role !== "user" ||
                    message.runId !== conversation.runId ||
                    !requests.some(
                        (request) =>
                            request.messageId === message._id &&
                            request.runId === conversation.runId,
                    ),
            )
        )
            throw executionError("conversation_message_unavailable");
        const bodyReads = selected.filter(
            (message) => !wordingReferences?.has(message._id),
        );
        const original = await readConversationWording(ctx, bodyReads, loaded);
        bodyReads.forEach((message, index) => {
            const text = original[index];
            if (text === undefined)
                throw executionError("conversation_message_unavailable");
            texts.set(message._id, text);
        });
    }
    return requests.map((request) => {
        const originalText = texts.get(request.messageId);
        const originalTextHash = wordingReferences?.get(request.messageId);
        if (originalText === undefined && !originalTextHash)
            throw executionError("conversation_message_unavailable");
        return {
            instructionId: request._id,
            messageId: request.messageId,
            ...(originalTextHash ? { originalTextHash } : { originalText }),
            interpretedNeed: request.interpretedNeed,
            target: request.target ?? null,
            needId: request.needId ?? null,
            preparationId: request.preparationId ?? null,
            framingRevisionId: request.framingRevisionId,
            status: request.status,
            transmissionStatus: request.transmissionStatus,
            outcome: request.outcome,
            links: request.links ?? [],
            linksTotal: request.links?.length ?? 0,
        };
    });
}

/** A registered request must receive an outcome before preparation can close. */
export async function hasWaitingWorkbenchInstructions(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
) {
    return !!(await ctx.db
        .query("workbenchInstructions")
        .withIndex("by_run_and_status", (q) =>
            q.eq("runId", runId).eq("status", "waiting"),
        )
        .first());
}

/** Treatment changes and their observed result commit together, independently of the original transmission. */
async function updateInstructionTreatment(
    ctx: MutationCtx,
    request: Doc<"workbenchInstructions">,
    patch: Pick<Doc<"workbenchInstructions">, "status" | "outcome"> &
        Partial<
            Pick<
                Doc<"workbenchInstructions">,
                "preparationId" | "needId" | "links"
            >
        >,
) {
    await ctx.db.patch(request._id, patch);
    const value = {
        event: "instruction_treatment_changed",
        instructionId: request._id,
        messageId: request.messageId,
        interpretedNeed: request.interpretedNeed,
        status: patch.status,
        outcome: patch.outcome,
        preparationId: patch.preparationId ?? request.preparationId ?? null,
        needId: patch.needId ?? request.needId ?? null,
    };
    await recordContextObservation(ctx, request.runId, {
        key: `instruction-treatment:${request._id}:${sha256Hex(stableStringify(value))}`,
        topic: "analyst_request",
        actor: { type: "system" },
        value,
    });
}

/** Adds the links of a delivered request to the dossier, so the Source researcher can open them; an ended preparation adds nothing. */
async function recordSuppliedLinks(
    ctx: MutationCtx,
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    request: Doc<"workbenchInstructions">,
    visitorId: Id<"visitors">,
    ended: boolean,
): Promise<SuppliedLink[]> {
    const message = await ctx.db.get(request.messageId);
    if (!message) throw executionError("conversation_message_unavailable");
    const [text = ""] = await readConversationWording(ctx, [message]);
    const links = messageLinks(text);
    if (!links.length) return [];
    const scope = {
        runId: request.runId,
        corpusRevisionId: preparation.corpusRevisionId,
    };
    let { remaining } = await readSourceCandidateCapacity(
        ctx.db,
        request.runId,
    );
    const recorded: SuppliedLink[] = [];
    for (const { url, canonicalUrl } of links) {
        if (!canonicalUrl) {
            recorded.push({ url, notAdded: "address_not_supported" });
            continue;
        }
        const copied = copiedFilingDocument(canonicalUrl);
        const known =
            (await ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q
                        .eq("runId", request.runId)
                        .eq("canonicalUrl", canonicalUrl),
                )
                .unique()) ??
            (copied
                ? await sourceStandingFor(
                      ctx.db,
                      scope,
                      copied,
                      await reads.sources(),
                  )
                : undefined);
        if (known) {
            const rejected =
                (await reads.decision(scope.corpusRevisionId, known._id)) ===
                "rejected";
            const unopened =
                ended && !(await reads.captureState(known._id)).committed;
            recorded.push(
                rejected
                    ? { url, notAdded: "excluded" }
                    : unopened
                      ? { url, notAdded: "preparation_ended" }
                      : { url, sourceId: known._id },
            );
        } else if (ended) recorded.push({ url, notAdded: "preparation_ended" });
        else if (remaining < 1)
            recorded.push({ url, notAdded: "dossier_full" });
        else {
            remaining--;
            recorded.push({
                url,
                sourceId: await insertPendingManualSource(ctx, {
                    ...scope,
                    reviewerVisitorId: visitorId,
                    canonicalUrl,
                    title: addressTitle(canonicalUrl),
                    providerReference: `message:${message._id}`,
                    now: Date.now(),
                }),
            });
        }
    }
    return recorded;
}

/** Delivers bounded instruction batches while preserving admitted material and individual outcomes. */
export async function processWorkbenchInstructions(
    ctx: MutationCtx,
    { runId }: { runId: Id<"researchRuns"> },
    sharedReads?: SourceReviewReads,
): Promise<null> {
    const { run, visitor } = await requireDossierAuthority(ctx, runId);
    const requests = await ctx.db
        .query("workbenchInstructions")
        .withIndex("by_run_and_status", (q) =>
            q.eq("runId", runId).eq("status", "waiting"),
        )
        .take(20);
    if (!requests.length) return null;
    const preparation = run.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    const settling =
        isSourcesSettlementPause(run) &&
        preparation?.settlementRequestedAt !== undefined;
    if (
        (isResumableResearchPause(run) || run.researchPauseRequested) &&
        !settling
    )
        return null;
    if (run.sourcesProtocol === "sources_mission_v1") {
        let data =
            preparation?.runId === run._id
                ? preparation.sourcesMission
                : undefined;
        if (
            !data &&
            [
                "draft",
                "checking_public_evidence",
                "discovering_sources",
            ].includes(run.lifecycleState)
        )
            return null;
        const reads =
            sharedReads ??
            new SourceReviewReads(
                ctx.db,
                run._id,
                SOURCES_HANDOFF_READ_CAPACITY,
            );
        const controlEngaged =
            preparation?.status === "started" &&
            data &&
            !data.result &&
            (await engagedSourcesControls(reads, data)).length > 0;
        const framing = run.fixedFramingRevisionId
            ? await ctx.db.get(run.fixedFramingRevisionId)
            : null;
        for (const request of requests) {
            const target = request.target;
            if (request.framingRevisionId !== run.fixedFramingRevisionId) {
                await updateInstructionTreatment(ctx, request, {
                    status: "limited",
                    outcome:
                        "This request refers to an earlier framing and cannot change the fixed research program.",
                });
                continue;
            }
            if (target?.kind === "existing_need") {
                const need = data?.needs.find(({ id }) => id === target.needId);
                if (!preparation || !need) {
                    await updateInstructionTreatment(ctx, request, {
                        status: "limited",
                        outcome:
                            "That documentary need is unavailable in the current preparation.",
                    });
                    continue;
                }
                const saved = data?.result?.needs.find(
                    ({ needId }) => needId === need.id,
                );
                const ended =
                    preparation.status !== "started" || !!data?.result;
                await updateInstructionTreatment(ctx, request, {
                    status:
                        ended && (!saved || saved.unperformed.length)
                            ? "limited"
                            : "transmitted",
                    preparationId: preparation._id,
                    needId: need.id,
                    links: await recordSuppliedLinks(
                        ctx,
                        reads,
                        preparation,
                        request,
                        visitor._id,
                        ended,
                    ),
                    outcome: ended
                        ? `Your request refers to existing ${phaseName("sourcePreparation")} work. Inspect its recorded material and limitations.`
                        : `The ${agentName("sources")} already has this check in its preparation.`,
                });
                continue;
            }
            if (controlEngaged) continue;
            const questionId =
                target?.kind === "new_need" ? target.questionId : undefined;
            if (
                questionId !== undefined &&
                !framing?.content.questions.some(({ id }) => id === questionId)
            ) {
                await updateInstructionTreatment(ctx, request, {
                    status: "limited",
                    outcome:
                        "That question is outside the fixed research program.",
                });
                continue;
            }
            if (settling) {
                await updateInstructionTreatment(ctx, request, {
                    status: "limited",
                    outcome:
                        "You chose to use what's prepared. This request was not carried out before preparation ended.",
                });
                continue;
            }
            const treatment = sourcesInstructionTreatment(
                preparation
                    ? { status: preparation.status, sourcesMission: data }
                    : null,
            );
            if (!preparation || !data || treatment.status !== "open") {
                await updateInstructionTreatment(ctx, request, {
                    status: "limited",
                    outcome: treatment.description,
                });
                continue;
            }
            const needId = `instruction:${request._id}`;
            const proposed = {
                ...data,
                needListRevision: data.needListRevision + 1,
                needs: [
                    ...data.needs,
                    {
                        id: needId,
                        version: 1,
                        information: request.interpretedNeed,
                        questionIds:
                            questionId === undefined ? [] : [questionId],
                        commonContext: false,
                    },
                ],
            };
            try {
                await assertSourcesCompletionCapacity(
                    reads,
                    preparation,
                    proposed,
                    null,
                    request.requestId,
                );
            } catch (error) {
                const code =
                    executionFailureCode(error) ??
                    preparationFailureCode(error);
                if (
                    code !== "sources_result_capacity" &&
                    code !== "source_review_capacity"
                )
                    throw error;
                await updateInstructionTreatment(ctx, request, {
                    status: "limited",
                    outcome:
                        "Your request exceeds the remaining preparation capacity. The material already prepared remains available. Refine the request to continue.",
                });
                continue;
            }
            data = proposed;
            await updateInstructionTreatment(ctx, request, {
                status: "transmitted",
                preparationId: preparation._id,
                needId,
                links: await recordSuppliedLinks(
                    ctx,
                    reads,
                    preparation,
                    request,
                    visitor._id,
                    false,
                ),
                outcome: `Your request was transmitted to the ${agentName("sources")}. Its treatment is still in progress.`,
            });
        }
        if (preparation && data && data !== preparation.sourcesMission)
            await ctx.db.patch(preparation._id, { sourcesMission: data });
        return null;
    }
    for (const request of requests) {
        await updateInstructionTreatment(ctx, request, {
            status: "limited",
            outcome:
                "This request cannot reopen the fixed source set or begin another documentary phase.",
        });
    }
    if (requests.length === 20)
        await ctx.scheduler.runAfter(
            0,
            internal.workbench.processInstructions,
            { runId },
        );
    return null;
}
