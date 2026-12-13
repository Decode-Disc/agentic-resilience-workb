import {
    filingIndexInputHash,
    readingStepIdentity,
} from "@convex/domain/documentReadingPlan";
import { secSubmissionsFileUrl } from "@convex/domain/secUrls";
import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { createHash } from "node:crypto";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { operationObservationManifest } from "@convex/execution/retainedText";

import {
    CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES,
    MAX_APPROVED_SOURCE_BYTES,
    PREPARATION_RECOVERY_COOLDOWN_MS,
    RATE_LIMITS,
} from "@convex/resourcePolicy";
import schema from "@convex/schema";
import {
    filingIndexRequestIdentity,
    filingIndexScope,
} from "@convex/secFilingIndex";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { getFunctionName } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, assert, describe, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import {
    dispatchLookup,
    enqueueLookup,
    type Lookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import {
    secFiling,
    secSubmissions,
    simulatePublisher,
    simulateSec,
} from "@/__tests__/setup/framing-publisher";
import {
    claimFixtureOperation,
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    createAdmittedPreflight,
    seedHistoricalResearch,
} from "@/__tests__/setup/research-launch";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import {
    dispatchSourcesOperation,
    sourcesTestEnvelope,
} from "@/__tests__/setup/sources-mission";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test("reads SEC metadata and the filing at their pinned addresses with provider identification", async () => {
    vi.stubEnv("SEC_USER_AGENT", "  Evidence Test research@example.com  ");
    simulateSec();
    const f = await enqueueLookup(secFiling, 2);

    expect(await dispatchLookup(f)).toMatchObject({ kind: "success" });
    expect(requestPinnedPublicSource).toHaveBeenNthCalledWith(
        1,
        secSubmissions,
        "93.184.216.34",
        expect.objectContaining({
            maxBytes: MAX_APPROVED_SOURCE_BYTES,
            headers: {
                Accept: "application/json",
                "User-Agent": "Evidence Test research@example.com",
            },
        }),
    );
    expect(requestPinnedPublicSource).toHaveBeenNthCalledWith(
        2,
        secFiling,
        "93.184.216.34",
        expect.objectContaining({
            maxBytes: MAX_APPROVED_SOURCE_BYTES,
            headers: { "User-Agent": "Evidence Test research@example.com" },
        }),
    );
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "filing_index_framing_miss",
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
        {
            stepKey: "sec_filing",
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
    ]);
});

test.each([
    { status: 302, media: "text/html", code: "sec_filing_identity_changed" },
    { status: 200, media: "application/json", code: "source_read_unavailable" },
])("refuses the filing at HTTP $status with $media", async ({
    status,
    media,
    code,
}) => {
    simulatePublisher((url) =>
        url === secSubmissions
            ? Response.json({
                  cik: "1818201",
                  name: "Fixture issuer",
                  tickers: ["FIX"],
                  exchanges: ["NYSE"],
                  filings: { recent: {} },
              })
            : new Response("Unexpected filing", {
                  status,
                  headers: {
                      "content-type": media,
                      location: "https://www.sec.gov/Archives/other.htm",
                  },
              }),
    );
    const f = await enqueueLookup(secFiling, 2);

    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code,
    });
    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(2);
    expect((await providerReceipts(f)).at(-1)).toMatchObject({
        stepKey: "sec_filing",
        status: "failed",
        errorCode: code,
        dispatchOutcome: "response_received",
    });
});

test("an HTTP 429 annex stops the index walk and records the response", async () => {
    const f = await enqueueLookup(secFiling, 1);
    simulatePublisher((url) =>
        url === secSubmissions
            ? Response.json(recentWithoutMatch())
            : new Response(null, { status: 429 }),
    );
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code: "sec_rate_limit",
    });
    expect(dispatchedUrls()).toEqual([secSubmissions, annexUrl]);
    expect(await providerReceipts(f)).toMatchObject([
        { status: "succeeded", httpStatus: 200 },
        {
            status: "failed",
            errorCode: "sec_rate_limit",
            httpStatus: 429,
            dispatchOutcome: "response_received",
        },
    ]);
});

test("a refused local annex grant records that no request was dispatched", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await enqueueLookup(secFiling, 1);
    simulatePublisher(async (url) => {
        expect(url).toBe(secSubmissions);
        for (let i = 1; i < RATE_LIMITS.secRequests.rate; i++) {
            await f.t.mutation(internal.providerCalls.reserveSecRateLimit, {});
        }
        return Response.json(recentWithoutMatch());
    });
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code: "sec_rate_limit",
    });
    expect(dispatchedUrls()).toEqual([secSubmissions]);
    expect(await providerReceipts(f)).toMatchObject([
        { status: "succeeded", httpStatus: 200 },
        {
            status: "failed",
            errorCode: "sec_rate_limit",
            dispatchOutcome: "not_dispatched",
        },
    ]);
});

test("HTTP 429 for the recent file returns one receipt with the SEC rate-limit code", async () => {
    const f = await enqueueLookup(secFiling, 2);
    simulatePublisher(() => new Response(null, { status: 429 }));
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code: "sec_rate_limit",
    });
    expect(dispatchedUrls()).toEqual([secSubmissions]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "filing_index_framing_miss",
            status: "failed",
            errorCode: "sec_rate_limit",
            httpStatus: 429,
            dispatchOutcome: "response_received",
        },
    ]);
});

