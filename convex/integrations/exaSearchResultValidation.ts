"use node";

import { validatePublicSourceUrl } from "@convex/domain/publicSourceUrl";

export async function validateExaSearchResults<
    SearchResult extends { canonicalUrl: string },
>(
    searchResults: ReadonlyArray<SearchResult>,
    resolveAddresses: (hostname: string) => Promise<ReadonlyArray<string>>,
    signal?: AbortSignal,
): Promise<{ searchResults: Array<SearchResult>; rejected: number }> {
    signal?.throwIfAborted();
    const validation = Promise.allSettled(
        searchResults.map(async (searchResult) => {
            const validated = await validatePublicSourceUrl(
                searchResult.canonicalUrl,
                resolveAddresses,
            );
            return {
                ...searchResult,
                canonicalUrl: validated.canonicalUrl,
            };
        }),
    );
    let onAbort: (() => void) | undefined;
    try {
        const results = await (signal
            ? Promise.race([
                  validation,
                  new Promise<never>((_resolve, reject) => {
                      onAbort = () => reject(signal.reason);
                      signal.addEventListener("abort", onAbort, { once: true });
                  }),
              ])
            : validation);
        return {
            searchResults: results.flatMap((result) =>
                result.status === "fulfilled" ? [result.value] : [],
            ),
            rejected: results.filter(({ status }) => status === "rejected")
                .length,
        };
    } finally {
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
}
