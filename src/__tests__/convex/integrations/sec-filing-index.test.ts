import {
    filingIndexInputHash,
    readingStepIdentity,
} from "@convex/domain/documentReadingPlan";
import { secSubmissionsFileUrl } from "@convex/domain/secUrls";
import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";

import { PROVIDER_RECOVERY_COOLDOWN_MS } from "@convex/resourcePolicy";
import schema from "@convex/schema";
import {
    filingIndexRequestIdentity,
    filingIndexScope,
} from "@convex/secFilingIndex";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { convexTest } from "convex-test";
import { afterEach, assert, describe, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import { enqueueLookup, type Lookup } from "@/__tests__/setup/framing-lookup";
import {
    secFiling,
    secSubmissions,
    simulateSec,
} from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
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
        vi.setSystemTime(Date.now() + PROVIDER_RECOVERY_COOLDOWN_MS);
        await expect(
            actor.mutation(record, { ...input, attempt: 2, status: "started" }),
        ).rejects.toThrow("sec_retry_not_admitted");
    });

    test.each([
        0,
        PROVIDER_RECOVERY_COOLDOWN_MS + 1,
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
            settledAt + Math.max(delay, PROVIDER_RECOVERY_COOLDOWN_MS);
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

function dispatchedUrls() {
    return vi.mocked(requestPinnedPublicSource).mock.calls.map(([url]) => url);
}

test("scheduled acquisition can download the index without a Pi writer lease", async () => {
    simulateSec();
    const f = await enqueueLookup(secFiling, 1);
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

test("an indexed filing gains its events when nothing else changed", async () => {
    const { t, recordFetch } = await indexedPreflight();
    const older = await recordFetch(1);
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId: older,
        rows: [row],
    });
    vi.setSystemTime(Date.now() + 1);
    const newer = await recordFetch(2);
    await t.mutation(internal.secFilingIndex.fill, {
        fetchId: newer,
        rows: [{ ...row, items: "1.01,9.01" }],
    });
    expect(
        await t.query(internal.secFilingIndex.filingFacts, {
            cik: indexCik,
            accessionNumber,
        }),
    ).toMatchObject({ ...row, items: "1.01,9.01", fetchId: newer });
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
    const reading = await enqueueLookup(secFiling, 1);
    const { t } = reading;
    const { preflightId } = await createAdmittedPreflight(t);
    const { runId } = await seedHistoricalResearch(t, {
        preflightId,
        idempotencyKey: "sec-index-fetching-dossier",
        coveragePreset: "balanced",
    });
    const { fetchId, providerCallId } = await seedDossierFiling(t, runId);
    const readId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: reading.missionId,
        expectedGeneration: 1,
        cause: "acquire-sec-filing",
        input: { kind: "acquire_document", reference: secFiling },
    });
    expect(
        await dispatchFixtureOperation(t, {
            requestId: readId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "waiting" });
    const read = await t.action(internal.sourceCaptureActions.acquireDocument, {
        requestId: readId,
        expectedGeneration: 1,
        epoch: 1,
    });
    assert(read?.kind === "success", JSON.stringify(read));
    expect(dispatchedUrls()).toEqual([secFiling]);
    await t.action(internal.dossierPurge.purgeResearchDossiers, {
        runIds: [runId],
        reason: "Verify shared SEC date provenance",
    });
    const acquired = JSON.parse(read.valueJson);
    const persisted = await t.run(async (ctx) => {
        const capture = await ctx.db.get(
            acquired.captureId as Id<"sourceCaptures">,
        );
        assert(capture);
        return {
            source: await ctx.db.get(capture.sourceId),
            fetch: await ctx.db.get(fetchId),
            receipt: await ctx.db.get(providerCallId),
        };
    });
    expect(
        acquired.document.dates.filing.evidence[0].origin,
    ).not.toHaveProperty("fetchId");
    expect(persisted.source?.dateEvidence).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                kind: "filing",
                origin: expect.objectContaining({ fetchId }),
            }),
        ]),
    );
    expect(persisted.fetch).toMatchObject({
        cik: indexCik,
        url: secSubmissions,
    });
    expect(persisted.receipt).toBeNull();
});
