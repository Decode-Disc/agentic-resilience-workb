"use node";

import { internal } from "@convex/_generated/api";
import { internalAction } from "@convex/_generated/server";
import {
    framingReadingAuthority,
    observeFramingDocumentaryProvider,
    readDocument,
    validateDocumentarySearchResults,
} from "@convex/documentReading";
import { readingEntry } from "@convex/domain/documentaryAccess";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import {
    type DateEvidence,
    type DocumentDates,
    documentDates,
    flattenDateEvidence,
    modelDateEvidence,
    modelDocumentDates,
    recordedDocumentDate,
    secReportSourceForReading,
    textDateEvidence,
    unambiguousDocumentTime,
} from "@convex/domain/documentDates";
import {
    framingContextExcerptCharacters,
    framingReadingEntry,
} from "@convex/domain/documentReadingPlan";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { sourcePublishedAt } from "@convex/domain/sourceRetrievalPolicy";
import type {
    publicContextResultValidator,
    publicReadResultValidator,
} from "@convex/domain/workbenchContracts";
import { workbenchRefusals } from "@convex/domain/workbenchRefusals";
import { commonRefusals } from "@convex/execution/commonRefusals";
import {
    executionFailureCode,
    executionFailureIssues,
} from "@convex/execution/errors";
import { operationOutcomeValidator } from "@convex/execution/executionProtocol";
import { boundedOperationIssues } from "@convex/execution/operationContracts";
import { piDispatchLeaseValidator } from "@convex/execution/piSession";
import { retainedTextParts } from "@convex/execution/retainedText";
import { isExaConfigured } from "@convex/integrations/exaConfiguration";
import {
    configuredExaHttpDiscovery,
    DiscoveryRequestError,
} from "@convex/integrations/exaSearchClient";
import {
    EXA_DISCOVERY_TIMEOUT_MS,
    nodeActionGenerationDeadline,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";
import { readFramingDocument } from "@convex/sourceCaptureActions";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { type Infer, v } from "convex/values";

type Request = FunctionArgs<
    typeof internal.workbenchPublicContext.forExecution
>;
type PublicContext = Infer<typeof publicContextResultValidator>;
type FramingReading = Omit<PublicContext["references"][number], "dates"> & {
    dates: DocumentDates;
};
/** Only explicit document labels and retained metadata establish documentary dates. */
function framingReading(
    url: string,
    excerpt: string,
    publishedAt?: number,
    previous?: DocumentDates,
    metadata: readonly DateEvidence[] = [],
    textEvidence = textDateEvidence(excerpt),
): FramingReading {
    const dateEvidence = [
        ...metadata,
        ...(publishedAt === undefined ||
        metadata.some(
            (item) =>
                item.kind !== "event" && Date.parse(item.value) === publishedAt,
        )
            ? []
            : [
                  recordedDocumentDate("publication", publishedAt, {
                      kind: "metadata",
                      label: "publishedAt",
                      raw: String(publishedAt),
                  }),
              ]),
        ...flattenDateEvidence(previous),
        ...textEvidence,
    ];
    const dates = documentDates(dateEvidence);
    return {
        url,
        publisher: new URL(url).hostname,
        excerpt,
        dates,
        publishedAt: sourcePublishedAt({ dateEvidence }),
        eventAt: unambiguousDocumentTime(dates.event),
    };
}

function publicContextOutcome(references: FramingReading[]) {
    const value: PublicContext = {
        status: references.some(
            (reference) =>
                reference.publishedAt !== undefined ||
                reference.eventAt !== undefined,
        )
            ? "observed"
            : "inconclusive",
        references: references.map(({ dates, ...reading }) => ({
            ...reading,
            dates: modelDocumentDates(dates),
        })),
    };
    return { kind: "success" as const, valueJson: JSON.stringify(value) };
}

/** A retained page contributes progress only for visible, nonblank content, with document-level dates from its verified acquired representation. */
function publicReadPageOutcome(
    requestId: Request["requestId"],
    page: FunctionReturnType<
        typeof internal.workbenchPublicContext.readingPage
    >,
    reading: FramingReading,
    acquisitionCompleteness: NonNullable<
        Infer<typeof publicReadResultValidator>["document"]
    >["acquisitionCompleteness"],
    replayCorpusHash?: string,
) {
    const reference = reading.excerpt
        ? {
              url: reading.url,
              publisher: reading.publisher,
              excerpt: reading.excerpt,
              dates: modelDocumentDates(reading.dates),
              ...(reading.publishedAt === undefined
                  ? {}
                  : {
                        publishedAt: new Date(
                            reading.publishedAt,
                        ).toISOString(),
                    }),
              ...(reading.eventAt === undefined
                  ? {}
                  : { eventAt: new Date(reading.eventAt).toISOString() }),
          }
        : undefined;
    const readable = !!reading.excerpt.trim();
    return {
        kind: "success" as const,
        valueJson: JSON.stringify({
            ...(replayCorpusHash ? { replayCorpusHash } : {}),
            readId: requestId,
            status: readable ? "observed" : "inconclusive",
            ...(reference ? { reference } : {}),
            document: {
                readId: page.readId,
                contentHash: page.contentHash,
                characters: page.characters,
                acquisitionCompleteness,
            },
            range: { start: page.start, end: page.end },
            ...(page.end < page.characters ? { continuation: requestId } : {}),
        }),
        progressKeys: readable
            ? [
                  sha256Hex(
                      stableStringify({ kind: "public_passage", ...reference }),
                  ),
              ]
            : [],
    };
}

function publicSearchOutcome(
    searchId: Request["requestId"],
    foundSearchResults: (Infer<
        typeof import("@convex/domain/workbenchContracts").publicSearchResultValidator
    >["searchResults"][number] & { publishedDate?: DateEvidence })[],
    _definitionVersion: number,
    replayCorpusHash?: string,
) {
    const searchResults = foundSearchResults.map(
        ({ publishedDate, ...searchResult }) => ({
            ...searchResult,
            publishedAt: searchResult.publishedAt ?? null,
            ...(publishedDate
                ? { publishedDate: modelDateEvidence(publishedDate) }
                : {}),
        }),
    );
    return {
        kind: "success" as const,
        valueJson: JSON.stringify({
            searchId,
            searchResults: searchResults.map((searchResult, index) => ({
                ...searchResult,
                reference: documentaryReference({
                    issuer: "operation",
                    operationId: searchId,
                    item: "searchResult",
                    index,
                }),
            })),
            ...(replayCorpusHash ? { replayCorpusHash } : {}),
        }),
        progressKeys: searchResults.map((searchResult) =>
            sha256Hex(
                stableStringify({
                    kind: "public_search_result",
                    ...searchResult,
                }),
            ),
        ),
    };
}

export const execute = internalAction({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
        piLease: v.optional(piDispatchLeaseValidator),
    },
    returns: operationOutcomeValidator,
    handler: async (
        ctx,
        { piLease, ...args },
    ): Promise<Infer<typeof operationOutcomeValidator>> => {
        const hostDeadline = nodeActionGenerationDeadline(Date.now());
        try {
            const authority = await ctx.runQuery(
                internal.workbenchPublicContext.forExecution,
                args,
            );
            if (authority.replay?.unavailable)
                return commonRefusals.unavailable("missing_configuration", {
                    issues: [
                        {
                            path: "framingReplay",
                            expected: `Frozen lookup-unavailable fixture from corpus ${authority.replay.materialHash}; no provider dispatched.`,
                        },
                    ],
                });
            if (
                authority.replay &&
                authority.operation === "search_public_context"
            ) {
                return publicSearchOutcome(
                    args.requestId,
                    authority.replay.documents.map((doc) => ({
                        url: doc.url,
                        title: doc.title,
                        publisher: new URL(doc.url).hostname,
                        ...(doc.publishedAt
                            ? { publishedAt: doc.publishedAt }
                            : {}),
                    })),
                    authority.workflowVersion,
                    authority.replay.materialHash,
                );
            }
            const search = configuredExaHttpDiscovery();
            const deadlineAt = Math.min(authority.deadlineAt, hostDeadline);
            const limit = SOURCES_MAX_EVIDENCE_REFERENCES;
            const maxCharacters = framingContextExcerptCharacters;
            if (authority.operation === "read_public_context") {
                const reference = authority.suppliedReference;
                if (!reference)
                    return documentaryRefusals.unavailable(
                        "source_reference_not_observed",
                    );
                if (authority.retainedRead) {
                    const continued = await ctx.runAction(
                        internal.sourceRetrievalActions
                            .readRetainedPublicContextPage,
                        args,
                    );
                    if (continued.status === "unavailable")
                        return documentaryRefusals.has(continued.reason)
                            ? documentaryRefusals.unavailable(continued.reason)
                            : commonRefusals.has(continued.reason)
                              ? commonRefusals.unavailable(continued.reason)
                              : workbenchRefusals.has(continued.reason)
                                ? workbenchRefusals.unavailable(
                                      continued.reason,
                                  )
                                : documentaryRefusals.unavailable(
                                      "capture_unavailable",
                                  );
                    const { page } = continued;
                    const previous = authority.retainedRead;
                    if (!previous.reference || !previous.document)
                        return documentaryRefusals.unavailable(
                            "source_reference_not_observed",
                        );
                    const secReportSource = secReportSourceForReading(
                        authority.replay ? "frozen" : "sec",
                        framingReadingEntry(
                            reference,
                            authority.selectedSearchResult,
                        ),
                    );
                    const retainedDates =
                        previous.reference.dates ??
                        framingReading(
                            previous.reference.url,
                            previous.reference.excerpt,
                            previous.reference.publishedAt === undefined
                                ? undefined
                                : Date.parse(previous.reference.publishedAt),
                            undefined,
                            previous.reference.eventAt === undefined
                                ? []
                                : [
                                      recordedDocumentDate(
                                          "event",
                                          Date.parse(
                                              previous.reference.eventAt,
                                          ),
                                          {
                                              kind: "metadata",
                                              label: "eventAt",
                                              raw: previous.reference.eventAt,
                                          },
                                      ),
                                  ],
                            textDateEvidence(
                                previous.reference.excerpt,
                                secReportSource,
                            ),
                        ).dates;
                    const reading = framingReading(
                        previous.reference.url,
                        previous.reference.dates ? "" : page.excerpt,
                        undefined,
                        retainedDates,
                        [],
                        textDateEvidence(
                            previous.reference.dates ? "" : page.excerpt,
                            secReportSource,
                        ),
                    );
                    return publicReadPageOutcome(
                        args.requestId,
                        page,
                        { ...reading, excerpt: page.excerpt },
                        previous.document.acquisitionCompleteness,
                        authority.replay?.materialHash,
                    );
                }
                const acquisition = await readFramingDocument(
                    ctx,
                    { ...args, piLease },
                    authority,
                    reference,
                    deadlineAt,
                );
                if (acquisition.kind === "unavailable") return acquisition;
                const {
                    text,
                    url,
                    publishedAt,
                    dateEvidence,
                    copiedDateEvidence,
                } = acquisition.value;
                const textEvidence = textDateEvidence(
                    text,
                    secReportSourceForReading(
                        acquisition.value.channel,
                        acquisition.value.entry,
                    ),
                );
                const reading = framingReading(
                    url,
                    text,
                    publishedAt,
                    undefined,
                    [
                        ...copiedDateEvidence,
                        ...dateEvidence,
                        ...(url === reference.url
                            ? (authority.sourceDateEvidence ?? [])
                            : []),
                    ],
                    textEvidence,
                );
                const retained = retainedTextParts(text);
                for (const [index, content] of retained.parts.entries())
                    await ctx.runMutation(
                        internal.execution.operations.stageObservationText,
                        {
                            ...args,
                            fragment: { ...retained.manifest, index, content },
                            ...(index === retained.parts.length - 1
                                ? {
                                      documentDates: reading.dates,
                                      observedDateEvidence: [
                                          ...dateEvidence,
                                          ...textEvidence,
                                      ],
                                  }
                                : {}),
                        },
                    );
                const page = await ctx.runQuery(
                    internal.workbenchPublicContext.readingPage,
                    args,
                );
                return publicReadPageOutcome(
                    args.requestId,
                    page,
                    { ...reading, excerpt: page.excerpt },
                    acquisition.value.representationCompleteness,
                    authority.replay?.materialHash,
                );
            }
            const supplied = authority.suppliedReference;
            if (supplied) {
                const result = await readFramingDocument(
                    ctx,
                    { ...args, piLease },
                    authority,
                    supplied,
                    deadlineAt,
                );
                if (result.kind === "unavailable") return result;
                const excerpt = result.value.text
                    .slice(0, maxCharacters)
                    .trim();
                const { publishedAt } = result.value;
                return publicContextOutcome(
                    excerpt
                        ? [
                              framingReading(
                                  result.value.url,
                                  excerpt,
                                  publishedAt,
                                  undefined,
                                  [
                                      ...result.value.copiedDateEvidence,
                                      ...result.value.dateEvidence,
                                      ...(result.value.url === supplied.url
                                          ? (authority.sourceDateEvidence ?? [])
                                          : []),
                                  ],
                                  textDateEvidence(
                                      excerpt,
                                      secReportSourceForReading(
                                          result.value.channel,
                                          result.value.entry,
                                      ),
                                  ),
                              ),
                          ]
                        : [],
                );
            }
            if (
                !search ||
                (authority.operation === "verify_public_context" &&
                    !isExaConfigured())
            )
                return commonRefusals.unavailable("missing_configuration");
            const found = await observeFramingDocumentaryProvider(
                ctx,
                { ...args, piLease },
                "framing_context_search",
                { query: authority.query, limit },
                deadlineAt,
                EXA_DISCOVERY_TIMEOUT_MS,
                async (signal, observeDispatch, telemetry) => {
                    try {
                        const result = await search(
                            authority.query,
                            limit,
                            undefined,
                            signal,
                            observeDispatch,
                        );
                        return {
                            value: result.searchResults,
                            cost: result.costDollars,
                        };
                    } catch (error) {
                        if (error instanceof DiscoveryRequestError) {
                            telemetry.httpStatus = error.httpStatus;
                            telemetry.retryAfterAt = error.retryAfterAt;
                        }
                        throw error;
                    }
                },
            );
            if (found.kind === "unavailable")
                return workbenchRefusals.has(found.code)
                    ? workbenchRefusals.unavailable(found.code)
                    : documentaryRefusals.has(found.code)
                      ? documentaryRefusals.unavailable(found.code)
                      : commonRefusals.has(found.code)
                        ? commonRefusals.unavailable(found.code)
                        : workbenchRefusals.unavailable(
                              "framing_provider_failed",
                          );
            if (authority.operation === "search_public_context") {
                await ctx.runQuery(
                    internal.workbenchPublicContext.forExecution,
                    args,
                );
                const validated = await validateDocumentarySearchResults(
                    found.value.slice(0, limit),
                    deadlineAt,
                );
                if (validated.kind === "unavailable") return validated;
                return publicSearchOutcome(
                    args.requestId,
                    validated.value.map((searchResult) => ({
                        url: searchResult.canonicalUrl,
                        title: searchResult.title,
                        publisher: new URL(searchResult.canonicalUrl).hostname,
                        ...(searchResult.publishedDate && {
                            publishedDate: searchResult.publishedDate,
                        }),
                        ...(searchResult.publishedAt === undefined
                            ? {}
                            : {
                                  publishedAt: new Date(
                                      searchResult.publishedAt,
                                  ).toISOString(),
                              }),
                    })),
                    authority.workflowVersion,
                );
            }
            const contents = await readDocument(
                ctx,
                framingReadingAuthority(
                    ctx,
                    { ...args, piLease },
                    authority,
                    deadlineAt,
                ),
                {
                    entry: "exa_batch",
                    searchResults: found.value.slice(0, limit),
                },
            );
            if (contents.kind === "unavailable")
                return workbenchRefusals.has(contents.code)
                    ? workbenchRefusals.unavailable(contents.code)
                    : documentaryRefusals.has(contents.code)
                      ? documentaryRefusals.unavailable(contents.code)
                      : commonRefusals.has(contents.code)
                        ? commonRefusals.unavailable(contents.code)
                        : workbenchRefusals.unavailable(
                              "framing_provider_failed",
                          );
            const references: FramingReading[] = [];
            for (const reading of contents.value) {
                if (reading.kind === "unavailable") continue;
                const { url, text, evidence, copiedDateEvidence, channel } =
                    reading.value;
                const excerpt = text.slice(0, maxCharacters).trim();
                if (excerpt)
                    references.push(
                        framingReading(
                            url,
                            excerpt,
                            undefined,
                            undefined,
                            [...copiedDateEvidence, ...evidence],
                            textDateEvidence(
                                excerpt,
                                secReportSourceForReading(
                                    channel,
                                    readingEntry(
                                        url,
                                        authority.companyCik,
                                        "exa_search_result",
                                    ),
                                ),
                            ),
                        ),
                    );
            }
            return publicContextOutcome(references);
        } catch (error) {
            const code = executionFailureCode(error);
            if (
                code &&
                (workbenchRefusals.has(code) ||
                    documentaryRefusals.has(code) ||
                    commonRefusals.has(code))
            ) {
                const issues = executionFailureIssues(error);
                return {
                    kind: "unavailable" as const,
                    code,
                    ...(issues?.length
                        ? { issues: boundedOperationIssues(issues, code) }
                        : {}),
                };
            }
            throw error;
        }
    },
});
