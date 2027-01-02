import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { completeSources, readSourcesCoverage } from "@convex/domain/sources";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { execute } from "@convex/sourcesMissionActions";
import { type FunctionArgs, getFunctionName } from "convex/server";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    claimFixtureOperation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    seedCapturedSources,
    seedInstruction,
} from "@/__tests__/setup/sources-mission";

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]);
    return { ...actual, default: { ...actual, lookup }, lookup };
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

test("confirmed discovery survives a committed settlement whose acknowledgement is lost without repeating provider work", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetch = vi.fn(
        async (_url: string, _init: RequestInit) =>
            new Response(
                JSON.stringify({
                    results: [],
                    searchTime: 7,
                    costDollars: { total: 0.01 },
                }),
                { status: 200 },
            ),
    );
    vi.stubGlobal("fetch", fetch);
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                coveragePolicy: {
                    version: "sources_coverage_v1",
                    preset: "independent_scrutiny",
                },
            },
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "lost-settlement-ack",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Additional material",
                focus: "official",
            },
        },
    );
    expect(
        await claimFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "outcome", outcome: { kind: "waiting" } });
    const registered = execute as typeof execute & {
        _handler(
            ctx: ActionCtx,
            args: FunctionArgs<typeof internal.sourcesMissionActions.execute>,
        ): Promise<unknown>;
    };
    let lost = false;
    await expect(
        f.t.action((ctx) =>
            registered._handler(
                {
                    ...ctx,
                    runMutation: async (reference, args) => {
                        const result = await ctx.runMutation(reference, args);
                        if (
                            getFunctionName(reference) ===
                                "providerCalls:recordAttempt" &&
                            args &&
                            typeof args === "object" &&
                            "status" in args &&
                            args.status === "succeeded" &&
                            !lost
                        ) {
                            lost = true;
                            throw Error(
                                "simulated lost settlement acknowledgement",
                            );
                        }
                        return result;
                    },
                },
                { requestId, expectedGeneration: 4, epoch: 1 },
            ),
        ),
    ).resolves.toMatchObject({
        kind: "unavailable",
        code: "operation_outcome_unknown",
    });
    const calls = await f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(10),
    );
    expect(
        calls.find((c) => c.operation === "source_need_search"),
    ).toMatchObject({
        status: "succeeded",
        reportedCost: 0.01,
        dispatchOutcome: "response_received",
        usage: { searchTime: 7, returned: 0, accepted: 0, rejected: 0 },
    });
    expect(
        await f.t.action((ctx) =>
            registered._handler(ctx, {
                requestId,
                expectedGeneration: 4,
                epoch: 1,
            }),
        ),
    ).toBeNull();
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "unavailable", code: "operation_outcome_unknown" },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = fetch.mock.calls[0]?.[1].body;
    assert(typeof body === "string");
    expect(JSON.parse(body).query).toBe(
        "Additional material\nPrioritize relevant issuer and regulatory publications.",
    );
});

/** A Sources agent's own search request, under its running mission. */
async function requestSearch(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    query: string,
    needId = "common-context",
) {
    return f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: query,
        input: {
            kind: "discover_sources_for_need",
            needId,
            query,
        },
    });
}

/** What the Sources agent is told about its current work on its next turn. */
async function readActiveWork(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
) {
    return f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        const run = await ctx.db.get(f.runId);
        assert(mission && run);
        const context = await getAgentDefinition("sources_v1").context(
            ctx,
            mission,
            run,
        );
        assert(context.kind === "ready");
        return context.context.activeWork as {
            searchResults: {
                sourceId: string;
                canonicalUrl: string;
                foundForNeedIds: string[];
                capture: string;
            }[];
        };
    });
}

/** Makes Exa answer the next searches with these results. */
function answerSearchWith(results: Record<string, unknown>[]) {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ results })),
    );
}

