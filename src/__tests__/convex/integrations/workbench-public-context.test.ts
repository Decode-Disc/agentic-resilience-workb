import { api, internal } from "@convex/_generated/api";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { getFunctionName } from "convex/server";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    dispatchLookup,
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import {
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";

const dnsLookup = vi.hoisted(() =>
    vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
);
vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = dnsLookup;
    return { ...actual, default: { ...actual, lookup }, lookup };
});
vi.mock("@convex/sourceActions", () => ({
    requestPinnedPublicSource: vi.fn(),
}));

afterEach(() => {
    vi.mocked(requestPinnedPublicSource).mockReset();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});
test("public discovery returns dated search results without reading and deduplicates factual progress", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const contentsRequests: unknown[] = [];
    const results = [
        {
            id: "old",
            url: "https://example.com/april",
            title: "April announcement",
            publishedDate: "2026-04-09",
        },
        {
            id: "unknown",
            url: "https://example.org/context",
            title: "Undated context",
        },
        {
            id: "private",
            url: "https://127.0.0.1/private",
            title: "Private destination",
        },
    ];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init) => {
            if (String(url).endsWith("/contents"))
                contentsRequests.push(JSON.parse(init.body));
            return Response.json({ results, costDollars: { total: 0.01 } });
        }),
    );
    const f = await enqueueLookup(
        "recent announcement",
        1,
        "search_public_context",
    );
    const first = await dispatchLookup(f);
    assert(first.kind === "success", JSON.stringify(first));
    expect(JSON.parse(first.valueJson)).toEqual({
        searchId: f.requestId,
        searchResults: [
            {
                url: "https://example.com/april",
                title: "April announcement",
                publisher: "example.com",
                publishedAt: "2026-04-09T00:00:00.000Z",
                publishedDate: {
                    kind: "publication",
                    origin: {
                        kind: "metadata",
                        label: "Exa search publishedDate",
                        raw: "2026-04-09",
                    },
                    precision: "day",
                    value: "2026-04-09",
                },
                reference: expect.any(String),
            },
            {
                url: "https://example.org/context",
                title: "Undated context",
                publisher: "example.org",
                publishedAt: null,
                reference: expect.any(String),
            },
        ],
    });
    const progress = (await f.t.run((ctx) => ctx.db.get(f.missionId)))
        ?.progressKeys;
    expect(progress).toHaveLength(2);
    expect(await dispatchLookup(f)).toEqual(first);
    results.reverse();
    const secondId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 1,
        cause: "reformulation",
        input: {
            kind: "search_public_context",
            query: "reformulated announcement",
            messageId: f.messageId,
        },
    });
    const second = await dispatchFixtureOperation(f.t, {
        requestId: secondId,
        expectedGeneration: 1,
    });
    assert(second.kind === "success", JSON.stringify(second));
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.missionId)))?.progressKeys,
    ).toEqual(progress);
    expect(contentsRequests).toEqual([]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            operation: "framing_context_search",
            status: "succeeded",
            searchQuery:
                "CCC Intelligent Solutions Holdings Inc.: recent announcement\nSeek official material and independent sources that can challenge it.",
        },
        {
            operation: "framing_context_search",
            status: "succeeded",
            searchQuery:
                "CCC Intelligent Solutions Holdings Inc.: reformulated announcement\nSeek official material and independent sources that can challenge it.",
        },
    ]);
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).not.toHaveProperty(
        "sourcePreparationId",
    );
    expect(
        (await f.client.query(api.framing.get, { runId: f.runId }))?.revision,
    ).toBe(1);
});

test.each([
    "empty",
    "unconfigured",
    "unknown dispatch",
] as const)("public discovery distinguishes %s without adopting progress or retrying", async (state) => {
    vi.stubEnv("EXA_API_KEY", state === "unconfigured" ? "" : "fixture-only");
    const transport = vi.fn(async () => {
        if (state === "unknown dispatch")
            throw new TypeError("Connection lost after dispatch");
        return Response.json({ results: [], costDollars: { total: 0.007 } });
    });
    vi.stubGlobal("fetch", transport);
    const f = await enqueueLookup(
        "an unresolved event",
        1,
        "search_public_context",
    );
    const outcome = await dispatchLookup(f);
    expect(outcome).toEqual(
        state === "empty"
            ? {
                  kind: "success",
                  valueJson: JSON.stringify({
                      searchId: f.requestId,
                      searchResults: [],
                  }),
                  progressKeys: [],
              }
            : {
                  kind: "unavailable",
                  code:
                      state === "unconfigured"
                          ? "missing_configuration"
                          : "framing_provider_failed",
              },
    );
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.missionId)))?.progressKeys,
    ).toEqual([]);
    expect(await dispatchLookup(f)).toEqual(outcome);
    expect(transport).toHaveBeenCalledTimes(state === "unconfigured" ? 0 : 1);
    const receipts = await providerReceipts(f);
    expect(receipts).toHaveLength(state === "unconfigured" ? 0 : 1);
    if (state === "unknown dispatch")
        expect(receipts[0]).toMatchObject({
            status: "failed",
            dispatchOutcome: "unknown",
            retryable: false,
        });
});

