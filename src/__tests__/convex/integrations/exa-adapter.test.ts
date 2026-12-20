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
                    value: "2026-06-01T00:00:00.000Z",
                    precision: "instant",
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
    await adapter.search("CCC query", 5, ["example.com", "sec.gov"]);
    expect(search).toHaveBeenCalledWith("CCC query", {
        type: "auto",
        numResults: 5,
        contents: false,
        includeDomains: ["example.com", "sec.gov"],
    });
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
