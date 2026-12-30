"use node";

import {
    framingReadingAuthority,
    type ReadingAuthority,
    readDocument,
    requestPublicationDate,
    sourcesReadingAuthority,
} from "@convex/documentReading";
import {
    courtDecisionDate,
    courtFilingDate,
    hasCourtFilingStamp,
} from "@convex/domain/courtFiling";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import {
    type DateEvidence,
    providerDateEvidence,
    type SecReportSource,
    secReportSourceForReading,
    textDateEvidence,
    unionDateEvidence,
} from "@convex/domain/documentDates";
import {
    framingReadingEntry,
    storedReadingTarget,
} from "@convex/domain/documentReadingPlan";
import { acquireDocumentResult } from "@convex/domain/savedMaterialOperationResults";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import {
    persistedSourcePreparationError,
    preparationFailureCode,
    sourcePreparationError,
} from "@convex/domain/sourcePreparationAuthority";
import {
    captureDateEvidenceFits,
    type documentMetadataValidator,
    modelSourceDocumentMetadata,
} from "@convex/domain/sourceRetrievalPolicy";
import { isSourcesDomainRefusalCode } from "@convex/domain/sources";
import { boundedPageDeclarations } from "@convex/domain/sourcesContracts";
import { commonRefusals } from "@convex/execution/commonRefusals";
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
import {
    EXA_NORMALIZER_VERSION,
    normalizeExaText,
    normalizeQualificationText,
    normalizeSecHtml,
} from "@convex/integrations/evidenceNormalization";
import { EXA_RETRIEVAL_VERSION } from "@convex/integrations/exaEvidence";
import { extractObservedDestinations } from "@convex/integrations/webPageLinks";
import {
    MAX_EXA_TEXT_CHARACTERS,
    nodeActionGenerationDeadline,
} from "@convex/resourcePolicy";
import {
    simulatedSourceSearchResults,
    simulatedSourceText,
} from "@convex/sourcesSimulation";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./_generated/server";

function captureDateEvidence(observed: DateEvidence[], text: DateEvidence[]) {
    const evidence = unionDateEvidence([], [...observed, ...text]);
    if (!captureDateEvidenceFits(evidence))
        throw sourcePreparationError("capture_invalid");
    return evidence;
}

/** Combines explicit text indications, a court filing stamp and an appellate decision date for one capture. */
function capturedDocumentDates(
    observed: DateEvidence[],
    text: string,
    url: string,
    secReportSource?: SecReportSource,
) {
    const filing = courtFilingDate(text, url);
    const decision = courtDecisionDate(text, url);
    return captureDateEvidence(observed, [
        ...textDateEvidence(text, secReportSource),
        ...(filing ? [filing] : []),
        ...(decision ? [decision] : []),
    ]);
}

type AcquiredDocument = Infer<typeof documentMetadataValidator>;
type CaptureResult = {
    status: "complete" | "partial" | "unavailable";
    sourceCaptureId?: Id<"sourceCaptures">;
    contentHash?: string;
    reasonCode?: string;
    document?: AcquiredDocument;
    /** Run once the mission holds the capture, so an interruption cannot cost it. */
    dateDocument?: () => Promise<AcquiredDocument>;
};

// Stays exported: the generated fullApi type infers registered functions from this module's exports, and unexporting it breaks typecheck across its consumers.
export const sourcePreparationArgsValidator = v.object({
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    sourceId: v.id("sources"),
});

