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
} from "@convex/domain/documentDates";
import {
    filingIndexInputHash,
    qualifiesForExaFallback,
    type ReadingTarget,
    type ReadingTransportStep,
    readingPlan,
    readingStepIdentity,
    readingStepInput,
    secReadingUrl,
    sourcesReadingInputHash,
} from "@convex/domain/documentReadingPlan";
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
import { commonRefusals } from "@convex/execution/commonRefusals";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import type { PiDispatchLease } from "@convex/execution/piSession";
import type { providerAttemptValidator } from "@convex/execution/providerReceiptValidators";
import {
    EXA_NORMALIZER_VERSION,
    extractObservedDestinations,
    htmlPublicationEvidence,
    normalizeSecHtml,
    SEC_NORMALIZER_VERSION,
} from "@convex/integrations/evidenceNormalization";
import {
    createExaContentsAdapter,
    ExaContentsError,
    exaPublicationDate,
    readExaContentsResult,
} from "@convex/integrations/exa";
import { validateExaSearchResults } from "@convex/integrations/exaSearchResultValidation";
import { configuredExaContentsClient } from "@convex/integrations/exaContentsClient";
import { EXA_RETRIEVAL_VERSION } from "@convex/integrations/exaEvidence";
import { DiscoveryRequestError } from "@convex/integrations/exaSearchClient";
import {
    requestPinnedSec,
    SecGrantRefused,
} from "@convex/integrations/pinnedSecRequest";
import {
    createSecCompanyResolver,
    type SecFetchInit,
    waitForSecRetry,
} from "@convex/integrations/sec";
import {
    DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
    DEFAULT_SEC_TIMEOUT_MS,
    DOCUMENT_READING_DNS_TIMEOUT_MS,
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
        diagnostic: observation.diagnostic,
        dispatchOutcome: "response_received",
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
    url: string;
    text: string;
    channel: "sec" | "exa" | "direct" | "frozen";
    normalizerVersion: string;
    retrievalVersion: string;
    representationCompleteness: "complete" | "partial" | "unknown";
    observedDestinations?: ReturnType<typeof extractObservedDestinations>;
    evidence: DateEvidence[];
    copiedDateEvidence: DateEvidence[];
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
                    if (previousFailure) return previousFailure;
                    return plan.errorCode
                        ? {
                              kind: "unavailable" as const,
                              code: plan.errorCode,
                              dispatchOutcome: plan.dispatchOutcome,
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
            if (!signal.aborted) throw error;
            throw executionError(
                Date.now() >= authority.deadlineAt
                    ? "execution_deadline"
                    : "publisher_unresponsive",
            );
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            telemetry.httpStatus = response.status;
            const location = response.headers.get("location");
            await response.body?.cancel();
            if (!location) throw executionError("source_redirect_unavailable");
            current = new URL(location, destination.canonicalUrl).toString();
            continue;
        }
        const mediaType = response.headers
            .get("content-type")
            ?.split(";")[0]
            ?.trim();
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
                mediaType ?? "",
            )
        ) {
            telemetry.httpStatus = response.status;
            await response.body?.cancel();
            throw executionError("unsupported_representation");
        }
        telemetry.httpStatus = response.status;
        return {
            url: destination.canonicalUrl,
            text: await response.text(),
        };
    }
    throw executionError("source_redirect_unavailable");
}

function exaDocumentReading(
    url: string,
    contents: {
        text: string;
        publishedDate?: string;
        textLimitReached?: boolean;
    },
    copiedDateEvidence: DateEvidence[],
): DocumentReading {
    const publication = exaPublicationDate(contents.publishedDate, "contents");
    return {
        url,
        text: contents.text,
        channel: "exa",
        retrievalVersion: EXA_RETRIEVAL_VERSION,
        normalizerVersion: EXA_NORMALIZER_VERSION,
        representationCompleteness: contents.textLimitReached
            ? "partial"
            : "unknown",
        evidence: publication ? [publication] : [],
        copiedDateEvidence,
    };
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
    let url = target.url;
    const plan = readingPlan(target);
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
    if (plan.includes("reading_direct")) {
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
                return {
                    url: page.url,
                    text: normalizeSecHtml(page.text).normalizedText,
                    channel: "direct",
                    normalizerVersion: SEC_NORMALIZER_VERSION,
                    retrievalVersion: PINNED_PUBLIC_RETRIEVAL_VERSION,
                    representationCompleteness: "complete",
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
        if (initial.kind === "observed") return initial;
        if (
            !plan.includes("reading_exa_fallback") ||
            !qualifiesForExaFallback(initial.dispatchOutcome, initial.code)
        )
            return initial;
        await authority.check();
        if (Date.now() >= authority.deadlineAt)
            return commonRefusals.unavailable("execution_deadline");
    }
    if (
        plan.includes("exa_contents") ||
        plan.includes("reading_exa_fallback")
    ) {
        const step = plan.includes("reading_exa_fallback")
            ? "reading_exa_fallback"
            : "exa_contents";
        const client = configuredExaContentsClient();
        if (!client) return commonRefusals.unavailable("missing_configuration");
        const resolved = await resolvePublicReadingUrl(url, authority);
        if (resolved.kind === "unavailable") return resolved;
        const exaUrl = step === "exa_contents" ? resolved.value : url;
        const result = await authority.attempt(
            step,
            {
                url: exaUrl,
                hashInput: readingStepInput(step, { url: exaUrl }),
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
                }).retrieveText(exaUrl);
                return exaDocumentReading(exaUrl, contents, copiedDateEvidence);
            },
        );
        return result;
    }
    return documentaryRefusals.unavailable("source_read_unavailable");
}
