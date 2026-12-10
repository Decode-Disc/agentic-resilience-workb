import { createHash } from "node:crypto";
import { api, internal } from "@convex/_generated/api";
import { readDocument, sourcesReadingAuthority } from "@convex/documentReading";
import { type DateEvidence, documentDates } from "@convex/domain/documentDates";
import { readingStepIdentity } from "@convex/domain/documentReadingPlan";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { readPreparationRecovery } from "@convex/domain/sourcePreparationReview";
import { secSubmissionsUrl } from "@convex/integrations/sec";
import { PREPARATION_RECOVERY_COOLDOWN_MS } from "@convex/resourcePolicy";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { readRetainedBody } from "@/__tests__/setup/retained-history";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import {
    dispatchSourcesOperation,
    seedCapturedSources,
    sourcesTestEnvelope,
} from "@/__tests__/setup/sources-mission";

const { lookupMock } = vi.hoisted(() => ({
    lookupMock: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    return {
        ...actual,
        default: { ...actual, lookup: lookupMock },
        lookup: lookupMock,
    };
});
vi.mock("@convex/sourceActions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@convex/sourceActions")>()),
    requestPinnedPublicSource: vi.fn(async (url, _address, options) =>
        globalThis.fetch(url, {
            headers: options?.headers,
            signal: options?.signal,
        }),
    ),
}));

beforeEach(() => {
    lookupMock
        .mockReset()
        .mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.useRealTimers();
});

test("source rows require date evidence even when it is empty", async () => {
    const { t, sourceId } = await seedSourcePreparation();
    await expect(
        t.run((ctx) => ctx.db.patch(sourceId, { dateEvidence: undefined })),
    ).rejects.toThrow("Missing required field `dateEvidence`");
});

test("source rows reject legacy publication fields", async () => {
    const { t, sourceId } = await seedSourcePreparation();
    await expect(
        t.run((ctx) => {
            const legacy = { publishedAt: Date.UTC(2026, 4, 7) };
            return ctx.db.patch(sourceId, { dateEvidence: [], ...legacy });
        }),
    ).rejects.toThrow("Unexpected field `publishedAt`");
});

test("claims one preparation for active discovery without accepting the corpus", async () => {
    const { t, runId, corpusRevisionId } = await seedSourcePreparation();
    const args = { runId, corpusRevisionId, expectedExecutionGeneration: 3 };
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        args,
    );
    expect(
        await t.mutation(internal.sourcePreparation.claimForDiscovery, args),
    ).toBe(preparationId);
    const state = await t.run(async (ctx) => ({
        preparation: await ctx.db.get(preparationId),
        revision: await ctx.db.get(corpusRevisionId),
        sourceVersions: await ctx.db
            .query("sourceVersions")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .take(2),
    }));
    expect(state.preparation).toMatchObject({
        kind: "preparation",
        status: "started",
        executionGeneration: 3,
    });
    expect(state.revision?.status).toBe("draft");
    expect(state.sourceVersions).toHaveLength(0);
});

