import {
    configuredExaHttpDiscovery,
    fetchExaSearch,
} from "@convex/integrations/exaSearchClient";
import { afterEach, assert, expect, test, vi } from "vitest";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

test("sends a metadata-only search using the HTTP request contract", async () => {
    const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(Response.json({ results: [] }));
    await fetchExaSearch("fixture-key", "ServiceNow pricing", {
        type: "auto",
        numResults: 4,
        contents: false,
        includeDomains: ["servicenow.com"],
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
        query: "ServiceNow pricing",
        type: "auto",
        numResults: 4,
        includeDomains: ["servicenow.com"],
    });
});

test("requests excerpts over HTTP only when the caller asks for them", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => Response.json({ results: [] }));
    const search = configuredExaHttpDiscovery();
    assert(search);
    await search("ServiceNow pricing", 4, { excerpts: true });
    await search("ServiceNow pricing", 4);
    const [asked, unasked] = fetch.mock.calls.map(([, init]) =>
        JSON.parse(String(init?.body)),
    );
    expect(asked.contents).toEqual({ highlights: { maxCharacters: 500 } });
    expect(unasked).not.toHaveProperty("contents");
});

test.each([
    ["a text", "A single highlight"],
    ["a list of numbers", [5]],
    ["a list mixing text and null", ["Good.", null]],
    ["an object", { first: "Part." }],
])("keeps a result whose highlights are %s, without an excerpt", async (_shape, highlights) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
            results: [
                {
                    id: "malformed",
                    url: "https://example.com/malformed",
                    highlights,
                },
                {
                    id: "sound",
                    url: "https://example.com/sound",
                    highlights: ["A sound part."],
                },
            ],
        }),
    );
    const search = configuredExaHttpDiscovery();
    assert(search);
    const batch = await search("bounded search", 4, { excerpts: true });
    expect(batch.rejected).toBe(0);
    expect(
        batch.searchResults.map(({ canonicalUrl, searchExcerpt }) => [
            canonicalUrl,
            searchExcerpt,
        ]),
    ).toEqual([
        ["https://example.com/malformed", undefined],
        ["https://example.com/sound", "A sound part."],
    ]);
});

test("aborts the underlying web search before a retry can begin", async () => {
    vi.useFakeTimers();
    let activeRequests = 0;
    let maximumActiveRequests = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
        activeRequests += 1;
        maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
        return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
                activeRequests -= 1;
                reject(new DOMException("Aborted", "AbortError"));
            });
        });
    });

    const request = fetchExaSearch("test-key", "ServiceNow sources", {
        type: "auto",
        numResults: 4,
        contents: false,
    });
    const rejection = expect(request).rejects.toMatchObject({
        name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(10_000);

    await rejection;
    expect(activeRequests).toBe(0);
    expect(maximumActiveRequests).toBe(1);
});

test("rejects an oversized search response before reading its body", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), {
        headers: { "content-length": String(16 * 1024 * 1024 + 1) },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    await expect(
        fetchExaSearch("fixture-key", "bounded search", {
            type: "auto",
            numResults: 4,
            contents: false,
        }),
    ).rejects.toMatchObject({ errorCode: "response_too_large" });
    expect(cancel).toHaveBeenCalledOnce();
});

test("a preparation deadline cancels an in-flight search without another request", async () => {
    const deadline = new AbortController();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(
        (_url, init) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () =>
                    reject(new DOMException("Aborted", "AbortError")),
                );
            }),
    );
    const pending = fetchExaSearch(
        "fixture-key",
        "bounded search",
        { type: "auto", numResults: 4, contents: false },
        deadline.signal,
    );
    const rejection = expect(pending).rejects.toMatchObject({
        name: "AbortError",
    });
    deadline.abort();
    await rejection;
    expect(fetch).toHaveBeenCalledOnce();
});

test("search-result validation releases a stalled DNS lookup when preparation is cancelled", async () => {
    const { validateExaSearchResults } = await import(
        "@convex/integrations/exaSearchResultValidation"
    );
    const cancellation = new AbortController();
    const resolve = vi.fn<() => Promise<string[]>>(() => new Promise(() => {}));
    const pending = validateExaSearchResults(
        [{ canonicalUrl: "https://example.com/source" }],
        resolve,
        cancellation.signal,
    );
    const rejection = expect(pending).rejects.toMatchObject({
        name: "AbortError",
    });
    cancellation.abort();
    await rejection;
    expect(resolve).toHaveBeenCalledOnce();
});

test.each([
    [408, true],
    [429, true],
    [503, true],
    [501, false],
    [520, false],
    [400, false],
])("marks a search refusal of HTTP %i as retryable: %s", async (status, retryable) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("refused", { status }),
    );
    await expect(
        fetchExaSearch("fixture-key", "bounded search", {
            type: "auto",
            numResults: 4,
            contents: false,
        }),
    ).rejects.toMatchObject({ code: `http_${status}`, retryable });
});
