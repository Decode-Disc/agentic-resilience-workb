"use node";

import { lookup } from "node:dns/promises";
import {
    framingReadingAuthority,
    sourcesReadingAuthority,
    readDocument,
} from "@convex/documentReading";
import {
    confirmedFramingFiling,
    storedReadingTarget,
} from "@convex/domain/documentaryAccess";
import {
    documentDates,
    flattenDateEvidence,
    textDateEvidence,
    providerDateEvidence,
    recordedDocumentDate,
} from "@convex/domain/documentDates";
import { SEC_RETRIEVAL_VERSION } from "@convex/domain/evidenceArtifacts";
import {
    PublicSourceUrlError,
    validatePublicSourceUrl,
} from "@convex/domain/publicSourceUrl";
import { acquireDocumentResult } from "@convex/domain/savedMaterialOperationResults";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import {
    preparationFailureCode,
    sourcePreparationError,
} from "@convex/domain/sourcePreparationAuthority";
import { prepareQualificationInput } from "@convex/domain/sourceQualification";
import {
    capturedDocumentMetadata,
    modelSourceDocumentMetadata,
    sourceDocumentMetadata,
    type documentMetadataValidator,
} from "@convex/domain/sourceRetrievalPolicy";
import {
    executionError as executionFailure,
    executionFailureCode,
} from "@convex/execution/errors";
import {
    operationOutcomeValidator,
    scheduledOperationArgs,
} from "@convex/execution/executionProtocol";
import { operationSuccess } from "@convex/execution/operationResults";
import { executeScheduledOperation } from "@convex/execution/operations";
import { verifyRetainedText } from "@convex/execution/retainedText";
import {
    EXA_NORMALIZER_VERSION,
    normalizeExaText,
    normalizeQualificationText,
    normalizeSecHtml,
} from "@convex/integrations/evidenceNormalization";
import { configuredExaContentsClient } from "@convex/integrations/exaContentsClient";
import { EXA_RETRIEVAL_VERSION } from "@convex/integrations/exaEvidence";
import {
    EXA_DISCOVERY_TIMEOUT_MS,
    MAX_EXA_TEXT_CHARACTERS,
    nodeActionGenerationDeadline,
} from "@convex/resourcePolicy";
import {
    simulatedSourceCandidate,
    simulatedSourceText,
} from "@convex/sourcesSimulation";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./_generated/server";

const inspectionResultValidator = v.object({
    status: v.union(
        v.literal("complete"),
        v.literal("partial"),
        v.literal("unavailable"),
    ),
    sourceCaptureId: v.optional(v.id("sourceCaptures")),
    contentHash: v.optional(v.string()),
    reasonCode: v.optional(v.string()),
});
type InspectionResult = Infer<typeof inspectionResultValidator>;
type AcquiredDocument = Infer<typeof documentMetadataValidator>;

export const sourcePreparationArgsValidator = v.object({
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    sourceId: v.id("sources"),
});

export const inspectSource = internalAction({
    args: sourcePreparationArgsValidator,
    returns: inspectionResultValidator,
    handler: capturePreparedSource,
});

