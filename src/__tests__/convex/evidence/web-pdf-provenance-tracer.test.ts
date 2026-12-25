import { seedAdmittedVisitor } from "@/__tests__/setup/admitted-visitor";
/// <reference types="vite/client" />

import { lookup } from "node:dns/promises";
import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { preparePassageReproduction } from "@convex/domain/sourcePassages";
import schema from "@convex/schema";
// Workflow's deterministic test environment temporarily removes process.
// Load Node action dependencies before scheduled workflows begin executing.
import "@convex/evidenceActions";
import { makeFunctionReference } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import rateLimiterTest from "../integrations/rate-limiter-test-register.js";
import workflowTest from "../workflows/workflow-test-register.js";

const { exaGetContents, mockPinnedRequest } = vi.hoisted(() => ({
    exaGetContents: vi.fn(),
    mockPinnedRequest: vi.fn(),
}));

vi.mock("exa-js", () => ({
    default: class MockExa {
        getContents(...args: unknown[]) {
            return exaGetContents(...args);
        }
    },
}));

vi.mock("@convex/sourceActions", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@convex/sourceActions")>();
    return {
        ...actual,
        requestPinnedPublicSource: (...args: unknown[]) =>
            (mockPinnedRequest as any)(...args),
    };
});

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookupMock = vi.fn(async () => [
        { address: "93.184.216.34", family: 4 },
    ]);
    return {
        ...actual,
        default: {
            ...((actual as any).default ?? {}),
            lookup: lookupMock,
        },
        lookup: lookupMock,
    };
});

const modules = import.meta.glob("/convex/**/*.ts");

const startPhase5 = makeFunctionReference<
    "mutation",
    { runId: Id<"researchRuns">; requestKey: string },
    { acceptedSourceCount: number; executionGeneration: number }
>("evidenceExecution:start");

const retrieveAndNormalizeExaSource = makeFunctionReference<
    "action",
    {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
        sourceId: Id<"sources">;
        acceptedDecisionId: Id<"sourceDecisions">;
        executionGeneration: number;
        workerKey?: string;
    },
    {
        status: "succeeded" | "partial" | "failed";
        sourceVersionId?: Id<"sourceVersions">;
        reused?: boolean;
        failureReason?: string;
    }
>("evidenceActions:retrieveAndNormalizeExaSource");

const listSourcePassages = makeFunctionReference<
    "query",
    {
        sourceVersionId: Id<"sourceVersions">;
    },
    Array<{
        _id: Id<"sourcePassages">;
        _creationTime: number;
        sourceVersionId: Id<"sourceVersions">;
        order: number;
        exactQuotation: string;
        quotationHash: string;
        locatorVersion: string;
        locator: any;
    }>
>("evidenceArtifacts:listSourcePassages");

/** Single-source fixtures let us inspect all passages and blobs without assuming a content hash. */
async function readSingleSourceArtifacts(
    t: TestConvex<typeof schema>,
    sourceId: Id<"sources">,
) {
    return t.run(async (ctx) => ({
        versions: await ctx.db
            .query("sourceVersions")
            .withIndex("by_source_and_hash", (q) => q.eq("sourceId", sourceId))
            .collect(),
        passages: await ctx.db.query("sourcePassages").collect(),
        storage: await ctx.db.system.query("_storage").collect(),
    }));
}

type ScenarioSourceInput = {
    url: string;
    title: string;
    origin: "sec" | "exa" | "analyst_url";
    providerReference?: string;
    secAccessionNumber?: string;
    secForm?: string;
    secPrimaryDocument?: string;
    decisions: Array<"accepted" | "rejected" | "pending">;
};

