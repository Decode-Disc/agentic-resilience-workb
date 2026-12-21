import { vi } from "vitest";

/**
 * Answers the Wikidata lookup offline. The default answer is a deterministic
 * "no entity for this CIK", so a preflight never depends on the offline
 * network guard to produce a provider outcome.
 */
export function simulateWikidata(
    responseFor: (url: string) => Response | undefined = () =>
        Response.json({ query: { search: [] } }),
) {
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (!url.startsWith("https://www.wikidata.org/"))
                throw new Error(`Unexpected network request in test: ${url}`);
            return responseFor(url) ?? new Response("", { status: 404 });
        }),
    );
}
