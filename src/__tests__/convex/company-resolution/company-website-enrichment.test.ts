import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { withWebsiteTimeout } from "@convex/companyResolution";
import { WEBSITE_RESOLVER_VERSION } from "@convex/integrations/websiteResolver";
import { COMPANY_WEBSITE_CACHE_TTL_MS } from "@convex/resourcePolicy";
import schema from "@convex/schema";
import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { simulateWikidata } from "@/__tests__/setup/wikidata";

const { exaSearch } = vi.hoisted(() => ({ exaSearch: vi.fn() }));

vi.mock("exa-js", () => ({
    default: class MockExa {
        search(...args: unknown[]) {
            return exaSearch(...args);
        }
    },
}));

const modules = import.meta.glob("/convex/**/*.ts");
const searchCompanies = makeFunctionReference<
    "action",
    { query: string },
    Array<{ cik: string; websiteUrl?: string }>
>("companyResolutionActions:search");
const preflightCompany = makeFunctionReference<
    "action",
    { cik: string },
    { company: { cik: string; websiteUrl?: string } }
>("companyResolutionActions:preflight");
const knownWebsites = makeFunctionReference<
    "query",
    { ciks: string[] },
    Array<{ cik: string; websiteUrl: string }>
>("companyResolution:knownWebsites");
const originalSecUserAgent = process.env.SEC_USER_AGENT;
const originalExaApiKey = process.env.EXA_API_KEY;

afterEach(() => {
    exaSearch.mockReset();
    vi.unstubAllGlobals();
    if (originalSecUserAgent === undefined) {
        delete process.env.SEC_USER_AGENT;
    } else {
        process.env.SEC_USER_AGENT = originalSecUserAgent;
    }
    if (originalExaApiKey === undefined) {
        delete process.env.EXA_API_KEY;
    } else {
        process.env.EXA_API_KEY = originalExaApiKey;
    }
    vi.useRealTimers();
});

async function createSession(t: ReturnType<typeof convexTest>) {
    const userId = await t.run((ctx) =>
        ctx.db.insert("users", { isAnonymous: true }),
    );
    return t.withIdentity({ subject: `${userId}|website-enrichment` });
}

function mockSecCompanyIndex() {
    simulatePublisher(
        vi.fn(async (input: string | URL | Request) => {
            if (
                String(input).endsWith("/files/company_tickers_exchange.json")
            ) {
                return new Response(
                    JSON.stringify({
                        fields: ["cik", "name", "ticker", "exchange"],
                        data: [
                            [
                                1818201,
                                "CCC Intelligent Solutions Holdings Inc.",
                                "CCCS",
                                "Nasdaq",
                            ],
                        ],
                    }),
                    { headers: { "content-type": "application/json" } },
                );
            }
            return new Response(
                JSON.stringify({
                    cik: "0001818201",
                    name: "CCC Intelligent Solutions Holdings Inc.",
                    tickers: ["CCCS"],
                    exchanges: ["Nasdaq"],
                    filings: { recent: { accessionNumber: ["0001"] } },
                }),
                { headers: { "content-type": "application/json" } },
            );
        }),
    );
}

test("checks the paid-work switch before Exa website enrichment", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);
    await t.run((ctx) =>
        ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: 1,
        }),
    );

    await expect(
        session.action(searchCompanies, { query: "CCCS" }),
    ).resolves.toEqual([expect.objectContaining({ cik: "1818201" })]);
    expect(exaSearch).not.toHaveBeenCalled();
});

test("search answers from the SEC list alone; the known website is read separately, without Exa", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    await t.run((ctx) =>
        ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCCS",
            exchange: "NASDAQ",
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "exa",
            websiteResolvedAt: Date.now(),
            websiteResolverVersion: WEBSITE_RESOLVER_VERSION,
            canonicalizedAt: 1,
        }),
    );
    const session = await createSession(t);

    const [result] = await session.action(searchCompanies, { query: "CCCS" });
    expect(result?.cik).toBe("1818201");
    expect(result?.websiteUrl).toBeUndefined();
    await expect(
        session.query(knownWebsites, { ciks: ["1818201", "1373715"] }),
    ).resolves.toEqual([
        { cik: "1818201", websiteUrl: "https://www.cccis.com/" },
    ]);
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            cik: "1818201",
            websiteUrl: "https://www.cccis.com/",
        },
    });
    expect(exaSearch).not.toHaveBeenCalled();
});

