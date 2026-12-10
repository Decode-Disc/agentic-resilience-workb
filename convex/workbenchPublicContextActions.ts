"use node";

import {
    observeWorkbenchDocumentaryProvider,
    resolvePublicDocumentAddresses,
} from "@convex/documentReading";
import { internal } from "@convex/_generated/api";
import { internalAction } from "@convex/_generated/server";
import { confirmedFramingFiling } from "@convex/domain/documentaryAccess";
import {
    type DateEvidence,
    type DocumentDates,
    documentDates,
    flattenDateEvidence,
    textDateEvidence,
    modelDateEvidence,
    modelDocumentDates,
    recordedDocumentDate,
    unambiguousDocumentTime,
} from "@convex/domain/documentDates";
import {
    documentaryReference,
    savedMaterialBinding,
} from "@convex/domain/savedMaterialOperations";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import type {
    publicContextResultValidator,
    publicReadResultValidator,
} from "@convex/domain/workbenchContracts";
import { supportsFramingUncertainty } from "@convex/domain/workbenchContracts";
import { exposesSearchDateEvidence } from "@convex/domain/workbenchOperationResults";
import {
    buildOperationRefusal,
    executionFailureCode,
    executionFailureIssues,
} from "@convex/execution/errors";
import { operationOutcomeValidator } from "@convex/execution/executionProtocol";
import { piDispatchLeaseValidator } from "@convex/execution/piSession";
import { retainedTextParts } from "@convex/execution/retainedText";
import { exaPublicationDate } from "@convex/integrations/exa";
import { validateExaCandidates } from "@convex/integrations/exaCandidateValidation";
import { configuredExaContentsClient } from "@convex/integrations/exaContentsClient";
import { configuredExaHttpDiscovery } from "@convex/integrations/exaSearchClient";
import { resolveDirectFilingUrl } from "@convex/integrations/secEvidence";
import {
    DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
    EXA_DISCOVERY_TIMEOUT_MS,
    MAX_OPERATION_RESULT_BYTES,
    nodeActionGenerationDeadline,
    SOURCE_PUBLIC_ADDRESS_TIMEOUT_MS,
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
    const dates = documentDates([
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
    ]);
    return {
        url,
        publisher: new URL(url).hostname,
        excerpt,
        dates,
        publishedAt: unambiguousDocumentTime(
            resolveDirectFilingUrl(url) && dates.filing.status !== "unknown"
                ? dates.filing
                : dates.publication,
        ),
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
    candidates: (Infer<
        typeof import("@convex/domain/workbenchContracts").publicSearchResultValidator
    >["candidates"][number] & { publishedDate?: DateEvidence })[],
    definitionVersion: number,
    replayCorpusHash?: string,
) {
    const exposeEvidence = exposesSearchDateEvidence(definitionVersion);
    const searchDateEvidence = candidates.flatMap(({ url, publishedDate }) =>
        publishedDate && !exposeEvidence ? [{ url, date: publishedDate }] : [],
    );
    const leads = candidates.map(({ publishedDate, ...candidate }) => ({
        ...candidate,
        ...(supportsFramingUncertainty(definitionVersion)
            ? { publishedAt: candidate.publishedAt ?? null }
            : {}),
        ...(exposeEvidence && publishedDate
            ? { publishedDate: modelDateEvidence(publishedDate) }
            : {}),
    }));
    return {
        kind: "success" as const,
        valueJson: JSON.stringify({
            searchId,
            candidates:
                savedMaterialBinding("workbench_v1", definitionVersion) ===
                "referenced"
                    ? leads.map((candidate, index) => ({
                          ...candidate,
                          reference: documentaryReference({
                              issuer: "operation",
                              operationId: searchId,
                              item: "candidate",
                              index,
                          }),
                      }))
                    : leads,
            ...(replayCorpusHash ? { replayCorpusHash } : {}),
        }),
        ...(searchDateEvidence.length ? { searchDateEvidence } : {}),
        progressKeys: leads.map((lead) =>
            sha256Hex(stableStringify({ kind: "public_lead", ...lead })),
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
                return {
                    kind: "unavailable",
                    code: "missing_configuration",
                    issues: [
                        {
                            path: "framingReplay",
                            expected: `Frozen lookup-unavailable fixture from corpus ${authority.replay.materialHash}; no provider dispatched.`,
                        },
                    ],
                };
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
            // Reserve room for JSON escaping and reference metadata in the shared result limit.
            const maxCharacters = Math.floor(
                MAX_OPERATION_RESULT_BYTES / (8 * limit),
            );
            if (authority.operation === "read_public_context") {
                const reference = authority.suppliedReference;
                if (!reference)
                    return {
                        kind: "unavailable",
                        code: "source_reference_not_observed",
                    };
                const secReportSource = reference.confirmedSec
                    ? authority.replay
                        ? "replay"
                        : "sec"
                    : undefined;
                if (authority.retainedRead) {
                    const continued = await ctx.runAction(
                        internal.sourceRetrievalActions
                            .readRetainedPublicContextPage,
                        args,
                    );
                    if (continued.status === "unavailable")
                        return { kind: "unavailable", code: continued.reason };
                    const { page } = continued;
                    const previous = authority.retainedRead;
                    if (!previous.reference || !previous.document)
                        return {
                            kind: "unavailable",
                            code: "source_reference_not_observed",
                        };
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
                const textEvidence = textDateEvidence(text, secReportSource);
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
                                      supplied.confirmedSec ? "sec" : undefined,
                                  ),
                              ),
                          ]
                        : [],
                );
            }
            const read = configuredExaContentsClient();
            if (
                !search ||
                (authority.operation === "verify_public_context" && !read)
            )
                return { kind: "unavailable", code: "missing_configuration" };
            const found = await observeWorkbenchDocumentaryProvider(
                ctx,
                { ...args, piLease },
                "framing_context_search",
                { query: authority.query, limit },
                deadlineAt,
                EXA_DISCOVERY_TIMEOUT_MS,
                async (signal, observeDispatch) => {
                    const result = await search(
                        authority.query,
                        limit,
                        undefined,
                        signal,
                        observeDispatch,
                    );
                    return {
                        value: result.candidates,
                        cost: result.costDollars,
                    };
                },
            );
            if (found.kind === "unavailable") return found;
            await ctx.runQuery(
                internal.workbenchPublicContext.forExecution,
                args,
            );
            const remaining = deadlineAt - Date.now();
            if (remaining <= 0)
                return { kind: "unavailable", code: "execution_deadline" };
            const { candidates } = await validateExaCandidates(
                found.value.slice(0, limit),
                resolvePublicDocumentAddresses,
                AbortSignal.timeout(
                    Math.min(remaining, SOURCE_PUBLIC_ADDRESS_TIMEOUT_MS),
                ),
            );
            if (authority.operation === "search_public_context") {
                return publicSearchOutcome(
                    args.requestId,
                    candidates.map((candidate) => ({
                        url: candidate.canonicalUrl,
                        title: candidate.title,
                        publisher: new URL(candidate.canonicalUrl).hostname,
                        ...(candidate.publishedDate && {
                            publishedDate: candidate.publishedDate,
                        }),
                        ...(candidate.publishedAt === undefined
                            ? {}
                            : {
                                  publishedAt: new Date(
                                      candidate.publishedAt,
                                  ).toISOString(),
                              }),
                    })),
                    authority.workflowVersion,
                );
            }
            const references: FramingReading[] = [];
            if (candidates.length && read) {
                const urls = [
                    ...new Set(
                        candidates.map((candidate) => candidate.canonicalUrl),
                    ),
                ];
                const options = { text: { maxCharacters } };
                const contents = await observeWorkbenchDocumentaryProvider(
                    ctx,
                    { ...args, piLease },
                    "framing_context_read",
                    { urls, options },
                    deadlineAt,
                    DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
                    async (signal, observeDispatch) => {
                        const result = await read.getContents(urls, options, {
                            signal,
                            observeDispatch,
                        });
                        return {
                            value: result.results,
                            cost: result.costDollars?.total,
                        };
                    },
                );
                if (contents.kind === "unavailable") return contents;
                for (const url of urls) {
                    const candidate = candidates.find(
                        (entry) => entry.canonicalUrl === url,
                    );
                    const matching = contents.value.filter(
                        (entry) => entry.url === url,
                    );
                    const excerpt =
                        matching.length === 1
                            ? matching[0]?.text?.slice(0, maxCharacters).trim()
                            : undefined;
                    if (excerpt && candidate)
                        references.push(
                            framingReading(
                                url,
                                excerpt,
                                candidate.publishedAt,
                                undefined,
                                [
                                    candidate.publishedDate,
                                    exaPublicationDate(
                                        matching[0]?.publishedDate,
                                        "contents",
                                    ),
                                ].filter(
                                    (item): item is DateEvidence => !!item,
                                ),
                                textDateEvidence(
                                    excerpt,
                                    confirmedFramingFiling(
                                        url,
                                        authority.companyCik,
                                    )
                                        ? "exa"
                                        : undefined,
                                ),
                            ),
                        );
                }
            }
            return publicContextOutcome(references);
        } catch (error) {
            const code = executionFailureCode(error);
            if (code) {
                const issues = executionFailureIssues(error);
                return buildOperationRefusal("unavailable", code, issues);
            }
            throw error;
        }
    },
});
