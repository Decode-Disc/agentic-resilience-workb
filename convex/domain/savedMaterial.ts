import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx, QueryCtx } from "@convex/_generated/server";
import {
    documentaryCaptureAvailable,
    documentaryCaptureRejectedSource,
    documentaryMaterialContext,
} from "@convex/domain/documentaryAccess";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import { framingMessageUrls } from "@convex/domain/framingUrls";
import type { AnalystTurnWording } from "@convex/domain/preparedAnalystWording";
import {
    acquireDocumentResult,
    referencedContextResult,
    referencedSearchResult,
} from "@convex/domain/savedMaterialOperationResults";
import {
    type documentaryCause,
    type documentaryPin,
    documentaryRange,
    documentaryReference,
    documentaryReferenceIdentity,
    parseDocumentaryReference,
    type ReferencedSavedMaterialOperation,
} from "@convex/domain/savedMaterialOperations";
import {
    completeCharacterBoundary,
    sha256Hex,
    stableStringify,
} from "@convex/domain/sourcePassages";
import {
    documentMetadata,
    modelSourceDocumentMetadata,
    readCaptureIndexState,
} from "@convex/domain/sourceRetrievalPolicy";
import type { SourceReviewReads } from "@convex/domain/sourceReviewReads";
import {
    explicitResearchCommand,
    framingObservationRefusal,
} from "@convex/domain/workbenchContracts";
import { requireMissionAuthority } from "@convex/execution/authority";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import {
    type OperationObservationOutcome,
    operationHasStarted,
} from "@convex/execution/executionProtocol";
import {
    MAX_OPERATION_RESULT_BYTES,
    MAX_SAVED_MATERIAL_SEARCH_RESULT_BYTES as MAX_SEARCH_RESULT_BYTES,
} from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";
import { validate } from "convex-helpers/validators";

export const referencedReadExtent = v.union(
    v.object({ kind: v.literal("beginning") }),
    v.object({
        kind: v.literal("focal"),
        range: documentaryRange,
        quotation: v.string(),
        passageOrder: v.number(),
    }),
    v.object({
        kind: v.literal("next"),
        offset: v.number(),
        endOffset: v.number(),
        readKind: referencedContextResult.fields.readKind,
    }),
);

type DocumentaryView = Awaited<ReturnType<typeof documentaryMaterialContext>>;

export async function resolveDocumentaryPinCapture(
    ctx: Pick<QueryCtx, "db">,
    target: Infer<typeof documentaryPin>["target"],
) {
    if (target.kind === "acquisition") return null;
    const capture = await ctx.db.get(target.captureId);
    return capture?.contentHash === target.contentHash &&
        capture.sourceId === target.sourceId
        ? capture
        : null;
}