test("known websites need a session and a bounded list of valid CIKs", async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    await t.run((ctx) =>
        ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCCS",
            exchange: "NASDAQ",
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "exa",
            websiteResolvedAt: Date.now(),
            canonicalizedAt: 1,
        }),
    );

    await expect(t.query(knownWebsites, { ciks: ["1818201"] })).rejects.toThrow(
        "Not authenticated",
    );
    const session = await createSession(t);
    await expect(
        session.query(knownWebsites, { ciks: ["not-a-cik"] }),
    ).rejects.toThrow();
    await expect(
        session.query(knownWebsites, {
            ciks: Array.from({ length: 41 }, (_, index) => String(index + 1)),
        }),
    ).rejects.toThrow();
});

test("does not call Exa during search for uncached companies to preserve Exa rate limits", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    const results = await session.action(searchCompanies, { query: "CCCS" });
    expect(results).toEqual([
        expect.objectContaining({
            cik: "1818201",
        }),
    ]);
    expect(results[0]?.websiteUrl).toBeUndefined();
    expect(exaSearch).not.toHaveBeenCalled();
});

test("keeps a stale cached website when Exa refresh fails during preflight", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    exaSearch.mockRejectedValue(new Error("Temporary Exa failure"));
    simulateWikidata();
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    await t.run((ctx) =>
        ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCCS",
            exchange: "NASDAQ",
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "exa",
            websiteResolvedAt: Date.now() - 31 * 24 * 60 * 60 * 1_000,
            canonicalizedAt: 1,
        }),
    );
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: { websiteUrl: "https://www.cccis.com/" },
    });
    expect(exaSearch).toHaveBeenCalledOnce();
    await expect(
        t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .filter((query) => query.eq(query.field("service"), "exa"))
                .collect(),
        ),
    ).resolves.toEqual([
        expect.objectContaining({
            service: "exa",
            status: "failed",
            errorCode: "Error",
        }),
    ]);
});

test("persists a partial Exa website result on preflight and replays it from the CIK cache on subsequent preflight and search", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    exaSearch.mockResolvedValue({
        results: [
            {
                id: "valid",
                url: "https://www.cccis.com/",
                title: "CCC Intelligent Solutions",
                entities: [
                    {
                        type: "company",
                        properties: {
                            name: "CCC Intelligent Solutions Holdings Inc.",
                        },
                    },
                ],
            },
            {
                id: "invalid",
                url: "http://invalid.example/",
                title: "Invalid",
            },
        ],
        searchTime: 19,
        costDollars: { total: 0.001 },
    });
    simulateWikidata();
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: { websiteUrl: "https://www.cccis.com/" },
    });
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: { websiteUrl: "https://www.cccis.com/" },
    });
    await expect(
        session.query(knownWebsites, { ciks: ["1818201"] }),
    ).resolves.toEqual([
        { cik: "1818201", websiteUrl: "https://www.cccis.com/" },
    ]);
    expect(exaSearch).toHaveBeenCalledOnce();
    await expect(
        t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .filter((query) => query.eq(query.field("service"), "exa"))
                .collect(),
        ),
    ).resolves.toEqual([
        expect.objectContaining({
            status: "partial",
            usage: { accepted: 1, rejected: 1, searchTime: 19 },
            reportedCost: 0.001,
        }),
    ]);
    await expect(
        t.run((ctx) =>
            ctx.db
                .query("companies")
                .withIndex("by_cik", (query) => query.eq("cik", "1818201"))
                .unique(),
        ),
    ).resolves.toMatchObject({
        websiteUrl: "https://www.cccis.com/",
        websiteUrlSource: "exa",
        websiteResolvedAt: expect.any(Number),
    });
});

test("persists the Wikidata main site and its provider call instead of searching", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata((url) =>
        url.includes("wbgetclaims")
            ? Response.json({
                  claims: {
                      P856: [
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/",
                                  },
                              },
                              rank: "preferred",
                          },
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/zh-tw/",
                                  },
                              },
                              rank: "normal",
                              qualifiers: {
                                  P407: [
                                      {
                                          datavalue: {
                                              value: { id: "Q1860" },
                                          },
                                      },
                                  ],
                              },
                          },
                      ],
                  },
              })
            : Response.json({ query: { search: [{ title: "Q1" }] } }),
    );
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "wikidata",
        },
    });
    expect(exaSearch).not.toHaveBeenCalled();
    await expect(
        t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .filter((query) => query.eq(query.field("service"), "wikidata"))
                .collect(),
        ),
    ).resolves.toEqual([
        expect.objectContaining({
            service: "wikidata",
            operation: "resolve_company_website",
            status: "succeeded",
        }),
    ]);
    await expect(
        t.run((ctx) =>
            ctx.db
                .query("companies")
                .withIndex("by_cik", (query) => query.eq("cik", "1818201"))
                .unique(),
        ),
    ).resolves.toMatchObject({
        websiteUrl: "https://www.cccis.com/",
        websiteUrlSource: "wikidata",
    });
});

