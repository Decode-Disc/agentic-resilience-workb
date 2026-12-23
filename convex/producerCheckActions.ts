"use node";

import { internal } from "@convex/_generated/api";
import { internalAction } from "@convex/_generated/server";
import { normalizedHost } from "@convex/domain/producerConfirmation";
import { PUBLIC_READER_USER_AGENT } from "@convex/domain/publicReaderIdentity";
import type { ObserveProviderDispatch } from "@convex/domain/sourcePreparationAuthority";
import {
    configuredExaHttpDiscovery,
    DiscoveryRequestError,
} from "@convex/integrations/exaSearchClient";
import { lookupProducerOfficialSites } from "@convex/integrations/wikidata";
import {
    PRODUCER_SITE_LOOKUP_POLICY,
    PRODUCER_TITLE_SEARCH_RESULT_LIMIT,
} from "@convex/resourcePolicy";
import { v } from "convex/values";

/** Metadata-only Exa search for the title on the producer's hosts. */
async function searchTitle(query: string, officialSites: string[]) {
    const search = configuredExaHttpDiscovery();
    let dispatchOutcome: Parameters<ObserveProviderDispatch>[0] | undefined;
    if (!search)
        return {
            kind: "search_failed" as const,
            errorCode: "missing_configuration",
            retryable: false,
            dispatchOutcome: "not_dispatched" as const,
        };
    try {
        const found = await search(
            query,
            PRODUCER_TITLE_SEARCH_RESULT_LIMIT,
            [...new Set(officialSites.map(normalizedHost))],
            undefined,
            (outcome) => {
                dispatchOutcome = outcome;
            },
        );
        return {
            kind: "searched" as const,
            results: found.searchResults.map(({ canonicalUrl, title }) => ({
                url: canonicalUrl,
                title,
            })),
            rejected: found.rejected,
            reportedCost: found.costDollars,
        };
    } catch (error) {
        const refusal =
            error instanceof DiscoveryRequestError ? error : undefined;
        return {
            kind: "search_failed" as const,
            errorCode:
                refusal?.code ??
                (error instanceof Error ? error.name : "UnknownProviderError"),
            retryable: refusal?.retryable ?? false,
            retryAfterAt: refusal?.retryAfterAt,
            httpStatus: refusal?.httpStatus,
            dispatchOutcome,
        };
    }
}

/** One delivered document: at most one lookup or search, between the two mutations that own it. */
export const step = internalAction({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        index: v.number(),
        attempt: v.number(),
    },
    returns: v.null(),
    handler: async (ctx, args): Promise<null> => {
        const request = await ctx.runMutation(
            internal.producerCheck.open,
            args,
        );
        if (!request) return null;
        const startedAt = Date.now();
        const outcome =
            request.kind === "title_search"
                ? await searchTitle(request.query, request.officialSites)
                : await lookupProducerOfficialSites(
                      request.name,
                      request.documentHost,
                      {
                          fetch: (url, init) => fetch(url, init),
                          userAgent: PUBLIC_READER_USER_AGENT,
                          signal: AbortSignal.timeout(
                              PRODUCER_SITE_LOOKUP_POLICY.timeoutMs,
                          ),
                      },
                  );
        await ctx.runMutation(internal.producerCheck.close, {
            ...args,
            request,
            latencyMs: Date.now() - startedAt,
            outcome,
        });
        return null;
    },
});
