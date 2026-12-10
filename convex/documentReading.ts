"use node";

import { lookup } from "node:dns/promises";
import { addAbortListener } from "node:events";
import { PINNED_PUBLIC_RETRIEVAL_VERSION } from "@convex/domain/documentaryAccess";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { ManualSourceIntakeError } from "@convex/domain/manualSourceIntake";
import {
    PublicSourceUrlError,
    validatePublicSourceUrl,
} from "@convex/domain/publicSourceUrl";
import {
    type ObserveProviderDispatch,
    INITIAL_PREPARATION_ATTEMPTS,
    isTransientProviderHttpStatus,
    preparationFailureCode,
} from "@convex/domain/sourcePreparationAuthority";
import {
    type DateEvidence,
    providerDateEvidence,
} from "@convex/domain/documentDates";
import {
    analystReadingInput,
    analystReadingProvider,
    isAnalystReadingStep,
    qualifiesForExaFallback,
    readingPlan,
    type ReadingTarget,
    type ReadingStep,
} from "@convex/domain/documentReadingPlan";
import { SEC_RETRIEVAL_VERSION } from "@convex/domain/evidenceArtifacts";
import { EXA_RETRIEVAL_VERSION } from "@convex/integrations/exaEvidence";
import {
    extractObservedDestinations,
    normalizeSecHtml,
    htmlPublicationEvidence,
    EXA_NORMALIZER_VERSION,
    SEC_NORMALIZER_VERSION,
} from "@convex/integrations/evidenceNormalization";
import { configuredExaContentsClient } from "@convex/integrations/exaContentsClient";
import {
    createSecCompanyResolver,
    type SecFetchInit,
    waitForSecRetry,
} from "@convex/integrations/sec";
import { resolveDirectFilingUrl } from "@convex/integrations/secEvidence";
import {
    DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
    DEFAULT_SEC_TIMEOUT_MS,
    MANUAL_SOURCE_METADATA_TIMEOUT_MS,
    MAX_APPROVED_SOURCE_BYTES,
    MAX_REDIRECTS,
    nodeActionGenerationDeadline,
} from "@convex/resourcePolicy";
import {
    filingIndexRequestIdentity,
    filingIndexScope,
} from "@convex/secFilingIndex";
import { findSecFiling } from "@convex/secFilingIndexActions";
import {
    pinnedSecFetch,
    requestPinnedSec,
    SecGrantRefused,
    secUserAgentOrDefault,
} from "@convex/sources/pinnedSecRequest";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import type { PiDispatchLease } from "@convex/execution/piSession";
import type { providerAttemptValidator } from "@convex/execution/providerReceiptValidators";
import {
    createExaContentsAdapter,
    ExaContentsError,
    exaPublicationDate,
} from "@convex/integrations/exa";
import { DiscoveryRequestError } from "@convex/integrations/exaSearchClient";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import type { Infer } from "convex/values";

type DocumentaryProviderRequest = {
    requestId: Id<"agentOperationRequests">;
    expectedGeneration: number;
    piLease?: PiDispatchLease;
};