test("persists the regional official hosts Wikidata lists beside the main website", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata((url) =>
        url.includes("wbgetclaims")
            ? Response.json({
                  claims: {
                      P856: [
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/",
                                  },
                              },
                              rank: "preferred",
                          },
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.cn/",
                                  },
                              },
                              rank: "normal",
                          },
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/zh-tw/",
                                  },
                              },
                              rank: "normal",
                          },
                      ],
                  },
              })
            : Response.json({ query: { search: [{ title: "Q1" }] } }),
    );
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "wikidata",
            additionalWebsiteHosts: ["cccis.cn"],
        },
    });
    expect(exaSearch).not.toHaveBeenCalled();
    await expect(
        t.run((ctx) =>
            ctx.db
                .query("companies")
                .withIndex("by_cik", (query) => query.eq("cik", "1818201"))
                .unique(),
        ),
    ).resolves.toMatchObject({
        websiteUrl: "https://www.cccis.com/",
        additionalWebsiteHosts: ["cccis.cn"],
    });
    await expect(
        t.run((ctx) => ctx.db.query("companyPreflights").first()),
    ).resolves.toMatchObject({
        companySnapshot: { additionalWebsiteHosts: ["cccis.cn"] },
    });
});

test("replaces cached regional hosts when Exa resolves another website", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata();
    exaSearch.mockResolvedValue({
        results: [
            {
                id: "valid",
                url: "https://www.cccis.com/",
                title: "CCC Intelligent Solutions",
                entities: [
                    {
                        type: "company",
                        properties: {
                            name: "CCC Intelligent Solutions Holdings Inc.",
                        },
                    },
                ],
            },
        ],
        searchTime: 1,
        costDollars: { total: 0.001 },
    });
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    await t.run((ctx) =>
        ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCCS",
            exchange: "NASDAQ",
            websiteUrl: "https://old.example/",
            websiteUrlSource: "wikidata",
            additionalWebsiteHosts: ["old.cn"],
            websiteResolvedAt: Date.now() - 31 * 24 * 60 * 60 * 1_000,
            websiteResolverVersion: WEBSITE_RESOLVER_VERSION,
            canonicalizedAt: 1,
        }),
    );
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "exa",
        },
    });
    const company = await t.run((ctx) =>
        ctx.db
            .query("companies")
            .withIndex("by_cik", (query) => query.eq("cik", "1818201"))
            .unique(),
    );
    expect(company).toMatchObject({ websiteUrl: "https://www.cccis.com/" });
    expect(company).not.toHaveProperty("additionalWebsiteHosts");
});

test("does not replay a stale cached website after a failed Wikidata attempt", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata();
    exaSearch.mockResolvedValue({
        results: [
            {
                id: "main",
                url: "https://www.nvidia.com/",
                title: "NVIDIA",
                entities: [
                    {
                        type: "company",
                        properties: {
                            name: "CCC Intelligent Solutions Holdings Inc.",
                        },
                    },
                ],
            },
        ],
        searchTime: 1,
        costDollars: { total: 0.001 },
    });
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const userId = await t.run((ctx) =>
        ctx.db.insert("users", { isAnonymous: true }),
    );
    const session = t.withIdentity({ subject: `${userId}|website-enrichment` });
    await t.run(async (ctx) => {
        await ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "NVIDIA Corporation",
            ticker: "NVDA",
            exchange: "NASDAQ",
            websiteUrl: "https://nvidia.cn/",
            websiteUrlSource: "exa",
            websiteResolvedAt: Date.now(),
            canonicalizedAt: 1,
        });
        await ctx.db.insert("providerCalls", {
            service: "wikidata",
            operation: "resolve_company_website",
            operationKey: `company:1818201:resolver:${WEBSITE_RESOLVER_VERSION}:wikidata:window:${Math.floor(Date.now() / COMPANY_WEBSITE_CACHE_TTL_MS)}`,
            status: "failed",
            attempt: 1,
            errorCode: "missing",
            createdAt: Date.now(),
        });
    });

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.nvidia.com/",
            websiteUrlSource: "exa",
        },
    });
    expect(exaSearch).toHaveBeenCalledOnce();
});

