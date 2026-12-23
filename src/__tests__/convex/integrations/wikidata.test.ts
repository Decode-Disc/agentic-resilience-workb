import {
    lookupProducerOfficialSites,
    lookupWikidataWebsite,
    parseWikidataOfficialWebsites,
    selectWikidataOfficialWebsite,
} from "@convex/integrations/wikidata";
import { WIKIDATA_RESPONSE_MAX_BYTES } from "@convex/resourcePolicy";
import { describe, expect, it, vi } from "vitest";

function p856(
    url: string,
    rank?: "preferred" | "normal" | "deprecated",
    language?: string,
) {
    return {
        mainsnak: { datavalue: { value: url } },
        ...(rank ? { rank } : {}),
        ...(language
            ? {
                  qualifiers: {
                      P407: [{ datavalue: { value: { id: language } } }],
                  },
              }
            : {}),
    };
}

describe("parseWikidataOfficialWebsites", () => {
    it("reads the URL, rank and P407 language qualifier of each P856 claim", () => {
        expect(
            parseWikidataOfficialWebsites({
                claims: {
                    P856: [
                        p856("https://www.nvidia.com/", "preferred"),
                        p856("https://www.nvidia.com/zh-tw/", "normal", "Q188"),
                        p856("https://old.example/", "deprecated"),
                    ],
                },
            }),
        ).toEqual([
            { url: "https://www.nvidia.com/", rank: "preferred" },
            {
                url: "https://www.nvidia.com/zh-tw/",
                rank: "normal",
                languageOfWork: "Q188",
            },
        ]);
    });

    it("returns nothing for a malformed payload", () => {
        expect(parseWikidataOfficialWebsites(null)).toEqual([]);
        expect(
            parseWikidataOfficialWebsites({ claims: { P856: [{}] } }),
        ).toEqual([]);
    });
});

describe("selectWikidataOfficialWebsite", () => {
    it("takes the preferred value over regional normal variants and keeps their hosts", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://www.nvidia.com/", rank: "preferred" },
                {
                    url: "https://www.nvidia.com/zh-tw/",
                    rank: "normal",
                    languageOfWork: "Q188",
                },
                {
                    url: "https://www.nvidia.cn/",
                    rank: "normal",
                    languageOfWork: "Q150",
                },
            ]),
        ).toEqual({
            kind: "resolved",
            url: "https://www.nvidia.com/",
            additionalWebsiteHosts: ["nvidia.cn"],
        });
    });

    it("normalizes and deduplicates the other official hosts without the main host", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://www.nvidia.com/", rank: "preferred" },
                { url: "https://nvidia.cn/", rank: "normal" },
                { url: "https://WWW.nvidia.cn/zh-cn/", rank: "normal" },
                { url: "https://www.nvidia.com/zh-tw/", rank: "normal" },
            ]),
        ).toEqual({
            kind: "resolved",
            url: "https://www.nvidia.com/",
            additionalWebsiteHosts: ["nvidia.cn"],
        });
    });

    it("keeps only same-brand official hosts and drops unrelated or aggregator domains", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://www.nvidia.com/", rank: "preferred" },
                { url: "https://www.nvidia.cn/", rank: "normal" },
                { url: "https://www.example.org/", rank: "normal" },
                { url: "https://www.reuters.com/technology/", rank: "normal" },
            ]),
        ).toEqual({
            kind: "resolved",
            url: "https://www.nvidia.com/",
            additionalWebsiteHosts: ["nvidia.cn"],
        });
    });

    it("keeps a same-brand host under a multi-part country suffix", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://www.nvidia.com/", rank: "preferred" },
                { url: "https://www.nvidia.co.jp/", rank: "normal" },
            ]),
        ).toEqual({
            kind: "resolved",
            url: "https://www.nvidia.com/",
            additionalWebsiteHosts: ["nvidia.co.jp"],
        });
    });

    it("never keeps a same-brand host whose registrable domain is an aggregator", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://www.reuters.com/", rank: "preferred" },
                { url: "https://news.reuters.com/", rank: "normal" },
            ]),
        ).toEqual({
            kind: "resolved",
            url: "https://www.reuters.com/",
        });
    });

    it("uses the public suffix list for same-brand regional hosts", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://www.nvidia.com/", rank: "preferred" },
                { url: "https://www.nvidia.co.jp/", rank: "normal" },
                { url: "https://www.nvidia.com.au/", rank: "normal" },
                { url: "https://nvidia.gob.mx/", rank: "normal" },
                { url: "https://nvidia.github.io/", rank: "normal" },
            ]),
        ).toEqual({
            kind: "resolved",
            url: "https://www.nvidia.com/",
            additionalWebsiteHosts: [
                "nvidia.co.jp",
                "nvidia.com.au",
                "nvidia.gob.mx",
            ],
        });
    });

    it("takes a single value even when it carries a language qualifier", () => {
        expect(
            selectWikidataOfficialWebsite([
                {
                    url: "https://www.meta.com/",
                    rank: "normal",
                    languageOfWork: "Q1860",
                },
            ]),
        ).toEqual({ kind: "resolved", url: "https://www.meta.com/" });
    });

    it("takes the only unqualified value among several normal values", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://www.example.com/", rank: "normal" },
                {
                    url: "https://www.example.com/zh/",
                    rank: "normal",
                    languageOfWork: "Q150",
                },
            ]),
        ).toEqual({ kind: "resolved", url: "https://www.example.com/" });
    });

    it("is ambiguous when several unqualified values remain", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "https://example.com/", rank: "normal" },
                { url: "https://example.org/", rank: "normal" },
            ]),
        ).toEqual({ kind: "ambiguous" });
    });

    it("discards values that are not public HTTPS addresses", () => {
        expect(
            selectWikidataOfficialWebsite([
                { url: "http://example.com/", rank: "preferred" },
                { url: "https://user:secret@example.com/", rank: "normal" },
            ]),
        ).toEqual({ kind: "missing" });
    });
});

