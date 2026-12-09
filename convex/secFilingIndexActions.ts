"use node";

import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { type ActionCtx, internalAction } from "@convex/_generated/server";
import { providerRetryAfterAt } from "@convex/domain/sourcePreparationAuthority";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import type { PiDispatchLease } from "@convex/execution/piSession";
import type { providerAttemptValidator } from "@convex/execution/providerReceiptValidators";
import {
    admitSecAttempt,
    canonicalSecAccession,
    parseSubmissionsFile,
    type SecFilingRow,
    secHttpFailureCode,
    secSubmissionsFileUrl,
    secSubmissionsUrl,
    waitForSecRetry,
} from "@convex/integrations/sec";
import {
    CONVEX_MAX_ARRAY_VALUES,
    CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES,
    DEFAULT_SEC_TIMEOUT_MS,
    MAX_SEC_ATTEMPTS,
    nodeActionGenerationDeadline,
} from "@convex/resourcePolicy";
import {
    filingIndexRequestIdentity,
    filingIndexScope,
} from "@convex/secFilingIndex";
import {
    pinnedSecFetch,
    requestPinnedSec,
    type SecRequestGuard,
    secUserAgentOrDefault,
} from "@convex/sources/pinnedSecRequest";
import { getConvexSize, type Infer, v } from "convex/values";

type Attempt = Omit<Infer<typeof providerAttemptValidator>, "status">;
type SubmissionsSource =
    | { kind: "recent"; cik: string }
    | { kind: "annex"; parentFetchId: Id<"secFilingIndexFetches"> };

async function scheduleFilingRows(
    ctx: ActionCtx,
    fetchId: Id<"secFilingIndexFetches">,
    rows: SecFilingRow[],
) {
    for (let start = 0; start < rows.length; ) {
        let count = Math.min(CONVEX_MAX_ARRAY_VALUES, rows.length - start);
        let args = { fetchId, rows: rows.slice(start, start + count) };
        while (
            count > 1 &&
            getConvexSize(args) > CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES
        ) {
            count = Math.floor(count / 2);
            args = { fetchId, rows: rows.slice(start, start + count) };
        }
        start += count;
        if (getConvexSize(args) > CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES) {
            console.warn("sec_index_fill_unscheduled", { fetchId });
            continue;
        }
        try {
            await ctx.scheduler.runAfter(0, internal.secFilingIndex.fill, args);
        } catch {
            console.warn("sec_index_fill_unscheduled", { fetchId });
        }
    }
}

async function downloadAndRecord(
    ctx: ActionCtx,
    attempt: Attempt,
    url: string,
    source: SubmissionsSource,
    guard: Omit<SecRequestGuard, "signal">,
    grant: "wait" | "refuse",
) {
    const { piLease, ...identity } = attempt;
    const admitted = await admitSecAttempt(
        () =>
            ctx.runMutation(internal.providerCalls.recordAttempt, {
                ...identity,
                piLease,
                status: "started",
            }),
        { now: Date.now, deadlineAt: guard.deadlineAt },
    );
    if (!admitted.shouldExecute) return { status: "skipped" as const };

    const startedAt = Date.now();
    let dispatchOutcome: NonNullable<Attempt["dispatchOutcome"]> =
        "not_dispatched";
    let httpStatus: number | undefined;
    let retryAfterAt: number | undefined;
    let parsed: ReturnType<typeof parseSubmissionsFile> | undefined;
    let authorityFailure: { error: unknown } | undefined;
    let errorCode: string | undefined;
    const deadlineAt = Math.min(
        guard.deadlineAt,
        startedAt + DEFAULT_SEC_TIMEOUT_MS,
    );
    if (deadlineAt <= startedAt) {
        errorCode = "execution_deadline";
    } else {
        const signal = AbortSignal.timeout(deadlineAt - startedAt);
        try {
            const requestGuard: SecRequestGuard = {
                ...guard,
                deadlineAt,
                signal,
                async checkAuthority() {
                    try {
                        await guard.checkAuthority();
                    } catch (error) {
                        authorityFailure = { error };
                        throw error;
                    }
                },
                observeDispatch(outcome) {
                    dispatchOutcome = outcome;
                },
                observeResponse(response) {
                    dispatchOutcome = "response_received";
                    httpStatus = response.status;
                    retryAfterAt = providerRetryAfterAt(
                        response.headers.get("retry-after"),
                        Date.now(),
                    );
                },
            };
            const response = await (grant === "wait"
                ? pinnedSecFetch(requestGuard)(url, {
                      headers: { Accept: "application/json" },
                  })
                : requestPinnedSec(url, "json", requestGuard));
            if (!response.ok) {
                await response.body?.cancel();
                errorCode = secHttpFailureCode(response.status);
            } else {
                parsed = parseSubmissionsFile(await response.json(), source);
                errorCode = parsed.filingsError;
            }
        } catch (failure) {
            errorCode =
                Date.now() >= guard.deadlineAt
                    ? "execution_deadline"
                    : signal.aborted || Date.now() >= deadlineAt
                      ? "request_timeout"
                      : (executionFailureCode(failure) ??
                        (failure instanceof Error &&
                        failure.message === "sec_identity_mismatch"
                            ? failure.message
                            : "sec_provider_failed"));
        }
    }
    const receipt = await ctx.runMutation(
        internal.providerCalls.recordAttempt,
        {
            ...identity,
            status: errorCode ? "failed" : "succeeded",
            errorCode,
            httpStatus,
            retryAfterAt,
            dispatchOutcome,
            latencyMs: Math.max(0, Date.now() - startedAt),
        },
    );
    if (!parsed || errorCode)
        return {
            status: "failed" as const,
            parsed,
            authorityFailure,
            errorCode,
            retryAt: receipt.retryAt,
        };
    const fetchId = await ctx.runMutation(
        internal.secFilingIndex.recordFilingIndexFetch,
        {
            providerCallId: admitted.providerCallId,
            source: source.kind,
            url,
            rowCount: parsed.rows.length,
            ...(source.kind === "annex"
                ? { parentFetchId: source.parentFetchId }
                : { annexNames: parsed.annexes.map(({ name }) => name) }),
        },
    );
    await scheduleFilingRows(ctx, fetchId, parsed.rows);
    return { status: "downloaded" as const, parsed, fetchId };
}

