import type { Id } from "@convex/_generated/dataModel";
import schema from "@convex/schema";
import {
    secFilingCandidate,
    selectSecFilingsForDiscovery,
} from "@convex/sourceDiscoveryActions";
import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, expect, test } from "vitest";

const modules = import.meta.glob("/convex/**/*.ts");
const persistCandidates = makeFunctionReference<
    "mutation",
    {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
        executionGeneration: number;
        operationKey: string;
        candidates: Array<{
            canonicalUrl: string;
            title: string;
            origin: "sec" | "exa";
            category: string;
            providerReference?: string;
        }>;
    },
    { inserted: number; total: number }
>("sourceDiscovery:persistCandidates");
const discoverForRun = makeFunctionReference<
    "action",
    {
        runId: Id<"researchRuns">;
        cik: string;
        filings: Array<{
            accessionNumber: string;
            form: string;
            filingDate: string;
            primaryDocument: string;
        }>;
    },
    { total: number }
>("sourceDiscoveryActions:discoverForRun");
const originalExaApiKey = process.env.EXA_API_KEY;
const originalSourceCandidateLimit = process.env.SOURCE_CANDIDATE_LIMIT;

afterEach(() => {
    if (originalExaApiKey === undefined) {
        delete process.env.EXA_API_KEY;
    } else {
        process.env.EXA_API_KEY = originalExaApiKey;
    }
    if (originalSourceCandidateLimit === undefined) {
        delete process.env.SOURCE_CANDIDATE_LIMIT;
    } else {
        process.env.SOURCE_CANDIDATE_LIMIT = originalSourceCandidateLimit;
    }
});

test("persists unique candidates with pending decisions", async () => {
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
        return { runId, corpusRevisionId };
    });
    const input = {
        runId,
        corpusRevisionId,
        executionGeneration: 1,
        operationKey: "discover:run-1",
        candidates: [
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

    await expect(t.mutation(persistCandidates, input)).resolves.toEqual({
        inserted: 1,
        total: 1,
    });
    await expect(t.mutation(persistCandidates, input)).resolves.toEqual({
        inserted: 0,
        total: 1,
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

test("rejects candidates from a stale or cancelled generation", async () => {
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
        t.mutation(persistCandidates, {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            operationKey: "stale-discovery",
            candidates: [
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

test("atomically truncates new discovery candidates to the remaining dossier capacity", async () => {
    process.env.SOURCE_CANDIDATE_LIMIT = "2";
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
        return { runId, corpusRevisionId };
    });

    await expect(
        t.mutation(persistCandidates, {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            operationKey: "capacity:one",
            candidates: [
                {
                    canonicalUrl: "https://example.com/one",
                    title: "One",
                    origin: "exa",
                    category: "analysis",
                },
            ],
        }),
    ).resolves.toEqual({ inserted: 1, total: 1 });
    await expect(
        t.mutation(persistCandidates, {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            operationKey: "capacity:rest",
            candidates: [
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
    ).resolves.toEqual({ inserted: 1, total: 2 });
    await expect(
        t.run((ctx) => ctx.db.query("sources").collect()),
    ).resolves.toHaveLength(2);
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
    process.env.SOURCE_CANDIDATE_LIMIT = "1";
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
        return { runId, corpusRevisionId };
    });
    await t.mutation(persistCandidates, {
        runId,
        corpusRevisionId,
        executionGeneration: 1,
        operationKey: "capacity:full",
        candidates: [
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
    ).resolves.toEqual({ total: 1 });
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

    await t.action(discoverForRun, {
        runId,
        cik: "1373715",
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

    await t.action(discoverForRun, {
        runId,
        cik: "1373715",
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

test("a malformed filing day cannot displace a dated filing or appear in its title", () => {
    const invalid = filing("8-K", "2026-02-30", "0000000001-26-000001");
    const valid = filing("8-K", "2026-02-28", "0000000001-26-000002");
    expect(
        selectSecFilingsForDiscovery(
            [invalid, valid],
            1,
            undefined,
            "regulatory_material_event",
        ),
    ).toEqual([valid]);
    expect(secFilingCandidate("1", invalid, 0)).toMatchObject({
        title: "8-K · 0000000001-26-000001",
        publishedAt: undefined,
    });
});