test("captures public candidate bytes once without an accepted decision or analytical passages", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn(
        async () =>
            new Response(
                JSON.stringify({
                    results: [
                        {
                            id: "exa-capture",
                            url: "https://www.servicenow.com/products/workflows.html",
                            text: "CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) -- ServiceNow provides workflow software.",
                            publishedDate: "2026-10-29",
                        },
                    ],
                }),
                { headers: { "Content-Type": "application/json" } },
            ),
    );
    vi.stubGlobal("fetch", fetch);
    const result = await t.action(
        internal.sourcePreparationActions.inspectSource,
        { preparationId, sourceId },
    );
    expect(result.status).toBe("complete");
    expect(result.sourceCaptureId).toBeDefined();
    const repeated = await t.action(
        internal.sourcePreparationActions.inspectSource,
        { preparationId, sourceId },
    );
    expect(repeated.sourceCaptureId).toBe(result.sourceCaptureId);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(lookupMock).toHaveBeenCalledExactlyOnceWith("www.servicenow.com", {
        all: true,
        verbatim: true,
    });
    const state = await t.run(async (ctx) => ({
        capture: result.sourceCaptureId
            ? await ctx.db.get(result.sourceCaptureId)
            : null,
        receipts: await ctx.db.query("providerCalls").collect(),
        versions: await ctx.db
            .query("sourceVersions")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .take(2),
        passages: await ctx.db.query("sourcePassages").take(2),
        revision: await ctx.db.get(corpusRevisionId),
    }));
    const expectedText =
        "CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) -- ServiceNow provides workflow software.";
    const expectedHash = createHash("sha256")
        .update(expectedText)
        .digest("hex");
    expect(result.contentHash).toBe(expectedHash);
    expect(state.capture).toMatchObject({
        status: "committed",
        readingCompleteness: "complete",
        resolvedUrl: "https://www.servicenow.com/products/workflows.html",
        contentHash: expectedHash,
        byteCount: Buffer.byteLength(expectedText),
    });
    assert(state.capture?.storageId);
    const storageId = state.capture.storageId;
    expect(
        await t.run(async (ctx) => (await ctx.storage.get(storageId))?.text()),
    ).toBe(expectedText);
    expect(state.capture.representationCompleteness).toBeUndefined();
    expect(state.capture.observedDestinations).toBeUndefined();
    expect(state.capture.document).toBeUndefined();
    expect(state.receipts).toMatchObject([
        {
            service: "exa",
            operation: "get_contents",
            attempt: 1,
            status: "succeeded",
            dispatchOutcome: "response_received",
            sourceId,
            preparationId,
        },
    ]);
    expect(state.capture).not.toHaveProperty("dateEvidence");
    expect(await t.run((ctx) => ctx.db.get(sourceId))).toMatchObject({
        dateEvidence: [
            {
                kind: "publication",
                value: "2026-10-29",
                captureId: result.sourceCaptureId,
                precision: "day",
                origin: {
                    kind: "metadata",
                    label: "Exa contents publishedDate",
                    raw: "2026-10-29",
                },
            },
            {
                kind: "publication",
                value: "2026-10-29",
                captureId: result.sourceCaptureId,
                precision: "day",
                origin: {
                    kind: "dateline",
                    label: "GLOBE NEWSWIRE",
                    raw: "CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --",
                },
            },
        ],
    });
    expect(state.versions).toHaveLength(0);
    expect(state.passages).toHaveLength(0);
    expect(state.revision?.status).toBe("draft");
    const observationsRows = await t.run(async (ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_run_and_native_input_sequence", (q) =>
                q.eq("runId", runId).gt("nativeInputSequence", 0),
            )
            .collect(),
    );
    const observations = await Promise.all(
        observationsRows.map(async (row) =>
            row.contextObservation
                ? JSON.parse(
                      await readRetainedBody(t, row.contextObservation.textId),
                  )
                : null,
        ),
    );
    expect(
        observations.filter((value) => value?.event === "capture_available"),
    ).toEqual([
        expect.objectContaining({
            captureId: result.sourceCaptureId,
            sourceId,
            readingCompleteness: "complete",
        }),
    ]);
});

test.each([
    "cancelled",
    "rejected",
    "revoked",
] as const)("does no retrieval when preparation is %s", async (condition) => {
    const { t, runId, corpusRevisionId, sourceId, userId, visitorId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    if (condition === "rejected") {
        await t
            .withIdentity({ subject: `${userId}|test` })
            .mutation(api.sources.decide, {
                runId,
                corpusRevisionId,
                sourceId,
                decision: "rejected",
                decisionKey: "reject-before-inspection",
            });
    } else {
        await t.run(async (ctx) => {
            if (condition === "cancelled")
                await ctx.db.patch(runId, {
                    executionStatus: "cancelled",
                    executionGeneration: 4,
                });
            else await ctx.db.patch(visitorId, { status: "revoked" });
        });
    }
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({
        status: "unavailable",
        reasonCode:
            condition === "rejected" ? "source_rejected" : "stale_execution",
    });
    expect(fetch).not.toHaveBeenCalled();
});

test("reports missing retrieval configuration without a provider request", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    vi.stubEnv("EXA_API_KEY", undefined);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({
        status: "unavailable",
        reasonCode: "missing_configuration",
    });
    expect(fetch).not.toHaveBeenCalled();
});

test("a Sources Exa retry honors the response's Retry-After before dispatching", async () => {
    vi.useFakeTimers();
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const times: number[] = [];
    const fetch = vi.fn(async () => {
        times.push(Date.now());
        if (times.length === 1)
            return new Response(null, {
                status: 429,
                headers: { "retry-after": "2" },
            });
        return Response.json({
            results: [
                {
                    id: "exa-retry",
                    url: "https://www.servicenow.com/products/workflows.html",
                    text: "ServiceNow provides workflow software.",
                },
            ],
        });
    });
    vi.stubGlobal("fetch", fetch);
    const inspection = t.action(
        internal.sourcePreparationActions.inspectSource,
        {
            preparationId,
            sourceId,
        },
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await inspection).toMatchObject({ status: "complete" });
    expect(
        await t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            attempt: 1,
            status: "failed",
            httpStatus: 429,
            dispatchOutcome: "response_received",
        },
        {
            attempt: 2,
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
    ]);
    assert(times[0] !== undefined && times[1] !== undefined);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(2_000);
});