/** The documents a completed search told the agent about. */
async function searchedDocuments(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    requestId: Id<"agentOperationRequests">,
) {
    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    assert(request?.outcome?.kind === "success");
    const { documents } = JSON.parse(request.outcome.valueJson) as {
        documents: {
            sourceId: Id<"sources">;
            status: string;
            url: string;
            searchExcerpt?: string;
        }[];
    };
    return documents;
}

test("a need search shows each result's excerpt without storing it on the source", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    answerSearchWith([
        {
            id: "agreement",
            url: "https://example.com/agreement",
            title: "Agreement",
            highlights: ["The agreement covers claims software."],
        },
        {
            id: "notice",
            url: "https://example.com/notice",
            title: "Notice",
        },
    ]);
    const f = await seedCapturedSources();
    const requestId = await requestSearch(f, "Claims agreement");

    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });

    const documents = await searchedDocuments(f, requestId);
    expect(
        documents.map(({ url, searchExcerpt }) => [url, searchExcerpt]),
    ).toEqual([
        [
            "https://example.com/agreement",
            "The agreement covers claims software.",
        ],
        ["https://example.com/notice", undefined],
    ]);
    const [agreement] = documents;
    assert(agreement);
    const source = await f.t.run((ctx) => ctx.db.get(agreement.sourceId));
    expect(source).toMatchObject({
        canonicalUrl: "https://example.com/agreement",
    });
    expect(source).not.toHaveProperty("searchExcerpt");
    const { searchResults } = await readActiveWork(f);
    expect(searchResults).toContainEqual(
        expect.objectContaining({ sourceId: agreement.sourceId }),
    );
    expect(JSON.stringify(searchResults)).not.toContain("claims software");
});

test("an excerpt goes to the document found at its address, not to the one at its position", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    const knownPage = await f.t.run((ctx) => ctx.db.get(f.sourceId));
    assert(knownPage);
    const folder = "000137371526000001";
    const filing = `https://www.sec.gov/Archives/edgar/data/1373715/${folder}/annual.htm`;
    await f.t.run(({ db }) =>
        db.insert("sources", {
            dateEvidence: [],
            runId: f.runId,
            canonicalUrl: filing,
            title: "Annual report",
            origin: "sec",
            category: "regulatory",
            secAccessionNumber: "0001373715-26-000001",
            secPrimaryDocument: "annual.htm",
            createdAt: 2,
        }),
    );
    // The first result is a copy of the known filing, which the search lists at the filing's own address.
    answerSearchWith([
        {
            id: "copy",
            url: `https://mirror.example.com/filings/1373715/${folder}/document/annual.htm`,
            title: "Annual report copy",
            highlights: ["Text of the copy."],
        },
        {
            id: "known",
            url: knownPage.canonicalUrl,
            title: "Known page",
            highlights: ["Text found again on the known page."],
        },
        {
            id: "new",
            url: "https://example.com/new",
            title: "New page",
            highlights: ["Text of the new page."],
        },
    ]);
    const requestId = await requestSearch(f, "Annual report");

    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });

    expect(
        (await searchedDocuments(f, requestId)).map(
            ({ url, status, searchExcerpt }) => [url, status, searchExcerpt],
        ),
    ).toEqual([
        [filing, "already_known", undefined],
        [
            knownPage.canonicalUrl,
            "already_known",
            "Text found again on the known page.",
        ],
        ["https://example.com/new", "new", "Text of the new page."],
    ]);
});

/** The agent's next search, answered by Exa, must run whatever became of the previous one. */
async function expectNextSearchToSucceed(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
) {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ results: [] })),
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: await requestSearch(f, "Reformulated query"),
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
}

