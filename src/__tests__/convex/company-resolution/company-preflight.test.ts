import { pinnedLookup } from "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { lookup } from "node:dns/promises";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
    preflightCompanyWithResolver,
    type SecCompanyResolver,
    searchCompaniesWithResolver,
} from "@convex/companyResolution";
import { DEFAULT_SEC_TIMEOUT_MS, RATE_LIMITS } from "@convex/resourcePolicy";
import schema from "@convex/schema";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import workflowTest from "@/__tests__/convex/workflows/workflow-test-register.js";
import {
    secSubmissions,
    simulatePublisher,
} from "@/__tests__/setup/framing-publisher";
import { simulateWikidata } from "@/__tests__/setup/wikidata";

const company = {
    legalName: "CCC Intelligent Solutions Holdings Inc.",
    ticker: "CCCS",
    exchange: "NASDAQ",
    cik: "1818201",
    investorRelationsUrl: "https://ir.cccis.com/",
};

const modules = import.meta.glob("/convex/**/*.ts");
const originalSecUserAgent = process.env.SEC_USER_AGENT;

beforeEach(() => {
    simulateWikidata();
});

afterEach(() => {
    vi.mocked(requestPinnedPublicSource).mockClear();
    vi.unstubAllGlobals();
    if (originalSecUserAgent === undefined) {
        delete process.env.SEC_USER_AGENT;
    } else {
        process.env.SEC_USER_AGENT = originalSecUserAgent;
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

const persistPreflight = makeFunctionReference<
    "mutation",
    {
        query: string;
        company: typeof company;
        expiresAt: number;
        resolverVersion: string;
    },
    {
        preflightId: string;
        company: typeof company;
        expiresAt: number;
    }
>("companyResolution:persistPreflight");
const preflightCompany = api.companyResolutionActions.preflight;
const searchCompanies = makeFunctionReference<
    "action",
    { query: string },
    unknown
>("companyResolutionActions:search");
const warmUpCompanySearch = makeFunctionReference<
    "action",
    Record<string, never>,
    null
>("companyResolutionActions:warmUp");

describe("preflightCompanyWithResolver", () => {
    test("revalidates the explicitly selected CIK without reserving an analysis", async () => {
        const resolver: SecCompanyResolver = {
            search: vi.fn(async () => [company]),
            revalidate: vi.fn(async () => company),
        };
        const persist = vi.fn(async (input) => ({
            preflightId: "preflight-1",
            company: input.company,
            expiresAt: input.expiresAt,
        }));

        await expect(
            preflightCompanyWithResolver(
                { cik: "  1818201  " },
                {
                    revalidate: resolver.revalidate,
                    now: () => 1_000,
                    persist,
                    resolveWebsite: async () => null,
                },
            ),
        ).resolves.toEqual({
            preflightId: "preflight-1",
            company,
            expiresAt: 901_000,
        });
        expect(persist).toHaveBeenCalledWith({
            query: "1818201",
            company,
            expiresAt: 901_000,
            resolverVersion: "sec-company-v2",
        });
        expect(resolver.revalidate).toHaveBeenCalledWith("1818201");
    });

    test("rejects an invalid selected CIK", async () => {
        const resolver: SecCompanyResolver = {
            search: vi.fn(async () => [company]),
            revalidate: vi.fn(async () => company),
        };

        await expect(
            preflightCompanyWithResolver(
                { cik: "not-a-cik" },
                {
                    revalidate: resolver.revalidate,
                    now: () => 1_000,
                    persist: vi.fn(),
                    resolveWebsite: async () => null,
                },
            ),
        ).rejects.toThrow("valid CIK");
        expect(resolver.revalidate).not.toHaveBeenCalled();
    });

    test("enriches the company snapshot with the resolved website", async () => {
        const resolvedCompany = { ...company, websiteUrl: undefined };
        const resolver: SecCompanyResolver = {
            search: vi.fn(async () => [resolvedCompany]),
            revalidate: vi.fn(async () => resolvedCompany),
        };
        const persist = vi.fn(async (input) => ({
            preflightId: "preflight-2",
            company: input.company,
            expiresAt: input.expiresAt,
        }));
        // SEC IR url is a vendor subdomain → classifyIr rejects, Exa resolves.
        const resolveWebsite = vi.fn(async () => ({
            url: "https://servicenow.com/",
            source: "exa" as const,
        }));

        const result = await preflightCompanyWithResolver(
            { cik: "1818201" },
            {
                revalidate: resolver.revalidate,
                now: () => 1_000,
                persist,
                resolveWebsite,
            },
        );

        expect(resolveWebsite).toHaveBeenCalledTimes(1);
        expect(persist).toHaveBeenCalledWith(
            expect.objectContaining({
                company: expect.objectContaining({
                    websiteUrl: "https://servicenow.com/",
                    websiteUrlSource: "exa",
                }),
            }),
        );
        expect(result.company.websiteUrl).toBe("https://servicenow.com/");
        expect(result.company.websiteUrlSource).toBe("exa");
    });
});

test("searches for multiple matching companies without persisting a preflight", async () => {
    const secondCompany = {
        ...company,
        cik: "1000001",
        legalName: "Intelligent Systems Corporation",
        ticker: "INS",
    };
    const resolver: SecCompanyResolver = {
        search: vi.fn(async () => [secondCompany, company]),
        revalidate: vi.fn(async () => company),
    };

    await expect(
        searchCompaniesWithResolver({ query: " intelligent " }, { resolver }),
    ).resolves.toEqual([secondCompany, company]);
    expect(resolver.search).toHaveBeenCalledWith("intelligent");
    expect(resolver.revalidate).not.toHaveBeenCalled();
});

test("persists a preflight for an anonymous session before admission", async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const userId = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        return userId;
    });
    const anonymousSession = t.withIdentity({
        subject: `${userId}|preflight-session`,
    });

    const result = await anonymousSession.mutation(persistPreflight, {
        query: "CCCS",
        company,
        expiresAt: 901_000,
        resolverVersion: "sec-company-v1",
    });

    expect(result).toMatchObject({
        company,
        expiresAt: 901_000,
    });
    await expect(
        t.run(async (ctx) => ctx.db.query("companyPreflights").collect()),
    ).resolves.toHaveLength(1);
});