describe("lookupWikidataWebsite", () => {
    it("resolves through the CIK search and the P856 claims", async () => {
        const fetch = vi.fn(async (url: string) =>
            url.includes("wbgetclaims")
                ? Response.json({
                      claims: {
                          P856: [
                              p856("https://www.nvidia.com/", "preferred"),
                              p856("https://www.nvidia.cn/", "normal", "Q150"),
                          ],
                      },
                  })
                : Response.json({ query: { search: [{ title: "Q182477" }] } }),
        );

        await expect(
            lookupWikidataWebsite("1045810", { fetch }),
        ).resolves.toEqual({
            kind: "resolved",
            url: "https://www.nvidia.com/",
            additionalWebsiteHosts: ["nvidia.cn"],
        });
        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining("haswbstatement%3AP5531%3D0001045810"),
            expect.anything(),
        );
    });

    it("reports a rate limit instead of throwing", async () => {
        const fetch = vi.fn(async () => new Response("", { status: 429 }));

        await expect(
            lookupWikidataWebsite("1045810", { fetch }),
        ).resolves.toEqual({ kind: "failed", errorCode: "rate_limited" });
    });

    it("stops reading a response body past the byte bound", async () => {
        let cancelled = false;
        let pulls = 0;
        const chunk = new Uint8Array(1024).fill(0x78);
        const totalChunks =
            Math.ceil(WIKIDATA_RESPONSE_MAX_BYTES / chunk.byteLength) + 100;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulls += 1;
                if (pulls > totalChunks) {
                    controller.close();
                    return;
                }
                controller.enqueue(chunk);
            },
            cancel() {
                cancelled = true;
            },
        });
        const fetch = vi.fn(async () => new Response(body));

        await expect(
            lookupWikidataWebsite("1045810", { fetch }),
        ).resolves.toEqual({ kind: "failed", errorCode: "response_too_large" });
        expect(cancelled).toBe(true);
        expect(pulls).toBeLessThan(totalChunks);
    });

    it("reports a missing entity without fetching claims", async () => {
        const fetch = vi.fn(async () =>
            Response.json({ query: { search: [] } }),
        );

        await expect(
            lookupWikidataWebsite("1045810", { fetch }),
        ).resolves.toEqual({ kind: "missing" });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it.each([
        ["ratelimited", "rate_limited"],
        ["maxlag", "rate_limited"],
        ["internal_api_error", "api_internal_api_error"],
    ])("reads an HTTP 200 %s error object as a failure", async (code, errorCode) => {
        const fetch = vi.fn(async () => Response.json({ error: { code } }));

        await expect(
            lookupWikidataWebsite("1045810", { fetch }),
        ).resolves.toEqual({ kind: "failed", errorCode });
    });
});

