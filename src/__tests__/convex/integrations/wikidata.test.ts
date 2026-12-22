import {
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
});