export async function observeWorkbenchDocumentaryProvider<T>(
    ctx: ActionCtx,
    { piLease, ...request }: DocumentaryProviderRequest,
    operation: "framing_context_search" | "framing_context_read",
    input: unknown,
    deadlineAt: number,
    timeout: number,
    dispatch: (
        signal: AbortSignal,
        observeDispatch: ObserveProviderDispatch,
    ) => Promise<{ value: T; cost?: number }>,
    service: "exa" | "sec" | "url_metadata" = "exa",
    stepKey: string = operation,
) {
    const authority = await ctx.runQuery(
        internal.workbenchPublicContext.forExecution,
        request,
    );
    const attempt = {
        missionId: authority.missionId,
        runId: authority.runId,
        corpusRevisionId: authority.corpusRevisionId,
        workflowVersion: authority.workflowVersion,
        executionGeneration: request.expectedGeneration,
        operationRequestId: request.requestId,
        service,
        operation,
        stepKey,
        attempt: 1,
        inputHash: framingProviderInputHash(
            input,
            authority.acquisitionInputHash,
        ),
        ...(operation === "framing_context_search"
            ? { searchQuery: authority.query }
            : {}),
        operationKey: `workbench:${request.requestId}:${stepKey}`,
    };
    let admitted: { shouldExecute: boolean };
    try {
        admitted = await ctx.runMutation(internal.providerCalls.recordAttempt, {
            ...attempt,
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
            return { kind: "unavailable" as const, code };
        throw error;
    }
    if (!admitted.shouldExecute)
        return {
            kind: "unavailable" as const,
            code: "operation_outcome_unknown",
        };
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
        return { kind: "unavailable" as const, code: "execution_deadline" };
    }
    const attemptObservation: {
        outcome: "not_dispatched" | "unknown" | "response_received";
    } = { outcome: "not_dispatched" };
    let observation: { value: T; cost?: number };
    try {
        observation = await dispatch(
            AbortSignal.timeout(Math.min(available, timeout)),
            (outcome) => {
                attemptObservation.outcome = outcome;
            },
        );
    } catch (error) {
        const code =
            error instanceof PublicSourceUrlError
                ? error.data.code === "dns_failed"
                    ? "source_url_unavailable"
                    : "source_url_not_public"
                : error instanceof DiscoveryRequestError
                  ? error.code
                  : error instanceof ExaContentsError
                    ? error.errorCode
                    : error instanceof ManualSourceIntakeError
                      ? error.data.code
                      : (executionFailureCode(error) ??
                        "framing_provider_failed");
        await ctx.runMutation(internal.providerCalls.recordAttempt, {
            ...attempt,
            status: "failed",
            errorCode: code,
            retryable: false,
            dispatchOutcome: attemptObservation.outcome,
            latencyMs: Date.now() - startedAt,
        });
        return {
            kind: "unavailable" as const,
            code,
        };
    }
    await ctx.runMutation(internal.providerCalls.recordAttempt, {
        ...attempt,
        status: "succeeded",
        reportedCost: observation.cost,
        dispatchOutcome: "response_received",
        latencyMs: Date.now() - startedAt,
    });
    return { kind: "observed" as const, value: observation.value };
}

export async function resolvePublicDocumentAddresses(hostname: string) {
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
    | "dispatchOutcome"
    | "usage"
    | "reportedCost"
>;

type ReadDispatch<T> = (
    signal: AbortSignal,
    observeDispatch: ObserveProviderDispatch,
    telemetry: AdapterTelemetry,
) => Promise<T>;

type TransportStep = Exclude<
    ReadingStep,
    "index_lookup" | "index_download_on_miss"
>;

type TransportInput = {
    hashInput: unknown;
    url: string;
    timeoutMs: number;
};

export type ReadingAuthority = {
    kind: "framing" | "sources";
    deadlineAt: number;
    check(): Promise<void>;
    indexAttempt(cik: string, url: string): Attempt;
    attempt<T>(
        step: TransportStep,
        input: TransportInput,
        dispatch: ReadDispatch<T>,
    ): Promise<ReadingOutcome<T>>;
};

type DocumentTarget = ReadingTarget & {
    copiedDateEvidence?: DateEvidence[];
    retainResolvedUrl?: (url: string) => Promise<void>;
    frozenDocument?: {
        text: string;
        version: string;
        completeness: DocumentReading["representationCompleteness"];
        evidence?: DateEvidence[];
        normalizerVersion: string;
    };
};

export type DocumentReading = {
    url: string;
    text: string;
    channel: "sec" | "exa" | "direct" | "frozen";
    normalizerVersion: string;
    retrievalVersion: string;
    representationCompleteness: "complete" | "partial" | "unknown";
    observedDestinations: ReturnType<typeof extractObservedDestinations>;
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
        kind: "framing",
        deadlineAt,
        async check() {
            await ctx.runQuery(
                internal.workbenchPublicContext.forExecution,
                request,
            );
        },
        indexAttempt(cik, url) {
            return {
                ...filingIndexRequestIdentity(
                    filingIndexScope({
                        kind: "framing_miss",
                        requestId: request.requestId,
                    }),
                    cik,
                    url,
                ),
                service: "sec",
                operation: "refresh_filing_index",
                stepKey: "filing_index_framing_miss",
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
            const sec = step === "sec_filing_read";
            const analyst = isAnalystReadingStep(step);
            let dispatchOutcome: Attempt["dispatchOutcome"] = "not_dispatched";
            const outcome = await observeWorkbenchDocumentaryProvider(
                ctx,
                request,
                "framing_context_read",
                input.hashInput,
                deadlineAt,
                input.timeoutMs,
                async (signal, observeDispatch) => {
                    const telemetry: AdapterTelemetry = {};
                    const value = await dispatch(
                        signal,
                        (outcome) => {
                            dispatchOutcome = outcome;
                            observeDispatch(outcome);
                        },
                        telemetry,
                    );
                    return { value, cost: telemetry.reportedCost };
                },
                analyst
                    ? analystReadingProvider(step).service
                    : sec
                      ? "sec"
                      : "exa",
                analyst ? step : sec ? "sec_filing" : "framing_context_read",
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
    const deadlineAt = Math.min(
        preparation.deadlineAt ?? 0,
        nodeActionGenerationDeadline(Date.now()),
    );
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
    const operationScope = `${preparation.operationKey}:step:source_preparation:source:${sourceId}:capture:${capture._id}`;
    return {
        kind: "sources",
        deadlineAt,
        check,
        indexAttempt(cik, url) {
            return {
                ...identity,
                ...filingIndexRequestIdentity(
                    filingIndexScope({
                        kind: "sources_miss",
                        captureId: capture._id,
                    }),
                    cik,
                    url,
                ),
                service: "sec",
                operation: "refresh_filing_index",
                stepKey: "filing_index_sources_miss",
                attempt: 1,
            };
        },
        async attempt<T>(
            step: TransportStep,
            input: TransportInput,
            dispatch: ReadDispatch<T>,
        ): Promise<ReadingOutcome<T>> {
            const sec = step === "sec_filing_read";
            const analyst = isAnalystReadingStep(step);
            const {
                service,
                operation,
            }: Pick<Attempt, "service" | "operation"> = analyst
                ? analystReadingProvider(step)
                : {
                      service: sec ? "sec" : "exa",
                      operation: sec ? "retrieve_filing_html" : "get_contents",
                  };
            const inputHash = analyst
                ? framingProviderInputHash(
                      input.hashInput,
                      capture.requestInputHash,
                  )
                : capture.requestInputHash;
            const operationKey = `${operationScope}:${operation}:${input.url}`;
            const ledger = {
                ...identity,
                inputHash,
                operationKey,
                operation,
                service,
                stepKey: analyst ? step : "source_preparation",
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
                        operation,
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
                    return (
                        previousFailure ?? {
                            kind: "unavailable",
                            code: plan.errorCode ?? "retrieval_unavailable",
                        }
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
                if (!admitted.shouldExecute)
                    return {
                        kind: "unavailable",
                        code: admitted.errorCode ?? "attempt_already_recorded",
                    };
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
                        (error instanceof ExaContentsError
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
                        kind: "unavailable",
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

async function readPinnedPublisher(
    authority: ReadingAuthority,
    url: string,
    signal: AbortSignal,
    observeDispatch: ObserveProviderDispatch,
) {
    let current = url;
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
        await authority.check();
        signal.throwIfAborted();
        let abort: ReturnType<typeof addAbortListener> | undefined;
        const destination = await Promise.race([
            validatePublicSourceUrl(current, resolvePublicDocumentAddresses),
            new Promise<never>((_, reject) => {
                abort = addAbortListener(signal, () => reject(signal.reason));
            }),
        ]).finally(() => abort?.[Symbol.dispose]());
        const address = destination.addresses[0];
        if (!address) throw executionError("source_url_not_public");
        await authority.check();
        signal.throwIfAborted();
        const response = await requestPinnedPublicSource(
            destination.canonicalUrl,
            address,
            {
                signal,
                observeDispatch,
                maxBytes: MAX_APPROVED_SOURCE_BYTES,
            },
        );
        if ([301, 302, 303, 307, 308].includes(response.status)) {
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
            await response.body?.cancel();
            throw executionError("unsupported_representation");
        }
        return {
            url: destination.canonicalUrl,
            text: await response.text(),
        };
    }
    throw executionError("source_redirect_unavailable");
}

/** Executes the admitted channel and returns its representation before caller-specific storage. */
export async function readDocument(
    ctx: ActionCtx,
    authority: ReadingAuthority,
    target: DocumentTarget,
): Promise<ReadingOutcome<DocumentReading>> {
    const copiedDateEvidence = target.copiedDateEvidence ?? [];
    const url = target.url;
    const plan = readingPlan(target);
    if (target.frozen) {
        const frozen = target.frozenDocument;
        if (!frozen)
            return {
                kind: "unavailable",
                code: "source_reference_not_observed",
            };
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
            return { kind: "unavailable", code: "source_read_unavailable" };
        const resolvedUrl =
            resolveDirectFilingUrl(url) ??
            `https://www.sec.gov/Archives/edgar/data/${sec.cik.replace(/^0+/u, "")}/${sec.accession.replaceAll("-", "")}/${sec.primaryDocument}`;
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
            return { kind: "unavailable", code: lookup.code };
        const filingDate =
            lookup.status === "found"
                ? providerDateEvidence(lookup.filing.filingDate, "filing", {
                      kind: "sec_field",
                      label: "filingDate",
                      raw: lookup.filing.filingDate,
                      fetchId: lookup.fetchId,
                  })
                : undefined;
        if (
            authority.kind === "sources" &&
            target.retainResolvedUrl &&
            resolvedUrl !== url
        )
            await target.retainResolvedUrl(resolvedUrl);
        return authority.attempt(
            "sec_filing_read",
            {
                url: resolvedUrl,
                hashInput: {
                    cik: sec.cik,
                    accession: sec.accession,
                    url: resolvedUrl,
                },
                timeoutMs: DEFAULT_SEC_TIMEOUT_MS,
            },
            async (signal, observeDispatch, telemetry) => {
                const userAgent = secUserAgentOrDefault();
                const reserveGrant = () =>
                    ctx.runMutation(
                        internal.providerCalls.reserveSecRateLimit,
                        {},
                    );
                const guard = {
                    userAgent,
                    signal,
                    checkAuthority: authority.check,
                    deadlineAt: authority.deadlineAt,
                    reserveGrant,
                };
                const fetch =
                    authority.kind === "framing"
                        ? async (
                              _input: RequestInfo | URL,
                              init?: SecFetchInit,
                          ) => {
                              return requestPinnedSec(resolvedUrl, "document", {
                                  ...guard,
                                  signal: init?.signal ?? signal,
                                  observeDispatch: init?.observeDispatch,
                                  observeResponse: init?.observeResponse,
                              });
                          }
                        : pinnedSecFetch(guard);
                const resolver = createSecCompanyResolver({
                    userAgent,
                    signal,
                    fetch,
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
                    if (authority.kind !== "framing") throw error;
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
                hashInput: analystReadingInput("reading_direct", url),
                timeoutMs: MANUAL_SOURCE_METADATA_TIMEOUT_MS,
            },
            async (signal, observeDispatch): Promise<DocumentReading> => {
                const page = await readPinnedPublisher(
                    authority,
                    url,
                    signal,
                    observeDispatch,
                );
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
                    evidence: htmlPublicationEvidence(page.text),
                    copiedDateEvidence,
                };
            },
        );
        if (initial.kind === "observed") return initial;
        if (
            !plan.includes("reading_exa_fallback") ||
            !qualifiesForExaFallback(initial.dispatchOutcome, initial.code)
        )
            return { kind: "unavailable", code: initial.code };
        await authority.check();
        if (Date.now() >= authority.deadlineAt)
            return { kind: "unavailable", code: "execution_deadline" };
    }
    if (
        plan.includes("exa_contents") ||
        plan.includes("reading_exa_fallback")
    ) {
        const step = plan.includes("reading_exa_fallback")
            ? "reading_exa_fallback"
            : "exa_contents";
        const client = configuredExaContentsClient();
        if (!client)
            return { kind: "unavailable", code: "missing_configuration" };
        const result = await authority.attempt(
            step,
            {
                url,
                hashInput: analystReadingInput("reading_exa_fallback", url),
                timeoutMs: DEFAULT_EXA_CONTENTS_TIMEOUT_MS,
            },
            async (
                signal,
                observeDispatch,
                telemetry,
            ): Promise<DocumentReading> => {
                if (authority.kind === "framing")
                    await validatePublicSourceUrl(
                        url,
                        resolvePublicDocumentAddresses,
                    );
                await authority.check();
                signal.throwIfAborted();
                const contents = await createExaContentsAdapter(client, {
                    maxAttempts: 1,
                    signal,
                    observeDispatch,
                    preserveRepresentation: authority.kind === "framing",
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
                const evidence = exaPublicationDate(
                    contents.publishedDate,
                    "contents",
                );
                return {
                    url,
                    text: contents.text,
                    channel: "exa",
                    retrievalVersion: EXA_RETRIEVAL_VERSION,
                    normalizerVersion: EXA_NORMALIZER_VERSION,
                    representationCompleteness: contents.textLimitReached
                        ? "partial"
                        : "unknown",
                    evidence: evidence ? [evidence] : [],
                    copiedDateEvidence,
                    observedDestinations: extractObservedDestinations(
                        contents.text,
                        url,
                    ),
                };
            },
        );
        return result.kind === "unavailable"
            ? { kind: "unavailable", code: result.code }
            : result;
    }
    return { kind: "unavailable", code: "source_read_unavailable" };
}