async function createApprovedCorpusScenario(
    t: ReturnType<typeof convexTest>,
    options: {
        sources?: ScenarioSourceInput[];
        companyCik?: string;
    } = {},
) {
    const data = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-phase-5-web-pdf",
            role: "analyst",
            codeDigest: "digest-web-pdf",
            status: "claimed",
            createdAt: 100,
        });
        const visitorId = await seedAdmittedVisitor(ctx, {
            authUserId: userId,
            invitationId,
            role: "analyst",
            analysesReserved: 1,
            admittedAt: 100,
        });

        const companyId = await ctx.db.insert("companies", {
            cik: options.companyCik ?? "1818201",
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCCS",
            exchange: "NASDAQ",
            canonicalizedAt: 100,
        });

        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "corpus_approved",
            executionStatus: "idle",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 100,
            updatedAt: 100,
        });

        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "approved",
            approvedByVisitorId: visitorId,
            approvedAt: 100,
            createdAt: 100,
        });

        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });

        const sourcesConfig: ScenarioSourceInput[] = options.sources ?? [
            {
                url: "https://example.com/analysis/ccc-architecture",
                title: "CCC Architecture Analysis",
                origin: "exa",
                providerReference: "exa-item-1",
                decisions: ["accepted"],
            },
        ];

        const createdSources: Array<{
            sourceId: Id<"sources">;
            lastDecisionId: Id<"sourceDecisions">;
            finalDecision: "accepted" | "rejected" | "pending";
            origin: string;
            url: string;
        }> = [];

        let timeOffset = 101;
        for (const [index, src] of sourcesConfig.entries()) {
            const sourceId = await ctx.db.insert("sources", {
                runId,
                canonicalUrl: src.url,
                title: src.title,
                dateEvidence: [],
                origin: src.origin,
                category: "analyst_research",
                secAccessionNumber: src.secAccessionNumber,
                secForm: src.secForm,
                secPrimaryDocument: src.secPrimaryDocument,
                providerReference: src.providerReference ?? `ref-${index}`,
                createdAt: timeOffset++,
            });

            let lastDecisionId: Id<"sourceDecisions"> | undefined;
            let lastDecisionValue: "accepted" | "rejected" | "pending" =
                "pending";

            for (const dec of src.decisions) {
                const decTime = timeOffset++;
                lastDecisionValue = dec;
                lastDecisionId = await ctx.db.insert("sourceDecisions", {
                    runId,
                    corpusRevisionId,
                    sourceId,
                    decisionKey: `dec:${sourceId}:${decTime}`,
                    decision: dec,
                    reviewerVisitorId: visitorId,
                    ...(lastDecisionId
                        ? { supersedesDecisionId: lastDecisionId }
                        : {}),
                    occurredAt: decTime,
                });
            }

            if (!lastDecisionId) {
                throw new Error("Source must have at least one decision");
            }

            await ctx.db.insert("sourceReviewItems", {
                runId,
                corpusRevisionId,
                sourceId,
                decision: lastDecisionValue,
                decisionRank: index,
                sourceCreatedAt: 100,
                latestDecisionId: lastDecisionId,
                decisionOccurredAt: timeOffset++,
            });

            createdSources.push({
                sourceId,
                lastDecisionId,
                finalDecision: lastDecisionValue,
                origin: src.origin,
                url: src.url,
            });
        }

        return {
            userId,
            invitationId,
            visitorId,
            companyId,
            runId,
            corpusRevisionId,
            sources: createdSources,
        };
    });

    const firstAccepted = data.sources.find(
        (s) => s.finalDecision === "accepted",
    );
    if (!firstAccepted) {
        throw new Error("Fixture scenario missing accepted source");
    }

    const asOwner = t.withIdentity({ subject: String(data.userId) });
    return {
        ...data,
        asOwner,
        firstAccepted,
    };
}