test("resolves a Wikidata website when Exa is not configured", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "";
    mockSecCompanyIndex();
    simulateWikidata((url) =>
        url.includes("wbgetclaims")
            ? Response.json({
                  claims: {
                      P856: [
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/",
                                  },
                              },
                              rank: "preferred",
                          },
                      ],
                  },
              })
            : Response.json({ query: { search: [{ title: "Q1" }] } }),
    );
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "wikidata",
        },
    });
    expect(exaSearch).not.toHaveBeenCalled();
});

test("replays a persisted Wikidata answer when its attempt already ran", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata((url) =>
        url.includes("wbgetclaims")
            ? Response.json({
                  claims: {
                      P856: [
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/",
                                  },
                              },
                              rank: "preferred",
                          },
                      ],
                  },
              })
            : Response.json({ query: { search: [{ title: "Q1" }] } }),
    );
    exaSearch.mockResolvedValue({
        results: [
            {
                id: "exa",
                url: "https://exa.example/",
                title: "CCC",
                entities: [
                    {
                        type: "company",
                        properties: {
                            name: "CCC Intelligent Solutions Holdings Inc.",
                        },
                    },
                ],
            },
        ],
        searchTime: 1,
        costDollars: { total: 0.001 },
    });
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "wikidata",
        },
    });

    await t.run(async (ctx) => {
        const company = await ctx.db
            .query("companies")
            .withIndex("by_cik", (query) => query.eq("cik", "1818201"))
            .unique();
        if (!company) throw new Error("Company fixture missing");
        await ctx.db.patch(company._id, {
            websiteUrl: "https://www.cccis.com/concurrent",
            websiteUrlSource: "wikidata",
            websiteResolvedAt: Date.now() - 31 * 24 * 60 * 60 * 1_000,
        });
    });

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: { websiteUrl: "https://www.cccis.com/concurrent" },
    });
    expect(exaSearch).not.toHaveBeenCalled();
});

test("re-resolves a cached website recorded before the current resolver version", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata((url) =>
        url.includes("wbgetclaims")
            ? Response.json({
                  claims: {
                      P856: [
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/",
                                  },
                              },
                              rank: "preferred",
                          },
                      ],
                  },
              })
            : Response.json({ query: { search: [{ title: "Q1" }] } }),
    );
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    await t.run((ctx) =>
        ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCCS",
            exchange: "NASDAQ",
            websiteUrl: "https://old.example/",
            websiteUrlSource: "exa",
            websiteResolvedAt: Date.now(),
            canonicalizedAt: 1,
        }),
    );
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "wikidata",
        },
    });
    expect(exaSearch).not.toHaveBeenCalled();
});

test("persists a successful Exa result and replays it without a second search", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata();
    exaSearch.mockResolvedValue({
        results: [
            {
                id: "valid",
                url: "https://www.cccis.com/",
                title: "CCC Intelligent Solutions",
                entities: [
                    {
                        type: "company",
                        properties: {
                            name: "CCC Intelligent Solutions Holdings Inc.",
                        },
                    },
                ],
            },
        ],
        searchTime: 19,
        costDollars: { total: 0.001 },
    });
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: { websiteUrl: "https://www.cccis.com/" },
    });
    await t.run(async (ctx) => {
        const company = await ctx.db
            .query("companies")
            .withIndex("by_cik", (query) => query.eq("cik", "1818201"))
            .unique();
        if (!company) throw new Error("Company fixture missing");
        await ctx.db.patch(company._id, {
            websiteResolvedAt: Date.now() - 31 * 24 * 60 * 60 * 1_000,
        });
    });
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: { websiteUrl: "https://www.cccis.com/" },
    });
    expect(exaSearch).toHaveBeenCalledOnce();
    await expect(
        t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .filter((query) => query.eq(query.field("service"), "exa"))
                .collect(),
        ),
    ).resolves.toEqual([expect.objectContaining({ status: "succeeded" })]);
});

function exaWebsiteResult(url = "https://www.cccis.com/") {
    return {
        results: [
            {
                id: "valid",
                url,
                title: "CCC Intelligent Solutions",
                entities: [
                    {
                        type: "company",
                        properties: {
                            name: "CCC Intelligent Solutions Holdings Inc.",
                        },
                    },
                ],
            },
        ],
        searchTime: 7,
        costDollars: { total: 0.001 },
    };
}