test("a resumed analyst page retries the Exa fallback without repeating the refused direct read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const url = "https://www.servicenow.com/analyst-report.html";
    await t.run(({ db }) =>
        db.patch(sourceId, { canonicalUrl: url, origin: "analyst_url" }),
    );
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    simulatePublisher(() => new Response(null, { status: 403 }));
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                {
                    id: "analyst-report",
                    url,
                    text: "The issuer disclosed the policy.",
                },
            ],
        }),
    );
    exa.mockResolvedValueOnce(new Response(null, { status: 503 }));
    exa.mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", exa);
    const inspect = (id: typeof preparationId) =>
        t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId: id,
            sourceId,
        });
    const initial = await inspect(preparationId);
    expect(initial).toMatchObject({ status: "unavailable" });
    expect(exa).toHaveBeenCalledTimes(2);
    const { preparation, receipts } = await t.run(async ({ db }) => ({
        preparation: await db.get(preparationId),
        receipts: await db.query("providerCalls").collect(),
    }));
    assert(preparation && initial.sourceCaptureId);
    expect(receipts).toMatchObject([
        {
            operationKey: `${preparation.operationKey}:step:source_preparation:source:${sourceId}:capture:${initial.sourceCaptureId}:retrieve_public_document:${url}`,
            status: "failed",
            dispatchOutcome: "response_received",
            errorCode: "publisher_refused",
        },
        ...[1, 2].map((attempt) => ({
            operationKey: `${preparation.operationKey}:step:source_preparation:source:${sourceId}:capture:${initial.sourceCaptureId}:get_contents:${url}`,
            attempt,
            status: "failed",
            dispatchOutcome: "response_received",
            httpStatus: 503,
        })),
    ]);
    vi.setSystemTime(Date.now() + PREPARATION_RECOVERY_COOLDOWN_MS);
    const resumedId = await t.run(async ({ db }) => {
        const recovery = await readPreparationRecovery(db, {
            runId,
            corpusRevisionId,
            preparation,
            now: Date.now(),
        });
        expect(recovery.resumableSourceIds).toEqual([sourceId]);
        const { _id, _creationTime, ...previous } = preparation;
        await db.patch(preparationId, { status: "partial" });
        const id = await db.insert("sourceSelectionProposalRebuilds", {
            ...previous,
            operationKey: "resumed-analyst-document",
            resumesPreparationId: preparationId,
            executionGeneration: 4,
            createdAt: Date.now(),
        });
        await db.patch(runId, {
            executionGeneration: 4,
            sourcePreparationId: id,
        });
        return id;
    });
    const resumed = await inspect(resumedId);
    expect(resumed).toMatchObject({ status: "complete" });
    const resumedCaptureId = resumed.sourceCaptureId;
    assert(resumedCaptureId);
    expect(await t.run(({ db }) => db.get(resumedCaptureId))).toMatchObject({
        status: "committed",
        preparationId: resumedId,
    });
    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(exa).toHaveBeenCalledTimes(3);
    expect(
        await t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        ...receipts,
        {
            stepKey: "reading_exa_fallback",
            preparationId: resumedId,
            attempt: 3,
            status: "succeeded",
            recoveryOfProviderCallId: receipts[2]?._id,
        },
    ]);
});

test("preparation recovery refuses to retry an analyst read with unknown dispatch", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    await t.run(({ db }) => db.patch(sourceId, { origin: "analyst_url" }));
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    simulatePublisher(() => {
        throw new Error("Publisher connection was lost");
    });
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({ status: "unavailable" });

    vi.setSystemTime(Date.now() + PREPARATION_RECOVERY_COOLDOWN_MS);
    await t.run(async ({ db }) => {
        const preparation = await db.get(preparationId);
        assert(preparation);
        expect(await db.query("providerCalls").unique()).toMatchObject({
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: "unknown",
        });
        expect(
            await readPreparationRecovery(db, {
                runId,
                corpusRevisionId,
                preparation,
                now: Date.now(),
            }),
        ).toMatchObject({
            resumableSourceIds: [],
            blockedReason: "attempt_outcome_unknown",
            retainedOutcomes: [
                {
                    sourceId,
                    result: {
                        status: "unavailable",
                        reasonCode: "attempt_outcome_unknown",
                    },
                },
            ],
        });
    });
});