export async function documentaryInventory(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    reads?: SourceReviewReads,
    instructionTexts?: Map<Id<"agentMessageDeliveries">, string>,
    preparedWording?: AnalystTurnWording,
) {
    let frame: Awaited<
        ReturnType<typeof documentaryMaterialContext<AnalystTurnWording>>
    >;
    try {
        frame = await documentaryMaterialContext(
            ctx,
            mission,
            instructionTexts,
            preparedWording,
        );
    } catch (error) {
        if (
            [
                "instruction_not_authorized",
                "documentary_material_unavailable",
            ].includes(executionFailureCode(error) ?? "")
        )
            return { materials: [], analystUrls: [] };
        throw error;
    }
    const instructions =
        "instructions" in frame ? frame.instructions : undefined;
    const messages =
        instructions?.messages.filter((message) =>
            "contentHash" in message
                ? !message.command
                : !explicitResearchCommand(message.text),
        ) ?? [];
    const committedCaptures: Doc<"sourceCaptures">[] = [];
    if (
        reads &&
        frame.scope.kind === "sources" &&
        frame.preparation?.sourcesMission
    ) {
        const loaded = await Promise.all(
            frame.preparation.sourcesMission.captureIds.map((captureId) =>
                reads.capture(captureId),
            ),
        );
        for (const capture of loaded) {
            if (
                capture &&
                capture.runId === frame.run._id &&
                capture.status === "committed"
            )
                committedCaptures.push(capture);
        }
        committedCaptures.sort(
            (a, b) =>
                a._creationTime - b._creationTime || a._id.localeCompare(b._id),
        );
    } else {
        for await (const capture of ctx.db
            .query("sourceCaptures")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", frame.run._id).eq("status", "committed"),
            )) {
            reads?.rememberCapture(capture);
            committedCaptures.push(capture);
        }
    }
    const materials = [];
    for (const capture of committedCaptures) {
        if (
            !capture.contentHash ||
            !(await documentaryCaptureAvailable(ctx, frame, capture))
        )
            continue;
        const source = reads
            ? await reads.source(capture.sourceId)
            : await ctx.db.get(capture.sourceId);
        if (source?.runId !== capture.runId) continue;
        const state = await readCaptureIndexState(
            ctx.db,
            {
                runId: frame.run._id,
                corpusRevisionId: frame.corpusRevisionId,
            },
            capture._id,
        );
        if (state && state.contentHash !== capture.contentHash)
            throw executionError("capture_identity_conflict");
        materials.push({
            sourceId: capture.sourceId,
            captureId: capture._id,
            contentHash: capture.contentHash,
            canonicalUrl: capture.resolvedUrl ?? capture.requestedUrl,
            document: modelSourceDocumentMetadata(
                documentMetadata(source, capture),
            ),
            retrievedAt: capture.retrievedAt ?? null,
            representationCompleteness:
                capture.representationCompleteness ??
                capture.readingCompleteness ??
                "unknown",
            indexStatus: state ? "indexed" : "not_indexed",
            readingReferences: instructions
                ? messages.map(({ messageId }) => ({
                      messageId,
                      reference: documentaryReference({
                          issuer: "capture",
                          captureId: capture._id,
                          conversationCause: {
                              messageId,
                              instructionVersion:
                                  instructions.instructionVersion,
                          },
                      }),
                      ...(frame.scope.kind === "framing"
                          ? {
                                refreshReference: documentaryReference({
                                    issuer: "capture_refresh",
                                    captureId: capture._id,
                                    conversationCause: {
                                        messageId,
                                        instructionVersion:
                                            instructions.instructionVersion,
                                    },
                                }),
                            }
                          : {}),
                  }))
                : [
                      {
                          reference: documentaryReference({
                              issuer: "capture",
                              captureId: capture._id,
                          }),
                          ...(frame.scope.kind === "sources"
                              ? {
                                    refreshReference: documentaryReference({
                                        issuer: "capture_refresh",
                                        captureId: capture._id,
                                    }),
                                }
                              : {}),
                      },
                  ],
        });
    }
    return {
        materials,
        analystUrls:
            frame.scope.kind === "framing"
                ? messages.flatMap((message) =>
                      ("contentHash" in message
                          ? message.urls
                          : framingMessageUrls(message.text)
                      ).map((url) => ({
                          messageId: message.messageId,
                          url,
                          reference: documentaryReference({
                              issuer: "analyst_url",
                              messageId: message.messageId,
                              url,
                          }),
                      })),
                  )
                : [],
    };
}

function scopeForReference(
    frame: DocumentaryView,
    cause: Infer<typeof documentaryCause> | undefined,
): Infer<typeof documentaryPin>["scope"] {
    if (
        frame.scope.kind === "framing" ||
        frame.scope.kind === "workbench_read"
    ) {
        const instructions =
            "instructions" in frame ? frame.instructions : undefined;
        if (
            !cause ||
            cause.instructionVersion !== instructions?.instructionVersion ||
            !instructions.messages.some(
                (message) =>
                    message.messageId === cause.messageId &&
                    ("contentHash" in message
                        ? !message.command
                        : !explicitResearchCommand(message.text)),
            )
        )
            throw executionError("framing_observation_stale");
        return { ...frame.scope, cause };
    }
    if (cause) throw executionError("source_reference_not_observed");
    return frame.scope;
}