test("rejects unauthenticated preflight persistence", async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);

    await expect(
        t.mutation(persistPreflight, {
            query: "CCCS",
            company,
            expiresAt: 901_000,
            resolverVersion: "sec-company-v1",
        }),
    ).rejects.toThrow("Not authenticated");
});

test("rejects an unauthenticated public preflight", async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);

    await expect(
        t.action(preflightCompany, { cik: "1818201" }),
    ).rejects.toThrow("Not authenticated");
    expect(requestPinnedPublicSource).not.toHaveBeenCalled();
});

const tickerDirectory =
    "https://www.sec.gov/files/company_tickers_exchange.json";
const accession = "0000950170-25-000001";

function simulatePreflightCompany() {
    simulatePublisher((url) => {
        if (url === tickerDirectory) {
            return Response.json({
                fields: ["cik", "name", "ticker", "exchange"],
                data: [
                    [
                        1818201,
                        company.legalName,
                        company.ticker,
                        company.exchange,
                    ],
                ],
            });
        }
        expect(url).toBe(secSubmissions);
        return Response.json({
            cik: company.cik,
            name: company.legalName,
            tickers: [company.ticker],
            exchanges: [company.exchange],
            filings: {
                recent: {
                    accessionNumber: [accession],
                    form: ["8-K"],
                    filingDate: ["2025-04-15"],
                    primaryDocument: ["filing.htm"],
                },
            },
        });
    });
}