test("the SEC reader refuses an accession root without a primary document before requesting the index", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    rateLimiterTest.register(t);
    const cik = "1373715";
    const accessionNumber = "0001373715-26-000001";
    const url =
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/";
    await t.run(({ db }) =>
        db.patch(sourceId, {
            canonicalUrl: url,
            origin: "sec",
            secAccessionNumber: accessionNumber,
        }),
    );
    const fetchId = await t.run(({ db }) =>
        db.insert("secFilingIndexFetches", {
            cik,
            url: secSubmissionsUrl(cik),
            source: "recent",
            rowCount: 1,
            settledAt: Date.now(),
        }),
    );
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId,
        rows: [
            {
                accessionNumber,
                filingDate: "2026-02-01",
                primaryDocument: "filing.htm",
                form: "10-K",
            },
        ],
    });
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    const { capture } = await t.mutation(
        internal.sourceCaptures.reserveUpload,
        {
            preparationId,
            sourceId,
        },
    );
    const preparation = await t.run(({ db }) => db.get(preparationId));
    assert(preparation);
    simulatePublisher(() => new Response(null, { status: 403 }));
    const outcome = await t.action((ctx) =>
        readDocument(ctx, sourcesReadingAuthority(ctx, preparation, capture), {
            url,
            entry: "sec_filing",
            sec: { cik, accession: accessionNumber },
        }),
    );
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "source_read_unavailable",
    });
    expect(requestPinnedPublicSource).not.toHaveBeenCalled();
    expect(
        await t.run(({ db }) => db.query("providerCalls").collect()),
    ).toEqual([]);
});

test("artifact cleanup retains an inspected capture after the orphan safety window", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    vi.stubGlobal(
        "fetch",
        vi.fn(
            async () =>
                new Response(
                    JSON.stringify({
                        results: [
                            {
                                id: "exa-cleanup",
                                url: "https://www.servicenow.com/products/workflows.html",
                                text: "ServiceNow provides workflow software.",
                            },
                        ],
                    }),
                    { headers: { "Content-Type": "application/json" } },
                ),
        ),
    );
    const result = await t.action(
        internal.sourcePreparationActions.inspectSource,
        { preparationId, sourceId },
    );
    const capture = await t.run(async (ctx) =>
        result.sourceCaptureId ? ctx.db.get(result.sourceCaptureId) : null,
    );
    if (!capture?.storageId)
        throw new Error("Expected committed capture storage");
    const storageId = capture.storageId;
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    await t.mutation(internal.evidenceArtifacts.reconcileArtifactStorage, {});
    expect(
        await t.run(async (ctx) => ctx.db.system.get(storageId)),
    ).not.toBeNull();
});

test("late retrieval cannot commit after its execution generation is cancelled", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn(async () => {
        await t.run(async (ctx) =>
            ctx.db.patch(runId, {
                executionStatus: "cancelled",
                executionGeneration: 4,
            }),
        );
        return new Response(
            JSON.stringify({
                results: [
                    {
                        id: "late",
                        url: "https://www.servicenow.com/products/workflows.html",
                        text: "ServiceNow provides workflow software.",
                    },
                ],
            }),
        );
    });
    vi.stubGlobal("fetch", fetch);
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({ status: "unavailable", reasonCode: "stale_execution" });
    const captures = await t.run(async (ctx) =>
        ctx.db
            .query("sourceCaptures")
            .withIndex("by_preparation_and_source", (q) =>
                q.eq("preparationId", preparationId),
            )
            .take(2),
    );
    expect(captures).toHaveLength(1);
    expect(captures[0]?.status).toBe("unavailable");
    expect(captures[0]?.storageId).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
});

