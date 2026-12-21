import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { secSubmissionsUrl } from "@convex/domain/secUrls";

import schema from "@convex/schema";
import {
    secFilingSearchResult,
    selectSecFilingsForDiscovery,
} from "@convex/sourceDiscoveryActions";
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

const modules = import.meta.glob("/convex/**/*.ts");
const persistSearchResults = internal.sourceDiscovery.persistSearchResults;
const discoverForRun = internal.sourceDiscoveryActions.discoverForRun;
const originalExaApiKey = process.env.EXA_API_KEY;

function insertFilingFetch(t: TestConvex<typeof schema>, cik: string) {
    return t.run(({ db }) =>
        db.insert("secFilingIndexFetches", {
            cik,
            source: "recent",
            url: secSubmissionsUrl(cik),
            rowCount: 1,
            settledAt: 1,
        }),
    );
}

function seedDraftCorpus(t: TestConvex<typeof schema>) {
    return t.run(async (ctx) => {
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            lifecycleState: "discovering_sources",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });
        return { runId, corpusRevisionId };
    });
}

afterEach(() => {
    if (originalExaApiKey === undefined) {
        delete process.env.EXA_API_KEY;
    } else {
        process.env.EXA_API_KEY = originalExaApiKey;
    }
    vi.unstubAllEnvs();
});

test("persists unique search results with pending decisions", async () => {
    const t = convexTest(schema, modules);
    const { runId, corpusRevisionId } = await seedDraftCorpus(t);
    const input = {
        runId,
        corpusRevisionId,
        executionGeneration: 1,
        operationKey: "discover:run-1",
        searchResults: [
            {
                canonicalUrl: "https://example.com/analysis",
                title: "Independent analysis",
                origin: "exa" as const,
                category: "independent_analysis",
                providerReference: "exa-1",
            },
            {
                canonicalUrl: "https://example.com/analysis",
                title: "Duplicate result",
                origin: "exa" as const,
                category: "independent_analysis",
                providerReference: "exa-duplicate",
            },
        ],
    };

    await expect(t.mutation(persistSearchResults, input)).resolves.toEqual({
        inserted: 1,
        total: 1,
        notAdded: 0,
        documents: [
            expect.objectContaining({
                status: "new",
                url: "https://example.com/analysis",
                title: "Independent analysis",
            }),
        ],
    });
    await expect(t.mutation(persistSearchResults, input)).resolves.toEqual({
        inserted: 0,
        total: 1,
        notAdded: 0,
        documents: [
            expect.objectContaining({
                status: "already_known",
                url: "https://example.com/analysis",
                title: "Independent analysis",
            }),
        ],
    });
    await expect(
        t.run(async (ctx) => ctx.db.query("sourceDecisions").collect()),
    ).resolves.toEqual([
        expect.objectContaining({
            corpusRevisionId,
            decision: "pending",
        }),
    ]);
    await expect(
        t.run(async (ctx) => ctx.db.query("sourceReviewItems").collect()),
    ).resolves.toEqual([
        expect.objectContaining({
            corpusRevisionId,
            decision: "pending",
            decisionRank: 0,
        }),
    ]);
});

test("returns the merged date evidence of a known document", async () => {
    const t = convexTest(schema, modules);
    const { runId, corpusRevisionId } = await seedDraftCorpus(t);
    const publication = (value: string) => ({
        kind: "publication" as const,
        precision: "day" as const,
        value,
        origin: {
            kind: "metadata" as const,
            label: "Exa search publishedDate",
            raw: value,
        },
    });
    const input = (publishedDate: ReturnType<typeof publication>) => ({
        runId,
        corpusRevisionId,
        executionGeneration: 1,
        operationKey: "dated:known",
        searchResults: [
            {
                canonicalUrl: "https://example.com/dated",
                title: "Dated analysis",
                origin: "exa" as const,
                category: "independent_analysis",
                publishedDate,
            },
        ],
    });
    const first = publication("2026-05-08");
    const second = publication("2026-06-18");
    await t.mutation(persistSearchResults, input(first));
    const known = await t.mutation(persistSearchResults, input(second));
    expect(known.documents[0]?.dates?.publication).toMatchObject({
        status: "conflict",
        evidence: [
            expect.objectContaining({ value: first.value }),
            expect.objectContaining({ value: second.value }),
        ],
    });
});