test("a refused grant for the recent file returns a rate-limit receipt without dispatching", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await enqueueLookup(secFiling, 2);
    for (let i = 0; i < RATE_LIMITS.secRequests.rate; i++) {
        const grant = await f.t.mutation(
            internal.providerCalls.reserveSecRateLimit,
            {},
        );
        expect(grant.retryAfter ?? 0).toBe(0);
    }
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code: "sec_rate_limit",
    });
    expect(dispatchedUrls()).toEqual([]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "filing_index_framing_miss",
            status: "failed",
            errorCode: "sec_rate_limit",
            dispatchOutcome: "not_dispatched",
        },
    ]);
});

test("an expired read deadline prevents annex admission after the recent file", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await enqueueLookup(secFiling, 1);
    simulatePublisher((url) => {
        expect(url).toBe(secSubmissions);
        vi.setSystemTime(Date.now() + 3_600_000);
        return Response.json(recentWithoutMatch());
    });
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "refused",
        code: "execution_deadline",
    });
    expect(dispatchedUrls()).toEqual([secSubmissions]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            status: "succeeded",
            httpStatus: 200,
            dispatchOutcome: "response_received",
        },
    ]);
});

test("does not dispatch an annex after the framing authority is cancelled", async () => {
    const f = await enqueueLookup(secFiling, 1);
    simulatePublisher(async (url) => {
        expect(url).toBe(secSubmissions);
        await f.t.run((ctx) =>
            ctx.db.patch(f.missionId, { status: "cancelled" }),
        );
        return Response.json(recentWithoutMatch());
    });
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "refused",
        code: "mission_cancelled",
    });
    expect(dispatchedUrls()).toEqual([secSubmissions]);
});

test("returns the filing date when another row cannot fit in a fill job", async () => {
    vi.useFakeTimers();
    const recent = recentWithoutMatch();
    recent.filings.files.length = 0;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
        simulatePublisher((url) =>
            url === secSubmissions
                ? Response.json({
                      ...recent,
                      filings: {
                          recent: {
                              accessionNumber: [
                                  row.accessionNumber,
                                  "0000950170-25-000002",
                              ],
                              form: [row.form, row.form],
                              filingDate: [row.filingDate, row.filingDate],
                              primaryDocument: [
                                  row.primaryDocument,
                                  "x".repeat(
                                      CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES,
                                  ),
                              ],
                          },
                      },
                  })
                : filingBody(),
        );
        const f = await enqueueLookup(secFiling, 1);
        const outcome = await dispatchLookup(f);
        assert(outcome.kind === "success");
        expect(JSON.parse(outcome.valueJson)).toMatchObject({
            references: [{ publishedAt: Date.parse(row.filingDate) }],
        });
        const fetch = await f.t.run((ctx) =>
            ctx.db.query("secFilingIndexFetches").unique(),
        );
        expect(fetch).toMatchObject({ rowCount: 2 });
        expect(warning).toHaveBeenCalledWith("sec_index_fill_unscheduled", {
            fetchId: fetch?._id,
        });
        await finishFilingFills(f.t, 1);
        const persisted = await f.t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber: row.accessionNumber,
        });
        expect(persisted).toMatchObject({ fetchId: fetch?._id });
    } finally {
        warning.mockRestore();
    }
});

const indexCik = "1818201";
const accessionNumber = "0000950170-25-000001";
const row = {
    accessionNumber,
    form: "8-K",
    filingDate: "2025-04-15",
    primaryDocument: "filing.htm",
};
const annexName = "CIK0001818201-submissions-001.json";
const annexUrl = secSubmissionsFileUrl(annexName);

function receiptInput(stepKey: string, scope: string, url = secSubmissions) {
    return {
        service: "sec" as const,
        operation: "refresh_filing_index",
        stepKey,
        ...filingIndexRequestIdentity(scope, indexCik, url),
        attempt: 1,
    };
}

async function indexedPreflight(existing?: Lookup) {
    if (!existing) vi.useFakeTimers();
    const t =
        existing?.t ??
        convexTest({
            schema,
            modules: import.meta.glob("/convex/**/*.ts"),
            transactionLimits: {},
        });
    const userId = existing
        ? (await existing.client.query(api.visitors.current, {}))?.authUserId
        : (await createAdmittedPreflight(t)).userId;
    assert(userId);
    const actor =
        existing?.client ??
        t.withIdentity({ subject: `${userId}|index-storage` });
    const preflight = (request: number) =>
        receiptInput(
            "filing_index_preflight",
            filingIndexScope({
                kind: "preflight",
                authUserId: userId,
                cik: indexCik,
                startedAt: String(request),
            }),
        );
    const receipt = async (request: number) => {
        const input = preflight(request);
        const admitted = await actor.mutation(
            internal.providerCalls.recordAttempt,
            {
                ...input,
                status: "started",
            },
        );
        await actor.mutation(internal.providerCalls.recordAttempt, {
            ...input,
            status: "succeeded",
            httpStatus: 200,
            dispatchOutcome: "response_received",
        });
        return admitted.providerCallId;
    };
    const recordFetch = async (request: number, rowCount = 1) =>
        t.mutation(internal.secFilingIndex.recordFilingIndexFetch, {
            providerCallId: await receipt(request),
            source: "recent",
            url: secSubmissions,
            rowCount,
        });
    return { t, actor, preflight, receipt, recordFetch };
}