test("an expired provider attempt is recorded as unknown and never dispatched again", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    const { capture } = await t.mutation(
        internal.sourceCaptures.reserveUpload,
        {
            preparationId,
            sourceId,
        },
    );
    const preparation = await t.run(({ db }) => db.get(preparationId));
    assert(preparation);
    const attempt = {
        runId,
        corpusRevisionId,
        sourceId,
        preparationId,
        executionGeneration: 3,
        workflowVersion: 1,
        ...readingStepIdentity(
            {
                preparationKey: preparation.operationKey,
                sourceId,
                captureId: capture._id,
            },
            "exa_contents",
            capture.requestedUrl,
        ),
        inputHash: capture.requestInputHash,
        status: "started" as const,
        attempt: 1,
    };
    // Persist the pre-refactor key independently of the current identity builder.
    const legacyKey = `${preparation.operationKey}:step:source_preparation:source:${sourceId}:capture:${capture._id}:get_contents:${capture.requestedUrl}`;
    expect(attempt.operationKey).toBe(legacyKey);
    const startedId = await t.run(({ db }) =>
        db.insert("providerCalls", {
            ...attempt,
            operationKey: legacyKey,
            createdAt: Date.now(),
            leaseExpiresAt: Date.now() + 150_000,
        }),
    );
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 151000);
    const duplicate = await t.mutation(
        internal.providerCalls.recordAttempt,
        attempt,
    );
    expect(duplicate).toMatchObject({
        shouldExecute: false,
        providerCallId: startedId,
    });
    expect(await t.run(async (ctx) => ctx.db.get(startedId))).toMatchObject({
        status: "failed",
        errorCode: "attempt_outcome_unknown",
        retryable: false,
    });
});

test("rejects a non-public candidate URL before contacting the retrieval provider", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    await t.run(async (ctx) =>
        ctx.db.patch(sourceId, { canonicalUrl: "https://127.0.0.1/private" }),
    );
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn(
        async () =>
            new Response(
                JSON.stringify({
                    results: [
                        {
                            id: "private",
                            url: "https://127.0.0.1/private",
                            text: "ServiceNow provides workflow software.",
                        },
                    ],
                }),
            ),
    );
    vi.stubGlobal("fetch", fetch);
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({
        status: "unavailable",
        reasonCode: "source_url_not_public",
    });
    expect(fetch).not.toHaveBeenCalled();
});

test("keeps a provider-truncated capture partial even when cleanup leaves a short document", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    const prefix = "![chart](data:image/png;base64,";
    const suffix = ")\n\nServiceNow provides workflow software.\n\n";
    const text =
        prefix + "A".repeat(1_000_000 - prefix.length - suffix.length) + suffix;
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    vi.stubGlobal(
        "fetch",
        vi.fn(
            async () =>
                new Response(
                    JSON.stringify({
                        results: [
                            {
                                id: "bounded",
                                url: "https://www.servicenow.com/products/workflows.html",
                                text,
                            },
                        ],
                    }),
                ),
        ),
    );
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({ status: "partial" });
});

test("reconciles abandoned capture uploads after the safety window", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    const reservation = await t.mutation(
        internal.sourceCaptures.reserveUpload,
        { preparationId, sourceId },
    );
    const storageId = await t.run((ctx) =>
        ctx.storage.store(new Blob(["abandoned capture"])),
    );
    await t.mutation(internal.sourceCaptures.attachStorage, {
        preparationId,
        captureId: reservation.capture._id,
        storageId,
    });
    await t.mutation(internal.sourceCaptures.markUnavailable, {
        preparationId,
        captureId: reservation.capture._id,
        failureCode: "stale_execution",
    });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    await t.mutation(internal.evidenceArtifacts.reconcileArtifactStorage, {});
    expect(await t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
    expect(
        await t.run((ctx) => ctx.db.get(reservation.capture._id)),
    ).toMatchObject({ status: "reconciled" });
});

test("paid-work disablement blocks candidate retrieval before the provider request", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    await t.run((ctx) =>
        ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: 1,
        }),
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({
        status: "unavailable",
        reasonCode: "paid_work_disabled",
    });
    expect(fetch).not.toHaveBeenCalled();
});

test("a stalled DNS lookup ends preparation for that source without a provider request", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    lookupMock.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    let outcome: unknown;
    const inspection = t
        .action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        })
        .then((result) => {
            outcome = result;
        });
    await vi.waitFor(() => expect(lookupMock).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(10_001);
    expect(outcome).toMatchObject({
        status: "unavailable",
        reasonCode: "source_url_unavailable",
    });
    expect(fetch).not.toHaveBeenCalled();
    await inspection;
});

test("a new generation cannot repeat an unfinished retrieval of the same logical document", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const first = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    await t.mutation(internal.sourceCaptures.reserveUpload, {
        preparationId: first,
        sourceId,
    });
    await t.run((ctx) =>
        ctx.db.patch(runId, {
            executionGeneration: 4,
            sourcePreparationId: undefined,
        }),
    );
    const next = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 4 },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn(() => {
        throw new Error("Unexpected repeated retrieval");
    });
    vi.stubGlobal("fetch", fetch);
    const result = await t.action(
        internal.sourcePreparationActions.inspectSource,
        { preparationId: next, sourceId },
    );
    expect(result).toMatchObject({
        status: "unavailable",
        reasonCode: "attempt_outcome_unknown",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("sourceCaptures").collect()),
    ).toHaveLength(1);
});

