"use node";

import { lookup } from "node:dns/promises";
import { addAbortListener } from "node:events";
import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { PINNED_PUBLIC_RETRIEVAL_VERSION } from "@convex/domain/documentaryAccess";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import {
    type DateEvidence,
    providerDateEvidence,
    unionDateEvidence,
} from "@convex/domain/documentDates";
import {
    filingIndexInputHash,
    publicationDateStep,
    qualifiesForExaFallback,
    type ReadingTarget,
    type ReadingTransportStep,
    readingPlan,
    readingStepIdentity,
    readingStepInput,
    secReadingUrl,
    sourcesReadingInputHash,
    webPageReadingUrl,
} from "@convex/domain/documentReadingPlan";
import { webPageRepresentationCompleteness } from "@convex/domain/documentTextCompleteness";
import { SEC_RETRIEVAL_VERSION } from "@convex/domain/evidenceArtifacts";
import { ManualSourceIntakeError } from "@convex/domain/manualSourceIntake";
import {
    PublicSourceUrlError,
    validatePublicSourceUrl,
} from "@convex/domain/publicSourceUrl";
import {
    INITIAL_PREPARATION_ATTEMPTS,
    isTransientProviderHttpStatus,
    type ObserveProviderDispatch,
    preparationFailureCode,
    providerRetryAfterAt,
    sourcesReadingDeadline,
} from "@convex/domain/sourcePreparationAuthority";
import type { PageDeclaration } from "@convex/domain/sourcesContracts";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import type { PiDispatchLease } from "@convex/execution/piSession";
import type { providerAttemptValidator } from "@convex/execution/providerReceiptValidators";
import type { ExecutionErrorCode } from "@convex/execution/refusalCodes";
import {
    EXA_NORMALIZER_VERSION,
    extractObservedDestinations,
    htmlPublicationEvidence,
    normalizeSecHtml,
    SEC_NORMALIZER_VERSION,
} from "@convex/integrations/evidenceNormalization";
import {
    canonicalizeUrl,
    createExaContentsAdapter,
    ExaContentsError,
    exaPublicationDate,
    readExaContentsResult,
} from "@convex/integrations/exa";
import { configuredExaContentsClient } from "@convex/integrations/exaContentsClient";
import { EXA_RETRIEVAL_VERSION } from "@convex/integrations/exaEvidence";
import { DiscoveryRequestError } from "@convex/integrations/exaSearchClient";
import { validateExaSearchResults } from "@convex/integrations/exaSearchResultValidation";
import {
    createFirecrawlScrapeClient,
    FIRECRAWL_RETRIEVAL_VERSION,
    FirecrawlPageError,
    type FirecrawlScrapedPage,
} from "@convex/integrations/firecrawl";
import { readFirecrawlApiKey } from "@convex/integrations/firecrawlConfiguration";
import { rejectedOutputDiagnostic } from "@convex/integrations/modelTransport";
import {
    requestPinnedSec,
    SecGrantRefused,
} from "@convex/integrations/pinnedSecRequest";
import {
    createSecCompanyResolver,
    type SecFetchInit,
    waitForSecRetry,
} from "@convex/integrations/sec";
import { readWebPage } from "@convex/integrations/webPageContent";
import {
    DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
    DEFAULT_FIRECRAWL_SCRAPE_TIMEOUT_MS,
    DEFAULT_SEC_TIMEOUT_MS,
    DOCUMENT_READING_DNS_TIMEOUT_MS,
    IO_SETTLEMENT_GRACE_MS,
    MANUAL_SOURCE_METADATA_TIMEOUT_MS,
    MAX_APPROVED_SOURCE_BYTES,
    MAX_HTML_PUBLICATION_EVIDENCE_BYTES,
    MAX_REDIRECTS,
    SOURCE_PUBLIC_ADDRESS_TIMEOUT_MS,
} from "@convex/resourcePolicy";
import { findSecFiling } from "@convex/secFilingIndexActions";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import type { Infer } from "convex/values";

type DocumentaryProviderRequest = {
    requestId: Id<"agentOperationRequests">;
    expectedGeneration: number;
    piLease?: PiDispatchLease;
};

type FramingProviderObservation<T> = {
    value: T;
    cost?: number;
    diagnostic?: Attempt["diagnostic"];
};

function publicSourceUrlFailureCode(error: PublicSourceUrlError) {
    return error.data.code === "dns_failed"
        ? "source_url_unavailable"
        : "source_url_not_public";
}

/** Names what a documentary provider declared wrong; undefined when it never said. */
export function documentaryProviderFailureCode(error: unknown) {
    if (error instanceof PublicSourceUrlError)
        return publicSourceUrlFailureCode(error);
    if (error instanceof DiscoveryRequestError) return error.code;
    if (error instanceof ExaContentsError) return error.errorCode;
    if (error instanceof FirecrawlPageError) return error.errorCode;
    if (error instanceof ManualSourceIntakeError) return error.data.code;
    return executionFailureCode(error);
}