test.each([
    false,
    true,
])("downloads filings at the first admitted opportunity (admitted at preflight: %s)", async (admitted) => {
    vi.useFakeTimers();
    const { t, session, preflight, admit } = await offlinePreflight(admitted);
    workflowTest.register(t);
    simulatePreflightCompany();
    await expect(
        session.action(searchCompanies, { query: "CCC" }),
    ).resolves.toEqual([
        expect.objectContaining({ cik: company.cik, ticker: company.ticker }),
    ]);
    const { preflightId, company: selected } = await preflight();
    expect(selected).toMatchObject({
        cik: company.cik,
        legalName: company.legalName,
    });
    const persisted = await t.run((ctx) => ctx.db.get(preflightId));
    const urls = () =>
        vi.mocked(requestPinnedPublicSource).mock.calls.map(([url]) => url);
    expect(urls()).toEqual(
        admitted ? [tickerDirectory, secSubmissions] : [tickerDirectory],
    );
    expect(persisted).toMatchObject({
        filingIndexDeferred: !admitted,
        status: "resolved",
    });
    const filing = () =>
        t.query(internal.secFilingIndex.filingFacts, {
            cik: company.cik,
            accessionNumber: accession,
        });
    await vi.advanceTimersByTimeAsync(0);
    await t.finishInProgressScheduledFunctions();
    if (!admitted) {
        expect(await filing()).toBeNull();
        expect(
            await t.run((ctx) =>
                ctx.db.query("secFilingIndexFetches").collect(),
            ),
        ).toEqual([]);
        await admit();
    } else {
        expect(await filing()).toMatchObject({ filingDate: "2025-04-15" });
    }
    const confirm = () =>
        session.mutation(api.framing.confirmCompany, {
            preflightId,
            idempotencyKey: "filing-index-confirmation",
            coveragePreset: "balanced",
        });
    const confirmed = await confirm();
    expect(await confirm()).toEqual(confirmed);
    const indexJobs = await t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
            (job) =>
                job.name ===
                getFunctionName(
                    internal.secFilingIndexActions.refreshAfterDossierCreation,
                ),
        ),
    );
    expect(indexJobs).toHaveLength(admitted ? 0 : 1);
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    if (!admitted) {
        await expect(
            t.action(
                internal.secFilingIndexActions.refreshAfterDossierCreation,
                {
                    runId: confirmed.runId,
                    cik: company.cik,
                },
            ),
        ).resolves.toBeNull();
    }
    expect(urls()).toEqual([tickerDirectory, secSubmissions]);
    const fetch = await t.run((ctx) =>
        ctx.db.query("secFilingIndexFetches").unique(),
    );
    expect(await filing()).toMatchObject({
        filingDate: "2025-04-15",
        fetchId: fetch?._id,
    });
    const receipts = await t.run(async (ctx) =>
        (await ctx.db.query("providerCalls").collect()).filter(
            (receipt) => receipt.operation === "refresh_filing_index",
        ),
    );
    expect(receipts).toMatchObject([
        {
            _id: fetch?.providerCallId,
            stepKey: admitted
                ? "filing_index_preflight"
                : "filing_index_dossier_creation",
            status: "succeeded",
            dispatchOutcome: "response_received",
            ...(admitted ? {} : { runId: confirmed.runId }),
        },
    ]);
});

test.each([
    "missing",
    "different company",
] as const)("deferred filings do not dispatch for a %s dossier", async (state) => {
    vi.useFakeTimers();
    const { t, session, preflight, admit } = await offlinePreflight(false);
    workflowTest.register(t);
    simulatePreflightCompany();
    const { preflightId } = await preflight();
    await admit();
    const { runId } = await session.mutation(api.framing.confirmCompany, {
        preflightId,
        idempotencyKey: "stale-filing-index-confirmation",
        coveragePreset: "balanced",
    });
    await t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        if (state === "missing") await ctx.db.delete(runId);
        else if (run?.companySnapshot)
            await ctx.db.patch(runId, {
                companySnapshot: { ...run.companySnapshot, cik: "320193" },
            });
    });
    vi.mocked(requestPinnedPublicSource).mockClear();
    vi.mocked(lookup).mockClear();
    await expect(
        t.action(internal.secFilingIndexActions.refreshAfterDossierCreation, {
            runId,
            cik: company.cik,
        }),
    ).resolves.toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect(requestPinnedPublicSource).not.toHaveBeenCalled();
    expect(
        await t.run(async (ctx) =>
            (await ctx.db.query("providerCalls").collect()).filter(
                (receipt) => receipt.runId === runId,
            ),
        ),
    ).toEqual([]);
});

test("the deferred refresh retries a confirmed SEC failure after its advertised cooldown", async () => {
    vi.useFakeTimers();
    const { t, session, preflight, admit } = await offlinePreflight(false);
    workflowTest.register(t);
    simulatePreflightCompany();
    const { preflightId } = await preflight();
    await admit();
    const attempts = vi
        .fn()
        .mockImplementationOnce(
            () =>
                new Response(null, {
                    status: 503,
                    headers: { "Retry-After": "20" },
                }),
        )
        .mockImplementationOnce(confirmedSubmission);
    simulatePublisher((url) => {
        expect(url).toBe(secSubmissions);
        return attempts();
    });
    const { runId } = await session.mutation(api.framing.confirmCompany, {
        preflightId,
        idempotencyKey: "retry-deferred-filing-index",
        coveragePreset: "balanced",
    });
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    const receipts = await t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .collect(),
    );
    expect(attempts).toHaveBeenCalledTimes(2);
    expect(receipts).toMatchObject([
        {
            stepKey: "filing_index_dossier_creation",
            attempt: 1,
            status: "failed",
            httpStatus: 503,
        },
        {
            stepKey: "filing_index_dossier_creation",
            attempt: 2,
            status: "succeeded",
        },
    ]);
    const retryAt = receipts[0]?.retryAfterAt;
    expect(retryAt).toEqual(expect.any(Number));
    expect(receipts[1]?.createdAt).toBeGreaterThanOrEqual(retryAt ?? Infinity);
    expect(
        await t.run((ctx) => ctx.db.query("secFilingIndexFetches").unique()),
    ).toMatchObject({
        providerCallId: receipts[1]?._id,
    });
});