async function revalidationReceipt() {
    const { t, runId, companyId } = await seedSourcePreparation();
    await t.run((ctx) => ctx.db.patch(companyId, { cik: indexCik }));
    const run = await t.run((ctx) => ctx.db.get(runId));
    assert(run);
    const executionGeneration = run.executionGeneration;
    return {
        t,
        input: {
            ...receiptInput(
                "filing_index_revalidation",
                filingIndexScope({
                    kind: "revalidation",
                    runId,
                    executionGeneration,
                }),
            ),
            runId,
            executionGeneration,
            workflowVersion: 2,
        },
    };
}

const indexRetryAuthorities = [
    {
        cause: "preflight",
        fixture: async () => {
            const { actor, preflight } = await indexedPreflight();
            return { actor, input: preflight(1) };
        },
    },
    {
        cause: "revalidation",
        fixture: async () => {
            vi.useFakeTimers();
            const { t, input } = await revalidationReceipt();
            return { actor: t, input };
        },
    },
];

describe.each(indexRetryAuthorities)("$cause receipt retry", ({ fixture }) => {
    test("refuses a retry after a timeout with unknown dispatch outcome", async () => {
        const { actor, input } = await fixture();
        const record = internal.providerCalls.recordAttempt;
        await actor.mutation(record, { ...input, status: "started" });
        const settlement = await actor.mutation(record, {
            ...input,
            status: "failed",
            errorCode: "request_timeout",
            dispatchOutcome: "unknown",
        });
        expect(settlement.retryAt).toBeUndefined();
        vi.setSystemTime(Date.now() + PREPARATION_RECOVERY_COOLDOWN_MS);
        await expect(
            actor.mutation(record, { ...input, attempt: 2, status: "started" }),
        ).rejects.toThrow("sec_retry_not_admitted");
    });

    test.each([
        0,
        PREPARATION_RECOVERY_COOLDOWN_MS + 1,
    ])("adopts the later retry limit with Retry-After delay %s", async (delay) => {
        const { actor, input } = await fixture();
        const record = internal.providerCalls.recordAttempt;
        await actor.mutation(record, { ...input, status: "started" });
        vi.setSystemTime(Date.now() + 73);
        const settledAt = Date.now();
        const settlement = await actor.mutation(record, {
            ...input,
            status: "failed",
            errorCode: "http_503",
            httpStatus: 503,
            dispatchOutcome: "response_received",
            ...(delay ? { retryAfterAt: settledAt + delay } : {}),
        });
        const retryAt =
            settledAt + Math.max(delay, PREPARATION_RECOVERY_COOLDOWN_MS);
        expect(settlement).toMatchObject({ retryAt, status: "failed" });
        const retry = { ...input, attempt: 2, status: "started" as const };
        vi.setSystemTime(retryAt - 1);
        await expect(actor.mutation(record, retry)).rejects.toThrow(
            "recovery_cooldown",
        );
        vi.setSystemTime(retryAt);
        await expect(actor.mutation(record, retry)).resolves.toMatchObject({
            status: "started",
            shouldExecute: true,
        });
    });
});

test("an intermediate fill cannot rewrite an unchanged row after the newest fetch settles", async () => {
    const { t, recordFetch } = await indexedPreflight();
    const fill = internal.secFilingIndex.fill;
    const original = await recordFetch(1);
    await t.mutation(fill, { fetchId: original, rows: [row] });
    vi.setSystemTime(Date.now() + 1);
    const intermediate = await recordFetch(2);
    vi.setSystemTime(Date.now() + 1);
    const latest = await recordFetch(3);
    await t.mutation(fill, { fetchId: latest, rows: [row] });
    await t.mutation(fill, {
        fetchId: intermediate,
        rows: [{ ...row, filingDate: "2025-04-16" }],
    });
    expect(
        await t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber,
        }),
    ).toMatchObject({ ...row, fetchId: original });
});

const otherAnnexName = "CIK0001818201-submissions-002.json";
const recentWithoutMatch = () => ({
    cik: indexCik,
    name: "Fixture issuer",
    tickers: ["FIX"],
    exchanges: ["NYSE"],
    filings: {
        recent: {
            accessionNumber: [],
            form: [],
            filingDate: [],
            primaryDocument: [],
        },
        files: [
            {
                name: otherAnnexName,
                filingFrom: "2020-01-01",
                filingTo: "2024-12-31",
            },
            {
                name: annexName,
                filingFrom: "2025-01-01",
                filingTo: "2025-12-31",
            },
        ],
    },
});

const filingBody = () =>
    new Response("<html><body><p>Issuer filing body</p></body></html>", {
        headers: { "content-type": "text/html" },
    });

async function finishFilingFills(t: Lookup["t"], count: number) {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const fills = await t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
            ({ name }) =>
                name === getFunctionName(internal.secFilingIndex.fill),
        ),
    );
    expect(fills).toHaveLength(count);
    expect(fills.every(({ state }) => state.kind === "success")).toBe(true);
}

function dispatchedUrls() {
    return vi.mocked(requestPinnedPublicSource).mock.calls.map(([url]) => url);
}

async function setCallGrant(f: Lookup, readings: number) {
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            framingSecReads: undefined,
            publicContextAllowance: { searches: 1, readings },
        }),
    );
}