type Candidate = { id: string; label?: string; alias?: string[] };

function publisher(id: string, rank = "normal") {
    return { mainsnak: { datavalue: { value: { id } } }, rank };
}

/** The Action API as the producer lookup reads it: search, claims, search. */
function actionApi(data: {
    candidates?: Candidate[];
    claims?: Record<string, { P856?: unknown[]; P123?: unknown[] }>;
    published?: string[];
}) {
    return vi.fn(async (url: string, _init?: unknown) => {
        const params = new URL(url).searchParams;
        if (params.get("action") === "wbgetclaims") {
            const property = params.get("property") as "P856" | "P123";
            const values =
                data.claims?.[params.get("entity") ?? ""]?.[property];
            return Response.json({
                claims: values ? { [property]: values } : {},
            });
        }
        if (params.get("list") === "search")
            return Response.json({
                batchcomplete: true,
                query: {
                    search: (data.published ?? []).map((title) => ({ title })),
                },
            });
        const pages = (data.candidates ?? []).map(({ id, label, alias }) => ({
            title: id,
            entityterms: {
                ...(label ? { label: [label] } : {}),
                ...(alias ? { alias } : {}),
            },
        }));
        return Response.json({
            batchcomplete: true,
            ...(pages.length > 0 ? { query: { pages } } : {}),
        });
    });
}

function sent(fetch: ReturnType<typeof actionApi>) {
    return fetch.mock.calls.map(([url]) => new URL(url).searchParams);
}

async function searchedTerms(name: string) {
    const fetch = actionApi({});
    await lookupProducerOfficialSites(name, "harbor-ledger.example", { fetch });
    return sent(fetch)[0]?.get("gsrsearch");
}