export async function capturePreparedSource(
    ctx: ActionCtx,
    args: Infer<typeof sourcePreparationArgsValidator> & {
        operationRequestId?: Id<"agentOperationRequests">;
    },
): Promise<InspectionResult & { document?: AcquiredDocument }> {
    let captureId: Id<"sourceCaptures"> | undefined;
    let unattached: Id<"_storage"> | undefined;
    const { operationRequestId, ...preparationArgs } = args;
    const captureWriter = operationRequestId
        ? { operationRequestId }
        : { preparationId: args.preparationId };
    try {
        const reservation = await ctx.runMutation(
            internal.sourceCaptures.reserveUpload,
            args,
        );
        const { capture, source, company } = reservation;
        captureId = capture._id;
        if (!reservation.shouldExecute) {
            return capture.status === "committed"
                ? {
                      status: capture.readingCompleteness ?? "partial",
                      sourceCaptureId: capture._id,
                      contentHash: capture.contentHash,
                  }
                : {
                      status: "unavailable",
                      sourceCaptureId: capture._id,
                      reasonCode:
                          capture.failureCode ?? "inspection_in_progress",
                  };
        }
        const simulation = await ctx.runQuery(
            internal.sourcesSimulation.enabled,
            { runId: capture.runId },
        );
        const replay = await ctx.runQuery(
            internal.qualificationSourceReplay.read,
            { runId: capture.runId },
        );
        const replayDocument = replay?.documents.find(
            (doc) => doc.url === source.canonicalUrl,
        );
        if (
            (replay && !replayDocument) ||
            (source.providerReference?.startsWith("sources-replay:") && !replay)
        )
            throw sourcePreparationError("sources_replay_target_unavailable");
        if (replayDocument?.acquisition.status === "unavailable")
            throw sourcePreparationError(replayDocument.acquisition.code);
        const frozen = simulation || replay !== null;
        const target = storedReadingTarget(source, company.cik);
        if (!frozen && target.entry === "sec_filing" && !target.sec)
            throw sourcePreparationError("source_read_unavailable");
        if (
            simulation &&
            !replay &&
            source.canonicalUrl !==
                simulatedSourceCandidate(capture.runId).canonicalUrl
        )
            throw sourcePreparationError("acquisition_target_invalid");
        if (
            !frozen &&
            target.entry === "exa_candidate" &&
            !configuredExaContentsClient()
        )
            throw sourcePreparationError("missing_configuration");
        const preparation = await ctx.runQuery(
            internal.sourcePreparation.getForExecution,
            { ...preparationArgs, now: Date.now() },
        );
        let canonicalUrl = source.canonicalUrl;
        if (frozen || target.entry !== "analyst_page") {
            let resolutionTimer: ReturnType<typeof setTimeout> | undefined;
            try {
                const destination = await Promise.race([
                    validatePublicSourceUrl(
                        source.canonicalUrl,
                        async (hostname) => {
                            if (frozen) return ["93.184.216.34"];
                            const addresses = await lookup(hostname, {
                                all: true,
                                verbatim: true,
                            });
                            return addresses.map((record) => record.address);
                        },
                    ),
                    new Promise<never>((_resolve, reject) => {
                        resolutionTimer = setTimeout(
                            () =>
                                reject(
                                    sourcePreparationError(
                                        "source_url_unavailable",
                                    ),
                                ),
                            Math.max(
                                1,
                                Math.min(
                                    EXA_DISCOVERY_TIMEOUT_MS,
                                    (preparation.deadlineAt ?? 0) - Date.now(),
                                ),
                            ),
                        );
                    }),
                ]);
                canonicalUrl = destination.canonicalUrl;
            } catch (error) {
                if (!(error instanceof PublicSourceUrlError)) throw error;
                throw sourcePreparationError(
                    error.data.code === "dns_failed"
                        ? "source_url_unavailable"
                        : "source_url_not_public",
                );
            } finally {
                clearTimeout(resolutionTimer);
            }
        }
        const readerAuthority = sourcesReadingAuthority(
            ctx,
            preparation,
            capture,
            operationRequestId,
        );
        const reading = await readDocument(ctx, readerAuthority, {
            ...target,
            url:
                source.origin === "sec"
                    ? (capture.resolvedUrl ?? canonicalUrl)
                    : canonicalUrl,
            ...(frozen
                ? {
                      frozen: {
                          kind: replay ? "replay" : "simulation",
                          materialHash:
                              replay?.materialHash ?? "sources-simulation-v1",
                      },
                      frozenDocument: {
                          text:
                              replayDocument?.acquisition.text.trim() ??
                              simulatedSourceText,
                          version: replay
                              ? `sources-replay:${replay.materialHash}`
                              : EXA_RETRIEVAL_VERSION,
                          completeness:
                              replayDocument?.acquisition.status ===
                                  "partial" ||
                              (replayDocument?.acquisition.text.length ?? 0) >=
                                  MAX_EXA_TEXT_CHARACTERS
                                  ? "partial"
                                  : "complete",
                          normalizerVersion: EXA_NORMALIZER_VERSION,
                      },
                  }
                : {}),
            retainResolvedUrl: (resolvedUrl) =>
                ctx
                    .runMutation(internal.sourceCaptures.retainSecDocumentUrl, {
                        ...captureWriter,
                        captureId: capture._id,
                        resolvedUrl,
                    })
                    .then(() => undefined),
        });
        if (reading.kind === "unavailable")
            throw sourcePreparationError(reading.code);
        const read = reading.value;
        const partial = read.representationCompleteness === "partial";
        const normalizedText =
            read.channel === "sec"
                ? read.text
                : normalizeExaText(read.text).normalizedText;
        if (!normalizedText)
            throw sourcePreparationError("retrieval_unavailable");
        if (replay && replayDocument)
            await ctx.runQuery(internal.qualificationSourceReplay.read, {
                runId: capture.runId,
            });
        await readerAuthority.check();
        if (operationRequestId) {
            const normalized = normalizeQualificationText(normalizedText);
            if (!normalized.normalizedText)
                throw sourcePreparationError("retrieval_unavailable");
            const storageId = await ctx.storage.store(
                new Blob([normalized.normalizedText], {
                    type: "text/plain; charset=utf-8",
                }),
            );
            unattached = storageId;
            const owner = { captureId: capture._id, operationRequestId };
            await ctx.runMutation(internal.sourceCaptures.attachStorage, {
                ...owner,
                storageId,
            });
            unattached = undefined;
            const status = partial ? "partial" : "complete";
            const textEvidence = textDateEvidence(
                normalized.normalizedText,
                read.retrievalVersion === SEC_RETRIEVAL_VERSION
                    ? "sec"
                    : replay &&
                        source.origin === "sec" &&
                        confirmedFramingFiling(read.url, company.cik)
                      ? "replay"
                      : undefined,
            );
            const document = await ctx.runMutation(
                internal.sourceCaptures.finalize,
                {
                    ...owner,
                    contentHash: normalized.contentHash,
                    byteCount: normalized.byteCount,
                    resolvedUrl: read.url,
                    retrievalVersion: read.retrievalVersion,
                    normalizerVersion: capture.normalizerVersion,
                    retrievedAt: Date.now(),
                    representationCompleteness: read.representationCompleteness,
                    dateEvidence: [...read.evidence, ...textEvidence],
                    document: capturedDocumentMetadata(
                        sourceDocumentMetadata(source),
                        [...read.evidence, ...textEvidence],
                    ),
                    observedDestinations: read.observedDestinations,
                },
            );
            return {
                status,
                document,
                sourceCaptureId: capture._id,
                contentHash: normalized.contentHash,
            };
        }
        const prepared = prepareQualificationInput({
            company,
            canonicalUrl: read.url,
            title: source.title,
            asOfTime: preparation.asOfTime ?? preparation.createdAt,
            text: normalizedText,
            retrievalCompleteness: partial ? "partial" : "complete",
        });
        const readingCompleteness = partial
            ? "partial"
            : prepared.readingCompleteness;
        const storageId = await ctx.storage.store(
            new Blob([prepared.normalizedText], {
                type: "text/plain; charset=utf-8",
            }),
        );
        await ctx.runMutation(internal.sourceCaptures.attachStorage, {
            preparationId: args.preparationId,
            captureId,
            storageId,
        });
        await ctx.runMutation(internal.sourceCaptures.finalize, {
            ...(preparation.sourcesMission
                ? {
                      representationCompleteness: partial
                          ? ("partial" as const)
                          : ("complete" as const),
                      observedDestinations: read.observedDestinations,
                  }
                : {}),
            preparationId: args.preparationId,
            captureId,
            dateEvidence: [
                ...read.evidence,
                ...textDateEvidence(
                    prepared.normalizedText,
                    read.retrievalVersion === SEC_RETRIEVAL_VERSION
                        ? "sec"
                        : undefined,
                ),
            ],
            contentHash: prepared.request.document.contentHash,
            byteCount: new TextEncoder().encode(prepared.normalizedText)
                .byteLength,
            resolvedUrl: read.url,
            retrievalVersion: read.retrievalVersion,
            normalizerVersion: capture.normalizerVersion,
            retrievedAt: Date.now(),
            readingCompleteness,
            omittedPassageCount: Math.max(
                readingCompleteness === "partial" ? 1 : 0,
                prepared.omittedPassageCount,
            ),
        });
        return {
            status: readingCompleteness,
            sourceCaptureId: captureId,
            contentHash: prepared.request.document.contentHash,
        };
    } catch (error) {
        const reasonCode = preparationFailureCode(error);
        if (unattached)
            await ctx.runMutation(
                internal.evidenceArtifacts.deleteUnreferencedArtifact,
                { storageId: unattached },
            );
        if (captureId) {
            await ctx.runMutation(internal.sourceCaptures.markUnavailable, {
                ...captureWriter,
                captureId,
                failureCode: reasonCode ?? "inspection_failed",
            });
        }
        if (!reasonCode) throw error;
        return {
            status: "unavailable",
            ...(captureId ? { sourceCaptureId: captureId } : {}),
            reasonCode,
        };
    }
}