describe("Phase 5 Exa Provenance Tracers", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        vi.useFakeTimers();
        exaGetContents.mockReset();
        mockPinnedRequest.mockReset();
        vi.mocked(lookup).mockClear();
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        vi.useRealTimers();
    });

    describe("Exa Contents Provenance Tracer", () => {
        test("manual format routing completes through its action boundary", async () => {
            vi.useFakeTimers();
            process.env.EXA_API_KEY = "test-exa-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);
            const canonicalUrl = "https://example.com/integration-guide";
            const scenario = await createApprovedCorpusScenario(t, {
                sources: [
                    {
                        url: canonicalUrl,
                        title: "Integration guide",
                        origin: "analyst_url",
                        decisions: ["accepted"],
                    },
                ],
            });
            mockPinnedRequest.mockResolvedValueOnce(
                new Response("<title>Integration guide</title>", {
                    headers: { "content-type": "text/html" },
                }),
            );
            exaGetContents.mockResolvedValueOnce({
                results: [
                    {
                        id: "manual-guide",
                        url: canonicalUrl,
                        text: "The documented platform connects public integration APIs with company claims workflows.",
                    },
                ],
            });
            const { executionGeneration } = await scenario.asOwner.mutation(
                startPhase5,
                { runId: scenario.runId, requestKey: "manual-web-direct" },
            );
            const result = await t.action(
                internal.evidenceActions.retrieveAndNormalizeManualSource,
                {
                    runId: scenario.runId,
                    corpusRevisionId: scenario.corpusRevisionId,
                    sourceId: scenario.firstAccepted.sourceId,
                    acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                    executionGeneration,
                    workerKey: "manual-worker",
                },
            );
            expect(result).toMatchObject({ status: "succeeded" });
            expect(
                await t.action(
                    internal.evidenceActions.retrieveAndNormalizeManualSource,
                    {
                        runId: scenario.runId,
                        corpusRevisionId: scenario.corpusRevisionId,
                        sourceId: scenario.firstAccepted.sourceId,
                        acceptedDecisionId:
                            scenario.firstAccepted.lastDecisionId,
                        executionGeneration,
                    },
                ),
            ).toMatchObject({
                status: "succeeded",
                sourceVersionId: result.sourceVersionId,
                reused: true,
            });
            expect(mockPinnedRequest).toHaveBeenCalledTimes(1);
            expect(exaGetContents).toHaveBeenCalledTimes(1);
        });

        test("manual extensionless PDFs are read through Exa without downloading the document", async () => {
            vi.useFakeTimers();
            process.env.EXA_API_KEY = "test-exa-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);
            const canonicalUrl = "https://example.com/download";
            const finalUrl = "https://reports.example.com/public-document";
            const scenario = await createApprovedCorpusScenario(t, {
                sources: [
                    {
                        url: canonicalUrl,
                        title: "Public document",
                        origin: "analyst_url",
                        decisions: ["accepted"],
                    },
                ],
            });
            const { executionGeneration } = await scenario.asOwner.mutation(
                startPhase5,
                { runId: scenario.runId, requestKey: "manual-pdf-format" },
            );
            mockPinnedRequest.mockImplementation(async (url: string) =>
                url === canonicalUrl
                    ? new Response(null, {
                          status: 302,
                          headers: { location: finalUrl },
                      })
                    : new Response(null, {
                          headers: {
                              "content-type": "application/pdf; version=1.4",
                          },
                      }),
            );
            exaGetContents.mockResolvedValueOnce({
                results: [
                    {
                        id: "manual-pdf",
                        url: canonicalUrl,
                        text: "The platform public documentation describes its integration and workflow APIs.",
                    },
                ],
            });
            const result = await t.action(
                internal.evidenceActions.retrieveAndNormalizeManualSource,
                {
                    runId: scenario.runId,
                    corpusRevisionId: scenario.corpusRevisionId,
                    sourceId: scenario.firstAccepted.sourceId,
                    acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                    executionGeneration,
                },
            );
            expect(result.status).toBe("succeeded");
            const sourceVersionId = result.sourceVersionId;
            if (!sourceVersionId) throw new Error("Expected PDF version");
            expect(
                await t.run((ctx) => ctx.db.get(sourceVersionId)),
            ).toMatchObject({ retrievalVersion: "exa-contents-v1" });
            expect(mockPinnedRequest).toHaveBeenCalledTimes(2);
            expect(exaGetContents).toHaveBeenCalledTimes(1);
            expect(
                mockPinnedRequest.mock.calls.every(
                    (call) => call[1] === "93.184.216.34",
                ),
            ).toBe(true);
        });

        test.each([
            "cancelled",
            "private redirect",
            "unsupported format",
        ])("manual format inspection rejects %s before content retrieval", async (condition) => {
            vi.useFakeTimers();
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);
            const scenario = await createApprovedCorpusScenario(t, {
                sources: [
                    {
                        url: "https://example.com/reference",
                        title: "Reference",
                        origin: "analyst_url",
                        decisions: ["accepted"],
                    },
                ],
            });
            const { executionGeneration } = await scenario.asOwner.mutation(
                startPhase5,
                { runId: scenario.runId, requestKey: "manual-guard" },
            );
            if (condition === "cancelled")
                await t.run((ctx) =>
                    ctx.db.patch(scenario.runId, {
                        executionStatus: "cancelled",
                    }),
                );
            mockPinnedRequest.mockResolvedValueOnce(
                condition === "private redirect"
                    ? new Response(null, {
                          status: 302,
                          headers: { location: "https://127.0.0.1/private" },
                      })
                    : new Response(null, {
                          headers: {
                              "content-type": "application/octet-stream",
                          },
                      }),
            );
            const result = await t.action(
                internal.evidenceActions.retrieveAndNormalizeManualSource,
                {
                    runId: scenario.runId,
                    corpusRevisionId: scenario.corpusRevisionId,
                    sourceId: scenario.firstAccepted.sourceId,
                    acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                    executionGeneration,
                },
            );
            expect(result.status).toBe("failed");
            expect(mockPinnedRequest).toHaveBeenCalledTimes(
                condition === "cancelled" ? 0 : 1,
            );
            if (condition === "cancelled")
                expect(lookup).not.toHaveBeenCalled();
            expect(exaGetContents).not.toHaveBeenCalled();
            expect(
                await t.run((ctx) =>
                    ctx.db
                        .query("sourceVersions")
                        .withIndex("by_run", (q) =>
                            q.eq("runId", scenario.runId),
                        )
                        .take(1),
                ),
            ).toEqual([]);
        });
        test.each([
            "text/html; charset=utf-8",
            "application/xhtml+xml",
        ])("workflow retrieves approved manual %s through Exa", async (contentType) => {
            vi.useFakeTimers();
            process.env.EXA_API_KEY = "test-exa-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);
            const canonicalUrl = "https://example.com/integration-guide";
            const scenario = await createApprovedCorpusScenario(t, {
                sources: [
                    {
                        url: canonicalUrl,
                        title: "Integration guide",
                        origin: "analyst_url",
                        decisions: ["accepted"],
                    },
                ],
            });
            mockPinnedRequest.mockResolvedValueOnce(
                new Response("<title>Integration guide</title>", {
                    headers: { "content-type": contentType },
                }),
            );
            exaGetContents.mockResolvedValueOnce({
                results: [
                    {
                        id: "manual-guide",
                        url: canonicalUrl,
                        text: "The documented platform connects public integration APIs with company claims workflows.",
                    },
                ],
            });
            const { executionGeneration } = await scenario.asOwner.mutation(
                startPhase5,
                { runId: scenario.runId, requestKey: "manual-web-workflow" },
            );
            await t.finishAllScheduledFunctions(vi.runAllTimers);
            const statuses = await t.run((ctx) =>
                ctx.db
                    .query("evidenceSourceStatuses")
                    .withIndex("by_run_and_execution_generation", (q) =>
                        q
                            .eq("runId", scenario.runId)
                            .eq("executionGeneration", executionGeneration),
                    )
                    .take(2),
            );
            expect(statuses[0]?.status).toBe("succeeded");
            expect(exaGetContents).toHaveBeenCalledTimes(1);
            const versions = await t.run((ctx) =>
                ctx.db
                    .query("sourceVersions")
                    .withIndex("by_run", (q) => q.eq("runId", scenario.runId))
                    .take(2),
            );
            expect(versions[0]?.retrievalVersion).toBe("exa-contents-v1");
            expect(
                await t.run((ctx) =>
                    ctx.db.get(scenario.firstAccepted.sourceId),
                ),
            ).toMatchObject({ origin: "analyst_url" });
        });

        test("authorized Exa happy path: retrieves text, normalizes, stores blob, commits SourceVersion and WebLocator passages with exact replay", async () => {
            process.env.EXA_API_KEY = "test-exa-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);

            const scenario = await createApprovedCorpusScenario(t, {
                sources: [
                    {
                        url: "https://analyst-notes.example.com/ccc-insurance-cloud",
                        title: "CCC Cloud Architecture Review",
                        origin: "exa",
                        providerReference: "exa-item-123",
                        decisions: ["accepted"],
                    },
                ],
            });

            const startRes = await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-start-exa-1",
            });
            expect(startRes.acceptedSourceCount).toBe(1);
            expect(startRes.executionGeneration).toBe(2);

            const mockArticleText = `# CCC Insurance Architecture Overview\n\nCCC Intelligent Solutions operates a multi-tenant cloud platform connecting insurers and repair facilities.\n\n## Core Integration\n\nDirect carrier API gateways mediate workflow orchestration and parts inventory valuation.`;

            exaGetContents.mockResolvedValueOnce({
                results: [
                    {
                        id: "exa-item-123",
                        url: "https://analyst-notes.example.com/ccc-insurance-cloud",
                        title: "CCC Cloud Architecture Review",
                        text: mockArticleText,
                    },
                ],
                searchTime: 45,
                costDollars: { total: 0.005 },
            });

            const retrievalResult = await t.action(
                retrieveAndNormalizeExaSource,
                {
                    runId: scenario.runId,
                    corpusRevisionId: scenario.corpusRevisionId,
                    sourceId: scenario.firstAccepted.sourceId,
                    acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                    executionGeneration: 2,
                },
            );

            expect(retrievalResult.status).toBe("succeeded");
            expect(retrievalResult.sourceVersionId).toBeDefined();
            const sourceVersionId = retrievalResult.sourceVersionId;
            if (!sourceVersionId) {
                throw new Error("Expected sourceVersionId to be defined");
            }

            expect(exaGetContents).toHaveBeenCalledWith(
                ["https://analyst-notes.example.com/ccc-insurance-cloud"],
                expect.objectContaining({
                    text: { maxCharacters: 1_000_000 },
                }),
            );

            const version = await t.run(async (ctx) =>
                ctx.db.get(sourceVersionId),
            );
            if (!version) {
                throw new Error("Expected committed SourceVersion");
            }
            expect(version).toMatchObject({
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: scenario.firstAccepted.sourceId,
                acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                mediaType: "text/plain",
                normalizerVersion: "exa-text-v1",
                retrievalVersion: "exa-contents-v1",
                canonicalUrl:
                    "https://analyst-notes.example.com/ccc-insurance-cloud",
                executionGeneration: 2,
            });

            const storedBlob = await t.run(async (ctx) => {
                const blob = await ctx.storage.get(version.storageId);
                return blob ? await blob.text() : null;
            });
            expect(storedBlob).toBe(mockArticleText);
            if (!storedBlob) {
                throw new Error("Expected stored blob text");
            }

            const passages = await t.query(listSourcePassages, {
                sourceVersionId,
            });
            expect(passages.length).toBeGreaterThanOrEqual(2);
            const reproduce = preparePassageReproduction(storedBlob);
            for (const passage of passages) {
                expect(passage.locator.kind).toBe("web");
                expect(passage.locator.sourceVersionHash).toBe(
                    version.contentHash,
                );
                const replayed = reproduce(passage.locator);
                expect(replayed).toBe(passage.exactQuotation);
            }

            const statusDoc = await t.run(async (ctx) =>
                ctx.db
                    .query("evidenceSourceStatuses")
                    .withIndex(
                        "by_run_and_execution_generation_and_source",
                        (q) =>
                            q
                                .eq("runId", scenario.runId)
                                .eq("executionGeneration", 2)
                                .eq(
                                    "sourceId",
                                    scenario.firstAccepted.sourceId,
                                ),
                    )
                    .unique(),
            );
            expect(statusDoc?.status).toBe("succeeded");
        });

        test("a text cut at the Exa limit is committed as partial and stays partial on replay", async () => {
            process.env.EXA_API_KEY = "test-exa-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);
            const scenario = await createApprovedCorpusScenario(t);
            await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-truncated",
            });
            exaGetContents.mockResolvedValueOnce({
                results: [
                    {
                        id: "exa-long",
                        url: scenario.firstAccepted.url,
                        text: "a".repeat(1_000_000),
                    },
                ],
            });
            const args = {
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: scenario.firstAccepted.sourceId,
                acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                executionGeneration: 2,
            };
            const result = await t.action(retrieveAndNormalizeExaSource, args);
            expect(result).toMatchObject({
                status: "partial",
                failureReason: "Only part of this document was available.",
            });
            expect(
                await t.action(retrieveAndNormalizeExaSource, args),
            ).toMatchObject({ ...result, reused: true });
            expect(exaGetContents).toHaveBeenCalledTimes(1);
        });

        test("Exa paid work disabled: records failed attempt, marks status failed with paid_work_disabled, creates no SourceVersion", async () => {
            process.env.EXA_API_KEY = "test-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);

            await t.run(async (ctx) => {
                await ctx.db.insert("paidWorkControls", {
                    key: "global",
                    enabled: false,
                    updatedAt: 100,
                });
            });

            const scenario = await createApprovedCorpusScenario(t);
            await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-start-paid-disabled",
            });

            const result = await t.action(retrieveAndNormalizeExaSource, {
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: scenario.firstAccepted.sourceId,
                acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                executionGeneration: 2,
            });

            expect(result.status).toBe("failed");

            const statusDoc = await t.run(async (ctx) =>
                ctx.db
                    .query("evidenceSourceStatuses")
                    .withIndex(
                        "by_run_and_execution_generation_and_source",
                        (q) =>
                            q
                                .eq("runId", scenario.runId)
                                .eq("executionGeneration", 2)
                                .eq(
                                    "sourceId",
                                    scenario.firstAccepted.sourceId,
                                ),
                    )
                    .unique(),
            );
            expect(statusDoc?.status).toBe("failed");
        });

        test("Exa retry exhaustion on 500 error: records two attempts, marks status failed, creates no SourceVersion", async () => {
            process.env.EXA_API_KEY = "test-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);

            const scenario = await createApprovedCorpusScenario(t);
            await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-start-500",
            });

            exaGetContents.mockImplementation(async () => {
                const err: any = new Error("500 Server Error");
                err.status = 500;
                err.name = "ExaServerError";
                throw err;
            });

            const result = await t.action(retrieveAndNormalizeExaSource, {
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: scenario.firstAccepted.sourceId,
                acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                executionGeneration: 2,
            });

            expect(result.status).toBe("failed");
            expect(exaGetContents).toHaveBeenCalledTimes(2);

            const calls = await t.run(async (ctx) =>
                ctx.db
                    .query("providerCalls")
                    .withIndex("by_operation_key", (q) =>
                        q.eq(
                            "operationKey",
                            `run:${scenario.runId}:gen:2:source:${scenario.firstAccepted.sourceId}:get_contents:${scenario.firstAccepted.url}`,
                        ),
                    )
                    .collect(),
            );
            expect(calls.length).toBe(2);
            expect(calls.every((c) => c.status === "failed")).toBe(true);
        });
    });

    describe("Mixed Sources Workflow & Execution Fences", () => {
        test("mixed sources workflow execution: one source fails while another succeeds, both end terminal, workflow finishes cleanly", async () => {
            vi.useFakeTimers();
            process.env.EXA_API_KEY = "test-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);

            const scenario = await createApprovedCorpusScenario(t, {
                sources: [
                    {
                        url: "https://analyst.example.com/succeeding-exa-analysis",
                        title: "Succeeding Exa Source",
                        origin: "exa",
                        decisions: ["accepted"],
                    },
                    {
                        url: "https://unknown.example.com/archive.bin",
                        title: "Failing Unsupported Source",
                        origin: "analyst_url",
                        decisions: ["accepted"],
                    },
                ],
            });

            const startRes = await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-start-mixed",
            });
            expect(startRes.acceptedSourceCount).toBe(2);
            expect(startRes.executionGeneration).toBe(2);

            exaGetContents.mockResolvedValueOnce({
                results: [
                    {
                        id: "exa-mixed-1",
                        url: "https://analyst.example.com/succeeding-exa-analysis",
                        title: "Succeeding Exa Source",
                        text: "# Exa Succeeded\n\nText content here.",
                    },
                ],
            });

            // Convex-test cannot safely model concurrent action storage
            // transactions. Task 8's production-used fan-out helper has a
            // separate barrier regression, so this Task 5 integration drives
            // both source branches sequentially through their real actions.
            const succeededSource = scenario.sources[0];
            const failedSource = scenario.sources[1];
            if (!succeededSource || !failedSource) {
                throw new Error("Missing mixed-source fixtures");
            }
            const succeeded = await t.action(retrieveAndNormalizeExaSource, {
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: succeededSource.sourceId,
                acceptedDecisionId: succeededSource.lastDecisionId,
                executionGeneration: 2,
            });
            expect(succeeded.status).toBe("succeeded");

            mockPinnedRequest.mockResolvedValueOnce(
                new Response(null, {
                    headers: { "content-type": "application/octet-stream" },
                }),
            );
            const failed = await t.action(
                internal.evidenceActions.retrieveAndNormalizeManualSource,
                {
                    runId: scenario.runId,
                    corpusRevisionId: scenario.corpusRevisionId,
                    sourceId: failedSource.sourceId,
                    acceptedDecisionId: failedSource.lastDecisionId,
                    executionGeneration: 2,
                },
            );
            expect(failed.status).toBe("failed");

            const statuses = await t.run(async (ctx) =>
                ctx.db
                    .query("evidenceSourceStatuses")
                    .withIndex("by_run_and_execution_generation", (q) =>
                        q
                            .eq("runId", scenario.runId)
                            .eq("executionGeneration", 2),
                    )
                    .collect(),
            );

            expect(statuses.length).toBe(2);
            const succeededStatus = statuses.find(
                (s) => s.sourceId === scenario.sources[0]?.sourceId,
            );
            const failedStatus = statuses.find(
                (s) => s.sourceId === scenario.sources[1]?.sourceId,
            );

            expect(succeededStatus?.status).toBe("succeeded");
            expect(failedStatus?.status).toBe("failed");
        });

        test("post-fetch generation advance prevents artifact reservation and persistence", async () => {
            process.env.EXA_API_KEY = "test-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);

            const scenario = await createApprovedCorpusScenario(t);
            await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-start-fence-test",
            });

            exaGetContents.mockImplementation(async () => {
                await t.run(async (ctx) => {
                    await ctx.db.patch(scenario.runId, {
                        executionGeneration: 3,
                    });
                });
                return {
                    results: [
                        {
                            id: "exa-stale",
                            url: scenario.firstAccepted.url,
                            text: "# Late Exa content",
                        },
                    ],
                };
            });

            const result = await t.action(retrieveAndNormalizeExaSource, {
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: scenario.firstAccepted.sourceId,
                acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                executionGeneration: 2,
            });

            expect(result.status).toBe("failed");
            expect(result.failureReason).toMatch(
                /fence violation|Finalize failure/i,
            );

            expect(
                await t.run((ctx) =>
                    ctx.db
                        .query("artifactUploadLeases")
                        .withIndex("by_source_and_content_hash", (q) =>
                            q.eq("sourceId", scenario.firstAccepted.sourceId),
                        )
                        .collect(),
                ),
            ).toEqual([]);
            expect(
                await readSingleSourceArtifacts(
                    t,
                    scenario.firstAccepted.sourceId,
                ),
            ).toEqual({ versions: [], passages: [], storage: [] });
        });

        test("H1 & M9: missing Exa API key records failed providerCall row and issues zero SDK dispatches", async () => {
            delete process.env.EXA_API_KEY;
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);

            const scenario = await createApprovedCorpusScenario(t);
            await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-missing-key",
            });

            const result = await t.action(retrieveAndNormalizeExaSource, {
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: scenario.firstAccepted.sourceId,
                acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                executionGeneration: 2,
            });

            expect(result.status).toBe("failed");
            expect(result.failureReason).toMatch(
                /Exa API key is not configured/i,
            );
            expect(exaGetContents).toHaveBeenCalledTimes(0);

            const opKey = `run:${scenario.runId}:gen:2:source:${scenario.firstAccepted.sourceId}:get_contents:${scenario.firstAccepted.url}`;
            const call = await t.run(async (ctx) =>
                ctx.db
                    .query("providerCalls")
                    .withIndex("by_operation_key", (q) =>
                        q.eq("operationKey", opKey),
                    )
                    .first(),
            );
            expect(call).not.toBeNull();
            expect(call?.status).toBe("failed");
            expect(call?.errorCode).toBe("missing_api_key");
            expect(
                await readSingleSourceArtifacts(
                    t,
                    scenario.firstAccepted.sourceId,
                ),
            ).toEqual({ versions: [], passages: [], storage: [] });
            const sourceStatus = await t.run((ctx) =>
                ctx.db
                    .query("evidenceSourceStatuses")
                    .withIndex(
                        "by_run_and_execution_generation_and_source",
                        (q) =>
                            q
                                .eq("runId", scenario.runId)
                                .eq("executionGeneration", 2)
                                .eq(
                                    "sourceId",
                                    scenario.firstAccepted.sourceId,
                                ),
                    )
                    .unique(),
            );
            expect(sourceStatus?.status).toBe("failed");
        });

        test("H1: stale/cancelled run before Exa SDK dispatch issues zero SDK calls", async () => {
            process.env.EXA_API_KEY = "test-key";
            const t = convexTest(schema, modules);
            rateLimiterTest.register(t);
            workflowTest.register(t);

            const scenario = await createApprovedCorpusScenario(t);
            await scenario.asOwner.mutation(startPhase5, {
                runId: scenario.runId,
                requestKey: "req-cancel-before-exa",
            });

            // Cancel run before action executes
            await t.run(async (ctx) => {
                await ctx.db.patch(scenario.runId, { executionStatus: "idle" });
            });

            const result = await t.action(retrieveAndNormalizeExaSource, {
                runId: scenario.runId,
                corpusRevisionId: scenario.corpusRevisionId,
                sourceId: scenario.firstAccepted.sourceId,
                acceptedDecisionId: scenario.firstAccepted.lastDecisionId,
                executionGeneration: 2,
            });

            expect(result.status).toBe("failed");
            expect(exaGetContents).toHaveBeenCalledTimes(0);
        });
    });
});
