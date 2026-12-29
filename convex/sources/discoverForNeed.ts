"use node";

import { lookup } from "node:dns/promises";
import { internal } from "@convex/_generated/api";
import type { ActionCtx } from "@convex/_generated/server";
import { documentaryProviderFailureCode } from "@convex/documentReading";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { sha256Hex } from "@convex/domain/sourcePassages";
import {
    type ObserveProviderDispatch,
    preparationFailureCode,
} from "@convex/domain/sourcePreparationAuthority";
import { discoveryResult } from "@convex/domain/sourcesOperationResults";
import { sourcesRefusals } from "@convex/domain/sourcesRefusals";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { executionFailureCode } from "@convex/execution/errors";
import type { operationOutcomeValidator } from "@convex/execution/executionProtocol";
import { operationSuccess } from "@convex/execution/operationResults";
import {
    type DiscoveredSearchResult,
    exaDiscoveryDisposition,
} from "@convex/integrations/exa";
import { configuredExaHttpDiscovery } from "@convex/integrations/exaSearchClient";
import { validateExaSearchResults } from "@convex/integrations/exaSearchResultValidation";
import { sourcesReplaySearchResults } from "@convex/qualificationSourceReplay";
import { SOURCE_PUBLIC_ADDRESS_TIMEOUT_MS } from "@convex/resourcePolicy";
import { simulatedSourceSearchResults } from "@convex/sourcesSimulation";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { Infer } from "convex/values";

type Reservation = FunctionReturnType<typeof internal.sourcesMission.reserve>;