test("a one-reading grant reads an index hit and a repeated fill keeps its original citation", async () => {
    simulateSec();
    const f = await enqueueLookup(
        secFiling,
        1,
        "read_public_context",
        undefined,
        7,
    );
    await setCallGrant(f, 1);
    const { recordFetch } = await indexedPreflight(f);
    const fetchId = await recordFetch(1);
    await f.t.mutation(internal.secFilingIndex.fill, { fetchId, rows: [row] });
    const filingFacts = () =>
        f.t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber,
        });
    const original = await filingFacts();
    assert(original?.fetchId === fetchId);
    const newer = await recordFetch(2);
    await f.t.mutation(internal.secFilingIndex.fill, {
        fetchId: newer,
        rows: [row],
    });
    expect(await filingFacts()).toEqual(original);
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success");
    const expectedText =
        "Date of Report (Date of earliest event reported): April 9, 2025\n\nOn April 9, 2025, the issuer was notified that its export license was required.";
    const expectedHash = createHash("sha256")
        .update(expectedText)
        .digest("hex");
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        reference: { publishedAt: new Date(row.filingDate).toISOString() },
        document: {
            acquisitionCompleteness: "complete",
            contentHash: expectedHash,
        },
    });
    expect(
        await f.t.run((ctx) => operationObservationManifest(ctx, f.requestId)),
    ).toMatchObject({
        documentDates: { filing: { evidence: [{ origin: { fetchId } }] } },
    });
    expect(await f.t.run((ctx) => ctx.db.get(fetchId))).toMatchObject({
        url: secSubmissions,
        rowCount: 1,
    });
    expect(dispatchedUrls()).toEqual([secFiling]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            operation: "framing_context_read",
            stepKey: "sec_filing",
            status: "succeeded",
            dispatchOutcome: "response_received",
            attempt: 1,
        },
    ]);
});

test("a stored analyst-supplied SEC filing authorizes public context", async () => {
    simulateSec();
    const f = await enqueueLookup(
        secFiling,
        1,
        "read_public_context",
        "Check the filing I added to the dossier.",
    );
    await f.t.run(({ db }) =>
        db.insert("sources", {
            dateEvidence: [],
            canonicalUrl: secFiling,
            title: "Analyst filing",
            runId: f.runId,
            origin: "sec",
            category: "analyst_supplied",
            secAccessionNumber: "0000950170-25-000001",
            secPrimaryDocument: "filing.htm",
            createdAt: Date.now(),
        }),
    );
    expect(await dispatchLookup(f)).toMatchObject({ kind: "success" });
    expect(await providerReceipts(f)).toMatchObject([
        { operation: "refresh_filing_index", status: "succeeded" },
        {
            service: "sec",
            operation: "framing_context_read",
            status: "succeeded",
        },
    ]);
});

test("an interactive SEC index miss requires the active Pi writer lease", async () => {
    simulateSec();
    const f = await enqueueLookup(secFiling, 1, "read_public_context");
    const args = { requestId: f.requestId, expectedGeneration: 1 };
    await claimFixtureOperation(f.t, args);
    expect(
        await f.t.action(internal.workbenchPublicContextActions.execute, args),
    ).toMatchObject({ code: "pi_writer_fenced" });
    expect(dispatchedUrls()).toEqual([]);
    expect(await providerReceipts(f)).toEqual([]);
});

test("scheduled acquisition can download the index without a Pi writer lease", async () => {
    simulateSec();
    const f = await enqueueLookup(
        secFiling,
        1,
        "read_public_context",
        undefined,
        16,
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-sec-filing",
            input: { kind: "acquire_document", reference: secFiling },
        },
    );
    const args = { requestId, expectedGeneration: 1 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    const outcome = await f.t.action(
        internal.sourceCaptureActions.acquireDocument,
        { ...args, epoch: 1 },
    );
    assert(outcome?.kind === "success");
    const acquired = JSON.parse(outcome.valueJson);
    const filing = {
        kind: "filing",
        value: "2025-04-15",
        precision: "day",
        origin: { kind: "sec_field", label: "filingDate", raw: "2025-04-15" },
    };
    const event = {
        kind: "event",
        value: "2025-04-09",
        precision: "day",
        origin: {
            kind: "sec_field",
            label: "Date of Report (Date of earliest event reported)",
            raw: "Date of Report (Date of earliest event reported): April 9, 2025",
        },
    };
    expect(acquired.document.dates).toEqual({
        publication: { status: "unknown", evidence: [] },
        filing: { status: "known", evidence: [filing] },
        event: { status: "known", evidence: [event] },
    });
    const { capture, fetch } = await f.t.run(async (ctx) => ({
        capture: await ctx.db.get(acquired.captureId as Id<"sourceCaptures">),
        fetch: await ctx.db.query("secFilingIndexFetches").unique(),
    }));
    assert(capture && fetch);
    const source = await f.t.run((ctx) => ctx.db.get(capture.sourceId));
    expect(source?.dateEvidence).toEqual([
        {
            ...filing,
            captureId: capture._id,
            origin: { ...filing.origin, fetchId: fetch._id },
        },
        { ...event, captureId: capture._id },
    ]);
    expect(dispatchedUrls()).toEqual([secSubmissions, secFiling]);
});

/** Queues a Sources acquisition of a confirmed SEC filing whose accession is not yet indexed. */
async function queueSourcesSecAcquisition() {
    const { t, runId, corpusRevisionId, sourceId, companyId } =
        await seedSourcePreparation();
    rateLimiterTest.register(t);
    await t.run(async ({ db }) => {
        await db.patch(companyId, { cik: "1818201" });
        await db.patch(runId, { sourcesProtocol: "sources_mission_v1" });
        await db.patch(sourceId, {
            canonicalUrl: secFiling,
            origin: "sec",
            secAccessionNumber: accessionNumber,
            secPrimaryDocument: "filing.htm",
        });
    });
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
        requestKey: "read-index-miss",
        expectedGeneration: 3,
    });
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 3,
        cause: "read-index-miss",
        input: {
            kind: "acquire_document",
            reference: documentaryReference({ issuer: "source", sourceId }),
        },
    });
    return { t, preparationId, requestId };
}