test("an admitted preflight without SEC_USER_AGENT refuses as unconfigured after one undispatched attempt", async () => {
    const { t, preflight } = await offlinePreflight();
    vi.stubEnv("SEC_USER_AGENT", "");
    const publisher = vi.fn();
    simulatePublisher(publisher);

    await expect(preflight()).rejects.toMatchObject({
        data: { code: "sec_not_configured" },
    });
    expect(publisher).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            operation: "refresh_filing_index",
            attempt: 1,
            status: "failed",
            errorCode: "sec_not_configured",
            dispatchOutcome: "not_dispatched",
        },
    ]);
});

test("a company search without SEC_USER_AGENT refuses after one undispatched attempt even when the company index is cached", async () => {
    const { t, session } = await offlinePreflight();
    simulatePreflightCompany();
    await expect(
        session.action(searchCompanies, { query: company.ticker }),
    ).resolves.toEqual([expect.objectContaining({ cik: company.cik })]);
    vi.stubEnv("SEC_USER_AGENT", "");
    const publisher = vi.fn();
    simulatePublisher(publisher);

    await expect(
        session.action(searchCompanies, { query: company.ticker }),
    ).rejects.toMatchObject({ data: { code: "sec_not_configured" } });
    expect(publisher).not.toHaveBeenCalled();
    const refusals = (
        await t.run((ctx) => ctx.db.query("providerCalls").collect())
    ).filter((receipt) => receipt.status === "failed");
    expect(refusals).toMatchObject([
        {
            operation: "resolve_company",
            errorCode: "sec_not_configured",
            dispatchOutcome: "not_dispatched",
        },
    ]);
});