/** Settles each observed search before adopting search results for the active need. */
export async function discoverForNeed(
    ctx: ActionCtx,
    args: FunctionArgs<typeof internal.sourcesMission.reserve>,
    { preparation, inputHash, discoveryLimit, discovery }: Reservation,
    input: Extract<Reservation["input"], { kind: "discover_sources_for_need" }>,
    simulation: boolean,
): Promise<Infer<typeof operationOutcomeValidator>> {
    if (!discovery)
        return sourcesRefusals.unavailable("discovery_reservation_unavailable");
    const { query } = discovery;
    const replay = await ctx.runQuery(internal.qualificationSourceReplay.read, {
        runId: preparation.runId,
    });
    const frozen = simulation || replay !== null;
    const searchExa = frozen ? undefined : configuredExaHttpDiscovery();
    if (!frozen && !searchExa)
        return commonRefusals.unavailable("missing_configuration");
    const attempt = {
        runId: preparation.runId,
        corpusRevisionId: preparation.corpusRevisionId,
        preparationId: preparation._id,
        executionGeneration: preparation.executionGeneration,
        workflowVersion: preparation.workflowVersion,
        stepKey: "source_preparation",
        service: "exa" as const,
        operation: "source_need_search",
        operationKey: `sources:${args.requestId}:search`,
        inputHash,
        attempt: 1,
    };
    const capacity = await ctx.runQuery(
        internal.sourcesMission.assertActive,
        args,
    );
    const searchLimit = Math.min(
        discoveryLimit ?? 0,
        capacity?.discoveryLimit ?? 0,
    );
    if (!searchLimit)
        return documentaryRefusals.refused("source_search_result_limit");
    const claimed = frozen
        ? null
        : await ctx.runMutation(internal.providerCalls.recordAttempt, {
              ...attempt,
              status: "started",
          });
    if (claimed && !claimed.shouldExecute) {
        if (!claimed.errorCode)
            return commonRefusals.unavailable("operation_outcome_unknown");
        return sourcesRefusals.has(claimed.errorCode) ||
            documentaryRefusals.has(claimed.errorCode) ||
            commonRefusals.has(claimed.errorCode)
            ? { kind: "unavailable" as const, code: claimed.errorCode }
            : sourcesRefusals.unavailable("discovery_unavailable");
    }
    const startedAt = Date.now();
    let responseReceived = false;
    let dispatchOutcome: Parameters<ObserveProviderDispatch>[0] | undefined;
    try {
        const found = !searchExa
            ? {
                  searchResults: replay
                      ? sourcesReplaySearchResults(replay)
                      : simulatedSourceSearchResults(preparation.runId),
                  rejected: 0,
                  costDollars: 0,
                  searchTime: 0,
              }
            : await searchExa(query, searchLimit, {
                  excerpts: true,
                  observeDispatch: (outcome) => {
                      dispatchOutcome = outcome;
                  },
              });
        responseReceived = true;
        if (!frozen)
            await ctx.runMutation(internal.providerCalls.recordAttempt, {
                ...attempt,
                status: "succeeded",
                latencyMs: Date.now() - startedAt,
                reportedCost: found.costDollars,
                dispatchOutcome: "response_received",
                usage: {
                    searchTime: found.searchTime,
                    accepted: 0,
                    rejected: found.rejected,
                    returned: found.searchResults.length,
                    validationComplete: false,
                },
            });
        await ctx.runQuery(internal.sourcesMission.assertActive, args);
        // Frozen results carry no excerpt, which their own types do not say.
        const validated = await validateExaSearchResults<
            (typeof found.searchResults)[number] &
                Pick<DiscoveredSearchResult, "searchExcerpt">
        >(
            found.searchResults.slice(0, searchLimit),
            async (hostname) =>
                frozen
                    ? ["93.184.216.34"]
                    : (
                          await lookup(hostname, {
                              all: true,
                              verbatim: true,
                          })
                      ).map((r) => r.address),
            AbortSignal.timeout(SOURCE_PUBLIC_ADDRESS_TIMEOUT_MS),
        );
        const rejected = found.rejected + validated.rejected;
        const disposition = exaDiscoveryDisposition(
            validated.searchResults.length,
            rejected,
        );
        if (disposition === "failed") {
            if (!frozen)
                await ctx.runMutation(internal.providerCalls.recordAttempt, {
                    ...attempt,
                    status: "failed",
                    errorCode: "invalid_provider_response",
                    retryable: false,
                    latencyMs: Date.now() - startedAt,
                    reportedCost: found.costDollars,
                    dispatchOutcome: "response_received",
                    usage: {
                        accepted: 0,
                        rejected,
                        searchTime: found.searchTime,
                        validationComplete: true,
                    },
                });
            return sourcesRefusals.unavailable("invalid_provider_response");
        }
        if (replay)
            await ctx.runQuery(internal.qualificationSourceReplay.read, {
                runId: preparation.runId,
            });
        // An excerpt belongs to this answer only: nothing stored for a document holds it.
        const excerpts = new Map<string, string>();
        const searchResults = validated.searchResults.map(
            ({ searchExcerpt, ...searchResult }) => {
                if (searchExcerpt)
                    excerpts.set(searchResult.canonicalUrl, searchExcerpt);
                return {
                    ...searchResult,
                    origin: "exa" as const,
                    category: "search_result",
                };
            },
        );
        const persisted = await ctx.runMutation(
            internal.sourceDiscovery.persistSearchResults,
            {
                runId: preparation.runId,
                corpusRevisionId: preparation.corpusRevisionId,
                preparationId: preparation._id,
                executionGeneration: preparation.executionGeneration,
                operationKey: attempt.operationKey,
                operationEpoch: args.epoch,
                foundByRequestId: args.requestId,
                searchResults,
                providerCompletion: claimed
                    ? {
                          providerCallId: claimed.providerCallId,
                          status: disposition,
                          latencyMs: Date.now() - startedAt,
                          accepted: validated.searchResults.length,
                          rejected,
                          searchTime: found.searchTime,
                          reportedCost: found.costDollars,
                      }
                    : undefined,
            },
        );
        return operationSuccess(
            discoveryResult,
            {
                needId: input.needId,
                query,
                ...persisted,
                documents: persisted.documents.map((document) => {
                    const searchExcerpt = excerpts.get(document.url);
                    return {
                        ...document,
                        ...(searchExcerpt && { searchExcerpt }),
                        acquisitionReference: documentaryReference({
                            issuer: "source",
                            sourceId: document.sourceId,
                        }),
                    };
                }),
            },
            {
                progressKeys: [sha256Hex(`search:${input.needId}:${query}`)],
            },
        );
    } catch (error) {
        if (!frozen && !responseReceived) {
            const code =
                documentaryProviderFailureCode(error) ??
                "discovery_unavailable";
            await ctx.runMutation(internal.providerCalls.recordAttempt, {
                ...attempt,
                status: "failed",
                latencyMs: Date.now() - startedAt,
                errorCode: code,
                retryable: false,
                dispatchOutcome,
            });
            return sourcesRefusals.has(code) ||
                documentaryRefusals.has(code) ||
                commonRefusals.has(code)
                ? { kind: "unavailable" as const, code }
                : sourcesRefusals.unavailable("discovery_unavailable");
        }
        const code =
            executionFailureCode(error) ?? preparationFailureCode(error);
        if (
            code &&
            (sourcesRefusals.has(code) ||
                documentaryRefusals.has(code) ||
                commonRefusals.has(code))
        )
            return { kind: "unavailable" as const, code };
        throw error;
    }
}
