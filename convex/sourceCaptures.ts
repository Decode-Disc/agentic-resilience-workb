import {
    requireFramingAcquisitionRequest,
    requireSourcesAcquisitionRequest,
} from "@convex/domain/documentaryAccess";
import {
    dateEvidenceValidator,
    unionDateEvidence,
} from "@convex/domain/documentDates";
import {
    retainedSecReadingUrl,
    storedReadingTarget,
} from "@convex/domain/documentReadingPlan";
import { captureRepresentationCompleteness } from "@convex/domain/savedMaterialOperations";
import { resolveDirectFilingUrl } from "@convex/domain/secUrls";
import { readSourceCandidateCapacity } from "@convex/domain/sourceCandidateCapacity";
import {
    captureDateEvidenceFits,
    documentMetadata,
    documentMetadataValidator,
    modelSourceDocumentMetadata,
    readCaptureIndexState,
    storedCaptureDocumentValidator,
} from "@convex/domain/sourceRetrievalPolicy";
import {
    observedDestinationValidator,
    observedMetadataSize,
    pageDeclarationsValidator,
} from "@convex/domain/sourcesContracts";
import { replacementTitle } from "@convex/domain/sourceTitle";
import { executionError } from "@convex/execution/errors";
import {
    isResumedExecution,
    scheduledJobIsOver,
} from "@convex/execution/executionProtocol";
import { recordContextObservation } from "@convex/execution/journal";
import { readSourcesReplay } from "@convex/qualificationSourceReplay";
import { getDocumentSize, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
    internalMutation,
    internalQuery,
    type MutationCtx,
    type QueryCtx,
} from "./_generated/server";
import { mergeRunCompanyMetadata } from "./domain/companyMetadata";
import { sha256Hex } from "./domain/sourcePassages";
import {
    admitsReading,
    assertPreparationExecutionFence,
    readPreparationReadingPlan,
    sourcePreparationError,
} from "./domain/sourcePreparationAuthority";
import { SOURCE_QUALIFICATION_INPUT_POLICY } from "./domain/sourceQualification";
import { companySnapshotValidator } from "./domain/validators";
import { captureNormalizerVersion } from "./integrations/evidenceNormalization";

import {
    CONVEX_MAX_ARRAY_VALUES,
    CONVEX_MAX_DOCUMENT_BYTES,
    MAX_CAPTURE_OBSERVED_METADATA_BYTES,
    MAX_HISTORICAL_SOURCE_CANDIDATES,
    MAX_NORMALIZED_ARTIFACT_BYTES,
    MAX_OBSERVED_LINKS_PER_CAPTURE,
    MAX_OPERATION_RESULT_BYTES,
} from "./resourcePolicy";
import schema from "./schema";

const scheduledCaptureRequest = {
    requestId: v.id("agentOperationRequests"),
    expectedGeneration: v.number(),
};

const captureWriteOwner = {
    preparationId: v.optional(v.id("sourceSelectionProposalRebuilds")),
    operationRequestId: v.optional(v.id("agentOperationRequests")),
};

function matchesCaptureWriter(
    capture: Doc<"sourceCaptures"> | null,
    owner: {
        preparationId?: Id<"sourceSelectionProposalRebuilds">;
        operationRequestId?: Id<"agentOperationRequests">;
    },
): capture is Doc<"sourceCaptures"> {
    return (
        !!capture &&
        (owner.operationRequestId !== undefined
            ? owner.preparationId === undefined &&
              capture.operationRequestId === owner.operationRequestId
            : owner.preparationId !== undefined &&
              capture.operationRequestId === undefined &&
              capture.preparationId === owner.preparationId)
    );
}

