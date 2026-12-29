import { createExaDiscoveryAdapter } from "@convex/integrations/exa";
import { validateExaSearchResults } from "@convex/integrations/exaSearchResultValidation";
import { expect, test, vi } from "vitest";

test("requests metadata-only Exa results", async () => {
    const search = vi.fn(async () => ({
        requestId: "request-1",
        searchTime: 37,
        costDollars: { total: 0.002 },
        results: [
            {
                id: "exa-1",
                url: "https://example.com/analysis",
                title: "Independent analysis",
                publishedDate: "2026-06-01T00:00:00.000Z",
            },
        ],
    }));
    const adapter = createExaDiscoveryAdapter({ search });

    await expect(adapter.search("CCC workflow control", 4)).resolves.toEqual({
        searchResults: [
            {
                canonicalUrl: "https://example.com/analysis",
                title: "Independent analysis",
                publishedAt: Date.parse("2026-06-01T00:00:00.000Z"),
                publishedDate: {
                    value: "2026-06-01",
                    precision: "day",
                    kind: "publication",
                    origin: {
                        kind: "metadata",
                        label: "Exa search publishedDate",
                        raw: "2026-06-01T00:00:00.000Z",
                    },
                },
                providerReference: "exa-1",
                providerResultPosition: 0,
            },
        ],
        rejected: 0,
        searchTime: 37,
        costDollars: 0.002,
    });
    expect(search).toHaveBeenCalledWith("CCC workflow control", {
        type: "auto",
        numResults: 4,
        contents: false,
    });
});

test("preserves contents: false when domain filters are supplied", async () => {
    const search = vi.fn(async () => ({
        results: [],
    }));
    const adapter = createExaDiscoveryAdapter({ search });
    await adapter.search("CCC query", 5, {
        includeDomains: ["example.com", "sec.gov"],
    });
    expect(search).toHaveBeenCalledWith("CCC query", {
        type: "auto",
        numResults: 5,
        contents: false,
        includeDomains: ["example.com", "sec.gov"],
    });
});

test.each([
    {
        case: "several parts",
        highlights: ["First  part.\n", " \t ", "Second part."],
        searchExcerpt: "First part. … Second part.",
    },
    {
        // Two UTF-16 units each: a cut by unit would keep 250 of them.
        case: "600 characters outside the basic plane",
        highlights: ["🦉".repeat(600)],
        searchExcerpt: "🦉".repeat(500),
    },
    {
        case: "characters that show nothing or reorder the text",
        highlights: ["Rev\u0007enue \u200b\u202eup\ufeff", "\u200b\u2060"],
        searchExcerpt: "Rev enue up",
    },
    { case: "an empty list", highlights: [], searchExcerpt: undefined },
    { case: "only blanks", highlights: [" ", "\n"], searchExcerpt: undefined },
    { case: "no highlights", highlights: undefined, searchExcerpt: undefined },
])("keeps a result with a bounded excerpt or without one: $case", async ({
    highlights,
    searchExcerpt,
}) => {
    const adapter = createExaDiscoveryAdapter({
        search: async () => ({
            results: [
                {
                    id: "lead",
                    url: "https://example.com/article",
                    title: "Article",
                    highlights,
                },
            ],
        }),
    });
    const { searchResults } = await adapter.search("Article", 1, {
        excerpts: true,
    });
    expect(searchResults).toHaveLength(1);
    expect(searchResults[0]?.searchExcerpt).toBe(searchExcerpt);
});

test("attaches no excerpt that the caller did not ask for", async () => {
    const adapter = createExaDiscoveryAdapter({
        search: async () => ({
            results: [
                {
                    id: "lead",
                    url: "https://example.com/article",
                    title: "Article",
                    highlights: ["Unasked text."],
                },
            ],
        }),
    });
    const { searchResults } = await adapter.search("Article", 1);
    expect(searchResults[0]).not.toHaveProperty("searchExcerpt");
});

test("keeps valid results when another Exa URL is invalid", async () => {
    const adapter = createExaDiscoveryAdapter({
        search: vi.fn(async () => ({
            results: [
                {
                    id: "valid",
                    url: "https://example.com/valid",
                    title: "Valid result",
                },
                {
                    id: "unsafe",
                    url: "http://example.com/unsafe",
                    title: "Unsafe result",
                },
            ],
        })),
    });

    await expect(adapter.search("mixed provider result", 2)).resolves.toEqual({
        searchResults: [
            {
                canonicalUrl: "https://example.com/valid",
                title: "Valid result",
                publishedAt: undefined,
                providerReference: "valid",
                providerResultPosition: 0,
            },
        ],
        rejected: 1,
        searchTime: undefined,
        costDollars: undefined,
    });
});

test("rejects provider URLs resolving to a private network", async () => {
    await expect(
        validateExaSearchResults(
            [
                {
                    canonicalUrl: "https://private.example/report",
                    title: "Private destination",
                    providerReference: "private",
                },
            ],
            async () => ["10.0.0.1"],
        ),
    ).resolves.toEqual({ searchResults: [], rejected: 1 });
});

test.each([
    "2026-02-30",
    "2026-01-01T00:00:00",
])("an invalid search date leaves the search result undated: %s", async (publishedDate) => {
    const adapter = createExaDiscoveryAdapter({
        search: async () => ({
            results: [
                {
                    id: "lead",
                    url: "https://example.com/article",
                    title: "Article",
                    publishedDate,
                },
            ],
        }),
    });
    const { searchResults } = await adapter.search("Article", 1);
    expect(searchResults).toHaveLength(1);
    expect(searchResults[0]?.publishedAt).toBeUndefined();
    expect(searchResults[0]?.publishedDate).toBeUndefined();
});
