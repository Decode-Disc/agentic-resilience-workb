import type { Doc, Id } from "@convex/_generated/dataModel";
import { executionError } from "@convex/execution/errors";
import {
    CONVEX_MAX_DOCUMENT_BYTES,
    MAX_POLICY_REASON_CODE_CHARS,
    SOURCES_HANDOFF_BASE_READ_RESERVE_BYTES,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";
import { getConvexSize, getDocumentSize, type Infer } from "convex/values";
import { isDocumentaryControl } from "./documentaryControls";
import { longestDocumentaryControl } from "./documentaryUsePolicy";
import type { SourceReviewReads } from "./sourceReviewReads";
import { reconstructQualification } from "./sources";
import type {
    DocumentaryContribution,
    materializedQualificationInput,
    qualificationSubmissionInput,
    SourcesOperation,
    SourcesPreparation,
} from "./sourcesContracts";
import {
    documentaryContributionEvidenceAvailable,
    materializeDocumentaryEvidence,
} from "./sourceUsage";

/** Reserved controls hold completion capacity until their proposal is retained or cannot be adopted. */
export async function engagedSourcesControls(
    reads: SourceReviewReads,
    data: SourcesPreparation,
) {
    const requests = await Promise.all(
        data.work
            .filter((work) => isDocumentaryControl(work.kind))
            .map((work) => reads.request(work.requestId)),
    );
    return requests.flatMap((request) =>
        request && ["running", "waiting"].includes(request.status)
            ? [request]
            : [],
    );
}

/** The whole qualification a submission would retain: its changes applied to what its source already holds. */
export async function proposedQualification(
    reads: SourceReviewReads,
    request: Doc<"agentOperationRequests">,
    input: Infer<typeof qualificationSubmissionInput>,
    data: SourcesPreparation,
    previous: Doc<"aiTaskResults"> | null | undefined,
) {
    const materialized = {
        ...input,
        changes: await Promise.all(
            input.changes.map(async (change, index) => ({
                ...change,
                contribution: {
                    ...change.contribution,
                    evidence: await materializeDocumentaryEvidence(
                        reads,
                        request,
                        data,
                        change.contribution.evidence,
                        `changes[${index}].contribution.evidence`,
                    ),
                },
            })),
        ),
    };
    return {
        input: materialized,
        contributions: reconstructQualification(
            materialized,
            previous?.output.kind === "documentary_qualification"
                ? previous.output
                : null,
            data,
            request.logicalKey,
        ),
    };
}

/** Preparation bytes added by the restrictions a targeted check may record. */
export function restrictionCompletionBytes(
    targets: Extract<
        SourcesOperation,
        { kind: "request_documentary_check" }
    >["targets"] = [],
) {
    return targets.reduce(
        (bytes, target) =>
            bytes +
            getDocumentSize({
                ...target,
                controlTaskId: "x".repeat(64),
                permittedUse: "attributed_argument_only",
            }),
        0,
    );
}

const consultedReads = (
    submission: Infer<typeof qualificationSubmissionInput>,
) =>
    submission.changes.flatMap(({ contribution }) =>
        contribution.evidence.map(({ readRequestId }) => readRequestId),
    );

/**
 * Handoff documents and reads each qualification still being controlled will need, recomputed from its request.
 * `recomputationBytes` were read only to rebuild it, and are not counted either once it is retained.
 */
async function engagedQualificationNeeds(
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    data: SourcesPreparation,
    controls: Doc<"agentOperationRequests">[],
    requestId: Id<"agentOperationRequests">,
) {
    const needs = new Map<
        Id<"sources">,
        { documentBytes: number; readBytes: number }
    >();
    const consulted = new Set<Id<"agentOperationRequests">>();
    if (!controls.length) return { needs, recomputationBytes: 0 };
    const retained = await Promise.all(
        data.qualifications.map((id) => reads.task(id)),
    );
    for (const request of controls) {
        const submission = request.input as SourcesOperation;
        if (submission.kind !== "submit_documentary_qualification") continue;
        const previous = retained.find(
            (task) => task?.sourceId === submission.sourceId,
        );
        // Already retained, its outcome not yet recorded: it is counted with the retained qualifications.
        if ((previous?._id ?? null) !== submission.expectedTaskId) continue;
        const { input, contributions } = await proposedQualification(
            reads,
            request,
            submission,
            data,
            previous,
        );
        for (const id of consultedReads(submission)) consulted.add(id);
        const evidence = contributions.flatMap((c) => c.evidence);
        // Reading the cited passages here charges the same transaction capacity the handoff will spend on them.
        await reads.prefetchPassages(preparation.corpusRevisionId, evidence);
        const capture = await reads.capture(input.captureId);
        needs.set(input.sourceId, {
            documentBytes: qualificationCompletionBytes(
                "x".repeat(64),
                input.sourceId,
                input.captureId,
                capture?.contentHash ?? "",
                1,
                contributions,
            ),
            readBytes:
                getDocumentSize({ contributions }) +
                getDocumentSize({
                    evidence,
                    control: longestDocumentaryControl(contributions),
                }) +
                2 * TASK_ENVELOPE_BYTES,
        });
    }
    // A reading the incoming submission also cites stays counted, as it would be without engaged controls.
    const incoming = (await reads.request(requestId))?.input as
        | SourcesOperation
        | undefined;
    if (incoming?.kind === "submit_documentary_qualification")
        for (const id of consultedReads(incoming)) consulted.delete(id);
    let recomputationBytes = 0;
    for (const id of consulted) {
        const consultation = data.work.some((work) => work.requestId === id)
            ? null
            : await reads.request(id);
        if (consultation) recomputationBytes += getDocumentSize(consultation);
    }
    return { needs, recomputationBytes };
}

/** Identity and provenance fields a stored task carries beside its measured content. */
const TASK_ENVELOPE_BYTES = 1024;

/** Exact handoff bytes added by one retained documentary qualification. */
function qualificationCompletionBytes(
    taskKey: string,
    sourceId: Id<"sources">,
    captureId: Id<"sourceCaptures">,
    hash: string,
    version: number,
    items: DocumentaryContribution[],
) {
    let bytes = getDocumentSize({
        sourceId,
        captureId,
        contentHash: hash,
        qualificationTaskId: taskKey,
        qualificationVersion: version,
        contributions: items.map((c) => ({ id: c.id, version: c.version })),
    });
    for (const item of items)
        bytes +=
            getDocumentSize({
                qualificationTaskId: taskKey,
                contributionId: item.id,
                version: item.version,
            }) * item.needIds.length;
    return bytes;
}

/** Preserves handoff format and dependency capacity before qualifications, controls or needs enlarge the preparation. */
export async function assertSourcesCompletionCapacity(
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    data: SourcesPreparation,
    qualification: {
        input: Infer<typeof materializedQualificationInput>;
        contributions: DocumentaryContribution[];
        contentHash: string;
    } | null,
    requestId: Id<"agentOperationRequests">,
    additionalPreparationBytes = 0,
) {
    const needOutcomes = data.needs.map((need) => ({
        needId: need.id,
        gap: { kind: "none_identified" as const },
        unperformed: [],
        workRequestIds: data.work
            .filter((work) => work.needIds.includes(need.id))
            .map((work) => work.requestId),
    }));
    let bytes =
        getDocumentSize({
            ...preparation,
            sourcesMission: { ...data, result: undefined },
        }) +
        additionalPreparationBytes +
        64 * 1024;
    bytes += getDocumentSize({
        needs: needOutcomes.map((need) => ({ ...need, contributions: [] })),
    });
    if (data.coveragePolicy) {
        // Convex IDs share the deployment's encoding. Use an existing ID to size the two reference fields.
        const readingReference = {
            sourceId: preparation._id,
            captureId: preparation._id,
            passageOrder: 0,
        };
        const coverageReadings = Array.from(
            { length: SOURCES_MAX_EVIDENCE_REFERENCES },
            () => readingReference,
        );
        bytes += data.needs.length * getConvexSize({ coverageReadings });
        bytes += getDocumentSize({
            coveragePolicy: data.coveragePolicy,
            coverageSearches: data.work.flatMap((work) =>
                work.discovery
                    ? [
                          {
                              requestId: work.requestId,
                              outcome: "unperformed",
                              reasonCode: "x".repeat(
                                  MAX_POLICY_REASON_CODE_CHARS,
                              ),
                          },
                      ]
                    : [],
            ),
        });
    }
    if (bytes > CONVEX_MAX_DOCUMENT_BYTES)
        throw executionError("sources_result_capacity");
    const count = (
        taskKey: string,
        sourceId: Id<"sources">,
        captureId: Id<"sourceCaptures">,
        hash: string,
        version: number,
        items: DocumentaryContribution[],
    ) => {
        bytes += qualificationCompletionBytes(
            taskKey,
            sourceId,
            captureId,
            hash,
            version,
            items,
        );
        if (bytes > CONVEX_MAX_DOCUMENT_BYTES)
            throw executionError("sources_result_capacity");
    };
    const workRequests = await Promise.all(
        data.work.map((work) => reads.request(work.requestId)),
    );
    const pendingReceiptBytes =
        SOURCES_HANDOFF_BASE_READ_RESERVE_BYTES +
        workRequests.filter(
            (request) => request && request.status !== "completed",
        ).length *
            64 *
            1024;
    const controls = (await engagedSourcesControls(reads, data)).filter(
        (request) => request._id !== requestId,
    );
    for (const { input } of controls)
        if (input.kind === "request_documentary_check")
            bytes += restrictionCompletionBytes(input.targets);
    const { needs: engaged, recomputationBytes } =
        await engagedQualificationNeeds(
            reads,
            preparation,
            data,
            controls,
            requestId,
        );
    for (const id of data.qualifications) {
        const task = await reads.task(id);
        if (qualification && task?.sourceId === qualification.input.sourceId)
            continue;
        if (!task?.sourceId || task.output.kind !== "documentary_qualification")
            throw executionError("qualification_invalid");
        const primaryCapture = await reads.capture(task.output.captureId);
        if (
            primaryCapture &&
            (await reads.decision(
                preparation.corpusRevisionId,
                primaryCapture.sourceId,
            )) === "rejected"
        )
            continue;
        const documentBytes = qualificationCompletionBytes(
            task._id,
            task.sourceId,
            task.output.captureId,
            task.output.contentHash,
            task.output.version,
            task.output.contributions,
        );
        const replacement = engaged.get(task.sourceId);
        bytes += replacement
            ? Math.max(0, documentBytes - replacement.documentBytes)
            : documentBytes;
        if (bytes > CONVEX_MAX_DOCUMENT_BYTES)
            throw executionError("sources_result_capacity");
        const control = await reads.task(task.output.controlTaskId);
        if (control?.output.kind !== "documentary_control")
            throw executionError("documentary_control_unavailable");
        // The handoff reads either the retained qualification or its correction, never both.
        if (replacement)
            replacement.readBytes = Math.max(
                0,
                replacement.readBytes -
                    getDocumentSize(task) -
                    getDocumentSize(control),
            );
        await reads.prefetchPassages(
            preparation.corpusRevisionId,
            task.output.contributions.flatMap((c) => c.evidence),
        );
        // Existing unusable contributions are excluded at completion; capacity planning must preserve independent work.
        for (const contribution of task.output.contributions)
            await documentaryContributionEvidenceAvailable(
                reads,
                preparation.runId,
                preparation.corpusRevisionId,
                contribution,
            );
    }
    let engagedReadBytes = -recomputationBytes;
    for (const need of engaged.values()) {
        bytes += need.documentBytes;
        engagedReadBytes += need.readBytes;
    }
    if (bytes > CONVEX_MAX_DOCUMENT_BYTES)
        throw executionError("sources_result_capacity");
    // The operation's 64-byte logical key is a conservative identity allowance until the task is persisted.
    const contributions = qualification?.contributions ?? [];
    if (qualification)
        count(
            "x".repeat(64),
            qualification.input.sourceId,
            qualification.input.captureId,
            qualification.contentHash,
            1,
            contributions,
        );
    await reads.prefetchPassages(
        preparation.corpusRevisionId,
        contributions.flatMap((c) => c.evidence),
    );
    for (const contribution of contributions)
        if (
            !(await documentaryContributionEvidenceAvailable(
                reads,
                preparation.runId,
                preparation.corpusRevisionId,
                contribution,
            ))
        )
            throw executionError("documentary_quote_invalid");
    await reads.request(requestId);
    // The qualification is known; its future control may fill one storage document.
    reads.requireCapacity(
        (qualification
            ? getDocumentSize({ contributions }) +
              TASK_ENVELOPE_BYTES +
              CONVEX_MAX_DOCUMENT_BYTES
            : 0) +
            engagedReadBytes +
            pendingReceiptBytes,
        // A retained qualification adds its own row and its control's.
        8 + engaged.size * 2,
    );
}