async function documentaryCaptureSelection(
    ctx: QueryCtx,
    frame: DocumentaryView,
    cause: Infer<typeof documentaryCause> | undefined,
    captureId: Id<"sourceCaptures">,
    extent: Infer<typeof referencedReadExtent>,
    identity?: { sourceId: Id<"sources">; contentHash: string },
) {
    const scope = scopeForReference(frame, cause);
    const capture = await ctx.db.get(captureId);
    if (
        capture &&
        capture.status === "committed" &&
        capture.runId === frame.run._id &&
        capture.storageId &&
        capture.contentHash &&
        (await documentaryCaptureRejectedSource(ctx, frame, capture))
    )
        throw executionError("source_not_approved");
    if (
        !capture?.contentHash ||
        !(await documentaryCaptureAvailable(ctx, frame, capture)) ||
        (identity &&
            (capture.sourceId !== identity.sourceId ||
                capture.contentHash !== identity.contentHash))
    )
        throw executionError("capture_identity_conflict");
    const source = await ctx.db.get(capture.sourceId);
    if (source?.runId !== frame.run._id)
        throw executionError("capture_identity_conflict");
    // Page declarations stay with the evidence owner; model-visible material never carries them.
    const { pageDeclarations: _pageDeclarations, ...captureValue } = capture;
    return {
        capture: {
            ...captureValue,
            contentHash: capture.contentHash,
            document: documentMetadata(source, capture),
            representationCompleteness:
                capture.representationCompleteness ??
                capture.readingCompleteness ??
                "unknown",
        },
        corpusRevisionId: frame.corpusRevisionId,
        extent,
        pin: {
            kind: "documentary_v1",
            scope,
            target: {
                kind: "capture",
                captureId: capture._id,
                sourceId: capture.sourceId,
                contentHash: capture.contentHash,
            },
        } as const,
    };
}

/** An issued reference is usable only after its exact operation result has been adopted. */
async function observedDocumentaryReference(ctx: QueryCtx, token: string) {
    const ref = parseDocumentaryReference(token);
    if (ref?.issuer !== "operation" || ref.item === "searchResult") return null;
    const id = ctx.db.normalizeId("agentOperationRequests", ref.operationId);
    const issuer = id ? await ctx.db.get(id) : null;
    if (
        issuer?.pin?.kind !== "documentary_v1" ||
        issuer.status !== "completed" ||
        issuer.adoptedAt === undefined ||
        issuer.adoptionRefusalCode ||
        issuer.outcome?.kind !== "success"
    )
        return null;
    const value: unknown = JSON.parse(issuer.outcome.valueJson);
    const identity = documentaryReferenceIdentity(token);
    const designates = (issued: string | undefined) =>
        issued !== undefined &&
        documentaryReferenceIdentity(issued) === identity;
    if (ref.item === "document" && issuer.input.kind === "acquire_document") {
        const acquired = acquireDocumentResult.safeParse(value);
        return acquired.success && designates(acquired.data.readingReference)
            ? { item: "document" as const, issuer, value: acquired.data }
            : null;
    }
    if (
        ref.item === "passage" &&
        issuer.input.kind === "search_available_material" &&
        validate(referencedSearchResult, value, { db: ctx.db })
    ) {
        const displayed =
            Number.isSafeInteger(ref.index) && ref.index >= 0
                ? value.passages[ref.index]
                : undefined;
        return displayed && designates(displayed.reference)
            ? {
                  item: "passage" as const,
                  issuer,
                  value,
                  readKind: "search" as const,
                  excerpt: displayed.exactQuote,
                  range: displayed.range,
                  passageOrder: displayed.passageOrder,
              }
            : null;
    }
    if (
        issuer.input.kind !== "read_in_context" ||
        !validate(referencedContextResult, value, { db: ctx.db })
    )
        return null;
    if (ref.item === "next" && designates(value.nextReference))
        return { item: "next" as const, issuer, value };
    if (
        ref.item === "passage" &&
        ref.index === 0 &&
        designates(value.reference)
    )
        return {
            item: "passage" as const,
            issuer,
            value,
            readKind: value.readKind,
            excerpt: value.text,
            range: value.range,
        };
    return null;
}

/** Returns the displayed text, never the text promised by a beginning or continuation handle. */
export async function displayedDocumentaryPassage(
    ctx: QueryCtx,
    reference: string,
) {
    const observation = await observedDocumentaryReference(ctx, reference);
    return observation?.item === "passage" ? observation : null;
}