type FramingRequest = {
    requestId: Id<"agentOperationRequests">;
    expectedGeneration: number;
    piLease?: PiDispatchLease;
};

function annexCoversAccessionYear(
    annex: { filingFrom: string; filingTo: string },
    year: number,
) {
    const first = Number(annex.filingFrom.slice(0, 4));
    const last = Number(annex.filingTo.slice(0, 4));
    return first + ((year - (first % 100) + 100) % 100) <= last;
}

export async function findSecFiling(
    ctx: ActionCtx,
    request: FramingRequest,
    identity: { cik: string; accession: string },
    deadlineAt: number,
): Promise<
    | {
          status: "found";
          filing: SecFilingRow;
          fetchId: Id<"secFilingIndexFetches">;
      }
    | { status: "unknown" }
    | { status: "unavailable"; code: "sec_rate_limit" | "execution_deadline" }
> {
    const accession = canonicalSecAccession(identity.accession);
    if (!accession) return { status: "unknown" };
    const { cik } = identity;
    const checkAuthority = () =>
        ctx.runQuery(internal.workbenchPublicContext.forExecution, request);
    const authority = await checkAuthority();
    const guard = {
        checkAuthority,
        reserveGrant: () =>
            ctx.runMutation(internal.providerCalls.reserveSecRateLimit, {}),
        userAgent: secUserAgentOrDefault(),
        deadlineAt: Math.min(deadlineAt, authority.deadlineAt),
    };
    const download = (url: string, source: SubmissionsSource) =>
        downloadAndRecord(
            ctx,
            {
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
                missionId: authority.missionId,
                runId: authority.runId,
                corpusRevisionId: authority.corpusRevisionId,
                workflowVersion: authority.workflowVersion,
                operationRequestId: request.requestId,
                executionGeneration: request.expectedGeneration,
                piLease: request.piLease,
            },
            url,
            source,
            guard,
            "refuse",
        );
    let result = await framingDownload(() =>
        download(secSubmissionsUrl(cik), { kind: "recent", cik }),
    );
    let parent:
        | {
              fetchId: Id<"secFilingIndexFetches">;
              annexes: ReturnType<typeof parseSubmissionsFile>["annexes"];
          }
        | undefined;
    while (result.status === "downloaded") {
        const filing = result.parsed.rows.find(
            (row) => row.accessionNumber === accession,
        );
        if (filing) return { status: "found", filing, fetchId: result.fetchId };
        if (!parent) {
            const year = Number(accession.slice(11, 13));
            parent = {
                fetchId: result.fetchId,
                annexes: result.parsed.annexes.filter(
                    (annex) =>
                        annexCoversAccessionYear(annex, year) ||
                        annexCoversAccessionYear(annex, (year + 1) % 100),
                ),
            };
        }
        const annex = parent.annexes.shift();
        if (!annex) break;
        const { fetchId } = parent;
        result = await framingDownload(() =>
            download(secSubmissionsFileUrl(annex.name), {
                kind: "annex",
                parentFetchId: fetchId,
            }),
        );
    }
    if (result.status === "failed") {
        if (result.errorCode === "sec_rate_limit")
            return { status: "unavailable", code: "sec_rate_limit" };
        if (result.errorCode === "execution_deadline")
            return { status: "unavailable", code: "execution_deadline" };
        if (result.authorityFailure) throw result.authorityFailure.error;
    }
    return { status: "unknown" };
}