test("records the search that first added a document and keeps its origin on a later search", async () => {
    const f = await seedCapturedSources();
    const secondRequestId = await f.t.run(async (ctx) => {
        const base = await ctx.db.get(f.readRequestId);
        assert(base);
        const { _id, _creationTime, ...fields } = base;
        return ctx.db.insert("agentOperationRequests", {
            ...fields,
            logicalKey: "second-search",
        });
    });
    const call = (
        requestId: typeof f.readRequestId,
        url: string,
        title: string,
    ) => ({
        runId: f.runId,
        corpusRevisionId: f.corpusRevisionId,
        executionGeneration: 4,
        operationKey: `sources:${requestId}:search`,
        foundByRequestId: requestId,
        searchResults: [
            {
                canonicalUrl: url,
                title,
                origin: "exa" as const,
                category: "search_result",
            },
        ],
    });

    await expect(
        f.t.mutation(
            persistSearchResults,
            call(f.readRequestId, "https://example.com/first", "First"),
        ),
    ).resolves.toMatchObject({
        inserted: 1,
        total: 2,
        notAdded: 0,
        documents: [
            expect.objectContaining({
                status: "new",
                url: "https://example.com/first",
            }),
        ],
    });
    await expect(
        f.t.mutation(
            persistSearchResults,
            call(secondRequestId, "https://example.com/first", "First again"),
        ),
    ).resolves.toMatchObject({
        inserted: 0,
        total: 2,
        notAdded: 0,
        documents: [
            expect.objectContaining({
                status: "already_known",
                url: "https://example.com/first",
                title: "First",
            }),
        ],
    });
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q
                        .eq("runId", f.runId)
                        .eq("canonicalUrl", "https://example.com/first"),
                )
                .unique(),
        ),
    ).toMatchObject({ foundByRequestId: f.readRequestId });
    // A replayed search reports the same stored outcome as its first execution.
    await expect(
        f.t.mutation(
            persistSearchResults,
            call(f.readRequestId, "https://example.com/first", "First"),
        ),
    ).resolves.toMatchObject({
        inserted: 0,
        total: 2,
        notAdded: 0,
        documents: [
            expect.objectContaining({
                status: "new",
                url: "https://example.com/first",
            }),
        ],
    });
});

test("refuses an origin request from another run or another operation key without writing", async () => {
    const f = await seedCapturedSources();
    const other = await seedSourcePreparation(undefined, f.t);
    const foreignRequestId = await f.t.run(async (ctx) => {
        const base = await ctx.db.get(f.readRequestId);
        assert(base);
        const { _id, _creationTime, ...fields } = base;
        return ctx.db.insert("agentOperationRequests", {
            ...fields,
            runId: other.runId,
            logicalKey: "foreign-search",
        });
    });
    const searchResults = [
        {
            canonicalUrl: "https://example.com/refused",
            title: "Refused",
            origin: "exa" as const,
            category: "search_result",
        },
    ];
    await expect(
        f.t.mutation(persistSearchResults, {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            executionGeneration: 4,
            operationKey: `sources:${foreignRequestId}:search`,
            foundByRequestId: foreignRequestId,
            searchResults,
        }),
    ).rejects.toThrow("discovery_result_invalid");
    await expect(
        f.t.mutation(persistSearchResults, {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            executionGeneration: 4,
            operationKey: `sources:${other.sourceId}:search`,
            foundByRequestId: f.readRequestId,
            searchResults,
        }),
    ).rejects.toThrow("discovery_result_invalid");
    await expect(
        f.t.run((ctx) =>
            ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) => q.eq("runId", f.runId))
                .collect(),
        ),
    ).resolves.toHaveLength(1);
});