test("a Sources index miss downloads one file under the acquisition fence before reading the filing", async () => {
    simulateSec();
    const { t, preparationId, requestId } = await queueSourcesSecAcquisition();
    const outcome = await dispatchSourcesOperation(t, {
        requestId,
        expectedGeneration: 3,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).document.dates.filing).toMatchObject({
        status: "known",
        evidence: [{ value: "2025-04-15" }],
    });
    expect(dispatchedUrls()).toEqual([secSubmissions, secFiling]);
    const receipts = await t.run(({ db }) =>
        db.query("providerCalls").collect(),
    );
    expect(receipts).toMatchObject([
        {
            operation: "refresh_filing_index",
            status: "succeeded",
            attempt: 1,
            preparationId,
            operationRequestId: requestId,
            executionGeneration: 3,
        },
        { operation: "retrieve_filing_html", status: "succeeded", attempt: 1 },
    ]);
});

test("a framing SEC read without SEC_USER_AGENT is refused as unconfigured before any request", async () => {
    vi.stubEnv("SEC_USER_AGENT", "");
    simulateSec();
    const f = await enqueueLookup(secFiling, 2);

    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code: "sec_not_configured",
    });
    expect(dispatchedUrls()).toEqual([]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "filing_index_framing_miss",
            status: "failed",
            errorCode: "sec_not_configured",
            dispatchOutcome: "not_dispatched",
        },
    ]);
});

test("a Sources SEC acquisition without SEC_USER_AGENT is refused as unconfigured before any request", async () => {
    vi.stubEnv("SEC_USER_AGENT", "");
    simulateSec();
    const { t, requestId } = await queueSourcesSecAcquisition();

    expect(
        await dispatchSourcesOperation(t, { requestId, expectedGeneration: 3 }),
    ).toMatchObject({ code: "sec_not_configured" });
    expect(dispatchedUrls()).toEqual([]);
    expect(
        await t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            operation: "refresh_filing_index",
            status: "failed",
            errorCode: "sec_not_configured",
            dispatchOutcome: "not_dispatched",
        },
    ]);
});

test("an index receipt cannot omit the preparation that owns its capture", async () => {
    const { t, runId, corpusRevisionId, sourceId, companyId } =
        await seedSourcePreparation();
    await t.run(async ({ db }) => {
        await db.patch(companyId, { cik: "1818201" });
        await db.patch(sourceId, { canonicalUrl: secFiling, origin: "sec" });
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
    const receipt = {
        ...readingStepIdentity(
            { captureId: capture._id },
            "index_download_on_miss",
            secSubmissions,
        ),
        inputHash: filingIndexInputHash("1818201", secSubmissions),
        runId,
        corpusRevisionId,
        sourceId,
        executionGeneration: 3,
        workflowVersion: preparation.workflowVersion,
        status: "started" as const,
        attempt: 1,
    };
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, receipt),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(
        await t.run(({ db }) => db.query("providerCalls").collect()),
    ).toEqual([]);
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...receipt,
            preparationId,
        }),
    ).resolves.toMatchObject({ shouldExecute: true });
});

test("an index miss does not dispatch when a dossier has no reading allowance left", async () => {
    simulateSec();
    const f = await enqueueLookup(secFiling, 1);
    await setCallGrant(f, 0);
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code: "public_context_allowance_exhausted",
    });
    expect(dispatchedUrls()).toEqual([]);
    expect(await providerReceipts(f)).toEqual([]);
});

test("a one-reading grant keeps the body eligible even after a partial annex walk", async () => {
    const recent = recentWithoutMatch();
    simulatePublisher((url) => {
        if (url === secSubmissions) return Response.json(recent);
        if (url === annexUrl) return new Response(null, { status: 503 });
        expect(url).toBe(secFiling);
        return filingBody();
    });
    const f = await enqueueLookup(secFiling, 1);
    await setCallGrant(f, 1);
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        references: [{ dates: { filing: { status: "unknown" } } }],
    });
    expect(dispatchedUrls()).toEqual([secSubmissions, annexUrl, secFiling]);
    expect(await providerReceipts(f)).toMatchObject([
        { operation: "refresh_filing_index", status: "succeeded" },
        {
            operation: "refresh_filing_index",
            status: "failed",
            httpStatus: 503,
        },
        {
            operation: "framing_context_read",
            status: "succeeded",
            stepKey: "sec_filing",
        },
    ]);
});