async function requireCaptureWriter(
    ctx: QueryCtx,
    capture: Doc<"sourceCaptures"> | null,
    owner: Parameters<typeof matchesCaptureWriter>[1],
) {
    if (!matchesCaptureWriter(capture, owner))
        throw sourcePreparationError("capture_missing");
    if (owner.operationRequestId) {
        const request = await ctx.db.get(owner.operationRequestId);
        const target = capture.preparationId
            ? await requireSourcesAcquisitionRequest(
                  ctx,
                  request,
                  capture.executionGeneration,
              )
            : await requireFramingAcquisitionRequest(
                  ctx,
                  owner.operationRequestId,
                  capture.executionGeneration,
              );
        if (
            target.run._id !== capture.runId ||
            ("preparation" in target
                ? target.preparation._id !== capture.preparationId ||
                  target.revision._id !== capture.corpusRevisionId ||
                  target.source?._id !== capture.sourceId ||
                  !target.data.work.some(
                      ({ requestId, sourceId }) =>
                          requestId === owner.operationRequestId &&
                          sourceId === capture.sourceId,
                  )
                : target.corpusRevisionId !== capture.corpusRevisionId) ||
            target.pin.target.canonicalUrl !== capture.requestedUrl ||
            target.pin.target.requestInputHash !== capture.requestInputHash
        )
            throw executionError("capture_identity_changed");
    } else if (owner.preparationId) {
        await assertPreparationExecutionFence(ctx.db, {
            preparationId: owner.preparationId,
            sourceId: capture.sourceId,
            now: Date.now(),
        });
    }
    return capture;
}

/** Bind a source and reserve its capture in one transaction under the admitted URL pin. */
export const reserveFramingUpload = internalMutation({
    args: scheduledCaptureRequest,
    returns: v.object({
        capture: schema.doc("sourceCaptures"),
        source: schema.doc("sources"),
        shouldExecute: v.boolean(),
    }),
    async handler(ctx, args) {
        const target = await requireFramingAcquisitionRequest(
            ctx,
            args.requestId,
            args.expectedGeneration,
        );
        const { canonicalUrl, requestInputHash } = target.pin.target;
        const revision = await ctx.db.get(target.corpusRevisionId);
        if (revision?.runId !== target.run._id || revision.status !== "draft")
            throw executionError("framing_version_conflict");
        const now = Date.now();
        const existingSource = await ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) =>
                q.eq("runId", target.run._id).eq("canonicalUrl", canonicalUrl),
            )
            .first();
        if (
            !existingSource &&
            (
                await readSourceCandidateCapacity(
                    ctx.db,
                    target.run._id,
                    "before_sources",
                )
            ).remaining === 0
        )
            throw executionError("source_search_result_limit");
        const dateEvidence = target.reference.publishedDate
            ? [target.reference.publishedDate]
            : [];
        if (existingSource && dateEvidence.length) {
            const merged = unionDateEvidence(
                existingSource.dateEvidence,
                dateEvidence,
            );
            if (merged.length !== existingSource.dateEvidence.length)
                await ctx.db.patch(existingSource._id, {
                    dateEvidence: merged,
                });
        }
        const sourceId =
            existingSource?._id ??
            (await ctx.db.insert("sources", {
                runId: target.run._id,
                canonicalUrl,
                origin: target.origin,
                title: target.title,
                category: target.category,
                dateEvidence,
                secAccessionNumber: target.reference.confirmedSec?.accession,
                createdAt: now,
            }));
        const source = await ctx.db.get(sourceId);
        if (!source) throw executionError("capture_identity_changed");
        const captureKey = `${args.requestId}:${requestInputHash}`;
        const owned = await ctx.db
            .query("sourceCaptures")
            .withIndex("by_capture_key", (q) => q.eq("captureKey", captureKey))
            .unique();
        if (owned) {
            // Only the resumed run of a lost acquisition takes over its own unfinished reading.
            const resumed =
                isResumedExecution(target.request) &&
                ["reserved", "uploaded"].includes(owned.status);
            if (!resumed)
                return { source, capture: owned, shouldExecute: false };
            if (owned.storageId) await ctx.storage.delete(owned.storageId);
            const restarted = {
                status: "reserved" as const,
                storageId: undefined,
                updatedAt: now,
            };
            await ctx.db.patch(owned._id, restarted);
            return {
                source,
                capture: { ...owned, ...restarted },
                shouldExecute: true,
            };
        }

        for (const status of ["committed", "reserved", "uploaded"] as const) {
            const existing = await ctx.db
                .query("sourceCaptures")
                .withIndex("by_source_and_input_hash_and_status", (q) =>
                    q
                        .eq("sourceId", sourceId)
                        .eq("requestInputHash", requestInputHash)
                        .eq("status", status),
                )
                .first();
            if (!existing) continue;
            if (!(await readingWasInterrupted(ctx, existing)))
                return { source, capture: existing, shouldExecute: false };
            await closeInterruptedCapture(ctx, existing);
        }
        const captureId = await ctx.db.insert("sourceCaptures", {
            protocol: "documentary_v1",
            operationRequestId: args.requestId,
            runId: target.run._id,
            corpusRevisionId: target.corpusRevisionId,
            sourceId,
            executionGeneration: args.expectedGeneration,
            captureKey,
            requestInputHash,
            requestedUrl: canonicalUrl,
            normalizerVersion: target.normalizerVersion,
            status: "reserved",
            createdAt: now,
            updatedAt: now,
        });
        const capture = await ctx.db.get(captureId);
        if (!capture) throw executionError("capture_missing");
        return { source, capture, shouldExecute: true };
    },
});