test.each([
    {
        failure: "Exa refuses",
        answer: async () => new Response(null, { status: 503 }),
        errorCode: "http_503",
        outcomeCode: "discovery_unavailable",
        dispatchOutcome: "response_received",
    },
    {
        failure: "Exa never answers",
        answer: async () => {
            throw new TypeError("fetch failed");
        },
        errorCode: "discovery_unavailable",
        outcomeCode: "discovery_unavailable",
        dispatchOutcome: "unknown",
    },
])("a search fails without stopping its mission when $failure", async ({
    answer,
    errorCode,
    outcomeCode,
    dispatchOutcome,
}) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(answer);
    vi.stubGlobal("fetch", exa);
    const f = await seedCapturedSources();
    const requestId = await requestSearch(f, "Initial query");

    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toEqual({ kind: "unavailable", code: outcomeCode });

    expect(exa).toHaveBeenCalledTimes(1);
    expect(
        (await f.t.run(({ db }) => db.query("providerCalls").collect())).find(
            ({ operation }) => operation === "source_need_search",
        ),
    ).toMatchObject({ status: "failed", errorCode, dispatchOutcome });
    await expectNextSearchToSucceed(f);
});

test("a search whose process dies does not block its mission once its time has run out", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    const requestId = await requestSearch(f, "Lost query");
    await dispatchFixtureOperation(f.t, { requestId, expectedGeneration: 4 });
    const mission = await f.t.run(({ db }) => db.get(f.missionId));
    assert(mission);
    vi.useFakeTimers({ toFake: ["Date"], now: mission.deadlineAt });

    await f.t.mutation(internal.execution.operations.expire, {
        requestId,
        expectedGeneration: 4,
    });

    expect(
        await f.t.run(async ({ db }) => ({
            request: await db.get(requestId),
            mission: await db.get(f.missionId),
        })),
    ).toMatchObject({
        request: {
            status: "completed",
            outcome: { kind: "unavailable", code: "operation_outcome_unknown" },
        },
        mission: { status: mission.status },
    });
});

test("mixed discovery retains usable candidates and partial provider status", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
            new Response(
                JSON.stringify({
                    results: [
                        {
                            id: "valid",
                            url: "https://example.com/guide",
                            title: "Guide",
                        },
                        {
                            id: "invalid",
                            url: "https://127.0.0.1/private",
                            title: "Invalid",
                        },
                    ],
                    searchTime: 7,
                    costDollars: { total: 0.01 },
                }),
                { status: 200 },
            ),
        ),
    );
    const f = await seedCapturedSources();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "mixed-discovery",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Additional material",
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const receipts = await f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(10),
    );
    expect(
        receipts.find((r) => r.operation === "source_need_search"),
    ).toMatchObject({
        status: "partial",
        reportedCost: 0.01,
        dispatchOutcome: "response_received",
        usage: { accepted: 1, rejected: 1, searchTime: 7 },
    });
    const sources = await f.t.run((ctx) =>
        ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) => q.eq("runId", f.runId))
            .collect(),
    );
    expect(sources.map((s) => s.canonicalUrl)).toContain(
        "https://example.com/guide",
    );
    expect(sources.map((s) => s.canonicalUrl)).not.toContain(
        "https://127.0.0.1/private",
    );
});

test.each([
    [
        {
            id: "private-result",
            url: "https://127.0.0.1/private",
            title: "Invalid result",
        },
    ],
    [{ url: "https://127.0.0.1/private", title: "Malformed result" }],
])("entirely rejected discovery is unperformed work rather than a completed documentary gap: %j", async (...results) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
            new Response(
                JSON.stringify({
                    results,
                    searchTime: 7,
                    costDollars: { total: 0.01 },
                }),
                { status: 200 },
            ),
        ),
    );
    const f = await seedCapturedSources();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "invalid-discovery",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Additional documentary material",
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "unavailable", code: "invalid_provider_response" });
    await expect(
        f.t.run((ctx) =>
            completeSources(ctx, f.preparationId, {
                kind: "complete",
                needListRevision: 1,
                needs: [
                    {
                        needId: "common-context",
                        workRequestIds: [requestId],
                        unperformed: [],
                        gap: gapDeclaration("Nothing found."),
                    },
                ],
            }),
        ),
    ).rejects.toThrow("sources_work_unperformed");
    const calls = await f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(10),
    );
    expect(
        calls.find((c) => c.operation === "source_need_search"),
    ).toMatchObject({
        status: "failed",
        errorCode: "invalid_provider_response",
        reportedCost: 0.01,
        dispatchOutcome: "response_received",
        usage: { accepted: 0, rejected: 1, searchTime: 7 },
    });
});

