import "@/__tests__/setup/public-dns";
import { internal } from "@convex/_generated/api";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import {
    MAX_EXA_TEXT_CHARACTERS,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";
import { assert, expect, test, vi } from "vitest";
import {
    dispatchLookup,
    enqueueLookup,
    type Lookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import { recordFixtureAttempt } from "@/__tests__/setup/pi-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

const first = { id: "first", url: "https://example.com/first" };
const second = { id: "second", url: "https://example.org/second" };
const omitted = { id: "omitted", url: "https://example.net/omitted" };
const urls = [first.url, second.url, omitted.url];
// These are the wire input and key recorded by the legacy query operation.
const legacyInput = { urls, options: { text: { maxCharacters: 1024 } } };

function legacyAttempt(f: Lookup, workflowVersion: number) {
    return {
        missionId: f.missionId,
        runId: f.runId,
        workflowVersion,
        executionGeneration: 1,
        operationRequestId: f.requestId,
        service: "exa" as const,
        operation: "framing_context_read",
        stepKey: "framing_context_read",
        operationKey: `workbench:${f.requestId}:framing_context_read`,
        inputHash: sha256Hex(stableStringify(legacyInput)),
        attempt: 1,
    };
}

function simulateSearchAndContents() {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const requests: unknown[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (endpoint: RequestInfo | URL, init?: RequestInit) => {
            if (String(endpoint).endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            ...first,
                            title: "First",
                            publishedDate: "2025-04-09",
                        },
                        { ...second, title: "Second" },
                        { ...omitted, title: "Omitted" },
                        {
                            id: "private",
                            url: "https://127.0.0.1/private",
                            title: "Private lead",
                        },
                    ],
                });
            assert(typeof init?.body === "string");
            requests.push(JSON.parse(init.body));
            return Response.json({
                results: [
                    {
                        ...second,
                        text: "Second publication.",
                        publishedDate: "2025-04-15",
                    },
                    { ...first, text: " First publication. " },
                    {
                        id: "other",
                        url: "https://example.org/other",
                        text: "Unrequested.",
                    },
                ],
                costDollars: { total: 0.003 },
            });
        }),
    );
    return requests;
}

test("a verification query reads the matched publications with one reading grant and one receipt", async () => {
    const requests = simulateSearchAndContents();
    const f = await enqueueLookup("licensing requirements");
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        status: "observed",
        references: [
            {
                url: first.url,
                publisher: "example.com",
                excerpt: "First publication.",
                publishedAt: Date.UTC(2025, 3, 9),
                dates: {
                    publication: {
                        status: "known",
                        evidence: [
                            {
                                value: "2025-04-09",
                                origin: { label: "Exa search publishedDate" },
                            },
                        ],
                    },
                },
            },
            {
                url: second.url,
                publisher: "example.org",
                excerpt: "Second publication.",
                publishedAt: Date.UTC(2025, 3, 15),
                dates: {
                    publication: {
                        status: "known",
                        evidence: [
                            {
                                value: "2025-04-15",
                                origin: { label: "Exa contents publishedDate" },
                            },
                        ],
                    },
                },
            },
        ],
    });
    await expect(dispatchLookup(f)).resolves.toEqual(outcome);
    expect(requests).toEqual([{ urls, text: legacyInput.options.text }]);
    const version = (await f.t.run((ctx) => ctx.db.get(f.missionId)))
        ?.definitionVersion;
    assert(version);
    expect(await providerReceipts(f)).toMatchObject([
        { operation: "framing_context_search", status: "succeeded" },
        {
            ...legacyAttempt(f, version),
            status: "succeeded",
            dispatchOutcome: "response_received",
            reportedCost: 0.003,
        },
    ]);

    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            publicContextAllowance: { searches: 2, readings: 1 },
        }),
    );
    const next = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 1,
        cause: "another-verification",
        input: {
            kind: "verify_public_context",
            messageId: f.messageId,
            query: "different licensing evidence",
        },
    });
    await expect(dispatchLookup({ ...f, requestId: next })).resolves.toEqual({
        kind: "unavailable",
        code: "public_context_allowance_exhausted",
    });
    expect(requests).toHaveLength(1);
}, 30_000);

test("a pre-change query receipt prevents another Contents dispatch and can settle a late response", async () => {
    const requests = simulateSearchAndContents();
    const f = await enqueueLookup("licensing requirements", 2);
    const receipt = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        const attempt = legacyAttempt(f, mission.definitionVersion);
        const id = await ctx.db.insert("providerCalls", {
            ...attempt,
            status: "started",
            createdAt: Date.now(),
            leaseExpiresAt: Date.now() + 10_000,
        });
        return { id, attempt };
    });
    const outcome = await dispatchLookup(f);
    expect(requests).toEqual([]);
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "operation_outcome_unknown",
    });
    await expect(
        recordFixtureAttempt(f.t, {
            ...receipt.attempt,
            status: "succeeded",
            dispatchOutcome: "response_received",
            reportedCost: 0.003,
        }),
    ).resolves.toMatchObject({
        providerCallId: receipt.id,
        status: "succeeded",
    });
    expect(await providerReceipts(f)).toHaveLength(2);
});

test.each([
    {
        guard: "single read on a query",
        query: "licensing requirements",
        batchUrls: undefined,
    },
    {
        guard: "batch on a supplied reference",
        query: first.url,
        batchUrls: urls,
    },
    { guard: "non-canonical URL", batchUrls: [`${first.url}#excerpt`] },
    { guard: "duplicate URLs", batchUrls: [first.url, first.url] },
    {
        guard: "too many URLs",
        batchUrls: Array.from(
            { length: SOURCES_MAX_EVIDENCE_REFERENCES + 1 },
            (_, index) => `https://example.com/lead-${index}`,
        ),
    },
    { guard: "wrong input hash", batchUrls: urls, wrongHash: "0".repeat(64) },
])("admission refuses $guard without recording a provider attempt", async ({
    query = "licensing requirements",
    batchUrls,
    wrongHash,
}) => {
    const f = await enqueueLookup(query);
    await f.t.run((ctx) => ctx.db.patch(f.requestId, { status: "running" }));
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        {
            requestId: f.requestId,
            expectedGeneration: 1,
        },
    );
    await expect(
        recordFixtureAttempt(f.t, {
            ...legacyAttempt(f, authority.workflowVersion),
            corpusRevisionId: authority.corpusRevisionId,
            inputHash:
                wrongHash ??
                sha256Hex(
                    stableStringify({
                        urls: batchUrls ?? [first.url],
                        options: {
                            text: batchUrls
                                ? legacyInput.options.text
                                : { maxCharacters: MAX_EXA_TEXT_CHARACTERS },
                        },
                    }),
                ),
            batchUrls,
            status: "started",
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await providerReceipts(f)).toEqual([]);
});