type Request = FunctionArgs<
    typeof internal.workbenchPublicContext.forExecution
>;
type DocumentaryProviderRequest = Request & {
    piLease?: import("@convex/execution/piSession").PiDispatchLease;
};
type SuppliedReference = NonNullable<
    FunctionReturnType<
        typeof internal.workbenchPublicContext.forExecution
    >["suppliedReference"]
>;

export const importRetainedDocument = internalAction({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
    },
    returns: v.union(
        v.object({
            status: v.literal("ready"),
            captureId: v.id("sourceCaptures"),
        }),
        v.object({ status: v.literal("unavailable"), reason: v.string() }),
    ),
    async handler(
        ctx,
        args,
    ): Promise<
        | { status: "ready"; captureId: Id<"sourceCaptures"> }
        | { status: "unavailable"; reason: string }
    > {
        const reservation = await ctx.runMutation(
            internal.sourceCaptures.reserveRetainedImport,
            args,
        );
        if (reservation.status === "unavailable") return reservation;
        const capture = reservation.capture;
        const register = async () => {
            await ctx.runMutation(
                internal.sourcesMission.retainImportedCapture,
                {
                    ...args,
                    captureId: capture._id,
                },
            );
            return { status: "ready" as const, captureId: capture._id };
        };
        if (reservation.status === "ready") return register();
        if (
            !capture.retainedImport ||
            !capture.contentHash ||
            !capture.document ||
            !capture.representationCompleteness
        )
            throw executionFailure("capture_identity_conflict");
        const owner = {
            captureId: capture._id,
            operationRequestId: args.requestId,
            attemptRevision: capture.retainedImport.attemptRevision,
        };
        const identity = {
            contentHash: capture.contentHash,
            characters: reservation.characters,
            sizeBytes: reservation.sizeBytes,
        };
        let unattached: Id<"_storage"> | undefined;
        let finalizing = false;
        try {
            if (capture.storageId) {
                const blob = await ctx.storage.get(capture.storageId);
                if (!blob || blob.size !== identity.sizeBytes)
                    throw executionFailure("capture_corrupt");
                verifyRetainedText(
                    identity,
                    new TextDecoder("utf-8", { ignoreBOM: true }).decode(
                        await blob.arrayBuffer(),
                    ),
                );
            } else {
                const parts = [];
                for (let index = 0; index < reservation.fragments; index++) {
                    const part = await ctx.runQuery(
                        internal.sourceCaptures.readRetainedImportPart,
                        { ...owner, index },
                    );
                    parts.push(part);
                }
                const text = verifyRetainedText(identity, parts.join(""));
                unattached = await ctx.storage.store(
                    new Blob([text], { type: "text/plain; charset=utf-8" }),
                );
                await ctx.runMutation(internal.sourceCaptures.attachStorage, {
                    ...owner,
                    storageId: unattached,
                });
                unattached = undefined;
            }
            finalizing = true;
            await ctx.runMutation(internal.sourceCaptures.finalize, {
                ...owner,
                contentHash: identity.contentHash,
                byteCount: identity.sizeBytes,
                resolvedUrl: capture.requestedUrl,
                document: capture.document,
                dateEvidence: reservation.observedDateEvidence,
                representationCompleteness: capture.representationCompleteness,
                normalizerVersion: capture.normalizerVersion,
                retrievedAt: capture.retrievedAt,
            });
        } catch (error) {
            if (finalizing) {
                const replay = await ctx.runMutation(
                    internal.sourceCaptures.reserveRetainedImport,
                    args,
                );
                if (replay.status === "ready") return register();
            }
            if (unattached)
                await ctx.runMutation(
                    internal.evidenceArtifacts.deleteUnreferencedArtifact,
                    { storageId: unattached },
                );
            const code =
                preparationFailureCode(error) ?? executionFailureCode(error);
            await ctx.runMutation(internal.sourceCaptures.markUnavailable, {
                ...owner,
                failureCode: code ?? "documentary_import_failed",
            });
            if (!code) throw error;
            return { status: "unavailable", reason: code };
        }
        return register();
    },
});

