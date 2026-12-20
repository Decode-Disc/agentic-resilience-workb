import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import { isContextObservation } from "@convex/execution/journalReads";
import { CONVEX_MAX_DOCUMENT_BYTES } from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";
import { validate } from "convex-helpers/validators";
import type { SourceReviewReads } from "./sourceReviewReads";
import { controlledDocumentaryUses } from "./documentaryUsePolicy";
import {
    type DocumentaryControlV3,
    type DocumentaryUse,
    documentaryExplanation,
    documentaryRestrictionValidator,
    documentarySubmissionValue,
    type restrictedContributionValidator,
    retainedDocumentaryControl,
} from "./sourcesContracts";

const permittedUse =
    documentarySubmissionValue.fields.effectiveContributions.element.fields
        .permittedUse;

/** An earlier use is a comparison only when the retained records establish its effective state. */
const earlierUseBasisValidator = v.union(
    v.literal("effective"),
    v.literal("reported"),
    v.literal("unavailable"),
);
/** A retained check reason belongs to the exact scope of its restriction. */
export const checkReasonsValidator = v.array(
    v.object({
        needId: v.union(v.string(), v.null()),
        reason: v.union(v.string(), v.null()),
    }),
);

export const earlierDecisionValidator = v.object({
    id: v.string(),
    version: v.number(),
    statement: v.string(),
    needIds: v.array(v.string()),
    /** Each passage keeps its own capture so a same-numbered passage cannot be mistaken for another capture's citation. */
    evidence: v.array(
        v.object({
            captureId: v.id("sourceCaptures"),
            passageOrder: v.number(),
        }),
    ),
    contentHash: v.string(),
    qualificationTaskId: v.id("aiTaskResults"),
    controlTaskId: v.id("aiTaskResults"),
    reference: v.id("agentExecutionEvents"),
    sequence: v.number(),
    permittedUse,
    needs: v.record(v.string(), permittedUse),
    useBasis: earlierUseBasisValidator,
    reason: v.union(v.string(), v.null()),
    reportedUse: v.optional(permittedUse),
    restrictions: v.array(
        v.object({
            needIds: v.array(v.union(v.string(), v.null())),
            maximumUse: documentaryRestrictionValidator,
            diagnostic: v.union(v.string(), v.null()),
        }),
    ),
    /** Absent when no targeted check applied. A check's reason can be unreadable. */
    checkReasons: v.optional(checkReasonsValidator),
    comparison: v.optional(
        v.union(v.literal("changed_from"), v.literal("amended_from")),
    ),
});
export type EarlierDecision = Infer<typeof earlierDecisionValidator>;

export const revisionHistoryStatusValidator = v.union(
    v.literal("available"),
    v.literal("unavailable"),
);

/** Bound the lineage walk and leave room for the next read; the current reader is never traded for history. */
const MAX_REVISIONS = 8;
const MAX_DECISIONS = 8;
const STEP_RANGES = 6;
const STEP_BYTES = 64 * 1024;
const RECEIPT_BYTES = 8 * 1024;

type Restriction = Infer<typeof restrictedContributionValidator>;
type Contribution = {
    id: string;
    version: number;
    needIds: string[];
    statement: string;
    evidence: readonly {
        captureId: Id<"sourceCaptures">;
        passageOrder: number;
    }[];
};
type CurrentContribution = Contribution & {
    permittedUse: DocumentaryUse;
    needs: Record<string, DocumentaryUse>;
    checkRestrictions: readonly Restriction[];
};
type CurrentQualification = {
    taskId: Id<"aiTaskResults">;
    sourceId: Id<"sources">;
    captureId: Id<"sourceCaptures">;
    contentHash: string;
    contributions: readonly CurrentContribution[];
};

type Snapshot = {
    task: Doc<"aiTaskResults">;
    output: Extract<
        Doc<"aiTaskResults">["output"],
        { kind: "documentary_qualification" }
    >;
    control: DocumentaryControlV3 | null;
    recordedUses: ReadonlyMap<string, DocumentaryUse>;
    observation: Doc<"agentExecutionEvents">;
    sequence: number;
};

export function hasTransactionRoom(
    metrics: Awaited<ReturnType<QueryCtx["meta"]["getTransactionMetrics"]>>,
    bytes = STEP_BYTES,
    ranges = STEP_RANGES,
) {
    return (
        metrics.bytesRead.remaining > bytes &&
        metrics.documentsRead.remaining > ranges &&
        metrics.databaseQueries.remaining > ranges
    );
}