function assertSecDocumentUrl(
    resolvedUrl: string,
    source: Doc<"sources">,
    cik: string,
) {
    let url: URL;
    try {
        url = new URL(resolvedUrl);
    } catch {
        throw sourcePreparationError("capture_identity_changed");
    }
    const prefix = `/Archives/edgar/data/${cik.replace(/^0+/, "")}/${source.secAccessionNumber?.replaceAll("-", "")}/`;
    if (
        source.origin !== "sec" ||
        resolvedUrl.length > 2048 ||
        url.origin !== "https://www.sec.gov" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
    )
        throw sourcePreparationError("capture_identity_changed");
    if (
        resolvedUrl === source.canonicalUrl &&
        resolveDirectFilingUrl(resolvedUrl)
    )
        return;
    if (
        !source.secAccessionNumber ||
        !url.pathname.startsWith(prefix) ||
        !/^[\w.-]+$/.test(url.pathname.slice(prefix.length))
    )
        throw sourcePreparationError("capture_identity_changed");
}

/** An unfinished reservation whose own reading request has ended will never be completed. */
async function readingWasInterrupted(
    ctx: QueryCtx,
    capture: Doc<"sourceCaptures">,
) {
    if (
        !["reserved", "uploaded"].includes(capture.status) ||
        !capture.operationRequestId
    )
        return false;
    const request = await ctx.db.get(capture.operationRequestId);
    if (
        !request ||
        !["running", "waiting", "observed"].includes(request.status)
    )
        return true;
    const execution = request.scheduledExecution;
    return (
        request.status === "waiting" &&
        !!execution &&
        "jobId" in execution &&
        (await scheduledJobIsOver(ctx, execution.jobId))
    );
}

/** Records that an interrupted reading's outcome is unknown, so it stops standing for a read under way. */
async function closeInterruptedCapture(
    ctx: MutationCtx,
    capture: Doc<"sourceCaptures">,
) {
    const outcome = {
        status: capture.storageId
            ? ("orphaned" as const)
            : ("unavailable" as const),
        failureCode: "attempt_outcome_unknown",
        updatedAt: Date.now(),
    };
    await ctx.db.patch(capture._id, outcome);
    return { ...capture, ...outcome };
}