test("rejects analyst provenance in a discovery batch before writing sources", async () => {
    const { t, runId, corpusRevisionId } = await seedSourcePreparation();
    await expect(
        t.mutation(persistSearchResults, {
            runId,
            corpusRevisionId,
            executionGeneration: 3,
            operationKey: "discover:analyst-provenance",
            searchResults: [
                {
                    canonicalUrl: "https://example.com/analyst-reference",
                    title: "Discovered report",
                    origin: "exa",
                    category: "analyst_supplied",
                },
            ],
        }),
    ).rejects.toThrow(
        "Discovery search results cannot have analyst provenance",
    );
    await expect(
        t.run(({ db }) =>
            db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q
                        .eq("runId", runId)
                        .eq(
                            "canonicalUrl",
                            "https://example.com/analyst-reference",
                        ),
                )
                .unique(),
        ),
    ).resolves.toBeNull();
});

test("rejects search results from a stale or cancelled generation", async () => {
    const t = convexTest(schema, modules);
    const { runId, corpusRevisionId } = await t.run(async (ctx) => {
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            lifecycleState: "discovering_sources",
            executionStatus: "cancelled",
            executionGeneration: 2,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });
        return { runId, corpusRevisionId };
    });

    await expect(
        t.mutation(persistSearchResults, {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            operationKey: "stale-discovery",
            searchResults: [
                {
                    canonicalUrl: "https://example.com/late",
                    title: "Late result",
                    origin: "exa",
                    category: "independent_analysis",
                },
            ],
        }),
    ).rejects.toThrow("no longer active");
    await expect(
        t.run(async (ctx) => ctx.db.query("sources").collect()),
    ).resolves.toHaveLength(0);
});

test("rejects discovery results for a preparation without a Sources mission before writing records", async () => {
    const { t, runId, corpusRevisionId } = await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    const readDiscoveryRecords = () =>
        t.run(async ({ db }) => ({
            sources: await db.query("sources").collect(),
            decisions: await db.query("sourceDecisions").collect(),
            reviewItems: await db.query("sourceReviewItems").collect(),
            events: await db.query("runEvents").collect(),
        }));
    const before = await readDiscoveryRecords();

    await expect(
        t.mutation(internal.sourceDiscovery.persistSearchResults, {
            runId,
            corpusRevisionId,
            preparationId,
            executionGeneration: 3,
            operationKey: "discovery-without-sources-mission",
            searchResults: [
                {
                    canonicalUrl: "https://example.com/research-lead",
                    title: "Research lead",
                    origin: "exa",
                    category: "search_result",
                },
            ],
        }),
    ).rejects.toThrow("discovery_result_invalid");
    expect(await readDiscoveryRecords()).toEqual(before);
});

function secSearchResult(
    fetchId: Id<"secFilingIndexFetches">,
    canonicalUrl = "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/filing.htm",
) {
    return {
        canonicalUrl,
        title: "Annual filing",
        origin: "sec" as const,
        category: "regulatory",
        publishedDate: {
            kind: "filing" as const,
            value: "2026-02-24",
            precision: "day" as const,
            origin: {
                kind: "sec_field" as const,
                label: "filingDate",
                raw: "2026-02-24",
                fetchId,
            },
        },
    };
}

test.each([
    "another issuer",
    "missing",
] as const)("rejects an entire discovery batch when a search result's SEC fetch record is %s", async (reference) => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const validFetchId = await insertFilingFetch(t, "1373715");
    const invalidFetchId = await insertFilingFetch(
        t,
        reference === "another issuer" ? "1818201" : "1373715",
    );
    if (reference === "missing")
        await t.run(({ db }) => db.delete(invalidFetchId));

    await expect(
        t.mutation(persistSearchResults, {
            runId,
            corpusRevisionId,
            executionGeneration: 3,
            operationKey: "invalid-filing-provenance",
            searchResults: [
                secSearchResult(validFetchId),
                secSearchResult(invalidFetchId, "https://www.sec.gov/filing"),
            ],
        }),
    ).rejects.toThrow("discovery_result_invalid");
    expect(
        await t.run(async ({ db }) => ({
            sources: await db.query("sources").collect(),
            decisions: await db.query("sourceDecisions").collect(),
            reviewItems: await db.query("sourceReviewItems").collect(),
            events: await db.query("runEvents").collect(),
        })),
    ).toMatchObject({
        sources: [{ _id: sourceId }],
        decisions: [{ sourceId }],
        reviewItems: [{ sourceId }],
        events: [],
    });
});