test("a missing accession downloads only the accession-year and following-year annexes", async () => {
    vi.useFakeTimers();
    const recent = recentWithoutMatch();
    const nextYear = "CIK0001818201-submissions-003.json";
    recent.filings.files.push({
        name: nextYear,
        filingFrom: "2026-01-01",
        filingTo: "2026-12-31",
    });
    const nextAnnexUrl = secSubmissionsFileUrl(nextYear);
    const otherAccessions = new Map([
        [annexUrl, "0000950170-25-000002"],
        [nextAnnexUrl, "0000950170-26-000003"],
    ]);
    simulatePublisher((url) => {
        if (url === secSubmissions) return Response.json(recent);
        if (url === secFiling) return filingBody();
        const otherAccession = otherAccessions.get(url);
        assert(otherAccession);
        return Response.json({
            accessionNumber: [otherAccession],
            form: [row.form],
            filingDate: [row.filingDate],
            primaryDocument: [row.primaryDocument],
        });
    });
    const f = await enqueueLookup(secFiling, 1);
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success");
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        references: [{ dates: { filing: { status: "unknown" } } }],
    });
    expect(dispatchedUrls()).toEqual([
        secSubmissions,
        annexUrl,
        nextAnnexUrl,
        secFiling,
    ]);
    const fetches = await f.t.run((ctx) =>
        ctx.db.query("secFilingIndexFetches").collect(),
    );
    expect(fetches).toMatchObject([
        { url: secSubmissions, rowCount: 0 },
        { url: annexUrl, rowCount: 1, parentFetchId: fetches[0]?._id },
        { url: nextAnnexUrl, rowCount: 1, parentFetchId: fetches[0]?._id },
    ]);
    await finishFilingFills(f.t, 2);
    for (const [url, otherAccession] of otherAccessions) {
        const fetchId = fetches.find((fetch) => fetch.url === url)?._id;
        assert(fetchId);
        expect(
            await f.t.query(internal.secFilingIndex.filingFacts, {
                cik: indexCik,
                accessionNumber: otherAccession,
            }),
        ).toMatchObject({ fetchId, accessionNumber: otherAccession });
    }
    expect(
        await f.t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber,
        }),
    ).toBeNull();
});

test("a 1999 accession looks in the 2000 annex for a January filing date", async () => {
    vi.useFakeTimers();
    const recent = recentWithoutMatch();
    recent.filings.files = [
        {
            name: otherAnnexName,
            filingFrom: "1998-01-01",
            filingTo: "1998-12-31",
        },
        { name: annexName, filingFrom: "2000-01-01", filingTo: "2000-12-31" },
    ];
    const historicalAccession = "0000950170-99-000001";
    const historicalFiling = secFiling.replace(
        "000095017025000001",
        "000095017099000001",
    );
    simulatePublisher((url) => {
        if (url === secSubmissions) return Response.json(recent);
        if (url === historicalFiling) return filingBody();
        if (url === annexUrl)
            return Response.json({
                accessionNumber: [historicalAccession],
                form: [row.form],
                filingDate: ["2000-01-03"],
                primaryDocument: [row.primaryDocument],
            });
        return Response.json(recent.filings.recent);
    });
    const f = await enqueueLookup(
        historicalFiling,
        1,
        "read_public_context",
        undefined,
        7,
    );
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const annex = await f.t.run(async (ctx) =>
        (await ctx.db.query("secFilingIndexFetches").collect()).find(
            (fetch) => fetch.source === "annex" && fetch.url === annexUrl,
        ),
    );
    assert(annex);
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        reference: { publishedAt: "2000-01-03T00:00:00.000Z" },
    });
    expect(
        await f.t.run((ctx) => operationObservationManifest(ctx, f.requestId)),
    ).toMatchObject({
        documentDates: {
            filing: { evidence: [{ origin: { fetchId: annex._id } }] },
        },
    });
    expect(dispatchedUrls()).toEqual([
        secSubmissions,
        annexUrl,
        historicalFiling,
    ]);
    await finishFilingFills(f.t, 1);
    expect(
        await f.t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber: historicalAccession,
        }),
    ).toMatchObject({ filingDate: "2000-01-03", fetchId: annex._id });
});

test.each([
    { name: "a foreign root CIK", invalid: { cik: "320193" } },
    { name: "malformed filing columns", invalid: { filings: { recent: {} } } },
])("reads the body without indexing $name", async ({ invalid }) => {
    simulatePublisher((url) =>
        url === secSubmissions
            ? Response.json({ ...recentWithoutMatch(), ...invalid })
            : filingBody(),
    );
    const f = await enqueueLookup(secFiling, 1);
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success");
    expect(dispatchedUrls()).toEqual([secSubmissions, secFiling]);
    expect(
        await f.t.run((ctx) => ctx.db.query("secFilingIndexFetches").collect()),
    ).toEqual([]);
    expect(await providerReceipts(f)).toMatchObject([
        { operation: "refresh_filing_index", status: "failed" },
        { stepKey: "sec_filing", status: "succeeded" },
    ]);
});

test.each([
    { scenario: "no successful parent", listed: undefined },
    {
        scenario: "a parent that lists a different annex",
        listed: [otherAnnexName],
    },
])("annex admission rejects $scenario", async ({ listed }) => {
    const f = await enqueueLookup(secFiling, 1, "read_public_context");
    await f.t.run((ctx) => ctx.db.patch(f.requestId, { status: "running" }));
    const piLease = await claimFixturePiLease(f.t, f.missionId, 1);
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        {
            requestId: f.requestId,
            expectedGeneration: 1,
        },
    );
    const framingIndexAttempt = (url = secSubmissions) => ({
        ...readingStepIdentity(f, "index_download_on_miss", url),
        inputHash: filingIndexInputHash(indexCik, url),
        attempt: 1,
    });
    const binding = {
        runId: f.runId,
        missionId: f.missionId,
        operationRequestId: f.requestId,
        executionGeneration: 1,
        corpusRevisionId: authority.corpusRevisionId,
        workflowVersion: authority.workflowVersion,
    };
    const recordAttempt = internal.providerCalls.recordAttempt;
    if (listed) {
        const parent = {
            ...binding,
            ...framingIndexAttempt(),
        };
        const { providerCallId } = await f.t.mutation(recordAttempt, {
            ...parent,
            status: "started",
            piLease,
        });
        await f.t.mutation(recordAttempt, {
            ...parent,
            status: "succeeded",
            httpStatus: 200,
            dispatchOutcome: "response_received",
        });
        await f.t.mutation(internal.secFilingIndex.recordFilingIndexFetch, {
            providerCallId,
            source: "recent",
            url: secSubmissions,
            rowCount: 0,
            annexNames: listed,
        });
    }
    const before = await providerReceipts(f);
    await expect(
        f.t.mutation(recordAttempt, {
            ...binding,
            ...framingIndexAttempt(annexUrl),
            status: "started",
            piLease,
        }),
    ).rejects.toThrow("sec_annex_not_authorized");
    expect(await providerReceipts(f)).toEqual(before);
});