export const reserveUpload = internalMutation({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        sourceId: v.id("sources"),
        operationRequestId: v.optional(v.id("agentOperationRequests")),
    },
    returns: v.object({
        capture: schema.doc("sourceCaptures"),
        source: schema.doc("sources"),
        company: companySnapshotValidator,
        shouldExecute: v.boolean(),
    }),
    handler: async (ctx, args) => {
        const { run, revision, preparation } =
            await assertPreparationExecutionFence(ctx.db, {
                ...args,
                now: Date.now(),
            });
        const source = await ctx.db.get(args.sourceId);
        const company = mergeRunCompanyMetadata(
            run.companySnapshot,
            run.companyId ? await ctx.db.get(run.companyId) : null,
        );
        if (!source || !company)
            throw sourcePreparationError("company_unavailable");
        const acquisition = args.operationRequestId
            ? await requireSourcesAcquisitionRequest(
                  ctx,
                  await ctx.db.get(args.operationRequestId),
                  run.executionGeneration,
              )
            : undefined;
        if (
            acquisition &&
            (acquisition.preparation._id !== preparation._id ||
                acquisition.source?._id !== source._id ||
                !acquisition.data.work.some(
                    ({ requestId, sourceId }) =>
                        requestId === args.operationRequestId &&
                        sourceId === source._id,
                ))
        )
            throw executionError("capture_identity_changed");
        const normalizerVersion =
            acquisition?.normalizerVersion ??
            captureNormalizerVersion(source.origin === "sec");
        const requestInputHash =
            acquisition?.pin.target.requestInputHash ??
            sha256Hex(
                JSON.stringify({
                    sourceId: source._id,
                    canonicalUrl: source.canonicalUrl,
                    origin: source.origin,
                    cik: company.cik,
                    accession: source.secAccessionNumber ?? "",
                    primaryDocument: source.secPrimaryDocument ?? "",
                    retrievalProtocol: "source-capture-v1",
                    normalizerVersion,
                }),
            );
        const cached = await ctx.db
            .query("sourceCaptures")
            .withIndex("by_source_and_input_hash_and_status", (q) =>
                q
                    .eq("sourceId", source._id)
                    .eq("requestInputHash", requestInputHash)
                    .eq("status", "committed"),
            )
            .first();
        if (cached)
            return { capture: cached, source, company, shouldExecute: false };
        const initialKey = `${preparation._id}:${source._id}:${requestInputHash}`;
        const captureByKey = (key: string) =>
            ctx.db
                .query("sourceCaptures")
                .withIndex("by_capture_key", (q) => q.eq("captureKey", key))
                .unique();
        const initial = await captureByKey(initialKey);
        // Each explicit resume may reserve one more reading of a document that failed before it.
        let captureKey =
            initial && initial.executionGeneration !== run.executionGeneration
                ? `${initialKey}:generation:${run.executionGeneration}`
                : initialKey;
        const existing =
            captureKey === initialKey
                ? initial
                : await captureByKey(captureKey);
        if (existing) {
            if (!(await readingWasInterrupted(ctx, existing)))
                return {
                    capture: existing,
                    source,
                    company,
                    shouldExecute: false,
                };
            captureKey = `${initialKey}:after:${existing._id}`;
        }
        const previousCaptures = await ctx.db
            .query("sourceCaptures")
            .withIndex("by_source_and_input_hash_and_status", (q) =>
                q
                    .eq("sourceId", source._id)
                    .eq("requestInputHash", requestInputHash),
            )
            .take(MAX_HISTORICAL_SOURCE_CANDIDATES + 1);
        if (previousCaptures.length > MAX_HISTORICAL_SOURCE_CANDIDATES)
            throw sourcePreparationError("capture_history_limit_reached");
        let resolvedUrl =
            source.origin === "sec"
                ? previousCaptures.find((capture) => capture.resolvedUrl)
                      ?.resolvedUrl
                : undefined;
        let previous = previousCaptures.find(
            (capture) =>
                ![
                    "missing_configuration",
                    "paid_work_disabled",
                    "source_url_unavailable",
                ].includes(capture.failureCode ?? ""),
        );
        if (previous) {
            if (["reserved", "uploaded"].includes(previous.status)) {
                if (
                    previous.operationRequestId &&
                    !(await readingWasInterrupted(ctx, previous))
                )
                    return {
                        capture: previous,
                        source,
                        company,
                        shouldExecute: false,
                    };
                previous = await closeInterruptedCapture(ctx, previous);
                // Only the preparation that research resumed may repeat its own unperformed reading.
                if (previous.preparationId !== preparation._id)
                    return {
                        capture: previous,
                        source,
                        company,
                        shouldExecute: false,
                    };
            }
            const { calls, plan } = await readPreparationReadingPlan(
                ctx.db,
                source,
                storedReadingTarget(source, company.cik),
                requestInputHash,
                preparation,
                Date.now(),
            );
            if (!admitsReading(plan, preparation, Date.now()))
                return {
                    capture: previous,
                    source,
                    company,
                    shouldExecute: false,
                };
            if (source.origin === "sec" && !resolvedUrl) {
                const urls = new Set(
                    calls
                        .map((call) => retainedSecReadingUrl(call.operationKey))
                        .filter((url) => url !== undefined),
                );
                if (urls.size > 1)
                    throw sourcePreparationError("capture_identity_changed");
                resolvedUrl = [...urls][0];
            }
        }
        if (resolvedUrl) assertSecDocumentUrl(resolvedUrl, source, company.cik);
        const captures = await ctx.db
            .query("sourceCaptures")
            .withIndex("by_preparation_and_source", (q) =>
                q.eq("preparationId", preparation._id),
            )
            .take(MAX_HISTORICAL_SOURCE_CANDIDATES + 1);
        if (captures.length >= MAX_HISTORICAL_SOURCE_CANDIDATES)
            throw sourcePreparationError("capture_limit_reached");
        const now = Date.now();
        const id = await ctx.db.insert("sourceCaptures", {
            ...(acquisition && args.operationRequestId
                ? {
                      protocol: "documentary_v1" as const,
                      operationRequestId: args.operationRequestId,
                  }
                : preparation.executionPlanVersion &&
                    preparation.retrievalVersion
                  ? {
                        qualificationInputPolicy:
                            SOURCE_QUALIFICATION_INPUT_POLICY,
                    }
                  : {}),
            runId: run._id,
            corpusRevisionId: revision._id,
            sourceId: source._id,
            preparationId: preparation._id,
            executionGeneration: run.executionGeneration,
            captureKey,
            requestInputHash,
            status: "reserved",
            requestedUrl: source.canonicalUrl,
            resolvedUrl,
            normalizerVersion,
            createdAt: now,
            updatedAt: now,
        });
        const capture = await ctx.db.get(id);
        if (!capture) throw sourcePreparationError("capture_missing");
        return { capture, source, company, shouldExecute: true };
    },
});