test.each([
    "padded run CIK",
    "fetch record without a receipt link",
] as const)("retains a discovered SEC date with a %s", async (provenance) => {
    const { t, runId, corpusRevisionId, companyId } =
        await seedSourcePreparation();
    const fetchId = await insertFilingFetch(t, "1373715");
    if (provenance === "padded run CIK")
        await t.run(async ({ db }) => {
            const company = await db.get(companyId);
            assert(company);
            await db.patch(runId, {
                companySnapshot: {
                    cik: "0001373715",
                    legalName: company.legalName,
                    ticker: company.ticker,
                    exchange: company.exchange,
                },
            });
        });
    else {
        const fetch = await t.run(({ db }) => db.get(fetchId));
        assert(fetch);
        expect(fetch).not.toHaveProperty("providerCallId");
    }

    const searchResult = secSearchResult(fetchId);
    await expect(
        t.mutation(persistSearchResults, {
            runId,
            corpusRevisionId,
            executionGeneration: 3,
            operationKey: "retained-filing-provenance",
            searchResults: [searchResult],
        }),
    ).resolves.toEqual({
        inserted: 1,
        total: 2,
        notAdded: 0,
        documents: [
            expect.objectContaining({
                status: "new",
                url: searchResult.canonicalUrl,
                title: "Annual filing",
            }),
        ],
    });
    const source = await t.run(({ db }) =>
        db
            .query("sources")
            .withIndex("by_run_and_url", (q) =>
                q
                    .eq("runId", runId)
                    .eq("canonicalUrl", searchResult.canonicalUrl),
            )
            .unique(),
    );
    expect(source).toMatchObject({
        dateEvidence: [searchResult.publishedDate],
    });
    expect(source).not.toHaveProperty("publishedAt");
    expect(source).not.toHaveProperty("publishedDate");
});

test("rejects SEC rows without the identity of the fetch that supplied them", async () => {
    const { t, runId, sourceId } = await seedSourcePreparation();
    await t.mutation(internal.researchPlanning.createForRun, {
        runId,
        expectedExecutionGeneration: 3,
    });

    await expect(
        t.action(discoverForRun, {
            runId,
            cik: "1373715",
            filings: [filing("10-K", "2026-02-24", "0001373715-26-000001")],
            skipWeb: true,
        }),
    ).rejects.toThrow("discovery_result_invalid");
    expect(
        await t.run(({ db }) => db.query("sources").collect()),
    ).toMatchObject([{ _id: sourceId }]);
});