test("filing index settlement requires an admitted receipt", async () => {
    const { t, actor, preflight } = await indexedPreflight();
    await expect(
        actor.mutation(internal.providerCalls.recordAttempt, {
            ...preflight(1),
            status: "failed",
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

test.each([
    {
        scenario: "an unsupported terminal status",
        outcome: { status: "partial" },
    },
    {
        scenario: "an out-of-range HTTP status",
        outcome: { status: "failed", httpStatus: 600 },
    },
    {
        scenario: "an unconfirmed successful response",
        outcome: {
            status: "succeeded",
            httpStatus: 200,
            dispatchOutcome: "unknown",
        },
    },
    {
        scenario: "success with no HTTP status",
        outcome: { status: "succeeded", dispatchOutcome: "response_received" },
    },
    {
        scenario: "success outside HTTP 2xx",
        outcome: {
            status: "succeeded",
            httpStatus: 300,
            dispatchOutcome: "response_received",
        },
    },
] as const)("filing index settlement refuses $scenario and retains the started receipt", async ({
    outcome,
}) => {
    const { t, actor, preflight } = await indexedPreflight();
    const input = preflight(1);
    const record = internal.providerCalls.recordAttempt;
    const { providerCallId } = await actor.mutation(record, {
        ...input,
        status: "started",
    });
    await expect(
        actor.mutation(record, { ...input, ...outcome }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await t.run((ctx) => ctx.db.get(providerCallId))).toMatchObject({
        status: "started",
    });
    expect(await t.run((ctx) => ctx.db.get(providerCallId))).not.toHaveProperty(
        "completedAt",
    );
});

test("SEC fetch provenance rejects another CIK and a foreign parent scope", async () => {
    const { t, receipt } = await indexedPreflight();
    const providerCallId = await receipt(1);
    const root = {
        providerCallId,
        source: "recent" as const,
        url: secSubmissions,
        rowCount: 1,
        annexNames: [annexName],
    };
    await expect(
        t.mutation(internal.secFilingIndex.recordFilingIndexFetch, {
            ...root,
            url: "https://data.sec.gov/submissions/CIK0000320193.json",
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    const parentFetchId = await t.mutation(
        internal.secFilingIndex.recordFilingIndexFetch,
        root,
    );
    await expect(
        t.mutation(internal.secFilingIndex.recordFilingIndexFetch, root),
    ).resolves.toBe(parentFetchId);
    await expect(
        t.mutation(internal.secFilingIndex.recordFilingIndexFetch, {
            ...root,
            rowCount: 2,
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    const foreign = await t.run((ctx) =>
        ctx.db.insert("providerCalls", {
            ...receiptInput(
                "filing_index_framing_miss",
                "workbench:other-request",
                annexUrl,
            ),
            status: "succeeded",
            createdAt: Date.now(),
            completedAt: Date.now(),
        }),
    );
    await expect(
        t.mutation(internal.secFilingIndex.recordFilingIndexFetch, {
            providerCallId: foreign,
            source: "annex",
            url: annexUrl,
            parentFetchId,
            rowCount: 1,
        }),
    ).rejects.toThrow("sec_annex_not_authorized");
    expect(
        await t.run((ctx) => ctx.db.query("secFilingIndexFetches").collect()),
    ).toHaveLength(1);
});

test("a fill replaces every older row and keeps ordering under reverse job execution and replay", async () => {
    const { t, recordFetch } = await indexedPreflight();
    const rows = [row, { ...row, accessionNumber: "0000950170-25-000002" }];
    const older = await recordFetch(1, rows.length);
    await t.mutation(internal.secFilingIndex.fill, { fetchId: older, rows });
    vi.setSystemTime(Date.now() + 1);
    const earlierId = await recordFetch(2, rows.length);
    const laterId = await recordFetch(3, rows.length);
    assert(laterId > earlierId);
    const replacements = rows.map((item) => ({
        ...item,
        filingDate: "2025-04-16",
    }));
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId: laterId,
        rows: replacements,
    });
    const allRows = () =>
        t.run((ctx) => ctx.db.query("secFilingIndexRows").collect());
    const replaced = await allRows();
    expect(replaced).toMatchObject(
        replacements.map((item) => ({ ...item, fetchId: laterId })),
    );
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId: earlierId,
        rows,
    });
    expect(await allRows()).toEqual(replaced);
    await t.mutation(internal.secFilingIndex.fill, { fetchId: older, rows });
    expect(await allRows()).toEqual(replaced);
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId: laterId,
        rows: replacements,
    });
    expect(await allRows()).toEqual(replaced);
    expect(
        await t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber: "000095017025000001",
        }),
    ).toMatchObject({
        accessionNumber,
        filingDate: "2025-04-16",
        fetchId: laterId,
    });
});

test("a later settlement wins even when the fetch id sorts first", async () => {
    const { t, recordFetch } = await indexedPreflight();
    const laterTime = Date.now();
    const later = await recordFetch(1);
    vi.setSystemTime(laterTime - 1);
    const earlier = await recordFetch(2);
    assert(later < earlier);
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId: later,
        rows: [row],
    });
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId: earlier,
        rows: [{ ...row, filingDate: "2025-04-16" }],
    });
    expect(
        await t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber,
        }),
    ).toMatchObject({ ...row, fetchId: later, settledAt: laterTime });
});