export const assertActive = internalQuery({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        sourceId: v.id("sources"),
        operationRequestId: v.optional(v.id("agentOperationRequests")),
        now: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const { run, preparation } = await assertPreparationExecutionFence(
            ctx.db,
            args,
        );
        if (args.operationRequestId) {
            const acquisition = await requireSourcesAcquisitionRequest(
                ctx,
                await ctx.db.get(args.operationRequestId),
                run.executionGeneration,
            );
            if (
                acquisition.preparation._id !== preparation._id ||
                acquisition.source?._id !== args.sourceId
            )
                throw sourcePreparationError("attempt_identity_conflict");
        }
        return null;
    },
});

/** Retains the resolved SEC prerequisite independently of the document download outcome. */
export const retainSecDocumentUrl = internalMutation({
    args: {
        ...captureWriteOwner,
        captureId: v.id("sourceCaptures"),
        resolvedUrl: v.string(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const capture = await requireCaptureWriter(
            ctx,
            await ctx.db.get(args.captureId),
            args,
        );
        if (!capture.preparationId || capture.status !== "reserved")
            throw sourcePreparationError("capture_identity_changed");
        const { run } = await assertPreparationExecutionFence(ctx.db, {
            preparationId: capture.preparationId,
            sourceId: capture.sourceId,
            now: Date.now(),
        });
        const source = await ctx.db.get(capture.sourceId);
        const company = mergeRunCompanyMetadata(
            run.companySnapshot,
            run.companyId ? await ctx.db.get(run.companyId) : null,
        );
        if (
            !source ||
            !company ||
            (capture.resolvedUrl && capture.resolvedUrl !== args.resolvedUrl)
        )
            throw sourcePreparationError("capture_identity_changed");
        assertSecDocumentUrl(args.resolvedUrl, source, company.cik);
        await ctx.db.patch(capture._id, {
            resolvedUrl: args.resolvedUrl,
            updatedAt: Date.now(),
        });
        return null;
    },
});

export const acquiredDocumentaryCapture = internalQuery({
    args: { ...scheduledCaptureRequest, captureId: v.id("sourceCaptures") },
    returns: v.object({
        capture: schema.doc("sourceCaptures"),
        indexed: v.boolean(),
        document: documentMetadataValidator,
    }),
    async handler(ctx, args) {
        const request = await ctx.db.get(args.requestId);
        const target =
            request?.pin?.kind === "documentary_v1" &&
            request.pin.scope.kind === "sources"
                ? await requireSourcesAcquisitionRequest(
                      ctx,
                      request,
                      args.expectedGeneration,
                  )
                : await requireFramingAcquisitionRequest(
                      ctx,
                      args.requestId,
                      args.expectedGeneration,
                  );
        const capture = await ctx.db.get(args.captureId);
        if (
            capture?.status !== "committed" ||
            capture.runId !== target.run._id ||
            capture.requestedUrl !== target.pin.target.canonicalUrl ||
            capture.requestInputHash !== target.pin.target.requestInputHash
        )
            throw executionError("capture_identity_conflict");
        const source = await ctx.db.get(capture.sourceId);
        if (source?.runId !== capture.runId)
            throw executionError("capture_identity_conflict");
        const state = await readCaptureIndexState(
            ctx.db,
            {
                runId: capture.runId,
                corpusRevisionId: capture.corpusRevisionId,
            },
            capture._id,
        );
        return {
            capture,
            indexed: state?.contentHash === capture.contentHash,
            document: documentMetadata(source, capture),
        };
    },
});

export const attachStorage = internalMutation({
    args: {
        ...captureWriteOwner,
        captureId: v.id("sourceCaptures"),
        storageId: v.id("_storage"),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const capture = await requireCaptureWriter(
            ctx,
            await ctx.db.get(args.captureId),
            args,
        );
        if (capture.status !== "reserved") {
            if (capture.storageId === args.storageId) return null;
            throw sourcePreparationError("capture_already_attached");
        }
        await ctx.db.patch(capture._id, {
            status: "uploaded",
            storageId: args.storageId,
            updatedAt: Date.now(),
        });
        return null;
    },
});

/** Appends a capture's date evidence to its source, within the row and result limits. */
async function appendCaptureDates(
    ctx: MutationCtx,
    source: Doc<"sources">,
    {
        stored,
        added,
        captureId,
        document,
        pageTitle,
        secForm,
    }: {
        stored: Doc<"sources">["dateEvidence"];
        added: Doc<"sources">["dateEvidence"];
        captureId: Id<"sourceCaptures">;
        document: Doc<"sourceCaptures">["document"];
        pageTitle?: string;
        secForm?: string;
    },
) {
    const merged = unionDateEvidence(
        stored,
        added.map((item) => ({ ...item, captureId })),
    );
    const updatedSource = { ...source, dateEvidence: merged };
    if (
        merged.length > CONVEX_MAX_ARRAY_VALUES ||
        getDocumentSize(updatedSource) > CONVEX_MAX_DOCUMENT_BYTES
    )
        throw sourcePreparationError("capture_invalid");
    // The projected document must fit inside any receipt that carries it.
    const fits = (metadata: ReturnType<typeof documentMetadata>) =>
        new TextEncoder().encode(
            JSON.stringify(modelSourceDocumentMetadata(metadata)),
        ).byteLength <= MAX_OPERATION_RESULT_BYTES;
    const form = source.secForm ? undefined : secForm;
    const formed = document && form ? { ...document, form } : document;
    let title = replacementTitle(source, pageTitle);
    let retitled = formed && title ? { ...formed, title } : formed;
    let metadata = documentMetadata(updatedSource, { document: retitled });
    // A page title too large to carry is not worth losing the document.
    if (retitled !== formed && !fits(metadata)) {
        title = undefined;
        retitled = formed;
        metadata = documentMetadata(updatedSource, { document: formed });
    }
    if (!fits(metadata))
        throw sourcePreparationError("operation_result_capacity");
    if (merged.length !== source.dateEvidence.length)
        await ctx.db.patch(source._id, { dateEvidence: merged });
    if (title && document) await ctx.db.patch(source._id, { title });
    if (form && document) await ctx.db.patch(source._id, { secForm: form });
    return { metadata, document: retitled };
}

/** The date requested for a saved document; the capture itself does not change. */
export const appendPublicationDate = internalMutation({
    args: {
        ...captureWriteOwner,
        captureId: v.id("sourceCaptures"),
        dateEvidence: dateEvidenceValidator,
    },
    returns: documentMetadataValidator,
    handler: async (ctx, args) => {
        const capture = await requireCaptureWriter(
            ctx,
            await ctx.db.get(args.captureId),
            args,
        );
        const source = await ctx.db.get(capture.sourceId);
        if (capture.status !== "committed" || source?.runId !== capture.runId)
            throw sourcePreparationError("capture_identity_changed");
        const { metadata } = await appendCaptureDates(ctx, source, {
            stored: source.dateEvidence,
            added: [args.dateEvidence],
            captureId: capture._id,
            document: capture.document,
        });
        return metadata;
    },
});

export const finalize = internalMutation({
    args: {
        observedDestinations: v.optional(v.array(observedDestinationValidator)),
        pageDeclarations: v.optional(pageDeclarationsValidator),
        representationCompleteness: v.optional(
            captureRepresentationCompleteness,
        ),
        document: v.optional(storedCaptureDocumentValidator),
        /** The title the read page states, replacing only an address title. */
        pageTitle: v.optional(v.string()),
        documentFormat: v.optional(v.literal("pdf")),
        /** The form of the filing whose primary document was read. */
        secForm: v.optional(v.string()),
        dateEvidence: v.array(dateEvidenceValidator),
        ...captureWriteOwner,
        captureId: v.id("sourceCaptures"),
        contentHash: v.string(),
        byteCount: v.number(),
        resolvedUrl: v.string(),
        retrievalVersion: v.optional(v.string()),
        normalizerVersion: v.string(),
        retrievedAt: v.optional(v.number()),
        readingCompleteness: v.optional(
            v.union(v.literal("complete"), v.literal("partial")),
        ),
        omittedPassageCount: v.optional(v.number()),
    },
    returns: documentMetadataValidator,
    handler: async (ctx, args) => {
        const capture = await requireCaptureWriter(
            ctx,
            await ctx.db.get(args.captureId),
            args,
        );
        const source = await ctx.db.get(capture.sourceId);
        if (!source || source.runId !== capture.runId)
            throw sourcePreparationError("capture_identity_changed");
        if (capture.status === "committed") {
            if (capture.contentHash !== args.contentHash)
                throw sourcePreparationError("capture_identity_changed");
            return documentMetadata(source, capture);
        }
        if (args.retrievalVersion?.startsWith("sources-replay:")) {
            const replay = await readSourcesReplay(ctx, capture.runId);
            if (
                !replay ||
                args.retrievalVersion !==
                    `sources-replay:${replay.materialHash}` ||
                !replay.documents.some((doc) => doc.url === args.resolvedUrl)
            )
                throw sourcePreparationError("sources_replay_not_authorized");
        }
        if (!args.retrievalVersion || args.retrievedAt === undefined)
            throw sourcePreparationError("capture_invalid");
        if (
            capture.status !== "uploaded" ||
            !capture.storageId ||
            capture.normalizerVersion !== args.normalizerVersion ||
            !/^[a-f0-9]{64}$/.test(args.contentHash) ||
            !Number.isInteger(args.byteCount) ||
            args.byteCount < 1 ||
            args.byteCount > MAX_NORMALIZED_ARTIFACT_BYTES ||
            (args.operationRequestId
                ? !args.document ||
                  !args.representationCompleteness ||
                  args.readingCompleteness !== undefined ||
                  args.omittedPassageCount !== undefined
                : args.document !== undefined ||
                  args.representationCompleteness === "unknown" ||
                  !args.readingCompleteness ||
                  args.omittedPassageCount === undefined ||
                  !Number.isInteger(args.omittedPassageCount) ||
                  args.omittedPassageCount < 0)
        )
            throw sourcePreparationError("capture_invalid");
        if (
            (args.observedDestinations?.length ?? 0) >
                MAX_OBSERVED_LINKS_PER_CAPTURE ||
            observedMetadataSize(
                args.observedDestinations ?? [],
                args.pageDeclarations,
            ) > MAX_CAPTURE_OBSERVED_METADATA_BYTES ||
            !captureDateEvidenceFits(args.dateEvidence)
        )
            throw sourcePreparationError("capture_invalid");
        const {
            preparationId: _preparationId,
            operationRequestId: _operationRequestId,
            captureId: _captureId,
            dateEvidence,
            pageTitle,
            secForm,
            ...metadata
        } = args;
        const saved = await appendCaptureDates(ctx, source, {
            stored: source.dateEvidence,
            added: dateEvidence,
            captureId: capture._id,
            document: args.document,
            pageTitle,
            secForm,
        });
        await ctx.db.patch(capture._id, {
            ...metadata,
            ...(saved.document ? { document: saved.document } : {}),
            status: "committed",
            mediaType: "text/plain",
            updatedAt: Date.now(),
        });
        await recordContextObservation(ctx, capture.runId, {
            key: `capture:${capture._id}:${args.contentHash}`,
            topic: "documentary",
            actor: { type: "system" },
            value: {
                event: "capture_available",
                captureId: capture._id,
                sourceId: capture.sourceId,
                ...(args.preparationId
                    ? { preparationId: args.preparationId }
                    : {}),
                contentHash: args.contentHash,
                resolvedUrl: args.resolvedUrl,
                ...(args.readingCompleteness
                    ? { readingCompleteness: args.readingCompleteness }
                    : {}),
                ...(args.omittedPassageCount === undefined
                    ? {}
                    : { omittedPassageCount: args.omittedPassageCount }),
                ...(args.operationRequestId
                    ? {
                          operationRequestId: args.operationRequestId,
                          representationCompleteness:
                              args.representationCompleteness,
                      }
                    : {}),
            },
        });
        return saved.metadata;
    },
});

/** Late failure can mark its own upload for cleanup, but cannot advance research state. */
export const markUnavailable = internalMutation({
    args: {
        ...captureWriteOwner,
        captureId: v.id("sourceCaptures"),
        failureCode: v.string(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const capture = await ctx.db.get(args.captureId);
        if (!matchesCaptureWriter(capture, args))
            throw sourcePreparationError("capture_missing");
        if (capture.status === "committed") return null;
        await ctx.db.patch(capture._id, {
            status: capture.storageId ? "orphaned" : "unavailable",
            failureCode: args.failureCode.slice(0, 100),
            updatedAt: Date.now(),
        });
        return null;
    },
});