export async function capturePreparedSource(
    ctx: ActionCtx,
    args: Infer<typeof sourcePreparationArgsValidator> & {
        operationRequestId: Id<"agentOperationRequests">;
    },
): Promise<CaptureResult> {
    let captureId: Id<"sourceCaptures"> | undefined;
    let unattached: Id<"_storage"> | undefined;
    const { operationRequestId } = args;
    const captureWriter = { operationRequestId };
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
            !simulatedSourceSearchResults(capture.runId).some(
                (result) => result.canonicalUrl === source.canonicalUrl,
            )
        )
            throw sourcePreparationError("acquisition_target_invalid");
        const preparation = await ctx.runQuery(
            internal.sourcePreparation.getForExecution,
            {
                preparationId: args.preparationId,
                sourceId: args.sourceId,
                now: Date.now(),
            },
        );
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
                    ? (capture.resolvedUrl ?? target.url)
                    : target.url,
            storedSourceUrl:
                frozen || target.entry === "sec_filing"
                    ? source.canonicalUrl
                    : undefined,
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
            throw persistedSourcePreparationError(
                reading.code,
                "source_read_unavailable",
            );
        const read = reading.value;
        const partial = read.representationCompleteness === "partial";
        let representation = read.text;
        let observedDestinations = read.observedDestinations;
        if (read.channel === "exa") {
            // Sources link offsets and hashes refer to the trimmed Exa representation.
            representation = representation.trim();
            observedDestinations = extractObservedDestinations(
                representation,
                read.url,
            );
        }
        const normalizedText =
            read.channel === "sec"
                ? representation
                : normalizeExaText(representation).normalizedText;
        if (!normalizedText)
            throw sourcePreparationError("retrieval_unavailable");
        const pageDeclarations = read.pageDeclarations
            ? boundedPageDeclarations(
                  read.pageDeclarations.pageExamined,
                  read.pageDeclarations.items,
                  observedDestinations ?? [],
              )
            : undefined;
        if (replay && replayDocument)
            await ctx.runQuery(internal.qualificationSourceReplay.read, {
                runId: capture.runId,
            });
        await readerAuthority.check();
        const normalized = normalizeQualificationText(normalizedText);
        if (!normalized.normalizedText)
            throw sourcePreparationError("retrieval_unavailable");
        const dateEvidence = capturedDocumentDates(
            read.evidence,
            normalized.normalizedText,
            read.url,
            secReportSourceForReading(read.channel, target.entry),
        );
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
                dateEvidence,
                document: {
                    title: source.title,
                    form: source.secForm ?? null,
                },
                pageTitle: read.title,
                documentFormat: read.format,
                secForm: read.secForm,
                observedDestinations,
                pageDeclarations,
            },
        );
        return {
            status,
            document,
            dateDocument: () =>
                dateSavedDocument(
                    ctx,
                    readerAuthority,
                    read.webPageUrl,
                    document,
                    owner,
                ),
            sourceCaptureId: capture._id,
            contentHash: normalized.contentHash,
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

/**
 * Asks for the date of a document that is already saved, so that nothing here
 * can cost the document: a date not obtained or not recorded stays unknown.
 */
async function dateSavedDocument(
    ctx: ActionCtx,
    authority: ReadingAuthority,
    webPageUrl: string | undefined,
    document: AcquiredDocument,
    owner: {
        captureId: Id<"sourceCaptures">;
        operationRequestId: Id<"agentOperationRequests">;
    },
): Promise<AcquiredDocument> {
    // A saved source may already hold a date from a search or an earlier reading,
    // and a stamped court filing knows its filing date without a paid request.
    if (
        !webPageUrl ||
        document.dates.publication.status !== "unknown" ||
        hasCourtFilingStamp(document.dates)
    )
        return document;
    try {
        const dateEvidence = await requestPublicationDate(
            authority,
            webPageUrl,
        );
        if (!dateEvidence) return document;
        return await ctx.runMutation(
            internal.sourceCaptures.appendPublicationDate,
            { ...owner, dateEvidence },
        );
    } catch (error) {
        console.warn("publication_date_not_recorded", {
            code:
                preparationFailureCode(error) ??
                executionFailureCode(error) ??
                "unclassified",
        });
        return document;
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

export const acquireDocument = internalAction({
    args: scheduledOperationArgs,
    returns: v.union(operationOutcomeValidator, v.null()),
    async handler(
        actionCtx,
        scheduledArgs,
    ): Promise<Infer<typeof operationOutcomeValidator> | null> {
        const { requestId, expectedGeneration } = scheduledArgs;
        const args = { requestId, expectedGeneration };
        return executeScheduledOperation(
            actionCtx,
            scheduledArgs,
            async (ctx) => {
                const scheduled = await ctx.runQuery(
                    internal.execution.operations.readScheduledInput,
                    scheduledArgs,
                );
                if (
                    scheduled.pin.kind === "documentary_v1" &&
                    scheduled.pin.scope.kind === "sources"
                ) {
                    // Only an allowlisted domain code proves reserve refused cleanly, so only reserve sits in this try; any other reserve failure is left to the dispatch failure classifier, and capture or retention failures must never be relabelled refused.
                    let reserved: FunctionReturnType<
                        typeof internal.sourcesMission.reserve
                    >;
                    try {
                        reserved = await ctx.runMutation(
                            internal.sourcesMission.reserve,
                            scheduledArgs,
                        );
                    } catch (error) {
                        const code = executionFailureCode(error);
                        if (!code || !isSourcesDomainRefusalCode(code))
                            throw error;
                        return { kind: "refused" as const, code };
                    }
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
                    if (
                        result.status === "unavailable" ||
                        !result.sourceCaptureId
                    ) {
                        return result.reasonCode &&
                            (documentaryRefusals.has(result.reasonCode) ||
                                commonRefusals.has(result.reasonCode))
                            ? {
                                  kind: "unavailable" as const,
                                  code: result.reasonCode,
                              }
                            : documentaryRefusals.unavailable(
                                  "capture_unavailable",
                              );
                    }
                    await ctx.runMutation(
                        internal.sourcesMission.retainCapture,
                        {
                            ...scheduledArgs,
                            captureId: result.sourceCaptureId,
                        },
                    );
                    const dated = await result.dateDocument?.();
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
                        dated ?? document,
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
                    return commonRefusals.unavailable("missing_configuration");
                const reservation = await ctx
                    .runMutation(
                        internal.sourceCaptures.reserveFramingUpload,
                        args,
                    )
                    .catch((error: unknown) => {
                        if (
                            executionFailureCode(error) ===
                            "source_search_result_limit"
                        )
                            return null;
                        throw error;
                    });
                if (!reservation)
                    return documentaryRefusals.unavailable(
                        "source_search_result_limit",
                    );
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
                    if (!capture.failureCode)
                        return documentaryRefusals.unavailable(
                            "inspection_in_progress",
                        );
                    return documentaryRefusals.has(capture.failureCode) ||
                        commonRefusals.has(capture.failureCode)
                        ? {
                              kind: "unavailable" as const,
                              code: capture.failureCode,
                          }
                        : documentaryRefusals.unavailable(
                              "capture_unavailable",
                          );
                }

                const owner = {
                    captureId: capture._id,
                    operationRequestId: args.requestId,
                };
                let unattached: Id<"_storage"> | undefined;
                const deadlineAt = Math.min(
                    authority.deadlineAt,
                    nodeActionGenerationDeadline(Date.now()),
                );
                try {
                    const acquisition = await readFramingDocument(
                        ctx,
                        args,
                        authority,
                        reference,
                        deadlineAt,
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
                    const { url, text, dateEvidence } = acquisition.value;
                    const fromExa = acquisition.value.channel === "exa";
                    const normalized = normalizeQualificationText(
                        fromExa && !authority.replay
                            ? normalizeExaText(text).normalizedText
                            : text,
                    );
                    if (!normalized.normalizedText)
                        throw executionFailure("source_read_unavailable");
                    const observedDateEvidence = capturedDocumentDates(
                        dateEvidence,
                        normalized.normalizedText,
                        url,
                        secReportSourceForReading(
                            acquisition.value.channel,
                            acquisition.value.entry,
                        ),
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
                    await ctx.runMutation(
                        internal.sourceCaptures.attachStorage,
                        {
                            ...owner,
                            storageId,
                        },
                    );
                    unattached = undefined;
                    const recorded = {
                        contentHash: normalized.contentHash,
                        byteCount: normalized.byteCount,
                        document: {
                            title: source.title,
                            form: source.secForm ?? null,
                        },
                        representationCompleteness,
                        resolvedUrl: url,
                        retrievalVersion: acquisition.value.retrievalVersion,
                        normalizerVersion: capture.normalizerVersion,
                        retrievedAt: Date.now(),
                        ...(acquisition.value.pageDeclarations
                            ? {
                                  pageDeclarations: boundedPageDeclarations(
                                      acquisition.value.pageDeclarations
                                          .pageExamined,
                                      acquisition.value.pageDeclarations.items,
                                      [],
                                  ),
                              }
                            : {}),
                    };
                    let saved: {
                        capture: Doc<"sourceCaptures">;
                        document: AcquiredDocument;
                        indexed?: boolean;
                    };
                    try {
                        saved = {
                            capture: { ...capture, ...recorded },
                            document: await ctx.runMutation(
                                internal.sourceCaptures.finalize,
                                {
                                    ...owner,
                                    ...recorded,
                                    pageTitle: acquisition.value.title,
                                    documentFormat: acquisition.value.format,
                                    secForm: acquisition.value.secForm,
                                    dateEvidence: observedDateEvidence,
                                },
                            ),
                        };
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
                        saved = await ctx.runQuery(
                            internal.sourceCaptures.acquiredDocumentaryCapture,
                            { ...args, captureId: replay.capture._id },
                        );
                    }
                    return documentaryCaptureOutcome(
                        args.requestId,
                        saved.capture,
                        await dateSavedDocument(
                            ctx,
                            framingReadingAuthority(
                                ctx,
                                args,
                                authority,
                                deadlineAt,
                            ),
                            acquisition.value.webPageUrl,
                            saved.document,
                            owner,
                        ),
                        saved.indexed,
                    );
                } catch (error) {
                    if (unattached)
                        await ctx.runMutation(
                            internal.evidenceArtifacts
                                .deleteUnreferencedArtifact,
                            {
                                storageId: unattached,
                            },
                        );
                    const code = executionFailureCode(error);
                    await ctx.runMutation(
                        internal.sourceCaptures.markUnavailable,
                        {
                            ...owner,
                            failureCode: code ?? "inspection_failed",
                        },
                    );
                    if (code === "capture_invalid")
                        return documentaryRefusals.unavailable(
                            "capture_invalid",
                        );
                    throw error;
                }
            },
        );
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

async function readFramingDocument(
    ctx: ActionCtx,
    args: DocumentaryProviderRequest,
    authority: FunctionReturnType<
        typeof internal.workbenchPublicContext.forExecution
    >,
    reference: SuppliedReference,
    deadlineAt: number,
) {
    const url = reference.url;
    const entry = framingReadingEntry(
        reference,
        authority.selectedSearchResult,
    );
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
                : {}),
        },
    );
    if (result.kind === "unavailable")
        return documentaryRefusals.has(result.code)
            ? documentaryRefusals.unavailable(result.code)
            : commonRefusals.has(result.code)
              ? commonRefusals.unavailable(result.code)
              : documentaryRefusals.unavailable("capture_unavailable");
    return {
        kind: "observed" as const,
        value: {
            ...result.value,
            entry,
            dateEvidence: result.value.evidence,
        },
    };
}