function usesMatch(
    left: {
        permittedUse: DocumentaryUse;
        needs: Record<string, DocumentaryUse>;
    },
    right: {
        permittedUse: DocumentaryUse;
        needs: Record<string, DocumentaryUse>;
    },
) {
    if (left.permittedUse !== right.permittedUse) return false;
    return Object.entries(right.needs).every(
        ([need, use]) => left.needs[need] === use,
    );
}

async function observationFor(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
    key: string,
) {
    const event = await ctx.db
        .query("agentExecutionEvents")
        .withIndex("by_run_and_context_key", (q) =>
            q.eq("runId", runId).eq("contextObservation.key", key),
        )
        .unique();
    return event && isContextObservation(event) ? event : null;
}

async function adoptedReceipt(
    ctx: QueryCtx,
    reads: SourceReviewReads,
    sourceId: Id<"sources">,
    snapshot: Snapshot,
    candidates: readonly Id<"agentOperationRequests">[],
    restrictionEvents: readonly {
        restriction: Restriction;
        sequence: number;
    }[],
) {
    for (const requestId of candidates) {
        const request = await reads.request(requestId);
        if (
            !request ||
            request.runId !== snapshot.task.runId ||
            request.status !== "completed" ||
            request.adoptionRefusalCode !== undefined ||
            request.outcome?.kind !== "success" ||
            request.input.kind !== "submit_documentary_qualification" ||
            request.input.sourceId !== sourceId
        )
            continue;
        if (
            request.input.captureId !== snapshot.output.captureId ||
            (request.input.expectedTaskId ?? null) !==
                (snapshot.output.previousTaskId ?? null)
        )
            continue;
        let value: unknown;
        try {
            value = JSON.parse(request.outcome.valueJson);
        } catch {
            continue;
        }
        if (!validate(documentarySubmissionValue, value, { db: ctx.db }))
            continue;
        if (
            value.taskId !== snapshot.task._id ||
            value.reference !== snapshot.observation._id
        )
            continue;
        let provenanceEstablished = true;
        for (const contribution of snapshot.output.contributions) {
            const entry = value.effectiveContributions.find(
                (item) =>
                    item.id === contribution.id &&
                    item.version === contribution.version,
            );
            if (!entry) {
                provenanceEstablished = false;
                break;
            }
            if (
                contribution.needIds.some(
                    (need) => !value.needOrder.includes(need),
                )
            ) {
                provenanceEstablished = false;
                break;
            }
            const expected = controlledDocumentaryUses(
                contribution,
                snapshot.control,
                restrictionEvents
                    .filter(
                        (event) =>
                            event.sequence <= snapshot.sequence &&
                            event.restriction.contributionId ===
                                contribution.id &&
                            event.restriction.version === contribution.version,
                    )
                    .map((event) => event.restriction),
            );
            if (
                entry.permittedUse !== expected.permittedUse ||
                contribution.needIds.some(
                    (need) =>
                        entry.usesByNeed[value.needOrder.indexOf(need)] !==
                        expected.needs[need],
                )
            ) {
                provenanceEstablished = false;
                break;
            }
        }
        if (!provenanceEstablished) continue;
        return value;
    }
    return null;
}

type CheckAttribution = Infer<typeof checkReasonsValidator>[number] & {
    decisionId: Id<"aiTaskResults">;
};

export function checkReasonFields(checks: readonly CheckAttribution[]) {
    return checks.length
        ? {
              checkReasons: checks.map(({ needId, reason }) => ({
                  needId,
                  reason,
              })),
          }
        : {};
}

async function checkReasonsFor(
    ctx: QueryCtx,
    reads: SourceReviewReads,
    runId: Id<"researchRuns">,
    restrictions: readonly Restriction[],
    contribution: Contribution,
): Promise<CheckAttribution[]> {
    const checks: CheckAttribution[] = [];
    for (const restriction of restrictions) {
        if (
            restriction.contributionId !== contribution.id ||
            restriction.version !== contribution.version
        )
            continue;
        if (
            !reads.hasCapacity(CONVEX_MAX_DOCUMENT_BYTES, 1) ||
            !hasTransactionRoom(
                await ctx.meta.getTransactionMetrics(),
                CONVEX_MAX_DOCUMENT_BYTES,
                1,
            )
        )
            throw executionError("source_review_capacity");
        const control = await reads.task(restriction.controlTaskId);
        const retained =
            control?.runId === runId &&
            control.output.kind === "documentary_control"
                ? retainedDocumentaryControl(control.output)
                : null;
        const needId = restriction.needId ?? null;
        const retainedRestriction = retained?.restrictions.find((item) =>
            item.targets.some(
                (target) =>
                    target.contributionId === contribution.id &&
                    target.needId === needId,
            ),
        );
        checks.push({
            needId,
            reason: documentaryExplanation(
                retainedRestriction
                    ? retainedRestriction.diagnostic
                    : retained?.findings[contribution.id]?.diagnostic,
            ),
            decisionId: restriction.controlTaskId,
        });
    }
    return checks;
}