async function hasSavedMaterialInScope(
    ctx: QueryCtx,
    frame: DocumentaryView,
): Promise<boolean> {
    if (frame.scope.kind === "sources" && frame.preparation?.sourcesMission) {
        for (const captureId of frame.preparation.sourcesMission.captureIds) {
            const capture = await ctx.db.get(captureId);
            if (
                capture?.status === "committed" &&
                capture.runId === frame.run._id &&
                capture.contentHash &&
                (await documentaryCaptureAvailable(ctx, frame, capture))
            )
                return true;
        }
    } else {
        for await (const capture of ctx.db
            .query("sourceCaptures")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", frame.run._id).eq("status", "committed"),
            )) {
            if (
                capture.contentHash &&
                (await documentaryCaptureAvailable(ctx, frame, capture))
            )
                return true;
        }
    }
    return false;
}

async function referenceNotObservedError(
    ctx: QueryCtx,
    frame: DocumentaryView,
) {
    return executionError(
        (await hasSavedMaterialInScope(ctx, frame))
            ? "source_reference_not_observed"
            : "no_saved_material",
    );
}

/** Recheck current authority without invalidating an adopted observation on an agent's save. */
export async function resolveDocumentaryMaterialReference(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    input: ReferencedSavedMaterialOperation,
) {
    const frame = await documentaryMaterialContext(ctx, mission);
    const ref = parseDocumentaryReference(input.reference);
    if (ref?.issuer === "capture") {
        const captureId = ctx.db.normalizeId("sourceCaptures", ref.captureId);
        if (!captureId) throw await referenceNotObservedError(ctx, frame);
        return documentaryCaptureSelection(
            ctx,
            frame,
            ref.conversationCause,
            captureId,
            { kind: "beginning" },
        );
    }

    const observation = await observedDocumentaryReference(
        ctx,
        input.reference,
    );
    if (observation?.issuer.pin?.kind !== "documentary_v1")
        throw await referenceNotObservedError(ctx, frame);
    const { issuer, value } = observation;
    const issuingScope = observation.issuer.pin.scope;
    const cause = "cause" in issuingScope ? issuingScope.cause : undefined;
    if (
        issuingScope.kind !== frame.scope.kind ||
        issuer.runId !== frame.run._id ||
        issuer.missionId !== mission._id
    )
        throw executionError("framing_observation_stale");
    if (frame.scope.kind === "framing" && "instructions" in frame) {
        const refusal = framingObservationRefusal(issuer, {
            runId: frame.run._id,
            missionId: mission._id,
            instructionVersion: frame.instructions.instructionVersion,
            messageId: cause?.messageId,
        });
        if (refusal) throw executionError(refusal);
    } else if (
        stableStringify(issuingScope) !==
            stableStringify({ ...frame.scope, ...(cause ? { cause } : {}) }) ||
        ("instructions" in frame &&
            issuer.instructionVersion !== frame.instructions.instructionVersion)
    )
        throw executionError("framing_observation_stale");
    // An adopted observation outlives the generation that adopted it: Pause and Resume change no fact it rests on.

    let extent: Infer<typeof referencedReadExtent> = { kind: "beginning" };
    if (input.kind === "read_in_context") {
        if (observation.item === "next") {
            extent = {
                kind: "next",
                offset: observation.value.range.endOffset,
                endOffset: observation.value.captureCharacters,
                readKind: observation.value.readKind,
            };
        } else if (observation.item === "passage") {
            if (observation.readKind !== "search")
                throw await referenceNotObservedError(ctx, frame);
            extent = {
                kind: "focal",
                range: observation.range,
                quotation: observation.excerpt,
                passageOrder: observation.passageOrder,
            };
        }
    } else if (observation.item === "next") {
        throw await referenceNotObservedError(ctx, frame);
    }
    return documentaryCaptureSelection(
        ctx,
        frame,
        cause,
        value.captureId,
        extent,
        value,
    );
}