async function providerCallsFor(
    t: ReturnType<typeof convexTest>,
    service: "exa" | "wikidata",
) {
    return t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .filter((query) => query.eq(query.field("service"), service))
            .collect(),
    );
}

test("looks up Exa again on the next selection after a failed website search", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata();
    exaSearch.mockRejectedValueOnce(new Error("Temporary Exa failure"));
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({ company: { cik: "1818201" } });
    exaSearch.mockResolvedValueOnce(exaWebsiteResult());
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "exa",
        },
    });
    expect(exaSearch).toHaveBeenCalledTimes(2);
    await expect(providerCallsFor(t, "exa")).resolves.toMatchObject([
        { status: "failed", attempt: 1 },
        { status: "succeeded", attempt: 2 },
    ]);
});

test("looks up Wikidata again on the next selection after an ambiguous answer, then reuses the found website", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "";
    mockSecCompanyIndex();
    let claimReads = 0;
    simulateWikidata((url) => {
        if (!url.includes("wbgetclaims"))
            return Response.json({ query: { search: [{ title: "Q1" }] } });
        claimReads += 1;
        return claimReads === 1
            ? Response.json({
                  claims: {
                      P856: [
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/",
                                  },
                              },
                              rank: "preferred",
                          },
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.net/",
                                  },
                              },
                              rank: "preferred",
                          },
                      ],
                  },
              })
            : Response.json({
                  claims: {
                      P856: [
                          {
                              mainsnak: {
                                  datavalue: {
                                      value: "https://www.cccis.com/",
                                  },
                              },
                              rank: "preferred",
                          },
                      ],
                  },
              });
    });
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({ company: { cik: "1818201" } });
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "wikidata",
        },
    });
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: { websiteUrl: "https://www.cccis.com/" },
    });
    expect(claimReads).toBe(2);
    await expect(providerCallsFor(t, "wikidata")).resolves.toMatchObject([
        { status: "failed", errorCode: "ambiguous", attempt: 1 },
        { status: "succeeded", attempt: 2 },
    ]);
});

test("looks up Wikidata again on the next selection after a transient provider error", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "";
    mockSecCompanyIndex();
    let searches = 0;
    simulateWikidata((url) => {
        if (!url.includes("wbgetclaims")) {
            searches += 1;
            if (searches === 1) throw new Error("network down");
            return Response.json({ query: { search: [{ title: "Q1" }] } });
        }
        return Response.json({
            claims: {
                P856: [
                    {
                        mainsnak: {
                            datavalue: { value: "https://www.cccis.com/" },
                        },
                        rank: "preferred",
                    },
                ],
            },
        });
    });
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({ company: { cik: "1818201" } });
    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({
        company: {
            websiteUrl: "https://www.cccis.com/",
            websiteUrlSource: "wikidata",
        },
    });
    expect(searches).toBe(2);
    await expect(providerCallsFor(t, "wikidata")).resolves.toMatchObject([
        { status: "failed", errorCode: "Error", attempt: 1 },
        { status: "succeeded", attempt: 2 },
    ]);
});

test("shares an in-flight Exa website lookup instead of starting a second one", async () => {
    process.env.SEC_USER_AGENT = "Evidence Workbench test@example.com";
    process.env.EXA_API_KEY = "test-key";
    mockSecCompanyIndex();
    simulateWikidata();
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const session = await createSession(t);
    await t.run((ctx) =>
        ctx.db.insert("providerCalls", {
            service: "exa",
            operation: "resolve_company_website",
            operationKey: `company:1818201:resolver:${WEBSITE_RESOLVER_VERSION}:window:${Math.floor(Date.now() / COMPANY_WEBSITE_CACHE_TTL_MS)}`,
            status: "started",
            attempt: 1,
            leaseExpiresAt: Date.now() + 60_000,
            createdAt: Date.now(),
        }),
    );

    await expect(
        session.action(preflightCompany, { cik: "1818201" }),
    ).resolves.toMatchObject({ company: { cik: "1818201" } });
    expect(exaSearch).not.toHaveBeenCalled();
    await expect(providerCallsFor(t, "exa")).resolves.toMatchObject([
        { status: "started", attempt: 1 },
    ]);
});

test("ignores a website resolver result that arrives after its timeout", async () => {
    let release: ((value: string) => void) | undefined;
    const lateResult = new Promise<string>((resolve) => {
        release = resolve;
    });

    await expect(withWebsiteTimeout(lateResult, 5)).rejects.toThrow(
        "application timeout",
    );
    release?.("https://late.example/");
});