/**
 * Resolves the last material documentary decision for one source from retained
 * qualifications, restrictions and receipts. Optional: callers degrade to the
 * current reader when the returned status is unavailable.
 */
async function resolveRevisionHistoryInner(
    ctx: QueryCtx,
    args: {
        run: Doc<"researchRuns">;
        preparation: Doc<"sourceSelectionProposalRebuilds">;
        current: CurrentQualification | null;
        reads: SourceReviewReads;
    },
): Promise<{
    status: Infer<typeof revisionHistoryStatusValidator>;
    decisions: Map<string, EarlierDecision>;
    currentChecks: Map<string, CheckAttribution[]>;
}> {
    const { run, preparation, current, reads } = args;
    const currentChecks = new Map<string, CheckAttribution[]>();
    // The current restriction reason belongs to the current reader even when the
    // optional history has to be dropped, so resolve it before any history gate.
    for (const contribution of current?.contributions ?? []) {
        try {
            currentChecks.set(
                contribution.id,
                await checkReasonsFor(
                    ctx,
                    reads,
                    run._id,
                    contribution.checkRestrictions,
                    contribution,
                ),
            );
        } catch (error) {
            if (executionFailureCode(error) !== "source_review_capacity")
                throw error;
        }
    }
    const unavailable = {
        status: "unavailable" as const,
        decisions: new Map<string, EarlierDecision>(),
        currentChecks,
    };
    try {
        const data = preparation.sourcesMission;
        if (!current || !data?.qualifications.length) {
            return {
                status: "available",
                decisions: new Map(),
                currentChecks,
            };
        }

        const beforeStep = async (bytes = STEP_BYTES, ranges = STEP_RANGES) =>
            reads.hasCapacity(bytes, ranges) &&
            hasTransactionRoom(
                await ctx.meta.getTransactionMetrics(),
                bytes,
                ranges,
            );

        // Resolve the source decision in force at a transition from one bounded
        // timeline. A search stopped by the limit cannot rule out an older exclusion.
        const decisionTimeline: {
            sequence: number | null;
            rejected: boolean;
        }[] = [];
        let decisionSearchComplete = true;
        if (!(await beforeStep())) return unavailable;
        const decisionRows = await ctx.db
            .query("sourceDecisions")
            .withIndex("by_revision_source_and_occurred_at", (q) =>
                q
                    .eq("corpusRevisionId", preparation.corpusRevisionId)
                    .eq("sourceId", current.sourceId),
            )
            .order("desc")
            .take(MAX_DECISIONS + 1);
        if (decisionRows.length > MAX_DECISIONS) decisionSearchComplete = false;
        for (const row of decisionRows.slice(0, MAX_DECISIONS)) {
            if (!(await beforeStep())) return unavailable;
            const observation = await observationFor(
                ctx,
                run._id,
                `source-decision:${row._id}`,
            );
            decisionTimeline.push({
                sequence:
                    observation?.nativeInputSequence === undefined
                        ? null
                        : observation.nativeInputSequence,
                rejected: row.decision === "rejected",
            });
        }
        const decisionAt = (sequence: number) => {
            // Newest first: an undated decision before the match leaves the state
            // in force unknown, and a search stopped by its limit does too.
            for (const event of decisionTimeline) {
                if (event.sequence === null)
                    return { rejected: false, established: false };
                if (event.sequence < sequence)
                    return { rejected: event.rejected, established: true };
            }
            return {
                rejected: false,
                established: decisionSearchComplete,
            };
        };

        // Qualification lineage, newest first, bounded to one run, preparation, source, corpus and capture.
        const snapshots: Snapshot[] = [];
        let taskId: Id<"aiTaskResults"> | undefined = current.taskId;
        const seen = new Set<Id<"aiTaskResults">>();
        while (
            taskId &&
            snapshots.length < MAX_REVISIONS &&
            !seen.has(taskId)
        ) {
            if (!(await beforeStep())) return unavailable;
            seen.add(taskId);
            const task = await reads.task(taskId);
            if (
                !task ||
                task.runId !== run._id ||
                task.corpusRevisionId !== preparation.corpusRevisionId ||
                task.output.kind !== "documentary_qualification" ||
                task.output.preparationId !== preparation._id
            )
                break;
            const output = task.output;
            if (
                output.captureId !== current.captureId ||
                output.contentHash !== current.contentHash
            )
                break;
            const capture = await reads.capture(output.captureId);
            if (
                !capture ||
                capture.runId !== run._id ||
                capture.sourceId !== current.sourceId ||
                capture.contentHash !== output.contentHash
            )
                break;
            const controlTask = await reads.task(output.controlTaskId);
            if (
                !controlTask ||
                controlTask.runId !== run._id ||
                controlTask.output.kind !== "documentary_control"
            )
                break;
            const observation = await observationFor(
                ctx,
                run._id,
                `documentary-qualification:${task._id}`,
            );
            if (!observation || observation.nativeInputSequence === undefined)
                break;
            const examined = retainedDocumentaryControl(controlTask.output);
            const recordedUses = new Map<string, DocumentaryUse>();
            if (
                !examined &&
                controlTask.output.examination.state === "not_examined"
            )
                for (const entry of controlTask.output.examination.recordedUses)
                    if (entry.version === output.version)
                        recordedUses.set(
                            entry.contributionId,
                            entry.permittedUse,
                        );
            snapshots.push({
                task,
                output,
                control: examined,
                recordedUses,
                observation,
                sequence: observation.nativeInputSequence,
            });
            taskId = output.previousTaskId;
        }
        if (!snapshots.length)
            return {
                status: "available",
                decisions: new Map(),
                currentChecks,
            };

        // Restrictions are ordered by their own journal observations, not by the qualification pointer.
        const restrictionEvents: {
            restriction: Restriction;
            sequence: number;
        }[] = [];
        for (const restriction of data.restrictedContributions) {
            if (
                !current.contributions.some(
                    (entry) => entry.id === restriction.contributionId,
                )
            )
                continue;
            if (!(await beforeStep())) return unavailable;
            const observation = await observationFor(
                ctx,
                run._id,
                `documentary-restrictions:${restriction.controlTaskId}`,
            );
            if (!observation || observation.nativeInputSequence === undefined)
                continue;
            restrictionEvents.push({
                restriction,
                sequence: observation.nativeInputSequence,
            });
        }
        const candidates = new Set<Id<"agentOperationRequests">>();
        for (const work of data.work)
            if (work.sourceId === current.sourceId)
                candidates.add(work.requestId);
        for (const snapshot of snapshots) {
            const providerCallId = snapshot.task.providerCallId
                ? snapshot.task.providerCallId
                : undefined;
            if (providerCallId) {
                if (!(await beforeStep())) return unavailable;
                const call = await ctx.db.get(providerCallId);
                if (call?.operationRequestId)
                    candidates.add(call.operationRequestId);
            }
        }

        const receipts = new Map<
            Id<"aiTaskResults">,
            Infer<typeof documentarySubmissionValue>
        >();
        for (const snapshot of snapshots) {
            // Reserve the whole receipt-candidate batch, not just one range.
            if (
                !(await beforeStep(
                    candidates.size * RECEIPT_BYTES,
                    candidates.size,
                ))
            )
                return unavailable;
            const receipt = await adoptedReceipt(
                ctx,
                reads,
                current.sourceId,
                snapshot,
                [...candidates],
                restrictionEvents,
            );
            if (receipt) receipts.set(snapshot.task._id, receipt);
        }

        const decisions = new Map<string, EarlierDecision>();
        for (const contribution of current.contributions) {
            const currentState = {
                permittedUse: contribution.permittedUse,
                needs: contribution.needs,
            };
            // A transition can be a qualification, a restriction or a source decision.
            // Walk cuts newest first and rebuild the state in force just before each one.
            const cuts = new Set<number>();
            for (const snapshot of snapshots)
                if (
                    snapshot.output.contributions.some(
                        (item) => item.id === contribution.id,
                    )
                )
                    cuts.add(snapshot.sequence);
            for (const event of restrictionEvents)
                if (event.restriction.contributionId === contribution.id)
                    cuts.add(event.sequence);
            for (const event of decisionTimeline)
                if (event.sequence !== null) cuts.add(event.sequence);

            for (const cut of [...cuts].sort((left, right) => right - left)) {
                const basis = snapshots.find(
                    (snapshot) =>
                        snapshot.sequence < cut &&
                        snapshot.output.contributions.some(
                            (item) => item.id === contribution.id,
                        ),
                );
                if (!basis) continue;
                const entry = basis.output.contributions.find(
                    (item) => item.id === contribution.id,
                );
                if (!entry) continue;
                const decision = decisionAt(cut);
                const earlierRestrictions = restrictionEvents.filter(
                    (event) =>
                        event.sequence < cut &&
                        event.restriction.contributionId === entry.id &&
                        event.restriction.version === entry.version,
                );
                const receipt = receipts.get(basis.task._id);
                const receiptEntry = receipt?.effectiveContributions.find(
                    (item) =>
                        item.id === entry.id && item.version === entry.version,
                );
                const finding = basis.control?.findings[entry.id];
                const reported =
                    finding?.permittedUse ?? basis.recordedUses.get(entry.id);
                const useBasis: Infer<typeof earlierUseBasisValidator> =
                    !decision.established
                        ? "unavailable"
                        : receiptEntry
                          ? "effective"
                          : reported
                            ? "reported"
                            : "unavailable";
                // The receipt establishes provenance; restrictions and the decision in
                // force at the cut decide what actually applied before the transition.
                const computed = controlledDocumentaryUses(
                    entry,
                    basis.control,
                    decision.rejected
                        ? []
                        : earlierRestrictions.map((event) => event.restriction),
                );
                const permittedUse = decision.rejected
                    ? ("blocked" as const)
                    : useBasis === "reported" && reported
                      ? reported
                      : computed.permittedUse;
                const needs: Record<string, DocumentaryUse> = decision.rejected
                    ? Object.fromEntries(
                          entry.needIds.map((need) => [
                              need,
                              "blocked" as const,
                          ]),
                      )
                    : useBasis === "reported"
                      ? Object.fromEntries(
                            entry.needIds.map((need) => [
                                need,
                                reported ?? "blocked",
                            ]),
                        )
                      : computed.needs;
                // Only an established state can prove that a newer decision merely
                // repeated the same permission; reported or uncertain history still
                // belongs in the disclosure as such.
                if (
                    useBasis === "effective" &&
                    entry.version === contribution.version &&
                    usesMatch({ permittedUse, needs }, currentState)
                )
                    continue;
                const checks = await checkReasonsFor(
                    ctx,
                    reads,
                    run._id,
                    earlierRestrictions.map((event) => event.restriction),
                    entry,
                );
                const restrictions =
                    basis.control?.restrictions
                        .filter((restriction) =>
                            restriction.targets.some(
                                (target) => target.contributionId === entry.id,
                            ),
                        )
                        .map((restriction) => ({
                            needIds: restriction.targets
                                .filter(
                                    (target) =>
                                        target.contributionId === entry.id,
                                )
                                .map((target) => target.needId),
                            maximumUse: restriction.maximumUse,
                            diagnostic:
                                documentaryExplanation(
                                    restriction.diagnostic,
                                ) ?? null,
                        })) ?? [];
                decisions.set(entry.id, {
                    id: entry.id,
                    version: entry.version,
                    statement: entry.statement,
                    needIds: entry.needIds,
                    evidence: entry.evidence.map((item) => ({
                        captureId: item.captureId,
                        passageOrder: item.passageOrder,
                    })),
                    contentHash: basis.output.contentHash,
                    qualificationTaskId: basis.task._id,
                    controlTaskId: basis.output.controlTaskId,
                    reference: basis.observation._id,
                    sequence: basis.sequence,
                    permittedUse,
                    needs,
                    useBasis,
                    ...(useBasis === "reported" && reported
                        ? { reportedUse: reported }
                        : {}),
                    reason: documentaryExplanation(finding?.diagnostic) ?? null,
                    restrictions,
                    ...checkReasonFields(checks),
                    ...(useBasis === "unavailable"
                        ? {}
                        : entry.version !== contribution.version ||
                            entry.statement !== contribution.statement
                          ? { comparison: "amended_from" as const }
                          : useBasis === "effective" &&
                              !usesMatch({ permittedUse, needs }, currentState)
                            ? { comparison: "changed_from" as const }
                            : {}),
                });
                break;
            }
        }
        return { status: "available", decisions, currentChecks };
    } catch (error) {
        if (executionFailureCode(error) === "source_review_capacity")
            return {
                status: "unavailable",
                decisions: new Map(),
                currentChecks,
            };
        throw error;
    }
}

/** Optional history must never fail the current reader; capacity exhaustion degrades to unavailable. */
export async function resolveSourceRevisionHistory(
    ctx: QueryCtx,
    args: Parameters<typeof resolveRevisionHistoryInner>[1],
): Promise<Awaited<ReturnType<typeof resolveRevisionHistoryInner>>> {
    try {
        return await resolveRevisionHistoryInner(ctx, args);
    } catch (error) {
        if (executionFailureCode(error) === "source_review_capacity") {
            return {
                status: "unavailable",
                decisions: new Map(),
                currentChecks: new Map(),
            };
        }
        throw error;
    }
}