test("atomically truncates new discovery search results to the remaining dossier capacity", async () => {
    const t = convexTest(schema, modules);
    const { runId, corpusRevisionId } = await t.run(async (ctx) => {
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            lifecycleState: "discovering_sources",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });
        for (let index = 0; index < 47; index += 1)
            await ctx.db.insert("sources", {
                dateEvidence: [],
                runId,
                canonicalUrl: `https://example.com/seeded-${index}`,
                title: `Seeded ${index}`,
                origin: "exa",
                category: "analysis",
                createdAt: 1,
            });
        return { runId, corpusRevisionId };
    });

    await expect(
        t.mutation(persistSearchResults, {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            operationKey: "capacity:one",
            searchResults: [
                {
                    canonicalUrl: "https://example.com/one",
                    title: "One",
                    origin: "exa",
                    category: "analysis",
                },
            ],
        }),
    ).resolves.toEqual({
        inserted: 1,
        total: 48,
        notAdded: 0,
        documents: [
            expect.objectContaining({
                status: "new",
                url: "https://example.com/one",
            }),
        ],
    });
    await expect(
        t.mutation(persistSearchResults, {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            operationKey: "capacity:rest",
            searchResults: [
                {
                    canonicalUrl: "https://example.com/two",
                    title: "Two",
                    origin: "exa",
                    category: "analysis",
                },
                {
                    canonicalUrl: "https://example.com/three",
                    title: "Three",
                    origin: "exa",
                    category: "analysis",
                },
            ],
        }),
    ).resolves.toEqual({
        inserted: 0,
        total: 48,
        notAdded: 2,
        documents: [],
    });
    await expect(
        t.run((ctx) => ctx.db.query("sources").collect()),
    ).resolves.toHaveLength(48);
    const publishedDate = {
        kind: "publication",
        precision: "day",
        value: "2026-05-08",
        origin: {
            kind: "metadata",
            label: "Exa search publishedDate",
            raw: "2026-05-08",
        },
    } as const;
    await expect(
        t.mutation(persistSearchResults, {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            operationKey: "capacity:existing",
            searchResults: [
                {
                    canonicalUrl: "https://example.com/overflow",
                    title: "Overflow",
                    origin: "exa",
                    category: "analysis",
                },
                {
                    canonicalUrl: "https://example.com/one",
                    title: "One",
                    origin: "exa",
                    category: "analysis",
                    publishedDate,
                },
            ],
        }),
    ).resolves.toEqual({
        inserted: 0,
        total: 48,
        notAdded: 1,
        documents: [
            expect.objectContaining({
                status: "already_known",
                url: "https://example.com/one",
            }),
        ],
    });
    expect(
        await t.run((ctx) =>
            ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q
                        .eq("runId", runId)
                        .eq("canonicalUrl", "https://example.com/one"),
                )
                .unique(),
        ),
    ).toMatchObject({
        dateEvidence: [publishedDate],
    });
});

test("persists an actionable failure when Exa is not configured", async () => {
    delete process.env.EXA_API_KEY;
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
        const companyId = await ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCC",
            exchange: "NYSE",
            canonicalizedAt: 1,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            companyId,
            lifecycleState: "discovering_sources",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        await ctx.db.patch(runId, {
            activeCorpusRevisionId: corpusRevisionId,
        });
        await ctx.db.insert("researchPlans", {
            runId,
            version: 2,
            coveragePreset: "balanced",
            queries: [],
            createdAt: 1,
        });
        return runId;
    });

    await expect(
        t.action(discoverForRun, {
            runId,
            cik: "1818201",
            filings: [],
        }),
    ).resolves.toEqual({ total: 0 });
    await expect(
        t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).resolves.toEqual([
        expect.objectContaining({
            runId,
            service: "exa",
            status: "failed",
            errorCode: "exa_not_configured",
        }),
    ]);
});