async function framingDownload(
    download: () => ReturnType<typeof downloadAndRecord>,
) {
    try {
        return await download();
    } catch (error) {
        if (
            executionFailureCode(error) === "public_context_allowance_exhausted"
        )
            return { status: "skipped" as const };
        throw error;
    }
}

type CompanyCause =
    | { kind: "preflight"; authUserId: Id<"users"> }
    | { kind: "dossier_creation"; runId: Id<"researchRuns"> }
    | {
          kind: "revalidation";
          runId: Id<"researchRuns">;
          executionGeneration: number;
      };

/** Revalidates the selected issuer and indexes its recent submissions under the same receipt. */
export async function refreshCompanyFilings(
    ctx: ActionCtx,
    cik: string,
    cause: CompanyCause,
) {
    const userAgent = process.env.SEC_USER_AGENT?.trim();
    if (!userAgent) throw executionError("sec_not_configured");
    const startedAt = Date.now();
    const scope = filingIndexScope(
        cause.kind === "preflight"
            ? { ...cause, cik, startedAt: String(startedAt) }
            : cause,
    );
    const receiptBinding =
        cause.kind === "preflight"
            ? {
                  stepKey: "filing_index_preflight",
              }
            : cause.kind === "dossier_creation"
              ? {
                    stepKey: "filing_index_dossier_creation",
                    runId: cause.runId,
                }
              : {
                    stepKey: "filing_index_revalidation",
                    runId: cause.runId,
                    executionGeneration: cause.executionGeneration,
                    workflowVersion: 2,
                };
    const deadlineAt = nodeActionGenerationDeadline(startedAt);
    const guard = {
        userAgent,
        deadlineAt,
        reserveGrant: () =>
            ctx.runMutation(internal.providerCalls.reserveSecRateLimit, {}),
        checkAuthority: async () => {
            if (cause.kind === "preflight") {
                const visitor = await ctx.runQuery(api.visitors.current, {});
                if (
                    visitor?.status !== "active" ||
                    visitor.workspace?.isTestData
                )
                    throw executionError("paid_work_disabled");
                return;
            }
            if (cause.kind === "dossier_creation") {
                if (
                    !(await ctx.runQuery(
                        internal.secFilingIndex.dossierCompanyIsCurrent,
                        {
                            runId: cause.runId,
                            cik,
                        },
                    ))
                )
                    throw executionError("stale_execution");
                return;
            }
            const current = await ctx.runQuery(
                internal.companyResolution.getRunCompany,
                { runId: cause.runId },
            );
            if (
                current.executionGeneration !== cause.executionGeneration ||
                current.company.cik !== cik
            )
                throw executionError("stale_execution");
        },
    };
    const url = secSubmissionsUrl(cik);
    for (let attempt = 1; attempt <= MAX_SEC_ATTEMPTS; attempt++) {
        const result = await downloadAndRecord(
            ctx,
            {
                ...filingIndexRequestIdentity(scope, cik, url),
                service: "sec",
                operation: "refresh_filing_index",
                attempt,
                ...receiptBinding,
            },
            url,
            { kind: "recent", cik },
            guard,
            "wait",
        );
        if (result.status === "skipped")
            throw executionError("attempt_outcome_unknown");
        if (result.parsed?.company) {
            return {
                company: result.parsed.company,
                filings:
                    result.status === "downloaded" ? result.parsed.rows : [],
                fetchId:
                    result.status === "downloaded" ? result.fetchId : undefined,
            };
        }
        if (result.status === "downloaded")
            throw executionError("sec_identity_mismatch");
        if (result.authorityFailure) throw result.authorityFailure.error;
        if (
            result.errorCode === "sec_identity_mismatch" ||
            result.errorCode === "execution_deadline"
        )
            throw executionError(result.errorCode);
        if (
            attempt === MAX_SEC_ATTEMPTS ||
            !(await waitForSecRetry(result.retryAt, {
                now: Date.now,
                deadlineAt,
            }))
        )
            break;
        await guard.checkAuthority();
        if (Date.now() >= deadlineAt)
            throw executionError("execution_deadline");
    }
    throw executionError("sec_provider_failed");
}

export const refreshAfterDossierCreation = internalAction({
    args: { runId: v.id("researchRuns"), cik: v.string() },
    returns: v.null(),
    handler: async (ctx, { runId, cik }): Promise<null> => {
        try {
            await refreshCompanyFilings(ctx, cik, {
                kind: "dossier_creation",
                runId,
            });
        } catch (error) {
            const code = executionFailureCode(error);
            if (
                code !== "stale_execution" &&
                code !== "attempt_outcome_unknown"
            )
                throw error;
        }
        return null;
    },
});