export const acquireDocument = internalAction({
    args: scheduledOperationArgs,
    returns: v.union(operationOutcomeValidator, v.null()),
    async handler(
        ctx,
        scheduledArgs,
    ): Promise<Infer<typeof operationOutcomeValidator> | null> {
        const { requestId, expectedGeneration } = scheduledArgs;
        const args = { requestId, expectedGeneration };
        return executeScheduledOperation(ctx, scheduledArgs, async () => {
            const scheduled = await ctx.runQuery(
                internal.execution.operations.readScheduledInput,
                scheduledArgs,
            );
            if (
                scheduled.pin.kind === "documentary_v1" &&
                scheduled.pin.scope.kind === "sources"
            ) {
                const reserved = await ctx.runMutation(
                    internal.sourcesMission.reserve,
                    scheduledArgs,
                );
                if (
                    reserved.input.kind !== "acquire_document" ||
                    !reserved.sourceId
                )
                    throw executionFailure("acquisition_target_invalid");
                const result = await capturePreparedSource(ctx, {
                    preparationId: reserved.preparation._id,
                    sourceId: reserved.sourceId,
                    operationRequestId: args.requestId,
                });
                if (result.status === "unavailable" || !result.sourceCaptureId)
                    return {
                        kind: "unavailable",
                        code: result.reasonCode ?? "capture_unavailable",
                    };
                await ctx.runMutation(internal.sourcesMission.retainCapture, {
                    ...scheduledArgs,
                    captureId: result.sourceCaptureId,
                });
                const { capture, indexed, document } = await ctx.runQuery(
                    internal.sourceCaptures.acquiredDocumentaryCapture,
                    {
                        ...args,
                        captureId: result.sourceCaptureId,
                    },
                );
                return documentaryCaptureOutcome(
                    args.requestId,
                    capture,
                    result.document ?? document,
                    indexed,
                );
            }
            const authority = await ctx.runQuery(
                internal.workbenchPublicContext.forExecution,
                args,
            );
            const reference = authority.suppliedReference;
            if (authority.operation !== "acquire_document" || !reference)
                throw executionFailure("operation_not_allowed");
            if (authority.replay?.unavailable)
                return { kind: "unavailable", code: "missing_configuration" };
            const reservation = await ctx
                .runMutation(internal.sourceCaptures.reserveFramingUpload, args)
                .catch((error: unknown) => {
                    if (
                        executionFailureCode(error) === "source_candidate_limit"
                    )
                        return null;
                    throw error;
                });
            if (!reservation)
                return { kind: "unavailable", code: "source_candidate_limit" };
            const { capture, source, shouldExecute } = reservation;
            if (!shouldExecute) {
                if (capture.status === "committed") {
                    const { indexed, document } = await ctx.runQuery(
                        internal.sourceCaptures.acquiredDocumentaryCapture,
                        { ...args, captureId: capture._id },
                    );
                    return documentaryCaptureOutcome(
                        args.requestId,
                        capture,
                        document,
                        indexed,
                    );
                }
                return {
                    kind: "unavailable",
                    code: capture.failureCode ?? "inspection_in_progress",
                };
            }

            const owner = {
                captureId: capture._id,
                operationRequestId: args.requestId,
            };
            let unattached: Id<"_storage"> | undefined;
            try {
                const acquisition = await readFramingDocument(
                    ctx,
                    args,
                    authority,
                    reference,
                    Math.min(
                        authority.deadlineAt,
                        nodeActionGenerationDeadline(Date.now()),
                    ),
                );
                if (acquisition.kind === "unavailable") {
                    await ctx.runMutation(
                        internal.sourceCaptures.markUnavailable,
                        {
                            ...owner,
                            failureCode: acquisition.code,
                        },
                    );
                    return acquisition;
                }
                const {
                    url,
                    text,
                    dateEvidence,
                    copiedDateEvidence,
                    publishedAt,
                } = acquisition.value;
                const fromExa = acquisition.value.channel === "exa";
                const normalized = normalizeQualificationText(
                    fromExa && !authority.replay
                        ? normalizeExaText(text).normalizedText
                        : text,
                );
                if (!normalized.normalizedText)
                    throw executionFailure("source_read_unavailable");
                const documentSource = {
                    ...source,
                    origin: reference.confirmedSec
                        ? ("sec" as const)
                        : source.origin,
                    publishedAt,
                    publishedDate: reference.confirmedSec
                        ? undefined
                        : reference.publishedDate,
                };
                const initial = sourceDocumentMetadata(documentSource);
                const textEvidence = textDateEvidence(
                    normalized.normalizedText,
                    reference.confirmedSec
                        ? authority.replay
                            ? "replay"
                            : "sec"
                        : undefined,
                );
                const observedDateEvidence = [...dateEvidence, ...textEvidence];
                const document = capturedDocumentMetadata(
                    {
                        ...initial,
                        dates: documentDates([
                            ...copiedDateEvidence,
                            ...dateEvidence,
                            ...flattenDateEvidence(
                                reference.confirmedSec || authority.replay
                                    ? undefined
                                    : initial.dates,
                            ),
                        ]),
                    },
                    textEvidence,
                );
                const representationCompleteness =
                    acquisition.value.representationCompleteness;
                await ctx.runQuery(
                    internal.workbenchPublicContext.forExecution,
                    args,
                );
                const storageId = await ctx.storage.store(
                    new Blob([normalized.normalizedText], {
                        type: "text/plain; charset=utf-8",
                    }),
                );
                unattached = storageId;
                await ctx.runMutation(internal.sourceCaptures.attachStorage, {
                    ...owner,
                    storageId,
                });
                unattached = undefined;
                const recorded = {
                    contentHash: normalized.contentHash,
                    byteCount: normalized.byteCount,
                    document,
                    representationCompleteness,
                    resolvedUrl: url,
                    retrievalVersion: acquisition.value.retrievalVersion,
                    normalizerVersion: capture.normalizerVersion,
                    retrievedAt: Date.now(),
                };
                try {
                    const committedDocument = await ctx.runMutation(
                        internal.sourceCaptures.finalize,
                        {
                            ...owner,
                            ...recorded,
                            dateEvidence: observedDateEvidence,
                        },
                    );
                    return documentaryCaptureOutcome(
                        args.requestId,
                        { ...capture, ...recorded },
                        committedDocument,
                    );
                } catch (error) {
                    if (
                        executionFailureCode(error) ||
                        preparationFailureCode(error)
                    )
                        throw error;
                    const replay = await ctx.runMutation(
                        internal.sourceCaptures.reserveFramingUpload,
                        args,
                    );
                    if (replay.capture.status !== "committed") throw error;
                    const {
                        capture: committed,
                        document,
                        indexed,
                    } = await ctx.runQuery(
                        internal.sourceCaptures.acquiredDocumentaryCapture,
                        { ...args, captureId: replay.capture._id },
                    );
                    return documentaryCaptureOutcome(
                        args.requestId,
                        committed,
                        document,
                        indexed,
                    );
                }
            } catch (error) {
                if (unattached)
                    await ctx.runMutation(
                        internal.evidenceArtifacts.deleteUnreferencedArtifact,
                        {
                            storageId: unattached,
                        },
                    );
                await ctx.runMutation(internal.sourceCaptures.markUnavailable, {
                    ...owner,
                    failureCode:
                        executionFailureCode(error) ?? "inspection_failed",
                });
                throw error;
            }
        });
    },
});