export async function observeFramingDocumentaryProvider<T>(
    ctx: ActionCtx,
    { piLease, ...request }: DocumentaryProviderRequest,
    step: "framing_context_search" | ReadingTransportStep,
    input: unknown,
    deadlineAt: number,
    timeout: number,
    dispatch: (
        signal: AbortSignal,
        observeDispatch: ObserveProviderDispatch,
        telemetry: AdapterTelemetry,
    ) => Promise<FramingProviderObservation<T>>,
    batchUrls?: string[],
) {
    const authority = await ctx.runQuery(
        internal.workbenchPublicContext.forExecution,
        request,
    );
    const ledger =
        step === "framing_context_search"
            ? {
                  service: "exa" as const,
                  operation: step,
                  stepKey: step,
                  operationKey: `workbench:${request.requestId}:${step}`,
              }
            : readingStepIdentity(request, step);
    const attempt = {
        ...ledger,
        missionId: authority.missionId,
        runId: authority.runId,
        corpusRevisionId: authority.corpusRevisionId,
        workflowVersion: authority.workflowVersion,
        executionGeneration: request.expectedGeneration,
        operationRequestId: request.requestId,
        attempt: 1,
        inputHash: framingProviderInputHash(
            input,
            authority.acquisitionInputHash,
        ),
        ...(step === "framing_context_search"
            ? { searchQuery: authority.query }
            : {}),
    };
    let admitted: { shouldExecute: boolean };
    try {
        admitted = await ctx.runMutation(internal.providerCalls.recordAttempt, {
            ...attempt,
            batchUrls,
            status: "started",
            piLease,
        });
    } catch (error) {
        // Admission happens before transport. A refused grant cannot have dispatched this attempt.
        const code = executionFailureCode(error);
        if (
            code === "public_context_allowance_exhausted" ||
            code === "qualification_budget_exhausted" ||
            code === "provider_publication_held"
        )
            return documentaryRefusals.unavailable(code);
        throw error;
    }
    if (!admitted.shouldExecute)
        return commonRefusals.unavailable("operation_outcome_unknown");
    const startedAt = Date.now();
    const available = Math.min(deadlineAt, authority.deadlineAt) - startedAt;
    if (available <= 0) {
        await ctx.runMutation(internal.providerCalls.recordAttempt, {
            ...attempt,
            status: "failed",
            errorCode: "execution_deadline",
            retryable: false,
            dispatchOutcome: "not_dispatched",
        });
        return commonRefusals.unavailable("execution_deadline");
    }
    const attemptObservation: {
        outcome: "not_dispatched" | "unknown" | "response_received";
    } = { outcome: "not_dispatched" };
    let observation: FramingProviderObservation<T>;
    const telemetry: AdapterTelemetry = {};
    try {
        observation = await dispatch(
            AbortSignal.timeout(Math.min(available, timeout)),
            (outcome) => {
                attemptObservation.outcome = outcome;
            },
            telemetry,
        );
    } catch (error) {
        const code =
            documentaryProviderFailureCode(error) ?? "framing_provider_failed";
        if (error instanceof DiscoveryRequestError) {
            telemetry.httpStatus ??= error.httpStatus;
            telemetry.retryAfterAt ??= error.retryAfterAt;
        }
        await ctx.runMutation(internal.providerCalls.recordAttempt, {
            ...attempt,
            status: "failed",
            errorCode: code,
            retryable: false,
            httpStatus: telemetry.httpStatus,
            retryAfterAt: telemetry.retryAfterAt,
            usage: telemetry.usage,
            diagnostic: telemetry.diagnostic,
            dispatchOutcome: attemptObservation.outcome,
            latencyMs: Date.now() - startedAt,
        });
        return { kind: "unavailable" as const, code };
    }
    await ctx.runMutation(internal.providerCalls.recordAttempt, {
        ...attempt,
        status: "succeeded",
        reportedCost: observation.cost,
        usage: telemetry.usage,
        diagnostic: observation.diagnostic,
        dispatchOutcome: "response_received",
        textCut: telemetry.textCut,
        latencyMs: Date.now() - startedAt,
    });
    return { kind: "observed" as const, value: observation.value };
}

async function resolvePublicDocumentAddresses(hostname: string) {
    return (await lookup(hostname, { all: true, verbatim: true })).map(
        ({ address }) => address,
    );
}

type Attempt = Omit<Infer<typeof providerAttemptValidator>, "status">;

type ReadingFailure = {
    kind: "unavailable";
    code: string;
    dispatchOutcome?: Attempt["dispatchOutcome"];
    /** A cut direct text is already recorded; continue with the fallback reader. */
    continueReading?: boolean;
};

type ReadingOutcome<T> = { kind: "observed"; value: T } | ReadingFailure;

type AdapterTelemetry = Pick<
    Attempt,
    | "httpStatus"
    | "retryAfterAt"
    | "errorCode"
    | "diagnostic"
    | "dispatchOutcome"
    | "usage"
    | "reportedCost"
    | "textCut"
>;

type ReadDispatch<T> = (
    signal: AbortSignal,
    observeDispatch: ObserveProviderDispatch,
    telemetry: AdapterTelemetry,
) => Promise<T>;

type TransportInput = {
    hashInput: unknown;
    timeoutMs: number;
} & ({ url: string; batchUrls?: never } | { url?: never; batchUrls: string[] });

export type ReadingAuthority = {
    deadlineAt: number;
    check(): Promise<void>;
    indexAttempt(cik: string, url: string): Attempt;
    attempt<T>(
        step: ReadingTransportStep,
        input: TransportInput,
        dispatch: ReadDispatch<T>,
    ): Promise<ReadingOutcome<T>>;
};

type DocumentTarget = ReadingTarget & {
    copiedDateEvidence?: DateEvidence[];
    retainResolvedUrl?: (url: string) => Promise<void>;
    storedSourceUrl?: string;
    frozenDocument?: {
        text: string;
        version: string;
        completeness: DocumentReading["representationCompleteness"];
        evidence?: DateEvidence[];
        normalizerVersion: string;
    };
};

type DocumentBatchTarget = {
    entry: "exa_batch";
    searchResults: ReadonlyArray<{
        canonicalUrl: string;
        publishedDate?: DateEvidence;
    }>;
};

export type DocumentReading = {
    /** The title the page or the reader states for the document. */
    title?: string;
    url: string;
    text: string;
    channel: "sec" | "exa" | "direct" | "firecrawl" | "frozen";
    normalizerVersion: string;
    retrievalVersion: string;
    representationCompleteness: "complete" | "partial" | "unknown";
    observedDestinations?: ReturnType<typeof extractObservedDestinations>;
    pageDeclarations?: { pageExamined: boolean; items: PageDeclaration[] };
    evidence: DateEvidence[];
    copiedDateEvidence: DateEvidence[];
    /** Set for a read web page: the URL whose publication date may be requested. */
    webPageUrl?: string;
};

