"use node";

import { internal } from "@convex/_generated/api";
import { internalAction } from "@convex/_generated/server";
import {
    observeFramingDocumentaryProvider,
    validateDocumentarySearchResults,
} from "@convex/documentReading";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import {
    type DateEvidence,
    modelDateEvidence,
} from "@convex/domain/documentDates";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { workbenchRefusals } from "@convex/domain/workbenchRefusals";
import { commonRefusals } from "@convex/execution/commonRefusals";
import {
    executionFailureCode,
    executionFailureIssues,
} from "@convex/execution/errors";
import { operationOutcomeValidator } from "@convex/execution/executionProtocol";
import { boundedOperationIssues } from "@convex/execution/operationContracts";
import { piDispatchLeaseValidator } from "@convex/execution/piSession";
import { withWriteConflictRetry } from "@convex/execution/writeConflicts";
import {
    configuredExaHttpDiscovery,
    DiscoveryRequestError,
} from "@convex/integrations/exaSearchClient";
import {
    EXA_DISCOVERY_TIMEOUT_MS,
    nodeActionGenerationDeadline,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";
import type { FunctionArgs } from "convex/server";
import { type Infer, v } from "convex/values";

type Request = FunctionArgs<
    typeof internal.workbenchPublicContext.forExecution
>;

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
        // Excerpts vary with the query, so a changed one is not a new result.
        progressKeys: searchResults.map(
            ({ searchExcerpt: _searchExcerpt, ...searchResult }) =>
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
        actionCtx,
        { piLease, ...args },
    ): Promise<Infer<typeof operationOutcomeValidator>> => {
        const ctx = withWriteConflictRetry(actionCtx);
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
            if (authority.replay) {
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
            if (!search)
                return commonRefusals.unavailable("missing_configuration");
            const deadlineAt = Math.min(authority.deadlineAt, hostDeadline);
            const limit = SOURCES_MAX_EVIDENCE_REFERENCES;
            const found = await observeFramingDocumentaryProvider(
                ctx,
                { ...args, piLease },
                "framing_context_search",
                { query: authority.query, limit },
                deadlineAt,
                EXA_DISCOVERY_TIMEOUT_MS,
                async (signal, observeDispatch, telemetry) => {
                    try {
                        const result = await search(authority.query, limit, {
                            excerpts: true,
                            signal,
                            observeDispatch,
                        });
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
                    ...(searchResult.searchExcerpt && {
                        searchExcerpt: searchResult.searchExcerpt,
                    }),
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