test("warmUp without SEC_USER_AGENT resolves without dispatching or recording an attempt", async () => {
    const { t, session } = await offlinePreflight();
    vi.stubEnv("SEC_USER_AGENT", "");
    const publisher = vi.fn();
    simulatePublisher(publisher);

    await expect(session.action(warmUpCompanySearch, {})).resolves.toBeNull();
    expect(publisher).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

async function offlinePreflight(admitted = true) {
    vi.stubEnv("SEC_USER_AGENT", "Evidence Test research@example.com");
    vi.stubEnv("EXA_API_KEY", "");
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const userId = await t.run((ctx) =>
        ctx.db.insert("users", { isAnonymous: true }),
    );
    const session = t.withIdentity({ subject: `${userId}|sec-transport` });
    const admit = () => admitVisitor(t, userId);
    if (admitted) await admit();
    return {
        t,
        session,
        admit,
        preflight: () => session.action(preflightCompany, { cik: company.cik }),
    };
}

async function admitVisitor(
    t: ReturnType<typeof convexTest>,
    userId: Id<"users">,
    slotKey = "analyst-1",
) {
    await t.run((ctx) =>
        ctx.db.insert("invitations", {
            slotKey,
            role: "analyst",
            status: "available",
            codeDigest: userId,
            createdAt: Date.now(),
        }),
    );
    await t.mutation(internal.invitations.claimDigest, {
        authUserId: userId,
        codeDigest: userId,
    });
}

function confirmedSubmission() {
    return Response.json({
        cik: company.cik,
        name: company.legalName,
        tickers: [company.ticker],
        exchanges: [company.exchange],
        filings: {
            recent: {
                accessionNumber: [],
                form: [],
                filingDate: [],
                primaryDocument: [],
            },
        },
    });
}

test("preflights of the same CIK in the same millisecond retain separate user receipts", async () => {
    vi.useFakeTimers();
    const { t, preflight } = await offlinePreflight();
    simulatePublisher(confirmedSubmission);
    const secondId = await t.run((ctx) =>
        ctx.db.insert("users", { isAnonymous: true }),
    );
    await admitVisitor(t, secondId, "analyst-2");
    const second = t.withIdentity({ subject: `${secondId}|sec-transport` });
    await preflight();
    await second.action(preflightCompany, { cik: company.cik });
    const calls = await t.run((ctx) => ctx.db.query("providerCalls").collect());
    expect(calls).toMatchObject([
        {
            operation: "refresh_filing_index",
            stepKey: "filing_index_preflight",
            status: "succeeded",
        },
        {
            service: "wikidata",
            operation: "resolve_company_website",
            status: "failed",
            errorCode: "missing",
        },
        {
            operation: "refresh_filing_index",
            stepKey: "filing_index_preflight",
            status: "succeeded",
        },
        // The second selection retries the failed website lookup under a new attempt.
        {
            service: "wikidata",
            operation: "resolve_company_website",
            status: "failed",
            errorCode: "missing",
            attempt: 2,
        },
    ]);
    const secCalls = calls.filter((call) => call.service === "sec");
    expect(secCalls[1]?.operationKey).toContain(
        `preflight:${secondId}:${company.cik}:${Date.now()}:`,
    );
    expect(secCalls[0]?.operationKey).not.toBe(secCalls[1]?.operationKey);
});

test("preflight keeps the company and leaves the index empty on a malformed filing list", async () => {
    const { t, preflight } = await offlinePreflight();
    simulatePublisher(() =>
        Response.json({
            cik: company.cik,
            name: company.legalName,
            tickers: [company.ticker],
            exchanges: [company.exchange],
            filings: {
                recent: {
                    accessionNumber: ["invalid"],
                    form: ["8-K"],
                    filingDate: ["2025-04-15"],
                    primaryDocument: ["filing.htm"],
                },
            },
        }),
    );
    await expect(preflight()).resolves.toMatchObject({
        company: { cik: company.cik },
    });
    expect(
        await t.run((ctx) => ctx.db.query("secFilingIndexFetches").collect()),
    ).toEqual([]);
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            operation: "refresh_filing_index",
            status: "failed",
            errorCode: "sec_submissions_malformed",
            httpStatus: 200,
        },
        {
            service: "wikidata",
            operation: "resolve_company_website",
            status: "failed",
            errorCode: "missing",
        },
    ]);
});

test("preflight bounds the SEC attempt and does not retry an unknown dispatch", async () => {
    vi.useFakeTimers();
    const { t, preflight } = await offlinePreflight();
    simulatePublisher(async () => {
        vi.setSystemTime(Date.now() + DEFAULT_SEC_TIMEOUT_MS);
        throw new DOMException("Transport timed out", "TimeoutError");
    });
    await expect(preflight()).rejects.toThrow("sec_provider_failed");
    expect(requestPinnedPublicSource).toHaveBeenCalledExactlyOnceWith(
        secSubmissions,
        "93.184.216.34",
        expect.objectContaining({ timeoutMs: DEFAULT_SEC_TIMEOUT_MS }),
    );
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            attempt: 1,
            status: "failed",
            errorCode: "request_timeout",
            dispatchOutcome: "unknown",
        },
    ]);
});

test.each([
    { retryAfter: undefined, delay: 15_000 },
    { retryAfter: "19", delay: 19_000 },
])("preflight waits $delay ms and starts retry 2 with a fresh deadline", async ({
    retryAfter,
    delay,
}) => {
    vi.useFakeTimers();
    const { t, preflight } = await offlinePreflight();
    const starts: number[] = [];
    const external = vi.fn(async () => {
        starts.push(Date.now());
        return starts.length === 1
            ? new Response("<p>Unavailable</p>", {
                  status: 503,
                  headers: {
                      "content-type": "text/html",
                      ...(retryAfter ? { "retry-after": retryAfter } : {}),
                  },
              })
            : confirmedSubmission();
    });
    simulatePublisher(external);
    const result = preflight();
    void result.catch(() => {});
    await vi.waitFor(
        async () => {
            const calls = await t.run((ctx) =>
                ctx.db.query("providerCalls").collect(),
            );
            expect(calls[0]).toMatchObject({
                status: "failed",
                httpStatus: 503,
            });
        },
        { timeout: 3_000 },
    );
    const first = await t.run((ctx) => ctx.db.query("providerCalls").first());
    if (first?.completedAt === undefined)
        throw new Error("Missing SEC settlement");
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(
        first.completedAt + delay - Date.now() - 1,
    );
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({
        company: { cik: company.cik },
    });
    expect(starts).toEqual([expect.any(Number), first.completedAt + delay]);
    expect(
        vi
            .mocked(requestPinnedPublicSource)
            .mock.calls.map(([, , options]) => options?.timeoutMs),
    ).toEqual([DEFAULT_SEC_TIMEOUT_MS, DEFAULT_SEC_TIMEOUT_MS]);
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            status: "failed",
            attempt: 1,
            dispatchOutcome: "response_received",
            httpStatus: 503,
        },
        {
            status: "succeeded",
            attempt: 2,
            dispatchOutcome: "response_received",
            httpStatus: 200,
        },
        {
            service: "wikidata",
            operation: "resolve_company_website",
            status: "failed",
            errorCode: "missing",
        },
    ]);
});