test("stops discovery before the next provider call when the dossier is full", async () => {
    process.env.EXA_API_KEY = "must-not-be-used";
    const t = convexTest(schema, modules);
    const { runId, corpusRevisionId } = await t.run(async (ctx) => {
        const companyId = await ctx.db.insert("companies", {
            cik: "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCC",
            exchange: "NYSE",
            canonicalizedAt: 1,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            companyId,
            lifecycleState: "discovering_sources",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        await ctx.db.patch(runId, {
            activeCorpusRevisionId: corpusRevisionId,
        });
        await ctx.db.insert("researchPlans", {
            runId,
            version: 2,
            coveragePreset: "balanced",
            queries: [
                {
                    query: "provider call must not happen",
                    category: "independent_analysis",
                    dimensionKeys: ["workflow_control"],
                },
            ],
            createdAt: 1,
        });
        for (let index = 0; index < 48; index += 1)
            await ctx.db.insert("sources", {
                dateEvidence: [],
                runId,
                canonicalUrl: `https://example.com/full-${index}`,
                title: `Seeded ${index}`,
                origin: "exa",
                category: "analysis",
                createdAt: 1,
            });
        return { runId, corpusRevisionId };
    });
    await t.mutation(persistSearchResults, {
        runId,
        corpusRevisionId,
        executionGeneration: 1,
        operationKey: "capacity:full",
        searchResults: [
            {
                canonicalUrl: "https://example.com/only-source",
                title: "Only source",
                origin: "sec",
                category: "regulatory",
            },
        ],
    });

    await expect(
        t.action(discoverForRun, {
            runId,
            cik: "1818201",
            filings: [],
        }),
    ).resolves.toEqual({ total: 48 });
    await expect(
        t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).resolves.toHaveLength(0);
});

test("prioritizes material SEC filings over recent ownership and equity forms", async () => {
    delete process.env.EXA_API_KEY;
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
        const companyId = await ctx.db.insert("companies", {
            cik: "1373715",
            legalName: "ServiceNow, Inc.",
            ticker: "NOW",
            exchange: "NYSE",
            canonicalizedAt: 1,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "discovering_sources",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        await ctx.db.patch(runId, {
            activeCorpusRevisionId: corpusRevisionId,
        });
        await ctx.db.insert("researchPlans", {
            runId,
            version: 2,
            coveragePreset: "balanced",
            queries: [],
            createdAt: 1,
        });
        return runId;
    });

    const fetchId = await insertFilingFetch(t, "1373715");
    await t.action(discoverForRun, {
        runId,
        cik: "1373715",
        fetchId,
        filings: [
            filing("4", "2026-08-06", "0001"),
            filing("144", "2026-08-05", "0002"),
            filing("S-8", "2026-08-04", "0003"),
            filing("3", "2026-08-03", "0004"),
            filing("4", "2026-08-02", "0005"),
            filing("8-K", "2026-08-01", "0006"),
            filing("10-Q", "2026-07-23", "0007"),
            filing("8-K", "2026-07-22", "0008"),
            filing("10-K", "2026-01-29", "0009"),
            filing("DEF 14A", "2026-04-10", "0010"),
        ],
    });

    const sources = await t.run((ctx) => ctx.db.query("sources").collect());
    expect(sources.map(({ secForm }) => secForm)).toEqual([
        "10-K",
        "10-Q",
        "8-K",
        "8-K",
    ]);
    expect(sources.map(({ providerReference }) => providerReference)).toEqual([
        "0009",
        "0007",
        "0006",
        "0008",
    ]);
});

test("admits relevant specialized SEC forms only for an explicit research angle", async () => {
    delete process.env.EXA_API_KEY;
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
        const companyId = await ctx.db.insert("companies", {
            cik: "1373715",
            legalName: "ServiceNow, Inc.",
            ticker: "NOW",
            exchange: "NYSE",
            canonicalizedAt: 1,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            companyId,
            coveragePreset: "balanced",
            researchAngle: "governance, executive compensation and ownership",
            lifecycleState: "discovering_sources",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });
        await ctx.db.insert("researchPlans", {
            runId,
            version: 2,
            coveragePreset: "balanced",
            queries: [],
            createdAt: 1,
        });
        return runId;
    });

    const fetchId = await insertFilingFetch(t, "1373715");
    await t.action(discoverForRun, {
        runId,
        cik: "1373715",
        fetchId,
        filings: [
            filing("10-K", "2026-01-29", "annual"),
            filing("DEF 14A", "2026-04-10", "proxy"),
            filing("4", "2026-08-06", "ownership"),
            filing("S-8", "2026-08-04", "financing"),
        ],
    });

    const sources = await t.run((ctx) => ctx.db.query("sources").collect());
    expect(sources.map(({ secForm }) => secForm)).toEqual([
        "10-K",
        "4",
        "DEF 14A",
    ]);
});

function filing(form: string, filingDate: string, accessionNumber: string) {
    return {
        accessionNumber,
        form,
        filingDate,
        primaryDocument: `${accessionNumber}.htm`,
    };
}

test("a malformed filing day cannot displace a dated filing or appear in its title", async () => {
    const invalid = filing("8-K", "2026-02-30", "0000000001-26-000001");
    const valid = filing("8-K", "2026-02-28", "0000000001-26-000002");
    expect(selectSecFilingsForDiscovery([invalid, valid], 1)).toEqual([valid]);
    const searchResult = secFilingSearchResult(
        "1",
        invalid,
        0,
        "unused-fetch" as Id<"secFilingIndexFetches">,
    );
    expect(searchResult).toMatchObject({
        title: "8-K · 0000000001-26-000001",
        publishedAt: undefined,
        secPrimaryDocument: invalid.primaryDocument,
    });
    expect(searchResult).not.toHaveProperty("publishedDate");
});