function documentaryCaptureOutcome(
    requestId: Id<"agentOperationRequests">,
    capture: Doc<"sourceCaptures">,
    document: AcquiredDocument,
    indexed = false,
) {
    if (
        !capture.contentHash ||
        !capture.document ||
        !capture.representationCompleteness ||
        capture.retrievedAt === undefined
    )
        throw executionFailure("capture_identity_changed");
    return operationSuccess(
        acquireDocumentResult,
        {
            kind: "acquire_document",
            sourceId: capture.sourceId,
            captureId: capture._id,
            contentHash: capture.contentHash,
            canonicalUrl: capture.requestedUrl,
            document: modelSourceDocumentMetadata(document),
            representationCompleteness: capture.representationCompleteness,
            retrievedAt: capture.retrievedAt,
            indexStatus: indexed ? "indexed" : "not_indexed",
            readingReference: documentaryReference({
                issuer: "operation",
                operationId: requestId,
                item: "document",
            }),
        },
        {
            captureId: capture._id,
            progressKey: `acquired:${capture._id}:${capture.contentHash}`,
        },
    );
}

export async function readFramingDocument(
    ctx: ActionCtx,
    args: DocumentaryProviderRequest,
    authority: FunctionReturnType<
        typeof internal.workbenchPublicContext.forExecution
    >,
    reference: SuppliedReference,
    deadlineAt: number,
) {
    const url = reference.url;
    const entry = reference.confirmedSec
        ? "sec_filing"
        : authority.selectedCandidate
          ? "exa_candidate"
          : "analyst_page";
    const frozen = authority.replay;
    const doc = frozen?.documents.find((item) => item.url === url);
    const publication = doc?.publishedAt
        ? providerDateEvidence(doc.publishedAt, "publication", {
              kind: "metadata",
              label: "Frozen corpus publishedAt",
              raw: doc.publishedAt,
          })
        : undefined;
    const result = await readDocument(
        ctx,
        framingReadingAuthority(ctx, args, authority, deadlineAt),
        {
            url,
            entry,
            sec: reference.confirmedSec,
            ...(frozen
                ? {
                      frozen: {
                          kind: "replay",
                          materialHash: frozen.materialHash,
                      },
                      ...(doc
                          ? {
                                frozenDocument: {
                                    text: reference.confirmedSec
                                        ? normalizeSecHtml(doc.text)
                                              .normalizedText
                                        : doc.text,
                                    version: `framing-replay:${frozen.materialHash}`,
                                    normalizerVersion: "framing-replay",
                                    completeness: "complete",
                                    evidence: publication ? [publication] : [],
                                },
                            }
                          : {}),
                  }
                : {
                      copiedDateEvidence: reference.publishedDate
                          ? [reference.publishedDate]
                          : reference.confirmedSec &&
                              reference.publishedAt !== undefined
                            ? [
                                  recordedDocumentDate(
                                      "publication",
                                      reference.publishedAt,
                                      {
                                          kind: "metadata",
                                          label: "publishedAt",
                                          raw: String(reference.publishedAt),
                                      },
                                  ),
                              ]
                            : [],
                  }),
        },
    );
    if (result.kind === "unavailable")
        return { kind: "unavailable" as const, code: result.code };
    return {
        kind: "observed" as const,
        value: {
            ...result.value,
            dateEvidence: result.value.evidence,
            publishedAt: frozen
                ? publication
                    ? Date.parse(publication.value)
                    : undefined
                : reference.confirmedSec
                  ? result.value.evidence[0]
                      ? Date.parse(result.value.evidence[0].value)
                      : undefined
                  : result.value.url === reference.url
                    ? reference.publishedAt
                    : undefined,
        },
    };
}