test("a fill hands off remaining rows when the transaction has insufficient query room", async () => {
    const { t, recordFetch } = await indexedPreflight();
    const rows = Array.from({ length: 6 }, (_, index) => ({
        ...row,
        accessionNumber: `0000950170-25-${String(index + 1).padStart(6, "0")}`,
    }));
    const fetchId = await recordFetch(1, rows.length);
    await t.run((ctx) =>
        ctx.runMutation(
            internal.secFilingIndex.fill,
            { fetchId, rows },
            { transactionLimits: { databaseQueries: 4 } },
        ),
    );
    const initialRows = await t.run((ctx) =>
        ctx.db.query("secFilingIndexRows").collect(),
    );
    expect(initialRows.length).toBeGreaterThan(0);
    expect(initialRows.length).toBeLessThan(rows.length);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const result = await t.run(async (ctx) => ({
        rows: await ctx.db.query("secFilingIndexRows").collect(),
        jobs: await ctx.db.system.query("_scheduled_functions").collect(),
    }));
    expect(result.rows).toMatchObject(
        rows.map((item) => ({ ...item, fetchId })),
    );
    expect(result.jobs).toMatchObject([{ state: { kind: "success" } }]);
});

async function seedDossierFiling(t: Lookup["t"], runId: Id<"researchRuns">) {
    const run = await t.run((ctx) => ctx.db.get(runId));
    assert(run);
    const input = {
        ...receiptInput(
            "filing_index_revalidation",
            filingIndexScope({
                kind: "revalidation",
                runId,
                executionGeneration: run.executionGeneration,
            }),
        ),
        runId,
        executionGeneration: run.executionGeneration,
        workflowVersion: 2,
    };
    const { providerCallId } = await t.mutation(
        internal.providerCalls.recordAttempt,
        { ...input, status: "started" },
    );
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "succeeded",
        httpStatus: 200,
        dispatchOutcome: "response_received",
    });
    const fetchId = await t.mutation(
        internal.secFilingIndex.recordFilingIndexFetch,
        {
            providerCallId,
            source: "recent",
            url: secSubmissions,
            rowCount: 1,
        },
    );
    await t.mutation(internal.secFilingIndex.fill, { fetchId, rows: [row] });
    return { fetchId, providerCallId };
}

test("dossier purge removes the SEC receipt and preserves the fetch and indexed filing", async () => {
    const { t, runId, companyId } = await seedSourcePreparation();
    await t.run((ctx) => ctx.db.patch(companyId, { cik: indexCik }));
    const { fetchId } = await seedDossierFiling(t, runId);
    await t.action(internal.dossierPurge.purgeResearchDossiers, {
        runIds: [runId],
        reason: "SEC index provenance purge verification",
    });
    const state = await t.run(async (ctx) => ({
        fetch: await ctx.db.get(fetchId),
        receipts: await ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .collect(),
    }));
    expect(state.receipts).toEqual([]);
    expect(state.fetch).toMatchObject({
        cik: indexCik,
        url: secSubmissions,
        rowCount: 1,
    });
    expect(state.fetch?.providerCallId).toBeUndefined();
    expect(
        await t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber,
        }),
    ).toMatchObject({
        ...row,
        fetchId,
    });
});

test("a second dossier keeps its date provenance after the fetching dossier is purged", async () => {
    simulateSec();
    const reading = await enqueueLookup(
        secFiling,
        1,
        "read_public_context",
        undefined,
        7,
    );
    const { t } = reading;
    const { preflightId } = await createAdmittedPreflight(t);
    const { runId } = await seedHistoricalResearch(t, {
        preflightId,
        idempotencyKey: "sec-index-fetching-dossier",
        coveragePreset: "balanced",
    });
    const { fetchId, providerCallId } = await seedDossierFiling(t, runId);
    const read = await dispatchLookup(reading);
    assert(read.kind === "success");
    expect(dispatchedUrls()).toEqual([secFiling]);
    await t.action(internal.dossierPurge.purgeResearchDossiers, {
        runIds: [runId],
        reason: "Verify shared SEC date provenance",
    });
    const persisted = await t.run(async (ctx) => ({
        retained: await operationObservationManifest(ctx, reading.requestId),
        fetch: await ctx.db.get(fetchId),
        receipt: await ctx.db.get(providerCallId),
    }));
    expect(
        JSON.parse(read.valueJson).reference.dates.filing.evidence[0].origin,
    ).not.toHaveProperty("fetchId");
    expect(persisted.retained).toMatchObject({
        documentDates: { filing: { evidence: [{ origin: { fetchId } }] } },
    });
    expect(persisted.fetch).toMatchObject({
        cik: indexCik,
        url: secSubmissions,
    });
    expect(persisted.receipt).toBeNull();
});