test("a confirmed discovery reply after cancellation settles facts without adopting candidates", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
            await f.t.run((ctx) =>
                ctx.db.patch(f.runId, {
                    executionStatus: "cancelled",
                    executionGeneration: 5,
                }),
            );
            return new Response(
                JSON.stringify({
                    results: [],
                    searchTime: 7,
                    costDollars: { total: 0.01 },
                }),
                { status: 200 },
            );
        }),
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "late-discovery",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Additional documentary material",
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).not.toMatchObject({ kind: "success" });
    const calls = await f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(10),
    );
    expect(
        calls.find((c) => c.operation === "source_need_search"),
    ).toMatchObject({
        status: "succeeded",
        reportedCost: 0.01,
        dispatchOutcome: "response_received",
        usage: { searchTime: 7, accepted: 0, rejected: 0 },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) => q.eq("runId", f.runId))
                .collect(),
        ),
    ).toHaveLength(1);
});

test("two searches for different needs keep each document's first need and state its capture availability", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                needs: [
                    ...preparation.sourcesMission.needs,
                    {
                        id: "need-b",
                        version: 1,
                        information: "Second documentary need",
                        questionIds: [],
                        commonContext: false,
                    },
                ],
            },
        });
    });
    vi.stubGlobal(
        "fetch",
        vi
            .fn()
            .mockResolvedValueOnce(
                Response.json({
                    results: [
                        {
                            id: "first",
                            url: "https://example.com/first",
                            title: "First result",
                        },
                        {
                            id: "shared",
                            url: "https://example.com/shared",
                            title: "Shared result",
                        },
                    ],
                }),
            )
            .mockResolvedValueOnce(
                Response.json({
                    results: [
                        {
                            id: "shared",
                            url: "https://example.com/shared",
                            title: "Shared again",
                        },
                        {
                            id: "second",
                            url: "https://example.com/second",
                            title: "Second result",
                        },
                    ],
                }),
            ),
    );
    const firstRequestId = await requestSearch(f, "First need query");
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: firstRequestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const secondRequestId = await requestSearch(
        f,
        "Second need query",
        "need-b",
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: secondRequestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });

    const secondRequest = await f.t.run((ctx) => ctx.db.get(secondRequestId));
    assert(secondRequest?.outcome?.kind === "success");
    expect(JSON.parse(secondRequest.outcome.valueJson)).toMatchObject({
        documents: [
            {
                url: "https://example.com/shared",
                title: "Shared result",
                status: "already_known",
                acquisitionReference: expect.any(String),
            },
            {
                url: "https://example.com/second",
                status: "new",
            },
        ],
    });

    const before = await readActiveWork(f);
    expect(
        before.searchResults.find(
            (result) => result.canonicalUrl === "https://example.com/first",
        ),
    ).toMatchObject({
        foundForNeedIds: ["common-context"],
        capture: "not_captured",
    });
    expect(
        before.searchResults.find(
            (result) => result.canonicalUrl === "https://example.com/shared",
        ),
    ).toMatchObject({ foundForNeedIds: ["common-context"] });
    expect(
        before.searchResults.find(
            (result) => result.canonicalUrl === "https://example.com/second",
        ),
    ).toMatchObject({ foundForNeedIds: ["need-b"] });

    const firstSourceId = before.searchResults.find(
        (result) => result.canonicalUrl === "https://example.com/first",
    )?.sourceId;
    assert(firstSourceId);
    await f.t.run(async (ctx) => {
        const storageId = await ctx.storage.store(
            new Blob(["Captured discovered document"], { type: "text/plain" }),
        );
        await ctx.db.insert("sourceCaptures", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: firstSourceId as Id<"sources">,
            preparationId: f.preparationId,
            executionGeneration: 4,
            captureKey: "discovered-capture",
            requestInputHash: "discovered-input",
            status: "committed",
            requestedUrl: "https://example.com/first",
            storageId,
            contentHash: "discovered-content",
            byteCount: 29,
            mediaType: "text/plain",
            normalizerVersion: "test-v1",
            readingCompleteness: "complete",
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
    });
    const after = await readActiveWork(f);
    expect(
        after.searchResults.find(
            (result) => result.canonicalUrl === "https://example.com/first",
        ),
    ).toMatchObject({ capture: "full" });
});