test.each([
    "Keep the saved program unchanged.",
    "Pause research.",
])("public discovery refuses unauthorized analyst instructions before I/O: %s", async (text) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const transport = vi.fn(() => {
        throw new Error("Unauthorized I/O");
    });
    vi.stubGlobal("fetch", transport);
    const f = await enqueueLookup(
        "recent event",
        1,
        "search_public_context",
        text,
    );
    expect(await dispatchLookup(f)).toEqual({
        kind: "unavailable",
        code: "instruction_not_authorized",
    });
    expect(transport).not.toHaveBeenCalled();
    expect(await providerReceipts(f)).toEqual([]);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.missionId)))?.progressKeys,
    ).toEqual([]);
});

test.each([
    [
        "balanced",
        "Seek official material and independent sources that can challenge it.",
    ],
    [
        "first_party_depth",
        "Prioritize relevant issuer and regulatory publications.",
    ],
    [
        "independent_scrutiny",
        "Prioritize independent material that can test the account.",
    ],
] as const)("framing discovery applies the selected coverage priority before provider dispatch: %s", async (preset, orientation) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const bodies: Array<{ query: string }> = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
            bodies.push(JSON.parse(String(init.body)));
            return Response.json({
                results: [
                    {
                        id: "context",
                        url: "https://example.org/context",
                        title: "Workflow announcement",
                        publishedDate: "2026-11-01",
                    },
                ],
                costDollars: { total: 0.01 },
            });
        }),
    );
    const f = await enqueueLookup(
        "recent announcement",
        1,
        "search_public_context",
        undefined,
        undefined,
        preset,
    );
    const result = await dispatchLookup(f);
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        searchId: f.requestId,
        searchResults: [
            {
                url: "https://example.org/context",
                title: "Workflow announcement",
            },
        ],
    });
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    assert(run?.companySnapshot);
    assert(bodies[0]);
    expect(bodies[0].query).toBe(
        `${run.companySnapshot.legalName}: recent announcement\n${orientation}`,
    );
    const receipts = await providerReceipts(f);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
        status: "succeeded",
        searchQuery: bodies[0].query,
    });
});

test("framing discovery can request an official filing under independent scrutiny", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const bodies: Array<{ query: string }> = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
            bodies.push(JSON.parse(String(init.body)));
            return Response.json({ results: [], costDollars: { total: 0.01 } });
        }),
    );
    const f = await enqueueLookup(
        "filing",
        1,
        "search_public_context",
        undefined,
        undefined,
        "independent_scrutiny",
        "official",
    );
    expect(await dispatchLookup(f)).toMatchObject({ kind: "success" });
    assert(bodies[0]);
    expect(bodies[0].query).toBe(
        "CCC Intelligent Solutions Holdings Inc.: filing\nPrioritize relevant issuer and regulatory publications.",
    );
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    expect(run?.coveragePreset).toBe("independent_scrutiny");
    expect(run?.publicContextAllowance).toEqual({ searches: 5, readings: 1 });
    expect((await providerReceipts(f))[0]).toMatchObject({
        searchQuery: bodies[0].query,
        status: "succeeded",
    });
});