test("a new generation can inspect a document previously blocked before provider configuration", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const first = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    vi.stubEnv("EXA_API_KEY", "");
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId: first,
            sourceId,
        }),
    ).toMatchObject({
        status: "unavailable",
        reasonCode: "missing_configuration",
    });
    await t.run((ctx) =>
        ctx.db.patch(runId, {
            executionGeneration: 4,
            sourcePreparationId: undefined,
        }),
    );
    const next = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 4 },
    );
    vi.stubEnv("EXA_API_KEY", "test-exa-key");
    const fetch = vi.fn(
        async () =>
            new Response(
                JSON.stringify({
                    results: [
                        {
                            id: "configured-capture",
                            url: "https://www.servicenow.com/products/workflows.html",
                            text: "ServiceNow provides workflow software.",
                        },
                    ],
                }),
                { headers: { "Content-Type": "application/json" } },
            ),
    );
    vi.stubGlobal("fetch", fetch);
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId: next,
            sourceId,
        }),
    ).toMatchObject({ status: "complete" });
    expect(fetch).toHaveBeenCalledTimes(1);
});

test("SEC preparation connects to the validated public address before retaining a capture", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    rateLimiterTest.register(t);
    const canonicalUrl =
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/now-20251231.htm";
    await t.run((ctx) =>
        ctx.db.patch(sourceId, {
            origin: "sec",
            canonicalUrl,
            category: "regulatory",
            secAccessionNumber: "0001373715-26-000001",
            secPrimaryDocument: "now-20251231.htm",
            secForm: "10-K",
        }),
    );
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    simulatePublisher(
        vi.fn(
            async () =>
                new Response(
                    "<html><body><p>ServiceNow provides enterprise workflow software.</p></body></html>",
                    { headers: { "content-type": "text/html" } },
                ),
        ),
    );
    expect(
        await t.action(internal.sourcePreparationActions.inspectSource, {
            preparationId,
            sourceId,
        }),
    ).toMatchObject({ status: "complete" });
    expect(requestPinnedPublicSource).toHaveBeenCalledWith(
        canonicalUrl,
        "93.184.216.34",
        expect.objectContaining({ maxBytes: 16 * 1024 * 1024 }),
    );
});