test.each([
    {
        result: "redirect",
        response: () =>
            new Response(null, {
                status: 302,
                headers: { location: "https://www.sec.gov/elsewhere" },
            }),
        errorCode: "sec_filing_identity_changed",
    },
    {
        result: "missing Content-Type",
        response: () =>
            new Response(
                new TextEncoder().encode(
                    '{"cik":"1818201","name":"Fixture","tickers":["FIX"],"exchanges":["NYSE"]}',
                ),
            ),
        errorCode: "source_read_unavailable",
    },
])("preflight refuses HTTP responses with $result", async ({
    response,
    errorCode,
}) => {
    const { t, preflight } = await offlinePreflight();
    const external = vi.fn(response);
    simulatePublisher(external);
    await expect(preflight()).rejects.toThrow("sec_provider_failed");
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            status: "failed",
            errorCode,
            dispatchOutcome: "response_received",
            attempt: 1,
        },
    ]);
    expect(external).toHaveBeenCalledOnce();
});

test("preflight records a provider 429 with the index rate-limit code", async () => {
    const { t, preflight } = await offlinePreflight();
    simulatePublisher(
        () =>
            new Response(null, {
                status: 429,
                headers: { "Retry-After": "900" },
            }),
    );
    await expect(preflight()).rejects.toThrow("sec_provider_failed");
    expect(requestPinnedPublicSource).toHaveBeenCalledOnce();
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            status: "failed",
            errorCode: "sec_rate_limit",
            httpStatus: 429,
            dispatchOutcome: "response_received",
        },
    ]);
});

test("company search returns a typed rate-limit refusal when the next grant exceeds the attempt deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, session } = await offlinePreflight(false);
    pinnedLookup.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + DEFAULT_SEC_TIMEOUT_MS - 1);
        for (let i = 0; i < RATE_LIMITS.secRequests.rate; i++) {
            await t.mutation(internal.providerCalls.reserveSecRateLimit, {});
        }
        return [{ address: "93.184.216.34", family: 4 }];
    });
    await expect(
        session.action(searchCompanies, { query: company.ticker }),
    ).rejects.toMatchObject({ data: { code: "sec_rate_limit" } });
    expect(requestPinnedPublicSource).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            status: "failed",
            errorCode: "sec_rate_limit",
            dispatchOutcome: "not_dispatched",
        },
    ]);
});

test("a refused SEC grant delays preflight until a new grant is available", async () => {
    vi.useFakeTimers();
    const { t, preflight } = await offlinePreflight();
    for (let i = 0; i < RATE_LIMITS.secRequests.rate; i++) {
        await t.mutation(internal.providerCalls.reserveSecRateLimit, {});
    }
    const start = Date.now();
    const atGrant =
        RATE_LIMITS.secRequests.period / RATE_LIMITS.secRequests.rate;
    const external = vi.fn(confirmedSubmission);
    simulatePublisher(external);
    const preflightResult = preflight();
    void preflightResult.catch(() => {});
    await vi.waitFor(async () => {
        expect(
            await t.run((ctx) => ctx.db.query("providerCalls").first()),
        ).toMatchObject({ status: "started" });
    });
    await vi.advanceTimersByTimeAsync(start + atGrant - Date.now());
    await expect(preflightResult).resolves.toMatchObject({
        company: { cik: company.cik },
    });
    // Confirm dispatch follows a successful reservation: a second reservation
    // at the grant time should be refused if preflight consumed the new slot.
    expect(external).toHaveBeenCalledOnce();
    const remaining = await t.mutation(
        internal.providerCalls.reserveSecRateLimit,
        {},
    );
    expect(remaining.retryAfter).toBeGreaterThan(0);
});
