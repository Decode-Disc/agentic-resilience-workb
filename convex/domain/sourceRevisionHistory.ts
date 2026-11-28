import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { executionFailureCode } from "@convex/execution/errors";
import { isContextObservation } from "@convex/execution/journalReads";
import { type Infer, v } from "convex/values";
import { validate } from "convex-helpers/validators";
import type { SourceReviewReads } from "./sourceReviewReads";
import { controlledDocumentaryUses } from "./sourceSelectionPolicy";
import {
    type DocumentaryControlV2,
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
export const earlierUseBasisValidator = v.union(
    v.literal("effective"),
    v.literal("reported"),
    v.literal("unavailable"),
);
export const earlierDecisionValidator = v.object({
    id: v.string(),
    version: v.number(),
    statement: v.string(),
    needIds: v.array(v.string()),
    passageOrders: v.array(v.number()),
    captureId: v.id("sourceCaptures"),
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
    objections: v.array(
        v.object({
            needIds: v.array(v.union(v.string(), v.null())),
            maximumUse: documentaryRestrictionValidator,
            diagnostic: v.union(v.string(), v.null()),
        }),
    ),
    checkReason: v.union(v.string(), v.null()),
    checkNeedId: v.union(v.string(), v.null()),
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
    restrictions: readonly Restriction[];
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
    control: DocumentaryControlV2 | null;
    recordedUses: ReadonlyMap<string, DocumentaryUse>;
    observation: Doc<"agentExecutionEvents">;
    sequence: number;
};

function hasTransactionRoom(
    metrics: Awaited<ReturnType<QueryCtx["meta"]["getTransactionMetrics"]>>,
) {
    return (
        metrics.bytesRead.remaining > STEP_BYTES &&
        metrics.documentsRead.remaining > STEP_RANGES &&
        metrics.databaseQueries.remaining > STEP_RANGES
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

async function checkReasonFor(
    reads: SourceReviewReads,
    runId: Id<"researchRuns">,
    restrictions: readonly Restriction[],
    contribution: Contribution,
) {
    for (const restriction of restrictions) {
        if (
            restriction.contributionId !== contribution.id ||
            restriction.version !== contribution.version
        )
            continue;
        const control = await reads.task(restriction.controlTaskId);
        if (
            !control ||
            control.runId !== runId ||
            control.output.kind !== "documentary_control"
        )
            continue;
        const retained = retainedDocumentaryControl(control.output);
        const objection = retained?.objections.find((item) =>
            item.targets.some(
                (target) =>
                    target.contributionId === contribution.id &&
                    target.needId === (restriction.needId ?? null),
            ),
        );
        if (objection) {
            const reason = documentaryExplanation(objection.diagnostic);
            if (reason) return { reason, needId: restriction.needId ?? null };
        }
    }
    return { reason: null, needId: null };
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
    currentCheckReasons: Map<string, string | null>;
}> {
    const { run, preparation, current, reads } = args;
    const currentCheckReasons = new Map<string, string | null>();
    // The current restriction reason belongs to the current reader even when the
    // optional history has to be dropped, so resolve it before any history gate.
    for (const contribution of current?.contributions ?? []) {
        try {
            const check = await checkReasonFor(
                reads,
                run._id,
                contribution.restrictions,
                contribution,
            );
            currentCheckReasons.set(contribution.id, check.reason);
        } catch (error) {
            if (executionFailureCode(error) !== "source_review_capacity")
                throw error;
        }
    }
    const unavailable = {
        status: "unavailable" as const,
        decisions: new Map<string, EarlierDecision>(),
        currentCheckReasons,
    };
    try {
        const data = preparation.sourcesMission;
        if (!current || !data?.qualifications.length) {
            return {
                status: "available",
                decisions: new Map(),
                currentCheckReasons: new Map(),
            };
        }

        const beforeStep = async (bytes = STEP_BYTES, ranges = STEP_RANGES) =>
            reads.hasCapacity(bytes, ranges) &&
            hasTransactionRoom(await ctx.meta.getTransactionMetrics());

        // The current source decision is not the decision that applied to an older
        // snapshot: resolve it from the journal at the transition boundary.
        const decisionAt = async (sequence: number) => {
            if (!(await beforeStep())) return null;
            const rows = await ctx.db
                .query("sourceDecisions")
                .withIndex("by_revision_source_and_occurred_at", (q) =>
                    q
                        .eq("corpusRevisionId", preparation.corpusRevisionId)
                        .eq("sourceId", current.sourceId),
                )
                .order("desc")
                .take(8);
            for (const row of rows) {
                if (!(await beforeStep())) return null;
                const observation = await observationFor(
                    ctx,
                    run._id,
                    `source-decision:${row._id}`,
                );
                if (
                    !observation ||
                    observation.nativeInputSequence === undefined
                )
                    return { rejected: false, established: false };
                if (observation.nativeInputSequence < sequence)
                    return {
                        rejected: row.decision === "rejected",
                        established: true,
                    };
            }
            return { rejected: false, established: true };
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
        if (snapshots.length < 2)
            return {
                status: "available",
                decisions: new Map(),
                currentCheckReasons,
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
        for (const snapshot of snapshots.slice(1)) {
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
            const chain = snapshots.flatMap((snapshot) => {
                const entry = snapshot.output.contributions.find(
                    (item) => item.id === contribution.id,
                );
                return entry ? [{ snapshot, entry }] : [];
            });
            if (chain.length < 2) continue;
            const basis = chain[0];
            if (!basis) continue;
            const currentState = {
                permittedUse: contribution.permittedUse,
                needs: contribution.needs,
            };
            let earlier: (typeof chain)[number] | undefined;
            let earlierIndex = -1;
            for (let index = 1; index < chain.length; index++) {
                const candidate = chain[index];
                if (!candidate) continue;
                const candidateDecision = await decisionAt(
                    candidate.snapshot.sequence,
                );
                if (!candidateDecision) return unavailable;
                const { permittedUse: use, needs } = controlledDocumentaryUses(
                    candidate.entry,
                    candidate.snapshot.control,
                    restrictionEvents
                        .filter(
                            (event) =>
                                event.sequence <= candidate.snapshot.sequence &&
                                event.restriction.contributionId ===
                                    candidate.entry.id &&
                                event.restriction.version ===
                                    candidate.entry.version,
                        )
                        .map((event) => event.restriction),
                );
                const effective = candidateDecision.rejected
                    ? {
                          permittedUse: "blocked" as const,
                          needs: Object.fromEntries(
                              candidate.entry.needIds.map((need) => [
                                  need,
                                  "blocked" as const,
                              ]),
                          ),
                      }
                    : { permittedUse: use, needs };
                if (
                    candidate.entry.version === contribution.version &&
                    usesMatch(effective, currentState)
                )
                    continue;
                earlier = candidate;
                earlierIndex = index;
                break;
            }
            if (!earlier || earlierIndex < 1) continue;
            const { snapshot, entry } = earlier;
            // The earlier state is the one in force just before the newer snapshot's transition,
            // including restrictions adopted between the two qualifications.
            const transitionSequence =
                chain[earlierIndex - 1]?.snapshot.sequence ?? snapshot.sequence;
            const historical = await decisionAt(transitionSequence);
            if (!historical) return unavailable;
            const receipt = receipts.get(snapshot.task._id);
            const receiptEntry = receipt?.effectiveContributions.find(
                (item) =>
                    item.id === entry.id && item.version === entry.version,
            );
            const earlierRestrictions = restrictionEvents.filter(
                (event) =>
                    event.sequence < transitionSequence &&
                    event.restriction.contributionId === entry.id &&
                    event.restriction.version === entry.version,
            );
            const computed = controlledDocumentaryUses(
                entry,
                snapshot.control,
                historical.rejected
                    ? []
                    : earlierRestrictions.map((event) => event.restriction),
            );
            const finding = snapshot.control?.findings[entry.id];
            const reportedUse = finding?.permittedUse;
            const recordedUse = snapshot.recordedUses.get(entry.id);
            const reported = reportedUse ?? recordedUse;
            const useBasis: Infer<typeof earlierUseBasisValidator> =
                !historical.established
                    ? "unavailable"
                    : receiptEntry
                      ? "effective"
                      : reported
                        ? "reported"
                        : "unavailable";
            // The receipt establishes provenance; intervening restrictions decide what
            // actually applied just before the transition, which can differ from submission.
            const permittedUse = historical.rejected
                ? "blocked"
                : useBasis === "reported" && reported
                  ? reported
                  : computed.permittedUse;
            const needs: Record<string, DocumentaryUse> = historical.rejected
                ? Object.fromEntries(
                      entry.needIds.map((need) => [need, "blocked" as const]),
                  )
                : useBasis === "reported"
                  ? Object.fromEntries(
                        entry.needIds.map((need) => [
                            need,
                            reported ?? "blocked",
                        ]),
                    )
                  : computed.needs;
            const check = await checkReasonFor(
                reads,
                run._id,
                earlierRestrictions.map((event) => event.restriction),
                entry,
            );
            const objections =
                snapshot.control?.objections
                    .filter((objection) =>
                        objection.targets.some(
                            (target) => target.contributionId === entry.id,
                        ),
                    )
                    .map((objection) => ({
                        needIds: objection.targets
                            .filter(
                                (target) => target.contributionId === entry.id,
                            )
                            .map((target) => target.needId),
                        maximumUse: objection.maximumUse,
                        diagnostic:
                            documentaryExplanation(objection.diagnostic) ??
                            null,
                    })) ?? [];
            decisions.set(entry.id, {
                id: entry.id,
                version: entry.version,
                statement: entry.statement,
                needIds: entry.needIds,
                passageOrders: entry.evidence.map((item) => item.passageOrder),
                captureId: snapshot.output.captureId,
                contentHash: snapshot.output.contentHash,
                qualificationTaskId: snapshot.task._id,
                controlTaskId: snapshot.output.controlTaskId,
                reference: snapshot.observation._id,
                sequence: snapshot.sequence,
                permittedUse,
                needs,
                useBasis,
                ...(useBasis === "reported" && reported
                    ? { reportedUse: reported }
                    : {}),
                reason: documentaryExplanation(finding?.diagnostic) ?? null,
                objections,
                checkReason: check.reason,
                checkNeedId: check.needId,
                ...(useBasis === "unavailable"
                    ? {}
                    : entry.version !== contribution.version ||
                        entry.statement !== contribution.statement
                      ? { comparison: "amended_from" as const }
                      : useBasis === "effective" &&
                          permittedUse !== contribution.permittedUse
                        ? { comparison: "changed_from" as const }
                        : {}),
            });
        }
        return { status: "available", decisions, currentCheckReasons };
    } catch (error) {
        if (executionFailureCode(error) === "source_review_capacity")
            return {
                status: "unavailable",
                decisions: new Map(),
                currentCheckReasons,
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
            const reasons = new Map<string, string | null>();
            for (const contribution of args.current?.contributions ?? [])
                reasons.set(contribution.id, null);
            return {
                status: "unavailable",
                decisions: new Map(),
                currentCheckReasons: reasons,
            };
        }
        throw error;
    }
}