test("capturing a discovered SEC filing retains its index fetch provenance", async () => {
    vi.useFakeTimers();
    const { t, runId, corpusRevisionId } = await seedSourcePreparation();
    rateLimiterTest.register(t);
    const cik = "1373715";
    const accessionNumber = "0001373715-26-000001";
    const filingDate = "2026-02-01";
    const primaryDocument = "now-20251231.htm";
    const canonicalUrl =
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/now-20251231.htm";
    const fetchId = await t.run(({ db }) =>
        db.insert("secFilingIndexFetches", {
            cik,
            url: secSubmissionsUrl(cik),
            source: "recent",
            rowCount: 1,
            settledAt: Date.UTC(2026, 1, 2),
        }),
    );
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId,
        rows: [{ accessionNumber, filingDate, primaryDocument, form: "10-K" }],
    });
    await t.mutation(internal.researchPlanning.createForRun, {
        runId,
        expectedExecutionGeneration: 3,
    });
    await t.action(internal.sourceDiscoveryActions.discoverForRun, {
        runId,
        cik,
        filings: [
            { accessionNumber, filingDate, primaryDocument, form: "10-K" },
        ],
        fetchId,
        skipWeb: true,
    });
    const source = await t.run(({ db }) =>
        db
            .query("sources")
            .withIndex("by_run_and_url", (q) =>
                q.eq("runId", runId).eq("canonicalUrl", canonicalUrl),
            )
            .unique(),
    );
    assert(source);
    await t.run(({ db }) =>
        db.patch(runId, { sourcesProtocol: "sources_mission_v1" }),
    );
    const preparationId = await t.mutation(internal.sourcesMission.claim, {
        runId,
        corpusRevisionId,
        expectedGeneration: 3,
        envelope: sourcesTestEnvelope,
    });
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: "capture-discovered-filing",
        expectedGeneration: 3,
    });
    const filingHtml =
        '<html><body><p>ServiceNow provides enterprise workflow software.</p><p><a href="report.htm">Annual report</a></p></body></html>';
    simulatePublisher((url) => {
        expect(url).toBe(canonicalUrl);
        return new Response(filingHtml, {
            headers: { "content-type": "text/html" },
        });
    });
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 3,
        cause: "acquire-discovered-filing",
        input: {
            kind: "acquire_document",
            reference: documentaryReference({
                issuer: "source",
                sourceId: source._id,
            }),
        },
    });
    const acquisition = await dispatchSourcesOperation(t, {
        requestId,
        expectedGeneration: 3,
    });
    assert(acquisition.kind === "success", JSON.stringify(acquisition));
    const expectedText =
        "ServiceNow provides enterprise workflow software.\n\nAnnual report";
    const expectedHash = createHash("sha256")
        .update(expectedText)
        .digest("hex");
    expect(JSON.parse(acquisition.valueJson)).toMatchObject({
        canonicalUrl,
        contentHash: expectedHash,
        representationCompleteness: "complete",
        document: {
            date: "2026-02-01T00:00:00.000Z",
            dateKind: "filing",
            form: "10-K",
        },
    });
    const capture = await t.run(({ db }) =>
        db
            .query("sourceCaptures")
            .withIndex("by_preparation_and_source", (q) =>
                q.eq("preparationId", preparationId).eq("sourceId", source._id),
            )
            .unique(),
    );
    expect(capture).toMatchObject({
        status: "committed",
        contentHash: expectedHash,
        observedDestinations: [
            {
                url: new URL("report.htm", canonicalUrl).href,
                originText: 'href="report.htm"',
                startOffset: filingHtml.indexOf("href"),
                representationHash: createHash("sha256")
                    .update(filingHtml)
                    .digest("hex"),
            },
        ],
    });
    assert(capture?.storageId);
    expect(capture.document).toEqual({ title: source.title, form: "10-K" });
    const storedSource = await t.run(({ db }) => db.get(source._id));
    expect(storedSource?.dateEvidence).toEqual([
        ...source.dateEvidence,
        {
            kind: "filing",
            value: filingDate,
            precision: "day",
            captureId: capture._id,
            origin: {
                kind: "sec_field",
                label: "filingDate",
                raw: filingDate,
                fetchId,
            },
        },
    ]);
    const storageId = capture.storageId;
    expect(
        await t.run(async (ctx) => (await ctx.storage.get(storageId))?.text()),
    ).toBe(expectedText);
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            service: "sec",
            attempt: 1,
            operation: "retrieve_filing_html",
            status: "succeeded",
            dispatchOutcome: "response_received",
            preparationId,
            operationRequestId: requestId,
        },
    ]);
});

test("legacy inspection reads a stored SEC document without separate accession metadata", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    rateLimiterTest.register(t);
    const canonicalUrl =
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/now-20251231.htm";
    await t.run(({ db }) =>
        db.patch(sourceId, {
            origin: "sec",
            category: "public_context",
            canonicalUrl,
        }),
    );
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    const text = "ServiceNow provides enterprise workflow software.";
    simulatePublisher((url) => {
        if (url === secSubmissionsUrl("1373715")) {
            return Response.json({
                cik: "1373715",
                name: "ServiceNow",
                tickers: ["NOW"],
                exchanges: ["NYSE"],
                filings: {
                    recent: {
                        accessionNumber: ["0001373715-26-000001"],
                        filingDate: ["2026-02-01"],
                        primaryDocument: ["now-20251231.htm"],
                        form: ["10-K"],
                    },
                },
            });
        }
        expect(url).toBe(canonicalUrl);
        return new Response(`<p>${text}</p>`, {
            headers: { "content-type": "text/html" },
        });
    });
    const result = await t.action(
        internal.sourcePreparationActions.inspectSource,
        {
            preparationId,
            sourceId,
        },
    );
    expect(result).toMatchObject({
        status: "complete",
        contentHash: createHash("sha256").update(text).digest("hex"),
    });
    expect(
        vi.mocked(requestPinnedPublicSource).mock.calls.map(([url]) => url),
    ).toEqual([secSubmissionsUrl("1373715"), canonicalUrl]);
    expect(await t.run(({ db }) => db.get(sourceId))).toMatchObject({
        dateEvidence: [
            {
                kind: "filing",
                value: "2026-02-01",
                captureId: result.sourceCaptureId,
            },
        ],
    });
});