test.each([
    "before the search starts",
    "while the provider answers",
] as const)("a search counts as performed when the analyst adds another need %s", async (moment) => {
    vi.useFakeTimers();
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedInstruction(await seedCapturedSources());
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                coveragePolicy: {
                    version: "sources_coverage_v1",
                    preset: "independent_scrutiny",
                },
            },
        });
    });
    const addNeed = () =>
        f.t.mutation(internal.workbench.processInstructions, {
            runId: f.runId,
        });
    const provider = vi.fn(async () => {
        if (moment === "while the provider answers") await addNeed();
        return Response.json({
            results: [
                {
                    id: "found",
                    url: "https://example.com/found",
                    title: "Found",
                },
            ],
        });
    });
    vi.stubGlobal("fetch", provider);
    const requestId = await requestSearch(f, "Workflow evidence");
    const args = { requestId, expectedGeneration: 4 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    if (moment === "before the search starts") await addNeed();

    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 1,
        }),
    ).toMatchObject({ kind: "success" });

    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation);
    expect(preparation.sourcesMission).toMatchObject({
        needListRevision: 2,
        searches: 1,
    });
    expect(provider).toHaveBeenCalledOnce();
    expect(
        await f.t.run((ctx) => readSourcesCoverage(ctx, preparation)),
    ).toMatchObject({ searches: [{ outcome: "performed" }] });
});

test("full candidate capacity refuses discovery before provider work and does not establish a search", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetch = vi
        .fn()
        .mockResolvedValue(
            new Response(
                JSON.stringify({ results: [], costDollars: { total: 0.01 } }),
                { status: 200 },
            ),
        );
    vi.stubGlobal("fetch", fetch);
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        for (let i = 1; i < 48; i++)
            await ctx.db.insert("sources", {
                dateEvidence: [],
                runId: f.runId,
                canonicalUrl: `https://example.com/${i}`,
                title: `Candidate ${i}`,
                origin: "exa",
                category: "search_result",
                createdAt: 1,
            });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "full-candidates",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Additional documentary material",
            },
        },
    );
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(outcome).toMatchObject({
        kind: "refused",
        code: "source_search_result_limit",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .take(1),
        ),
    ).toEqual([]);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.searches,
    ).toBe(0);
});

test("discovery retains provider-declared cost and search telemetry", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
            new Response(
                JSON.stringify({
                    results: [],
                    searchTime: 7,
                    costDollars: { total: 0.01 },
                }),
                { status: 200 },
            ),
        ),
    );
    const f = await seedCapturedSources();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "search-telemetry",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Additional documentary material",
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const receipts = await f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(10),
    );
    expect(
        receipts.find((r) => r.operation === "source_need_search"),
    ).toMatchObject({
        status: "succeeded",
        reportedCost: 0.01,
        usage: { searchTime: 7, accepted: 0, rejected: 0 },
    });
    const receipt = receipts.find((r) => r.operation === "source_need_search");
    assert(receipt?.inputHash && receipt.stepKey);
    const identity = {
        runId: f.runId,
        corpusRevisionId: f.corpusRevisionId,
        preparationId: f.preparationId,
        executionGeneration: 4,
        workflowVersion: receipt.workflowVersion,
        stepKey: receipt.stepKey,
        service: "exa" as const,
        operation: receipt.operation,
        operationKey: receipt.operationKey,
        attempt: receipt.attempt,
        status: "succeeded" as const,
    };
    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, identity),
    ).rejects.toThrow("attempt_identity_conflict");
    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            ...identity,
            inputHash: "0".repeat(64),
        }),
    ).rejects.toThrow("attempt_identity_conflict");
});