test.each([
    512, 513,
])("framing discovery counts orientation within the %s character query", async (length) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetcher = vi.fn(async () =>
        Response.json({ results: [], costDollars: { total: 0.01 } }),
    );
    vi.stubGlobal("fetch", fetcher);
    const orientation =
        "Prioritize relevant issuer and regulatory publications.";
    const f = await enqueueLookup(
        "x".repeat(length - orientation.length - 1),
        1,
        "search_public_context",
        undefined,
        undefined,
        "first_party_depth",
    );
    const result = await dispatchLookup(f);
    if (length === 512) {
        expect(result).toMatchObject({ kind: "success" });
        expect((await providerReceipts(f))[0]).toMatchObject({
            status: "succeeded",
            searchQuery: `CCC Intelligent Solutions Holdings Inc.: ${"x".repeat(length - orientation.length - 1)}\n${orientation}`,
        });
    } else {
        expect(result).toMatchObject({
            kind: "unavailable",
            code: "discovery_query_invalid",
            issues: [{ path: "query" }],
        });
        expect(fetcher).not.toHaveBeenCalled();
        expect(await providerReceipts(f)).toEqual([]);
    }
});

test("framing discovery refuses an invalid focus at input validation", async () => {
    const f = await enqueueLookup(
        "filing",
        1,
        "search_public_context",
        undefined,
        undefined,
    );
    const before = await f.t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    await expect(
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "invalid-focus",
            input: {
                kind: "search_public_context",
                messageId: f.messageId,
                query: "filing",
                // @ts-expect-error Exercise untrusted runtime input rather than a valid typed caller.
                focus: "issuer-only",
            },
        }),
    ).rejects.toThrow();
    expect(
        await f.t.run((ctx) =>
            ctx.db.query("agentOperationRequests").collect(),
        ),
    ).toEqual(before);
    expect(await providerReceipts(f)).toEqual([]);
});

test("an expired writer cannot send public discovery after claiming the operation", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetchResult = vi.fn(async () =>
        Response.json({ results: [], costDollars: { total: 0 } }),
    );
    vi.stubGlobal("fetch", fetchResult);
    const { t, missionId, requestId } = await enqueueLookup(
        "recent announcement",
        1,
        "search_public_context",
    );
    const piLease = await claimFixturePiLease(t, missionId, 1);
    const outcome = await t.action((ctx) =>
        ctx.runAction(internal.execution.operations.dispatch, {
            requestId,
            expectedGeneration: 1,
            piLease,
        }),
    );
    // The real dispatch proves this setup has the provider authority the expiry case needs.
    expect(outcome.kind).toBe("success");

    const next = await enqueueLookup(
        "another announcement",
        1,
        "search_public_context",
    );
    const lease = await claimFixturePiLease(next.t, next.missionId, 1);
    fetchResult.mockClear();
    const stalled = await next.t.action(async (ctx) => {
        const { _handler: execute } = (
            await import("@convex/execution/operations")
        ).dispatch as typeof import("@convex/execution/operations").dispatch & {
            _handler: (
                ctx: import("@convex/_generated/server").ActionCtx,
                args: {
                    requestId: typeof next.requestId;
                    expectedGeneration: number;
                    piLease: typeof lease;
                },
            ) => Promise<unknown>;
        };
        return execute(
            {
                ...ctx,
                runMutation: async (reference, ...args) => {
                    const result = await ctx.runMutation(reference, ...args);
                    if (
                        getFunctionName(reference) ===
                        getFunctionName(internal.execution.operations.claim)
                    )
                        await next.t.run((tx) =>
                            tx.db.patch(lease.sessionId, {
                                leaseUntil: Date.now(),
                            }),
                        );
                    return result;
                },
            },
            {
                requestId: next.requestId,
                expectedGeneration: 1,
                piLease: lease,
            },
        );
    });
    expect(stalled).toMatchObject({ code: "pi_writer_fenced" });
    expect(fetchResult).not.toHaveBeenCalled();
    expect(await providerReceipts(next)).toEqual([]);
});

test("public discovery journals the unknown date and search-result progress identity", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const searchResult = {
        url: "https://example.org/news",
        title: "Product news",
        publisher: "example.org",
        publishedAt: null,
    };
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json({
                results: [
                    {
                        id: "news",
                        url: searchResult.url,
                        title: searchResult.title,
                    },
                ],
            }),
        ),
    );
    const f = await enqueueLookup(
        "recent news",
        1,
        "search_public_context",
        undefined,
        undefined,
    );
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const searchResults = JSON.parse(outcome.valueJson).searchResults;
    expect(searchResults).toEqual([
        { ...searchResult, reference: expect.any(String) },
    ]);
    const mission = await f.t.run((ctx) => ctx.db.get(f.missionId));
    expect(mission?.progressKeys).toContain(
        sha256Hex(
            stableStringify({ kind: "public_search_result", ...searchResult }),
        ),
    );
});