test("SEC capture receipts remain distinct for two filing inputs in the same dossier", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    rateLimiterTest.register(t);
    const sourceIds = await t.run(async (ctx) => {
        const fields = {
            runId,
            origin: "sec" as const,
            category: "regulatory",
            title: "Annual filing",
            createdAt: Date.now(),
        };
        await ctx.db.patch(sourceId, {
            ...fields,
            canonicalUrl:
                "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/",
            secAccessionNumber: "0001373715-26-000001",
            secPrimaryDocument: "now-20251231.htm",
        });
        const other = await ctx.db.insert("sources", {
            dateEvidence: [],
            ...fields,
            canonicalUrl:
                "https://www.sec.gov/Archives/edgar/data/1373715/000137371525000001/",
            secAccessionNumber: "0001373715-25-000001",
            secPrimaryDocument: "now-20241231.htm",
        });
        return [sourceId, other];
    });
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    const request = vi.fn<typeof fetch>(async (url) =>
        String(url) === secSubmissionsUrl("1373715")
            ? Response.json({ cik: "1373715", filings: { recent: {} } })
            : new Response(
                  "<html><body><p>Enterprise workflow software.</p></body></html>",
                  {
                      headers: { "content-type": "text/html" },
                  },
              ),
    );
    simulatePublisher(request);
    for (const filingSourceId of sourceIds) {
        expect(
            await t.action(internal.sourcePreparationActions.inspectSource, {
                preparationId,
                sourceId: filingSourceId,
            }),
        ).toMatchObject({ status: "complete" });
    }
    expect(request.mock.calls.map(([url]) => url)).toEqual([
        secSubmissionsUrl("1373715"),
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/now-20251231.htm",
        secSubmissionsUrl("1373715"),
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371525000001/now-20241231.htm",
    ]);
});

test("finalization preserves each read's evidence across a replay, a dateless read, and conflicting commits", async () => {
    const { t, preparationId, sourceId, captureId } =
        await seedCapturedSources();
    const original = await t.run((ctx) => ctx.db.get(captureId));
    assert(
        original?.storageId &&
            original.contentHash &&
            original.byteCount &&
            original.resolvedUrl &&
            original.retrievalVersion &&
            original.retrievedAt !== undefined,
    );
    const { _id, _creationTime, ...fields } = original;
    const captures = await t.run((ctx) =>
        Promise.all(
            ["first", "dateless", "second"].map((label) =>
                ctx.db.insert("sourceCaptures", {
                    ...fields,
                    status: "uploaded",
                    captureKey: `date-evidence:${label}`,
                }),
            ),
        ),
    );
    const [first, dateless, second] = captures;
    assert(first && dateless && second);
    const captureArgs = {
        preparationId,
        contentHash: original.contentHash,
        byteCount: original.byteCount,
        resolvedUrl: original.resolvedUrl,
        retrievalVersion: original.retrievalVersion,
        normalizerVersion: original.normalizerVersion,
        retrievedAt: original.retrievedAt,
        readingCompleteness: "complete" as const,
        omittedPassageCount: 0,
    };
    const evidence = (value: string): DateEvidence => ({
        kind: "publication",
        value,
        precision: "day",
        origin: { kind: "dateline", label: "GLOBE NEWSWIRE", raw: value },
    });
    const firstDate = evidence("2026-10-29");
    const secondDate = evidence("2026-10-28");
    const finalize = (
        captureId: NonNullable<(typeof captures)[number]>,
        dateEvidence: DateEvidence[],
    ) =>
        t.mutation(internal.sourceCaptures.finalize, {
            ...captureArgs,
            captureId,
            dateEvidence,
        });
    const rowEvidence = async () =>
        (await t.run((ctx) => ctx.db.get(sourceId)))?.dateEvidence;
    await finalize(first, [firstDate]);
    await finalize(first, [secondDate]);
    await finalize(dateless, []);
    expect(await rowEvidence()).toEqual([{ ...firstDate, captureId: first }]);
    await finalize(second, [secondDate]);
    const forward = await rowEvidence();
    expect(forward).toEqual([
        { ...firstDate, captureId: first },
        { ...secondDate, captureId: second },
    ]);
    await t.run(async (ctx) => {
        await ctx.db.patch(sourceId, { dateEvidence: [] });
        for (const id of captures)
            await ctx.db.patch(id, { status: "uploaded" });
    });
    await finalize(second, [secondDate]);
    await finalize(first, [firstDate]);
    const backward = await rowEvidence();
    expect(backward).toEqual([
        { ...secondDate, captureId: second },
        { ...firstDate, captureId: first },
    ]);
    assert(forward && backward);
    // Phase 1 reconciles the observations in canonical order.
    const dates = documentDates(forward);
    expect(dates.publication.status).toBe("conflict");
    expect(dates).toEqual(documentDates(backward));
});