export function framingReadingAuthority(
    ctx: ActionCtx,
    request: DocumentaryProviderRequest,
    state: {
        missionId: Id<"agentMissions">;
        runId: Id<"researchRuns">;
        corpusRevisionId?: Id<"corpusRevisions">;
        workflowVersion: number;
    },
    deadlineAt: number,
): ReadingAuthority {
    return {
        deadlineAt,
        async check() {
            await ctx.runQuery(
                internal.workbenchPublicContext.forExecution,
                request,
            );
        },
        indexAttempt(cik, url) {
            const index = readingStepIdentity(
                request,
                "index_download_on_miss",
                url,
            );
            return {
                ...index,
                inputHash: filingIndexInputHash(cik, url),
                attempt: 1,
                missionId: state.missionId,
                runId: state.runId,
                corpusRevisionId: state.corpusRevisionId,
                workflowVersion: state.workflowVersion,
                operationRequestId: request.requestId,
                executionGeneration: request.expectedGeneration,
                piLease: request.piLease,
            };
        },
        async attempt(step, input, dispatch) {
            let dispatchOutcome: Attempt["dispatchOutcome"] = "not_dispatched";
            const outcome = await observeFramingDocumentaryProvider(
                ctx,
                request,
                step,
                input.hashInput,
                deadlineAt,
                input.timeoutMs,
                async (signal, observeDispatch, telemetry) => {
                    const value = await dispatch(
                        signal,
                        (outcome) => {
                            dispatchOutcome = outcome;
                            observeDispatch(outcome);
                        },
                        telemetry,
                    );
                    return {
                        value,
                        cost: telemetry.reportedCost,
                        diagnostic: telemetry.diagnostic,
                    };
                },
                input.batchUrls,
            );
            return outcome.kind === "unavailable"
                ? { ...outcome, dispatchOutcome }
                : outcome;
        },
    };
}

export function sourcesReadingAuthority(
    ctx: ActionCtx,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    capture: Doc<"sourceCaptures">,
    operationRequestId?: Id<"agentOperationRequests">,
): ReadingAuthority {
    const preparationId = preparation._id;
    const sourceId = capture.sourceId;
    const deadlineAt = sourcesReadingDeadline(preparation, Date.now());
    const identity = {
        runId: capture.runId,
        corpusRevisionId: preparation.corpusRevisionId,
        sourceId,
        preparationId,
        operationRequestId,
        executionGeneration: preparation.executionGeneration,
        workflowVersion: preparation.workflowVersion,
    };
    const check = async () => {
        await ctx.runQuery(internal.sourceCaptures.assertActive, {
            preparationId,
            sourceId,
            operationRequestId,
            now: Date.now(),
        });
    };
    const scope = {
        preparationKey: preparation.operationKey,
        sourceId,
        captureId: capture._id,
    };
    return {
        deadlineAt,
        check,
        indexAttempt(cik, url) {
            return {
                ...identity,
                ...readingStepIdentity(scope, "index_download_on_miss", url),
                inputHash: filingIndexInputHash(cik, url),
                attempt: 1,
            };
        },
        async attempt<T>(
            step: ReadingTransportStep,
            input: TransportInput,
            dispatch: ReadDispatch<T>,
        ): Promise<ReadingOutcome<T>> {
            if (input.url === undefined)
                return documentaryRefusals.unavailable(
                    "attempt_identity_conflict",
                );
            const reading = readingStepIdentity(scope, step, input.url);
            const inputHash = sourcesReadingInputHash(
                step,
                input.url,
                capture.requestInputHash,
            );
            const ledger = {
                ...identity,
                ...reading,
                inputHash,
            };
            let previousFailure: ReadingFailure | undefined;
            for (;;) {
                await check();
                const plan = await ctx.runQuery(
                    internal.providerCalls.nextPreparationAttemptForInput,
                    {
                        preparationId,
                        sourceId,
                        inputHash,
                        operation: reading.operation,
                        now: Date.now(),
                    },
                );
                if (!plan.attempt) {
                    if (
                        plan.retryAt &&
                        (await waitForSecRetry(plan.retryAt, {
                            now: Date.now,
                            deadlineAt,
                        }))
                    )
                        continue;
                    if (previousFailure && !plan.continueReading)
                        return previousFailure;
                    return plan.errorCode
                        ? {
                              kind: "unavailable" as const,
                              code: plan.errorCode,
                              dispatchOutcome: plan.dispatchOutcome,
                              continueReading: plan.continueReading,
                          }
                        : documentaryRefusals.unavailable(
                              "retrieval_unavailable",
                              { dispatchOutcome: plan.dispatchOutcome },
                          );
                }
                const attempt = { ...ledger, attempt: plan.attempt };
                const admitted = await ctx.runMutation(
                    internal.providerCalls.recordAttempt,
                    {
                        ...attempt,
                        status: "started",
                    },
                );
                if (!admitted.shouldExecute) {
                    return admitted.errorCode
                        ? {
                              kind: "unavailable" as const,
                              code: admitted.errorCode,
                          }
                        : documentaryRefusals.unavailable(
                              "retrieval_unavailable",
                          );
                }
                const startedAt = Date.now();
                const remaining = Math.min(
                    deadlineAt - startedAt,
                    input.timeoutMs,
                );
                const telemetry: AdapterTelemetry = {
                    dispatchOutcome: "not_dispatched",
                };
                let value: T;
                try {
                    if (remaining <= 0)
                        throw executionError("execution_deadline");
                    value = await dispatch(
                        AbortSignal.timeout(remaining),
                        (outcome) => {
                            telemetry.dispatchOutcome = outcome;
                        },
                        telemetry,
                    );
                } catch (error) {
                    const code =
                        preparationFailureCode(error) ??
                        executionFailureCode(error) ??
                        telemetry.errorCode ??
                        (error instanceof PublicSourceUrlError
                            ? publicSourceUrlFailureCode(error)
                            : error instanceof ExaContentsError
                              ? error.errorCode
                              : "retrieval_unavailable");
                    const settled = await ctx.runMutation(
                        internal.providerCalls.recordAttempt,
                        {
                            ...attempt,
                            ...telemetry,
                            status: "failed",
                            errorCode: code,
                            latencyMs: Date.now() - startedAt,
                        },
                    );
                    previousFailure = {
                        kind: "unavailable" as const,
                        code,
                        dispatchOutcome: telemetry.dispatchOutcome,
                    };
                    if (
                        step === "reading_direct" ||
                        step === "reading_firecrawl" ||
                        step === publicationDateStep ||
                        telemetry.dispatchOutcome !== "response_received" ||
                        !isTransientProviderHttpStatus(telemetry.httpStatus) ||
                        plan.attempt >= INITIAL_PREPARATION_ATTEMPTS
                    )
                        return previousFailure;
                    const retryAt = settled.retryAt ?? telemetry.retryAfterAt;
                    if (
                        retryAt &&
                        !(await waitForSecRetry(retryAt, {
                            now: Date.now,
                            deadlineAt,
                        }))
                    )
                        return previousFailure;
                    continue;
                }
                await ctx.runMutation(internal.providerCalls.recordAttempt, {
                    ...attempt,
                    ...telemetry,
                    status: "succeeded",
                    dispatchOutcome: "response_received",
                    latencyMs: Date.now() - startedAt,
                });
                return { kind: "observed", value };
            }
        },
    };
}

