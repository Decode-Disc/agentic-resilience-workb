import {
    type ExaCompanyCandidate,
    pickBestExaCompanyResult,
    resolveWebsiteUrl,
} from "@convex/integrations/websiteResolver";
import { describe, expect, it, vi } from "vitest";

describe("pickBestExaCompanyResult", () => {
    it("returns the result whose legal name best matches the entity name", () => {
        const candidates: ExaCompanyCandidate[] = [
            {
                url: "https://servicenow.com/",
                entityName: "ServiceNow",
            },
            {
                url: "https://servicenow.com/early-careers",
                entityName: "ServiceNow Early Careers",
            },
        ];

        expect(
            pickBestExaCompanyResult(candidates, {
                legalName: "ServiceNow, Inc.",
                ticker: "NOW",
            }),
        ).toEqual({
            url: "https://servicenow.com/",
            entityName: "ServiceNow",
        });
    });

    it("rejects aggregator/wikipedia results even when ranked first", () => {
        const candidates: ExaCompanyCandidate[] = [
            {
                url: "https://en.wikipedia.org/wiki/ServiceNow",
                entityName: "ServiceNow - Wikipedia",
            },
            {
                url: "https://www.crunchbase.com/organization/servicenow",
                entityName: "ServiceNow - Crunchbase",
            },
            {
                url: "https://servicenow.com/",
                entityName: "ServiceNow",
            },
        ];

        expect(
            pickBestExaCompanyResult(candidates, {
                legalName: "ServiceNow, Inc.",
                ticker: "NOW",
            }),
        ).toEqual({
            url: "https://servicenow.com/",
            entityName: "ServiceNow",
        });
    });

    it("prefers a root domain over a deep path with the same name", () => {
        const candidates: ExaCompanyCandidate[] = [
            {
                url: "https://acme.com/products",
                entityName: "Acme Products",
            },
            {
                url: "https://acme.com/",
                entityName: "Acme Holdings",
            },
        ];

        // Both share root domain; same legal-name token match. Root path
        // wins because it's the canonical homepage.
        expect(
            pickBestExaCompanyResult(candidates, {
                legalName: "Acme Holdings",
                ticker: "ACME",
            })?.url,
        ).toBe("https://acme.com/");
    });

    it("returns undefined when no candidate matches the legal name", () => {
        const candidates: ExaCompanyCandidate[] = [
            {
                url: "https://irrelevant.com/",
                entityName: "Unrelated Co",
            },
        ];

        expect(
            pickBestExaCompanyResult(candidates, {
                legalName: "Acme Holdings",
                ticker: "ACME",
            }),
        ).toBeUndefined();
    });

    it("returns undefined for an empty candidate list", () => {
        expect(
            pickBestExaCompanyResult([], {
                legalName: "Acme",
                ticker: "ACME",
            }),
        ).toBeUndefined();
    });

    it("does not confirm a regional root over the main site, in either order", () => {
        const company = { legalName: "NVIDIA Corporation", ticker: "NVDA" };
        const regional = { url: "https://nvidia.cn/", entityName: "NVIDIA" };
        const main = { url: "https://www.nvidia.com/", entityName: "NVIDIA" };

        expect(
            pickBestExaCompanyResult([regional, main], company),
        ).toBeUndefined();
        expect(
            pickBestExaCompanyResult([main, regional], company),
        ).toBeUndefined();
    });

    it("does not let a regional root outrank the main site's localized home page", () => {
        expect(
            pickBestExaCompanyResult(
                [
                    {
                        url: "https://www.nvidia.com/en-us/",
                        entityName: "NVIDIA",
                    },
                    { url: "https://nvidia.cn/", entityName: "NVIDIA" },
                ],
                { legalName: "NVIDIA Corporation", ticker: "NVDA" },
            ),
        ).toBeUndefined();
    });

    it("prefers the shortest path deterministically within one domain", () => {
        const company = { legalName: "Acme Holdings", ticker: "ACME" };
        const deep = { url: "https://acme.com/products", entityName: "Acme" };
        const root = { url: "https://acme.com/", entityName: "Acme" };

        expect(pickBestExaCompanyResult([deep, root], company)).toEqual(root);
        expect(pickBestExaCompanyResult([root, deep], company)).toEqual(root);
    });
});