export async function requireDocumentaryMaterialRequest(
    ctx: QueryCtx,
    args: {
        requestId: Id<"agentOperationRequests">;
        expectedGeneration: number;
    },
) {
    const request = await ctx.db.get(args.requestId);
    if (
        !request?.missionId ||
        !operationHasStarted(request) ||
        request.expectedGeneration !== args.expectedGeneration ||
        (request.input.kind !== "search_available_material" &&
            request.input.kind !== "read_in_context") ||
        !("reference" in request.input)
    )
        throw executionError("request_unavailable");
    const { mission } = await requireMissionAuthority(
        ctx,
        request.missionId,
        args.expectedGeneration,
    );
    const selected = await resolveDocumentaryMaterialReference(
        ctx,
        mission,
        request.input,
    );
    if (stableStringify(selected.pin) !== stableStringify(request.pin))
        throw executionError("version_conflict");
    return { ...selected, input: request.input, mission };
}

export async function executeReferencedMaterialOperation(
    ctx: ActionCtx,
    args: {
        requestId: Id<"agentOperationRequests">;
        expectedGeneration: number;
        missionId: Id<"agentMissions">;
        input: ReferencedSavedMaterialOperation;
    },
): Promise<OperationObservationOutcome> {
    try {
        const authority = {
            requestId: args.requestId,
            expectedGeneration: args.expectedGeneration,
        };
        const { capture, mayAcquireObservedDestinations } = await ctx.runQuery(
            internal.sourceRetrieval.documentaryCaptureForOperation,
            authority,
        );
        const base = {
            sourceId: capture.sourceId,
            captureId: capture._id,
            contentHash: capture.contentHash,
            canonicalUrl: capture.resolvedUrl ?? capture.requestedUrl,
            retrievedAt: capture.retrievedAt ?? null,
            document: modelSourceDocumentMetadata(capture.document),
            representationCompleteness: capture.representationCompleteness,
        };
        const scope = sha256Hex(
            stableStringify({
                missionId: args.missionId,
                generation: args.expectedGeneration,
                reference: args.input.reference,
                query:
                    args.input.kind === "search_available_material"
                        ? args.input.query
                        : undefined,
            }),
        );
        const continuation =
            args.input.kind === "search_available_material"
                ? readContinuation(args.input.continuation, scope, "search")
                : null;
        if (
            args.input.kind === "search_available_material" &&
            !args.input.query.trim()
        )
            return documentaryRefusals.refused("retrieval_query_invalid");
        if (
            continuation === "invalid" ||
            (continuation &&
                (continuation.captureId !== capture._id ||
                    continuation.contentHash !== capture.contentHash))
        )
            return documentaryRefusals.refused("material_continuation_invalid");
        const reading = await ctx.runAction(
            internal.sourceRetrievalActions.readDocumentaryForOperation,
            {
                ...authority,
                cursor: continuation?.cursor ?? undefined,
            },
        );
        if (reading.status !== "ready")
            return documentaryRefusals.has(reading.reason)
                ? documentaryRefusals.unavailable(reading.reason)
                : commonRefusals.has(reading.reason)
                  ? commonRefusals.unavailable(reading.reason)
                  : documentaryRefusals.unavailable("capture_unavailable");
        if (reading.kind === "context") {
            const examination = await ctx.runQuery(
                internal.sourcesMission.inspectCaptureExamination,
                authority,
            );
            const observedDestinations =
                mayAcquireObservedDestinations &&
                capture.observedDestinations?.length
                    ? capture.observedDestinations.map(
                          (destination, index) => ({
                              ...(destination.label
                                  ? { label: destination.label }
                                  : {}),
                              urlPreview: Array.from(destination.url)
                                  .slice(0, 80)
                                  .join(""),
                              acquisitionReference: documentaryReference({
                                  issuer: "operation",
                                  operationId: args.requestId,
                                  item: "destination",
                                  index,
                              }),
                          }),
                      )
                    : undefined;
            const passageReference = documentaryReference({
                issuer: "operation",
                operationId: args.requestId,
                item: "passage",
                index: 0,
            });
            const nextToken = documentaryReference({
                issuer: "operation",
                operationId: args.requestId,
                item: "next",
            });
            const buildContextValue = (
                text: string,
                range: { startOffset: number; endOffset: number },
                indexedPassages: typeof reading.indexedPassages,
            ) => ({
                ...(examination ? { examination } : {}),
                ...base,
                kind: "read_in_context" as const,
                text,
                readKind: reading.readKind,
                range,
                captureCharacters: reading.captureCharacters,
                ...(observedDestinations ? { observedDestinations } : {}),
                ...(reading.indexedPassage
                    ? { indexedPassage: reading.indexedPassage }
                    : {}),
                ...(indexedPassages !== undefined ? { indexedPassages } : {}),
                reference: passageReference,
                ...(range.endOffset < reading.captureCharacters
                    ? { nextReference: nextToken }
                    : {}),
            });
            const utf8Bytes = (candidate: unknown) =>
                new TextEncoder().encode(JSON.stringify(candidate)).length;
            let value = buildContextValue(
                reading.text,
                reading.range,
                reading.indexedPassages,
            );
            if (
                utf8Bytes(value) > MAX_OPERATION_RESULT_BYTES &&
                reading.indexedPassages !== undefined
            ) {
                let kept = reading.indexedPassages.slice(0, -1);
                let fitted = false;
                while (kept.length > 0) {
                    const trimmedEnd = Math.max(
                        ...kept.map((p) => p.range.endOffset),
                    );
                    const dropped = reading.indexedPassages.slice(kept.length);
                    // Only cut at trimmedEnd if every dropped passage extends past it (never drop a nested passage).
                    if (dropped.every((p) => p.range.endOffset > trimmedEnd)) {
                        const trimmedRange = {
                            startOffset: reading.range.startOffset,
                            endOffset: trimmedEnd,
                        };
                        const trimmedText = reading.text.slice(
                            0,
                            trimmedEnd - reading.range.startOffset,
                        );
                        const candidate = buildContextValue(
                            trimmedText,
                            trimmedRange,
                            kept,
                        );
                        if (
                            utf8Bytes(candidate) <= MAX_OPERATION_RESULT_BYTES
                        ) {
                            value = candidate;
                            fitted = true;
                            break;
                        }
                    }
                    kept = kept.slice(0, -1);
                }
                if (!fitted) {
                    // When dropping indexedPassages, anchor fallback slicing at the requested offset to guarantee forward progress.
                    const requestedStart = Math.max(
                        reading.range.startOffset,
                        reading.requestedOffset,
                    );
                    const fallbackText = reading.text.slice(
                        requestedStart - reading.range.startOffset,
                    );
                    const fallbackRange = {
                        startOffset: requestedStart,
                        endOffset: requestedStart + fallbackText.length,
                    };
                    let candidate = buildContextValue(
                        fallbackText,
                        fallbackRange,
                        [],
                    );
                    if (utf8Bytes(candidate) > MAX_OPERATION_RESULT_BYTES) {
                        const firstCharEnd =
                            fallbackText.length > 0 &&
                            completeCharacterBoundary(fallbackText, 1) === 0
                                ? Math.min(2, fallbackText.length)
                                : Math.min(1, fallbackText.length);
                        let lo = firstCharEnd;
                        let hi = fallbackText.length;
                        while (lo < hi) {
                            const mid = Math.ceil((lo + hi) / 2);
                            const sliceEnd = completeCharacterBoundary(
                                fallbackText,
                                mid,
                            );
                            const probe = buildContextValue(
                                fallbackText.slice(0, sliceEnd),
                                {
                                    startOffset: requestedStart,
                                    endOffset: requestedStart + sliceEnd,
                                },
                                [],
                            );
                            if (
                                utf8Bytes(probe) <= MAX_OPERATION_RESULT_BYTES
                            ) {
                                lo = mid;
                            } else {
                                hi = mid - 1;
                            }
                        }
                        const finalSliceEnd = Math.max(
                            firstCharEnd,
                            completeCharacterBoundary(fallbackText, lo),
                        );
                        candidate = buildContextValue(
                            fallbackText.slice(0, finalSliceEnd),
                            {
                                startOffset: requestedStart,
                                endOffset: requestedStart + finalSliceEnd,
                            },
                            [],
                        );
                    }
                    value = candidate;
                }
            }
            return {
                kind: "success",
                value,
                captureId: capture._id,
                progressKey: sha256Hex(
                    stableStringify({
                        ...base,
                        range: value.range,
                    }),
                ),
            };
        }
        const offset = continuation?.offset ?? 0;
        if (offset > reading.passages.length)
            return documentaryRefusals.refused("material_continuation_invalid");
        const passages: Infer<typeof referencedSearchResult>["passages"] = [];
        for (const passage of reading.passages.slice(offset)) {
            const displayed = {
                reference: documentaryReference({
                    issuer: "operation",
                    operationId: args.requestId,
                    item: "passage",
                    index: passages.length,
                }),
                passageOrder: passage.order,
                exactQuote: passage.quotation,
                headingPath: passage.headingPath,
                range: {
                    startOffset: passage.startOffset,
                    endOffset: passage.endOffset,
                },
            };
            if (
                new TextEncoder().encode(
                    JSON.stringify({
                        ...base,
                        passages: [...passages, displayed],
                    }),
                ).length > MAX_SEARCH_RESULT_BYTES
            )
                break;
            passages.push(displayed);
        }
        const nextOffset = offset + passages.length;
        const withinPage = nextOffset < reading.passages.length;
        if (withinPage && !passages.length)
            return commonRefusals.unavailable("operation_result_capacity");
        const limitReached = withinPage || reading.continueCursor !== null;
        return {
            kind: "success",
            value: {
                ...base,
                kind: "search_available_material",
                passages,
                limitReached,
                ...(limitReached
                    ? {
                          continuation: JSON.stringify({
                              version: 1,
                              kind: "search",
                              scope,
                              captureId: capture._id,
                              contentHash: capture.contentHash,
                              cursor: withinPage
                                  ? (continuation?.cursor ?? null)
                                  : reading.continueCursor,
                              offset: withinPage ? nextOffset : 0,
                          } satisfies Infer<typeof continuationValidator>),
                      }
                    : {}),
            },
            ...(passages.length ? { captureId: capture._id } : {}),
            progressKeys: passages.map(({ passageOrder, range }) =>
                sha256Hex(
                    stableStringify({
                        captureId: capture._id,
                        contentHash: capture.contentHash,
                        passageOrder,
                        range,
                    }),
                ),
            ),
        };
    } catch (error) {
        const outcome = failedOutcome(error);
        if (outcome) return outcome;
        throw error;
    }
}