async function resolveReadingDestination(
    url: string,
    signal: AbortSignal,
    resolveAddresses = resolvePublicDocumentAddresses,
) {
    let abort: ReturnType<typeof addAbortListener> | undefined;
    return Promise.race([
        validatePublicSourceUrl(url, resolveAddresses),
        new Promise<never>((_, reject) => {
            abort = addAbortListener(signal, () => reject(signal.reason));
        }),
    ]).finally(() => abort?.[Symbol.dispose]());
}

async function resolvePublicReadingUrl(
    url: string,
    authority: ReadingAuthority,
    frozen = false,
): Promise<ReadingOutcome<string>> {
    await authority.check();
    const controller = new AbortController();
    const timer = setTimeout(
        () => controller.abort(executionError("source_url_unavailable")),
        Math.max(
            1,
            Math.min(
                DOCUMENT_READING_DNS_TIMEOUT_MS,
                authority.deadlineAt - Date.now(),
            ),
        ),
    );
    try {
        const destination = await resolveReadingDestination(
            url,
            controller.signal,
            frozen ? async () => ["93.184.216.34"] : undefined,
        );
        return { kind: "observed", value: destination.canonicalUrl };
    } catch (error) {
        const code =
            error instanceof PublicSourceUrlError
                ? publicSourceUrlFailureCode(error)
                : executionFailureCode(error);
        if (code) return { kind: "unavailable" as const, code };
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/** A coded Error is a network, TLS or HTTP-parser failure; Node's programming errors are TypeError/RangeError. */
function isTransportFailure(error: unknown): error is Error & { code: string } {
    return (
        error instanceof Error &&
        typeof (error as { code?: unknown }).code === "string" &&
        !(error instanceof TypeError) &&
        !(error instanceof RangeError)
    );
}

/** Names a publisher-side failure precisely; undefined leaves an unexpected error undisguised. */
function publisherTransportFailure(
    error: unknown,
): ExecutionErrorCode | undefined {
    if (error instanceof PublicSourceUrlError)
        return publicSourceUrlFailureCode(error);
    if (error instanceof ManualSourceIntakeError) {
        switch (error.data.code) {
            case "unsupported_content_type":
                return "unsupported_representation";
            case "request_timeout":
                return "publisher_unresponsive";
            case "response_too_large":
            case "connection_failed":
            case "upstream_unavailable":
            case "upstream_rate_limited":
            case "redirect_limit":
            case "access_blocked":
            case "not_found":
                return "source_read_unavailable";
            default:
                return undefined;
        }
    }
    return isTransportFailure(error) ? "source_read_unavailable" : undefined;
}

function throwPublisherFailure(error: unknown): never {
    const code = publisherTransportFailure(error);
    if (!code) throw error;
    throw executionError(code);
}

async function readPinnedPublisher(
    authority: ReadingAuthority,
    url: string,
    signal: AbortSignal,
    observeDispatch: ObserveProviderDispatch,
    telemetry: AdapterTelemetry,
) {
    let current = url;
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
        await authority.check();
        signal.throwIfAborted();
        const destination = await resolveReadingDestination(current, signal);
        const address = destination.addresses[0];
        if (!address) throw executionError("source_url_not_public");
        await authority.check();
        signal.throwIfAborted();
        telemetry.httpStatus = undefined;
        telemetry.retryAfterAt = undefined;
        const response = await requestPinnedPublicSource(
            destination.canonicalUrl,
            address,
            {
                signal,
                observeDispatch,
                maxBytes: MAX_APPROVED_SOURCE_BYTES,
            },
        ).catch((error: unknown) => {
            // The attempt signal only ever aborts on timeout.
            if (signal.aborted)
                throw executionError(
                    Date.now() >= authority.deadlineAt
                        ? "execution_deadline"
                        : "publisher_unresponsive",
                );
            return throwPublisherFailure(error);
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            telemetry.httpStatus = response.status;
            const location = response.headers.get("location");
            await response.body?.cancel();
            if (!location) throw executionError("source_redirect_unavailable");
            current = new URL(location, destination.canonicalUrl).toString();
            continue;
        }
        const mediaType =
            response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
        if (!response.ok) {
            telemetry.httpStatus = response.status;
            telemetry.retryAfterAt = providerRetryAfterAt(
                response.headers.get("retry-after"),
                Date.now(),
            );
            await response.body?.cancel();
            throw executionError(
                response.status >= 400
                    ? "publisher_refused"
                    : "source_read_unavailable",
            );
        }
        if (
            !["text/html", "application/xhtml+xml", "text/plain"].includes(
                mediaType,
            )
        ) {
            telemetry.httpStatus = response.status;
            await response.body?.cancel();
            throw executionError("unsupported_representation");
        }
        telemetry.httpStatus = response.status;
        return {
            url: destination.canonicalUrl,
            mediaType,
            text: await response
                .text()
                .catch((error: unknown) => throwPublisherFailure(error)),
        };
    }
    throw executionError("source_redirect_unavailable");
}

function exaDocumentReading(
    url: string,
    contents: {
        text: string;
        publishedDate?: string;
        author?: string;
        textLimitReached?: boolean;
        title?: string | null;
    },
    copiedDateEvidence: DateEvidence[],
): DocumentReading {
    const publication = exaPublicationDate(contents.publishedDate, "contents");
    const author = contents.author?.trim();
    const title = contents.title?.replace(/[\s\p{Cc}]+/gu, " ").trim();
    return {
        url,
        ...(title ? { title } : {}),
        text: contents.text,
        channel: "exa",
        retrievalVersion: EXA_RETRIEVAL_VERSION,
        normalizerVersion: EXA_NORMALIZER_VERSION,
        representationCompleteness: webPageRepresentationCompleteness(
            contents.text,
            "exa",
            contents.textLimitReached,
        ),
        pageDeclarations: {
            pageExamined: false,
            items: author
                ? [
                      {
                          kind: "author" as const,
                          value: author,
                          origin: "Exa contents author",
                      },
                  ]
                : [],
        },
        evidence: publication ? [publication] : [],
        copiedDateEvidence,
    };
}

/**
 * One public HTML page read into the same text, declarations, dates and links,
 * whichever reader returned the page's own HTML.
 */
function htmlPageReading(
    html: string,
    url: string,
    channel: "direct" | "firecrawl",
    copiedDateEvidence: DateEvidence[],
    options: {
        examinePublicationTags: boolean;
        reportedPartial?: boolean;
    },
): DocumentReading {
    const webPage = readWebPage(html);
    return {
        url,
        title: webPage.title,
        text: webPage.text,
        channel,
        normalizerVersion: webPage.normalizerVersion,
        retrievalVersion:
            channel === "direct"
                ? PINNED_PUBLIC_RETRIEVAL_VERSION
                : FIRECRAWL_RETRIEVAL_VERSION,
        representationCompleteness: webPageRepresentationCompleteness(
            webPage.text,
            channel,
            options.reportedPartial,
        ),
        observedDestinations: extractObservedDestinations(html, url),
        pageDeclarations: {
            pageExamined: webPage.pageExamined,
            items: webPage.declarations,
        },
        evidence: options.examinePublicationTags
            ? htmlPublicationEvidence(html)
            : [],
        copiedDateEvidence,
    };
}

/**
 * Keeps the longest obtained text, with the reader data and state that produced it,
 * and every date any reading of the page gave, each with its own origin.
 */
function keepLongestReading(
    current: DocumentReading | undefined,
    next: DocumentReading,
) {
    if (!current) return next;
    const [kept, dropped] =
        next.text.length > current.text.length
            ? [next, current]
            : [current, next];
    return {
        ...kept,
        title: kept.title ?? dropped.title,
        evidence: unionDateEvidence(kept.evidence, dropped.evidence),
    };
}

/**
 * Asks Exa once for a fresh copy of a page no reading could date. Only the
 * date is used: the obtained text and its attribution stay as they are.
 */
export async function requestPublicationDate(
    authority: ReadingAuthority,
    url: string,
): Promise<DateEvidence | undefined> {
    const client = configuredExaContentsClient();
    const timeoutMs = Math.min(
        DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
        authority.deadlineAt - Date.now() - IO_SETTLEMENT_GRACE_MS,
    );
    if (!client || timeoutMs <= 0) return;
    const input = readingStepInput(publicationDateStep, { url });
    const outcome = await authority.attempt(
        publicationDateStep,
        { url, hashInput: input, timeoutMs },
        async (signal, observeDispatch, telemetry) => {
            await authority.check();
            signal.throwIfAborted();
            const response = await client.getContents(
                input.urls,
                input.options,
                { signal, observeDispatch },
            );
            const source = response.statuses?.[0]?.source;
            telemetry.reportedCost = response.costDollars?.total;
            telemetry.usage = { publicationDate: { source } };
            const raw = response.results.find(
                (result) =>
                    URL.canParse(result.url) &&
                    canonicalizeUrl(result.url) === canonicalizeUrl(url),
            )?.publishedDate;
            if (!raw) return undefined;
            // Exa may answer from its cache: only a reported crawl is fresh.
            const copy =
                source === "crawled"
                    ? "freshly crawled copy"
                    : source === "cached"
                      ? "cached copy"
                      : "copy of unreported freshness";
            return exaPublicationDate(
                raw,
                "contents",
                `, date request, ${copy}`,
            );
        },
    );
    return outcome.kind === "observed" ? outcome.value : undefined;
}

/** Both discovery and batch retrieval validate public destinations within the caller's remaining time. */
export async function validateDocumentarySearchResults<
    SearchResult extends { canonicalUrl: string },
>(
    searchResults: readonly SearchResult[],
    deadlineAt: number,
): Promise<ReadingOutcome<SearchResult[]>> {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) return commonRefusals.unavailable("execution_deadline");
    const validated = await validateExaSearchResults(
        searchResults,
        resolvePublicDocumentAddresses,
        AbortSignal.timeout(
            Math.min(remaining, SOURCE_PUBLIC_ADDRESS_TIMEOUT_MS),
        ),
    );
    return { kind: "observed", value: validated.searchResults };
}

async function readExaBatch(
    authority: ReadingAuthority,
    target: DocumentBatchTarget,
): Promise<ReadingOutcome<ReadingOutcome<DocumentReading>[]>> {
    const client = configuredExaContentsClient();
    if (!client) return commonRefusals.unavailable("missing_configuration");
    await authority.check();
    const validated = await validateDocumentarySearchResults(
        target.searchResults,
        authority.deadlineAt,
    );
    if (validated.kind === "unavailable") return validated;
    const dateEvidenceByUrl = new Map<string, DateEvidence[]>();
    for (const { canonicalUrl, publishedDate } of validated.value)
        if (!dateEvidenceByUrl.has(canonicalUrl))
            dateEvidenceByUrl.set(
                canonicalUrl,
                publishedDate ? [publishedDate] : [],
            );
    if (!dateEvidenceByUrl.size) return { kind: "observed", value: [] };

    const [step] = readingPlan(target);
    if (step !== "exa_contents_batch")
        return documentaryRefusals.unavailable("attempt_identity_conflict");
    const input = readingStepInput(step, {
        urls: [...dateEvidenceByUrl.keys()],
    });
    const result = await authority.attempt(
        step,
        {
            batchUrls: input.urls,
            hashInput: input,
            timeoutMs: DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
        },
        async (signal, observeDispatch, telemetry) => {
            let response: Awaited<ReturnType<typeof client.getContents>>;
            try {
                response = await client.getContents(input.urls, input.options, {
                    signal,
                    observeDispatch,
                });
            } catch (error) {
                if (error instanceof DiscoveryRequestError) {
                    telemetry.httpStatus = error.httpStatus;
                    telemetry.retryAfterAt = error.retryAfterAt;
                } else if (error instanceof ExaContentsError) {
                    telemetry.retryAfterAt = error.retryAfterAt;
                    const status = /^http_(\d+)$/u.exec(error.errorCode);
                    if (status) telemetry.httpStatus = Number(status[1]);
                }
                throw error;
            }
            telemetry.reportedCost = response.costDollars?.total;
            return Array.from(
                dateEvidenceByUrl,
                ([
                    url,
                    copiedDateEvidence,
                ]): ReadingOutcome<DocumentReading> => {
                    try {
                        const contents = readExaContentsResult(
                            response.results,
                            url,
                        );
                        return {
                            kind: "observed",
                            value: exaDocumentReading(
                                url,
                                {
                                    ...contents,
                                    textLimitReached:
                                        contents.text.length >=
                                        input.options.text.maxCharacters,
                                },
                                copiedDateEvidence,
                            ),
                        };
                    } catch (error) {
                        if (!(error instanceof ExaContentsError)) throw error;
                        return {
                            kind: "unavailable" as const,
                            code: error.errorCode,
                        };
                    }
                },
            );
        },
    );
    return result;
}

/** Refusals that leave a cut direct text usable: allowance, qualification budget or paid-work limits of the fallback. */
const fallbackAllowanceCodes = new Set([
    // requireFramingProviderAllowance (convex/workbenchPublicContext.ts)
    "public_context_allowance_exhausted",
    // Qualification provider admission (convex/execution/providerCallReceipts.ts)
    "qualification_budget_exhausted",
    // Paid-work gate in recordAttempt (convex/providerCalls.ts)
    "paid_work_disabled",
]);

function isFallbackAllowanceRefusal(error: unknown) {
    const code = preparationFailureCode(error) ?? executionFailureCode(error);
    return code !== undefined && fallbackAllowanceCodes.has(code);
}

/** A cancelled, stale or unauthorized read stops and saves nothing, even after a cut direct text. */
const stoppingCodes = new Set([
    // assertPreparationExecutionFence and execution authority checks
    "stale_execution",
    "not_authorized",
]);

function isStoppingFailure(code: string | undefined) {
    return code !== undefined && stoppingCodes.has(code);
}

/** Executes the admitted channel and returns its representation before caller-specific storage. */
export async function readDocument(
    ctx: ActionCtx,
    authority: ReadingAuthority,
    target: DocumentBatchTarget,
): Promise<ReadingOutcome<ReadingOutcome<DocumentReading>[]>>;
export async function readDocument(
    ctx: ActionCtx,
    authority: ReadingAuthority,
    target: DocumentTarget,
): Promise<ReadingOutcome<DocumentReading>>;
export async function readDocument(
    ctx: ActionCtx,
    authority: ReadingAuthority,
    target: DocumentTarget | DocumentBatchTarget,
): Promise<
    ReadingOutcome<DocumentReading | ReadingOutcome<DocumentReading>[]>
> {
    if (target.entry === "exa_batch") return readExaBatch(authority, target);
    const copiedDateEvidence = target.copiedDateEvidence ?? [];
    const plan = readingPlan(target);
    // Every public web page is read at one URL, whether supplied or discovered.
    let url = plan.includes("reading_direct")
        ? webPageReadingUrl(target.url)
        : target.url;
    if (target.storedSourceUrl !== undefined) {
        const resolved = await resolvePublicReadingUrl(
            target.storedSourceUrl,
            authority,
            !!target.frozen,
        );
        if (resolved.kind === "unavailable") return resolved;
        if (url === target.storedSourceUrl) url = resolved.value;
    }
    if (target.frozen) {
        const frozen = target.frozenDocument;
        if (!frozen)
            return documentaryRefusals.unavailable(
                "source_reference_not_observed",
            );
        return {
            kind: "observed",
            value: {
                url,
                text: frozen.text,
                channel: "frozen",
                normalizerVersion: frozen.normalizerVersion,
                retrievalVersion: frozen.version,
                representationCompleteness: frozen.completeness,
                evidence: frozen.evidence ?? [],
                copiedDateEvidence,
                observedDestinations: extractObservedDestinations(
                    frozen.text,
                    url,
                ),
            },
        };
    }
    await authority.check();
    if (plan.includes("sec_filing_read")) {
        const sec = target.sec;
        if (!sec)
            return documentaryRefusals.unavailable("source_read_unavailable");
        const resolvedUrl = secReadingUrl(target);
        if (!resolvedUrl)
            return documentaryRefusals.unavailable("source_read_unavailable");
        const facts = await ctx.runQuery(internal.secFilingIndex.filingFacts, {
            cik: sec.cik,
            accessionNumber: sec.accession,
        });
        const lookup = facts
            ? {
                  status: "found" as const,
                  filing: facts,
                  fetchId: facts.fetchId,
              }
            : await findSecFiling(ctx, authority, sec);
        if (lookup.status === "unavailable")
            return { kind: "unavailable" as const, code: lookup.code };
        const filingDate =
            lookup.status === "found"
                ? providerDateEvidence(lookup.filing.filingDate, "filing", {
                      kind: "sec_field",
                      label: "filingDate",
                      raw: lookup.filing.filingDate,
                      fetchId: lookup.fetchId,
                  })
                : undefined;
        if (resolvedUrl !== url) await target.retainResolvedUrl?.(resolvedUrl);
        return authority.attempt(
            "sec_filing_read",
            {
                url: resolvedUrl,
                hashInput: readingStepInput("sec_filing_read", {
                    url: resolvedUrl,
                    sec,
                }),
                timeoutMs: DEFAULT_SEC_TIMEOUT_MS,
            },
            async (signal, observeDispatch, telemetry) => {
                const guard = {
                    signal,
                    checkAuthority: authority.check,
                    deadlineAt: authority.deadlineAt,
                    reserveGrant: () =>
                        ctx.runMutation(
                            internal.providerCalls.reserveSecRateLimit,
                            {},
                        ),
                };
                const resolver = createSecCompanyResolver({
                    signal,
                    fetch: (_input, init?: SecFetchInit) => {
                        init?.observeDispatch?.("not_dispatched");
                        return requestPinnedSec(
                            resolvedUrl,
                            "document",
                            {
                                ...guard,
                                observeDispatch: init?.observeDispatch,
                                observeResponse: init?.observeResponse,
                            },
                            init?.signal ?? undefined,
                        );
                    },
                    now: Date.now,
                    deadlineAt: authority.deadlineAt,
                    maxAttempts: 1,
                    recordAttempt: async (attempt) => {
                        if (attempt.status !== "started") {
                            const {
                                dispatchOutcome,
                                httpStatus,
                                retryAfterAt,
                                errorCode,
                            } = attempt;
                            Object.assign(telemetry, {
                                dispatchOutcome,
                                httpStatus,
                                retryAfterAt,
                                errorCode,
                            });
                            if (
                                dispatchOutcome &&
                                dispatchOutcome !== "not_dispatched"
                            )
                                observeDispatch(dispatchOutcome);
                        }
                        return { shouldExecute: true };
                    },
                });
                let html: string;
                try {
                    html = await resolver.retrieveDocumentHtml(resolvedUrl);
                } catch (error) {
                    if (
                        error instanceof SecGrantRefused ||
                        telemetry.httpStatus === 429
                    )
                        throw executionError("sec_rate_limit");
                    if (telemetry.httpStatus && telemetry.httpStatus >= 400)
                        throw executionError("source_read_unavailable");
                    throw error;
                }
                return {
                    url: resolvedUrl,
                    channel: "sec",
                    text: normalizeSecHtml(html).normalizedText,
                    representationCompleteness: "complete",
                    retrievalVersion: SEC_RETRIEVAL_VERSION,
                    normalizerVersion: SEC_NORMALIZER_VERSION,
                    evidence: filingDate ? [filingDate] : [],
                    copiedDateEvidence,
                    observedDestinations: extractObservedDestinations(
                        html,
                        resolvedUrl,
                    ),
                };
            },
        );
    }
    if (!plan.includes("reading_direct"))
        return documentaryRefusals.unavailable("source_read_unavailable");

    const complete = (
        reading: DocumentReading,
    ): ReadingOutcome<DocumentReading> => ({
        kind: "observed",
        value: { ...reading, webPageUrl: url },
    });

    // Read at the next page read, so an administrator change applies to it.
    const settings = await ctx.runQuery(
        internal.deploymentSettings.effectiveForExecution,
        {},
    );
    const firecrawlApiKey = readFirecrawlApiKey();
    const firecrawlClient = firecrawlApiKey
        ? createFirecrawlScrapeClient(firecrawlApiKey)
        : undefined;

    // The longest text obtained so far, kept even when every later reader fails.
    let bestReading: DocumentReading | undefined;
    let lastFailure: ReadingFailure | undefined;

    const initial = await authority.attempt(
        "reading_direct",
        {
            url,
            hashInput: readingStepInput("reading_direct", { url }),
            timeoutMs: MANUAL_SOURCE_METADATA_TIMEOUT_MS,
        },
        async (
            signal,
            observeDispatch,
            telemetry,
        ): Promise<DocumentReading> => {
            const page = await readPinnedPublisher(
                authority,
                url,
                signal,
                observeDispatch,
                telemetry,
            );
            const originalBytes = Buffer.byteLength(page.text, "utf8");
            const examinePublicationTags =
                originalBytes <= MAX_HTML_PUBLICATION_EVIDENCE_BYTES;
            if (!examinePublicationTags) {
                telemetry.diagnostic = {
                    reason: "html_publication_tags_not_examined_size_limit",
                    originalBytes,
                    truncated: false,
                };
            }
            if (
                page.mediaType === "text/html" ||
                page.mediaType === "application/xhtml+xml"
            ) {
                const reading = htmlPageReading(
                    page.text,
                    page.url,
                    "direct",
                    copiedDateEvidence,
                    { examinePublicationTags },
                );
                if (reading.representationCompleteness === "partial")
                    telemetry.textCut = true;
                return reading;
            }
            const text = normalizeSecHtml(page.text).normalizedText;
            const completeness = webPageRepresentationCompleteness(
                text,
                "direct",
            );
            if (completeness === "partial") telemetry.textCut = true;
            return {
                url: page.url,
                text,
                channel: "direct",
                normalizerVersion: SEC_NORMALIZER_VERSION,
                retrievalVersion: PINNED_PUBLIC_RETRIEVAL_VERSION,
                representationCompleteness: completeness,
                observedDestinations: extractObservedDestinations(
                    page.text,
                    page.url,
                ),
                evidence: examinePublicationTags
                    ? htmlPublicationEvidence(page.text)
                    : [],
                copiedDateEvidence,
            };
        },
    );
    if (initial.kind === "observed") {
        if (initial.value.representationCompleteness !== "partial")
            return complete(initial.value);
        // A cut direct text is worth keeping even when the next reader is unavailable.
        bestReading = initial.value;
    } else {
        lastFailure = initial;
        if (
            !initial.continueReading &&
            !qualifiesForExaFallback(initial.dispatchOutcome, initial.code)
        )
            return initial;
    }
    if (Date.now() >= authority.deadlineAt)
        return bestReading
            ? { kind: "observed", value: bestReading }
            : commonRefusals.unavailable("execution_deadline");
    if (!bestReading) await authority.check();

    type Continuation = ReadingOutcome<DocumentReading> | { kind: "skipped" };

    const readContinuation = async (
        step: "reading_firecrawl" | "reading_exa_fallback",
    ): Promise<Continuation> => {
        if (step === "reading_firecrawl") {
            // An administrator choice or a missing key skips the step without a call or a failed receipt.
            if (
                settings.webPageReader.fallback !== "firecrawl" ||
                !firecrawlClient
            )
                return { kind: "skipped" };
            const access = settings.webPageReader.firecrawlAccess;
            const proxy = access === "basic" ? "basic" : "auto";
            const resolved = await resolvePublicReadingUrl(url, authority);
            if (resolved.kind === "unavailable") return resolved;
            // Our wait ends after Firecrawl's own timeout, so its answer and cost arrive.
            const scrapeTimeoutMs = Math.min(
                DEFAULT_FIRECRAWL_SCRAPE_TIMEOUT_MS,
                authority.deadlineAt - Date.now() - IO_SETTLEMENT_GRACE_MS,
            );
            if (scrapeTimeoutMs <= 0)
                return commonRefusals.unavailable("execution_deadline");
            return authority.attempt(
                step,
                {
                    url,
                    hashInput: readingStepInput(step, { url }),
                    timeoutMs: scrapeTimeoutMs + IO_SETTLEMENT_GRACE_MS,
                },
                async (
                    signal,
                    observeDispatch,
                    telemetry,
                ): Promise<DocumentReading> => {
                    await authority.check();
                    signal.throwIfAborted();
                    telemetry.usage = {
                        firecrawl: { requestedAccess: access },
                    };
                    let page: FirecrawlScrapedPage;
                    try {
                        page = await firecrawlClient.scrapePage(url, {
                            proxy,
                            timeoutMs: scrapeTimeoutMs,
                            signal,
                            observeDispatch,
                        });
                    } catch (error) {
                        if (error instanceof FirecrawlPageError) {
                            telemetry.errorCode = error.errorCode;
                            telemetry.httpStatus = error.httpStatus;
                            telemetry.retryAfterAt = error.retryAfterAt;
                            telemetry.usage = {
                                firecrawl: {
                                    requestedAccess: access,
                                    creditsUsed: error.creditsUsed,
                                    proxyUsed: error.proxyUsed,
                                },
                            };
                        }
                        throw error;
                    }
                    telemetry.httpStatus = page.statusCode;
                    if (page.warning)
                        telemetry.diagnostic = rejectedOutputDiagnostic(
                            "firecrawl_warning",
                            page.warning,
                        );
                    telemetry.usage = {
                        firecrawl: {
                            requestedAccess: access,
                            creditsUsed: page.creditsUsed,
                            proxyUsed: page.proxyUsed,
                        },
                    };
                    // A returned final URL is used only after the same public-address validation,
                    // and only for another host: a site's protection can alter the path on its own host.
                    let readingUrl = url;
                    if (page.finalUrl && page.finalUrl !== url) {
                        const destination = await resolveReadingDestination(
                            page.finalUrl,
                            signal,
                        );
                        if (
                            new URL(destination.canonicalUrl).hostname !==
                            new URL(url).hostname
                        )
                            readingUrl = destination.canonicalUrl;
                    }
                    const reading = htmlPageReading(
                        page.rawHtml,
                        readingUrl,
                        "firecrawl",
                        copiedDateEvidence,
                        {
                            examinePublicationTags: true,
                            reportedPartial: page.partial,
                        },
                    );
                    if (reading.representationCompleteness === "partial")
                        telemetry.textCut = true;
                    return reading;
                },
            );
        }

        const client = configuredExaContentsClient();
        if (!client) return commonRefusals.unavailable("missing_configuration");
        const resolved = await resolvePublicReadingUrl(url, authority);
        if (resolved.kind === "unavailable") return resolved;
        return authority.attempt(
            step,
            {
                url,
                hashInput: readingStepInput(step, { url }),
                timeoutMs: DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
            },
            async (
                signal,
                observeDispatch,
                telemetry,
            ): Promise<DocumentReading> => {
                await authority.check();
                signal.throwIfAborted();
                const contents = await createExaContentsAdapter(client, {
                    maxAttempts: 1,
                    signal,
                    observeDispatch,
                    recordAttempt: async (attempt) => {
                        if (attempt.status === "succeeded") {
                            telemetry.reportedCost = attempt.reportedCost;
                            telemetry.usage = attempt.usage;
                        } else if (attempt.status === "failed") {
                            telemetry.httpStatus = attempt.httpStatus;
                            telemetry.retryAfterAt = attempt.retryAfterAt;
                            telemetry.errorCode = attempt.errorCode;
                        }
                        return { shouldExecute: true };
                    },
                }).retrieveText(url);
                return exaDocumentReading(url, contents, copiedDateEvidence);
            },
        );
    };

    // One place decides the order: each fallback runs after a qualifying failure
    // or a cut text, and an uncut success ends the sequence.
    for (const step of ["reading_firecrawl", "reading_exa_fallback"] as const) {
        if (!plan.includes(step)) continue;
        if (bestReading && bestReading.representationCompleteness !== "partial")
            break;
        if (!bestReading && !lastFailure) break;
        let outcome: Continuation;
        try {
            outcome = await readContinuation(step);
        } catch (error) {
            // A refused Firecrawl step always leaves the later reader a chance;
            // a refused Exa read keeps an already obtained text.
            if (!isFallbackAllowanceRefusal(error)) throw error;
            if (step === "reading_exa_fallback" && !bestReading) throw error;
            lastFailure = {
                kind: "unavailable",
                code:
                    executionFailureCode(error) ??
                    preparationFailureCode(error) ??
                    "retrieval_unavailable",
            };
            continue;
        }
        if (outcome.kind === "skipped") continue;
        if (outcome.kind === "unavailable") {
            if (isStoppingFailure(outcome.code)) return outcome;
            lastFailure = outcome;
            continue;
        }
        bestReading = keepLongestReading(bestReading, outcome.value);
        if (outcome.value.representationCompleteness !== "partial") break;
    }
    if (bestReading) return complete(bestReading);
    return (
        lastFailure ??
        documentaryRefusals.unavailable("source_read_unavailable")
    );
}