describe("resolveWebsiteUrl", () => {
    const baseInput = {
        legalName: "ServiceNow, Inc.",
        ticker: "NOW",
        investorRelationsUrl: undefined,
    };

    it("returns the SEC IR url when the classifier accepts it, without calling exa", async () => {
        const exaSearch = vi.fn();
        const result = await resolveWebsiteUrl(
            { ...baseInput, investorRelationsUrl: "https://servicenow.com" },
            { exaSearch, classifyIr: (u) => u },
        );

        expect(result).toEqual({
            url: "https://servicenow.com",
            source: "sec_ir",
        });
        expect(exaSearch).not.toHaveBeenCalled();
    });

    it("falls back to Exa when the IR url is a vendor subdomain", async () => {
        const exaSearch = vi.fn(async () => [
            {
                url: "https://servicenow.com/",
                entityName: "ServiceNow",
            },
        ]);
        const result = await resolveWebsiteUrl(
            {
                ...baseInput,
                investorRelationsUrl: "https://investor.servicenow.com",
            },
            {
                exaSearch,
                classifyIr: (u) =>
                    u?.startsWith("https://investor.") ? undefined : u,
            },
        );

        expect(result).toEqual({
            url: "https://servicenow.com/",
            source: "exa",
        });
        expect(exaSearch).toHaveBeenCalledWith(
            expect.stringContaining("ServiceNow"),
        );
    });

    it("falls back to Exa when no IR url is set", async () => {
        const exaSearch = vi.fn(async () => [
            {
                url: "https://servicenow.com/",
                entityName: "ServiceNow",
            },
        ]);
        const result = await resolveWebsiteUrl(baseInput, {
            exaSearch,
            classifyIr: () => undefined,
        });

        expect(result).toEqual({
            url: "https://servicenow.com/",
            source: "exa",
        });
    });

    it("returns null when Exa returns no usable candidate", async () => {
        const exaSearch = vi.fn(async () => [
            {
                url: "https://en.wikipedia.org/wiki/ServiceNow",
                entityName: "ServiceNow - Wikipedia",
            },
        ]);
        const result = await resolveWebsiteUrl(baseInput, {
            exaSearch,
            classifyIr: () => undefined,
        });

        expect(result).toBeNull();
        expect(exaSearch).toHaveBeenCalledTimes(1);
    });

    it("returns null and does not throw when exa rejects", async () => {
        const exaSearch = vi.fn(async () => {
            throw new Error("Exa unauthorized");
        });
        const result = await resolveWebsiteUrl(baseInput, {
            exaSearch,
            classifyIr: () => undefined,
        });

        expect(result).toBeNull();
    });

    it("prefers the Wikidata main site over its regional variants without searching", async () => {
        const exaSearch = vi.fn();
        const result = await resolveWebsiteUrl(
            { ...baseInput, cik: "0001045810" },
            {
                exaSearch,
                classifyIr: () => undefined,
                wikidataWebsite: async () => ({
                    url: "https://www.nvidia.com/",
                }),
            },
        );

        expect(result).toEqual({
            url: "https://www.nvidia.com/",
            source: "wikidata",
        });
        expect(exaSearch).not.toHaveBeenCalled();
    });

    it("keeps a non-.com main site returned by Wikidata", async () => {
        const result = await resolveWebsiteUrl(
            {
                cik: "0001652044",
                legalName: "Alphabet Inc.",
                ticker: "GOOGL",
            },
            {
                exaSearch: vi.fn(),
                classifyIr: () => undefined,
                wikidataWebsite: async () => ({ url: "https://abc.xyz/" }),
            },
        );

        expect(result).toEqual({ url: "https://abc.xyz/", source: "wikidata" });
    });

    it("falls back to Exa when Wikidata is missing, failed or rate limited", async () => {
        const exaSearch = vi.fn(async () => [
            { url: "https://servicenow.com/", entityName: "ServiceNow" },
        ]);
        const input = { ...baseInput, cik: "0001373715" };

        await expect(
            resolveWebsiteUrl(input, {
                exaSearch,
                classifyIr: () => undefined,
                wikidataWebsite: async () => undefined,
            }),
        ).resolves.toEqual({
            url: "https://servicenow.com/",
            source: "exa",
        });
        await expect(
            resolveWebsiteUrl(input, {
                exaSearch,
                classifyIr: () => undefined,
                wikidataWebsite: async () => {
                    throw new Error("Wikidata 429");
                },
            }),
        ).resolves.toEqual({
            url: "https://servicenow.com/",
            source: "exa",
        });
    });

    it("does not confirm an ambiguous Exa result", async () => {
        const result = await resolveWebsiteUrl(
            { ...baseInput, cik: "0001045810" },
            {
                exaSearch: async () => [
                    { url: "https://nvidia.cn/", entityName: "NVIDIA" },
                    { url: "https://www.nvidia.com/", entityName: "NVIDIA" },
                ],
                classifyIr: () => undefined,
                wikidataWebsite: async () => undefined,
            },
        );

        expect(result).toBeNull();
    });
});