describe("lookupProducerOfficialSites", () => {
    it("finds an item by its alias through full-text search, then reads its websites", async () => {
        const fetch = actionApi({
            candidates: [
                {
                    id: "Q11",
                    label: "Ledger Office",
                    alias: ["Harbor Ledger"],
                },
                { id: "Q12", label: "Harbor Ledger Weekly" },
            ],
            claims: {
                Q11: {
                    P856: [
                        p856("https://www.harbor-ledger.example/"),
                        p856("https://old.example/", "deprecated"),
                    ],
                },
            },
        });
        const signal = AbortSignal.timeout(5_000);

        await expect(
            lookupProducerOfficialSites(
                "The Harbor Ledger",
                "www.news.harbor-ledger.example",
                { fetch, signal },
            ),
        ).resolves.toEqual({
            kind: "found",
            sites: [
                { itemId: "Q11", url: "https://www.harbor-ledger.example/" },
            ],
        });
        for (const [url, init] of fetch.mock.calls) {
            expect(url.startsWith("https://www.wikidata.org/w/api.php?")).toBe(
                true,
            );
            expect(init).toMatchObject({
                signal,
                headers: {
                    "User-Agent":
                        "AgenticResilienceWorkbench/1.0 (+https://github.com/Decode-Disc/agentic-resilience-workb)",
                },
            });
        }
        const [search, claims, published, ...rest] = sent(fetch);
        expect(Object.fromEntries(search ?? [])).toEqual({
            action: "query",
            generator: "search",
            gsrsearch: "The Harbor Ledger haswbstatement:P856",
            gsrnamespace: "0",
            gsrlimit: "50",
            prop: "entityterms",
            wbetterms: "label|alias",
            wbetlanguage: "en",
            format: "json",
            formatversion: "2",
        });
        expect(claims?.get("entity")).toBe("Q11");
        expect(published?.get("list")).toBe("search");
        expect(rest).toEqual([]);
    });

    it("keeps every item whose label or alias is the name, ignoring case and a leading The", async () => {
        const fetch = actionApi({
            candidates: [
                { id: "Q11", label: "the ledger" },
                { id: "Q12", alias: ["Wire", "LEDGER"] },
                { id: "Q13", label: "Ledger Wire" },
            ],
            claims: {
                Q11: { P856: [p856("https://ledger.example/")] },
                Q12: { P856: [p856("https://other-ledger.example/")] },
                Q13: { P856: [p856("https://ledger-wire.example/")] },
            },
        });

        await expect(
            lookupProducerOfficialSites("The Ledger", "192.0.2.4", { fetch }),
        ).resolves.toEqual({
            kind: "found",
            sites: [
                { itemId: "Q11", url: "https://ledger.example/" },
                { itemId: "Q12", url: "https://other-ledger.example/" },
            ],
        });
        // No registrable domain: no publisher search.
        expect(sent(fetch).map((params) => params.get("entity"))).toEqual([
            null,
            "Q11",
            "Q12",
        ]);
    });

    it.each([
        "U.S. Department of Justice",
        "AT&T",
        "Agence France-Presse",
        "Yahoo! Finance",
    ])("searches %s unaltered", async (name) => {
        await expect(searchedTerms(name)).resolves.toBe(
            `${name} haswbstatement:P856`,
        );
    });

    it("keeps an untrusted name from adding search operators", async () => {
        await expect(
            searchedTerms(
                '-"Ledger" OR !haswbstatement:P31=Q5|wire~ NOT \\* ? && --x',
            ),
        ).resolves.toBe(
            "Ledger or haswbstatement P31=Q5 wire not x haswbstatement:P856",
        );
    });

    it.each([
        " \n ",
        '"*" - ~',
    ])("asks nothing for a name without words: %j", async (name) => {
        const fetch = actionApi({});

        await expect(
            lookupProducerOfficialSites(name, "nobody.example", { fetch }),
        ).resolves.toEqual({ kind: "none" });
        expect(fetch).not.toHaveBeenCalled();
    });

    it("adds the root sites of the document's domain published by the one kept organization", async () => {
        const fetch = actionApi({
            candidates: [{ id: "Q11", label: "Ledger" }],
            published: ["Q21", "Q22"],
            claims: {
                Q21: { P856: [p856("https://WWW.ledger.co.uk/")] },
                Q22: {
                    P856: [
                        p856("https://app.ledger.co.uk/"),
                        p856("https://ledger.co.uk/journal"),
                        p856("http://ledger.co.uk", "deprecated"),
                    ],
                },
            },
        });

        await expect(
            lookupProducerOfficialSites("Ledger", "news.ledger.co.uk", {
                fetch,
            }),
        ).resolves.toEqual({
            kind: "found",
            sites: [{ itemId: "Q11", url: "https://WWW.ledger.co.uk/" }],
        });
        const search = sent(fetch).find(
            (params) => params.get("list") === "search",
        );
        expect(search?.get("srsearch")).toBe(
            `haswbstatement:P123=Q11 haswbstatement:${[
                "http://ledger.co.uk",
                "http://ledger.co.uk/",
                "http://www.ledger.co.uk",
                "http://www.ledger.co.uk/",
                "https://ledger.co.uk",
                "https://ledger.co.uk/",
                "https://www.ledger.co.uk",
                "https://www.ledger.co.uk/",
            ]
                .map((url) => `P856=${url}`)
                .join("|")}`,
        );
        expect(search?.get("srlimit")).toBe("50");
        // One kept organization: the search already says who published.
        expect(
            sent(fetch).map((params) => params.get("property")),
        ).not.toContain("P123");
    });

    it("attributes a published site by its own publisher when several organizations are kept", async () => {
        const fetch = actionApi({
            candidates: [
                { id: "Q11", label: "Ledger" },
                { id: "Q12", label: "Ledger" },
            ],
            published: ["Q21"],
            claims: {
                Q21: {
                    P856: [p856("https://ledger.example")],
                    P123: [
                        publisher("Q12"),
                        publisher("Q11", "deprecated"),
                        publisher("Q99"),
                    ],
                },
            },
        });

        await expect(
            lookupProducerOfficialSites("Ledger", "ledger.example", { fetch }),
        ).resolves.toEqual({
            kind: "found",
            sites: [{ itemId: "Q12", url: "https://ledger.example" }],
        });
        expect(
            sent(fetch)
                .find((params) => params.get("list") === "search")
                ?.get("srsearch"),
        ).toMatch(/^haswbstatement:P123=Q11\|P123=Q12 /);
    });

    it("asks only for candidates when no item has the name", async () => {
        const fetch = actionApi({});

        await expect(
            lookupProducerOfficialSites("Nobody", "nobody.example", { fetch }),
        ).resolves.toEqual({ kind: "none" });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it.each([
        1, 2, 3, 4,
    ])("fails the whole lookup, never a partial list, when request %i is refused", async (refused) => {
        const api = actionApi({
            candidates: [
                { id: "Q11", label: "Ledger" },
                { id: "Q12", label: "Ledger" },
            ],
            claims: { Q11: { P856: [p856("https://ledger.example/")] } },
            published: ["Q21"],
        });
        let requests = 0;
        const fetch = vi.fn(async (url: string) => {
            requests += 1;
            return requests === refused
                ? new Response("", {
                      status: 429,
                      headers: { "Retry-After": "17" },
                  })
                : api(url);
        });

        await expect(
            lookupProducerOfficialSites("Ledger", "ledger.example", { fetch }),
        ).resolves.toEqual({
            kind: "failed",
            errorCode: "rate_limited",
            retryAfter: "17",
        });
        expect(fetch).toHaveBeenCalledTimes(refused);
    });

    it.each([
        ["ratelimited", "rate_limited"],
        ["maxlag", "rate_limited"],
        ["cirrussearch-too-busy-error", "api_cirrussearch-too-busy-error"],
    ])("reads an HTTP 200 %s error object as a failure", async (code, errorCode) => {
        const fetch = vi.fn(async () =>
            Response.json(
                { error: { code } },
                { headers: { "Retry-After": "5" } },
            ),
        );

        await expect(
            lookupProducerOfficialSites("Ledger", "ledger.example", { fetch }),
        ).resolves.toEqual({
            kind: "failed",
            errorCode,
            ...(errorCode === "rate_limited" ? { retryAfter: "5" } : {}),
        });
    });

    it.each([
        ["with", { "Retry-After": "17" }, { retryAfter: "17" }],
        ["without", {}, {}],
    ] as const)("distinguishes a rate limit %s Retry-After", async (_label, headers, extra) => {
        const fetch = vi.fn(
            async () => new Response("", { status: 429, headers }),
        );

        await expect(
            lookupProducerOfficialSites("Ledger", "ledger.example", {
                fetch,
            }),
        ).resolves.toEqual({
            kind: "failed",
            errorCode: "rate_limited",
            ...extra,
        });
    });

    it.each([
        [
            "oversized",
            "x".repeat(WIKIDATA_RESPONSE_MAX_BYTES + 1),
            "response_too_large",
        ],
        ["not JSON", "<html>", "invalid_response"],
        ["without results", "{}", "invalid_response"],
    ])("fails a response that is %s", async (_label, body, errorCode) => {
        const fetch = vi.fn(async () => new Response(body));

        await expect(
            lookupProducerOfficialSites("Ledger", "ledger.example", { fetch }),
        ).resolves.toEqual({ kind: "failed", errorCode });
    });
});