const continuationValidator = v.object({
    version: v.literal(1),
    kind: v.union(v.literal("search"), v.literal("context")),
    scope: v.string(),
    captureId: v.id("sourceCaptures"),
    contentHash: v.string(),
    cursor: v.union(v.string(), v.null()),
    offset: v.number(),
    range: v.optional(
        v.object({ startOffset: v.number(), endOffset: v.number() }),
    ),
});
function readContinuation(
    token: string | undefined,
    scope: string,
    kind: "search" | "context",
): Infer<typeof continuationValidator> | null | "invalid" {
    if (token === undefined) return null;
    let value: unknown;
    try {
        value = JSON.parse(token);
    } catch {
        return "invalid";
    }
    if (
        !validate(continuationValidator, value) ||
        value.scope !== scope ||
        value.kind !== kind ||
        !Number.isSafeInteger(value.offset) ||
        value.offset < 0
    )
        return "invalid";
    return value;
}

function failedOutcome(
    error: unknown,
): OperationObservationOutcome | undefined {
    const code = executionFailureCode(error);
    if (!code) return undefined;
    if (
        [
            "capture_unavailable",
            "retained_text_invalid",
            "retained_text_incomplete",
            "source_search_result_limit",
            "capture_corrupt",
            "capture_identity_conflict",
            "no_prepared_capture",
            "retrieval_index_invalid",
            "retrieval_candidate_limit",
            "retrieval_passage_invalid",
            "material_continuation_unavailable",
        ].includes(code)
    )
        return { kind: "unavailable", code };
    if (
        [
            "not_authorized",
            "stale_execution",
            "corpus_not_approved",
            "source_not_approved",
            "execution_deadline",
            "history_cursor_invalid",
            "retrieval_query_invalid",
            "material_continuation_invalid",
        ].includes(code)
    )
        return { kind: "refused", code };
    return undefined;
}
