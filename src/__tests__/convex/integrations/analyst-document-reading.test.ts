import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { createHash } from "node:crypto";
import { api, internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import { readingStepIdentity } from "@convex/domain/documentReadingPlan";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { secSubmissionsUrl } from "@convex/integrations/sec";
import {
    CONVEX_MAX_ARRAY_VALUES,
    CONVEX_MAX_DOCUMENT_BYTES,
    MAX_EXA_TEXT_CHARACTERS,
    MAX_HTML_PUBLICATION_EVIDENCE_BYTES,
    RATE_LIMITS,
} from "@convex/resourcePolicy";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import { afterEach, assert, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import {
    dispatchLookup,
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import {
    simulatePublisher,
    simulateSilentPublisher,
} from "@/__tests__/setup/framing-publisher";
import {
    dispatchFixtureOperation,
    recordFixtureAttempt,
} from "@/__tests__/setup/pi-mission";
import { pinnedLookup } from "@/__tests__/setup/public-dns";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import {
    dispatchSourcesOperation,
    sourcesTestEnvelope,
} from "@/__tests__/setup/sources-mission";

const url = "https://example.org/analyst-report";
const text = "The issuer disclosed the policy.";
const contentHash = createHash("sha256").update(text).digest("hex");
const html = `<html><head><script type="application/ld+json">{"datePublished":"2026-11-17"}</script></head><body><p>${text}</p></body></html>`;

afterEach(() => {
    pinnedLookup.mockReset();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

type FramingMode =
    | "read_public_context"
    | "verify_public_context"
    | "acquire_document";

async function framingPage(mode: FramingMode, readings = 2) {
    const f = await enqueueLookup(
        url,
        readings,
        mode === "acquire_document" ? "read_public_context" : mode,
        undefined,
        mode === "acquire_document" ? 16 : undefined,
    );
    if (mode !== "acquire_document")
        return { ...f, execute: () => dispatchLookup(f) };
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-analyst-page",
            input: { kind: "acquire_document", reference: url },
        },
    );
    const args = { requestId, expectedGeneration: 1 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    return {
        ...f,
        requestId,
        execute: () =>
            f.t.action(internal.sourceCaptureActions.acquireDocument, {
                ...args,
                epoch: 1,
            }),
    };
}

async function sourcesAcquisition(
    source: Partial<
        Pick<
            Doc<"sources">,
            | "canonicalUrl"
            | "origin"
            | "category"
            | "secAccessionNumber"
            | "secPrimaryDocument"
            | "secForm"
        >
    > = {},
) {
    const fixture = await seedSourcePreparation();
    const { t, sourceId, runId, corpusRevisionId } = fixture;
    await t.run(async ({ db }) => {
        await db.patch(sourceId, {
            canonicalUrl: url,
            origin: "analyst_url",
            category: "analyst_supplied",
            ...source,
        });
        await db.patch(runId, { sourcesProtocol: "sources_mission_v1" });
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
        requestKey: "read-analyst-page",
        expectedGeneration: 3,
    });
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 3,
        cause: "acquire-analyst-page",
        input: {
            kind: "acquire_document",
            reference: documentaryReference({ issuer: "source", sourceId }),
        },
    });
    return {
        ...fixture,
        requestId,
        execute: () =>
            dispatchSourcesOperation(t, { requestId, expectedGeneration: 3 }),
    };
}

test.each([
    ["HTTP 403", 403, "source_read_unavailable"],
    ["HTTP 429", 429, "sec_rate_limit"],
    ["grant refusal", undefined, "sec_rate_limit"],
] as const)("Sources records the typed SEC filing failure on %s", async (_failure, status, code) => {
    const cik = "1373715";
    const accessionNumber = "0001373715-26-000001";
    const primaryDocument = "filing.htm";
    const canonicalUrl =
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/filing.htm";
    const f = await sourcesAcquisition({
        canonicalUrl,
        origin: "sec",
        category: "regulatory",
        secAccessionNumber: accessionNumber,
        secPrimaryDocument: primaryDocument,
        secForm: "10-K",
    });
    rateLimiterTest.register(f.t);
    const fetchId = await f.t.run(({ db }) =>
        db.insert("secFilingIndexFetches", {
            cik,
            url: secSubmissionsUrl(cik),
            source: "recent",
            rowCount: 1,
            settledAt: Date.UTC(2026, 1, 2),
        }),
    );
    await f.t.mutation(internal.secFilingIndex.fill, {
        fetchId,
        rows: [
            {
                accessionNumber,
                filingDate: "2026-02-01",
                primaryDocument,
                form: "10-K",
            },
        ],
    });
    if (status === undefined) {
        vi.useFakeTimers({ toFake: ["Date"] });
        for (let i = 0; i < RATE_LIMITS.secRequests.rate; i++)
            await f.t.mutation(internal.providerCalls.reserveSecRateLimit, {});
    } else {
        simulatePublisher(
            () =>
                new Response(null, {
                    status,
                    headers: { "retry-after": "3600" },
                }),
        );
    }
    expect(await f.execute()).toMatchObject({ kind: "unavailable", code });
    expect(
        vi
            .mocked(requestPinnedPublicSource)
            .mock.calls.map(([target]) => target),
    ).toEqual(status === undefined ? [] : [canonicalUrl]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            status: "failed",
            ...(status === undefined
                ? { dispatchOutcome: "not_dispatched" }
                : { dispatchOutcome: "response_received", httpStatus: status }),
            errorCode: code,
        },
    ]);
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({ status: "unavailable", failureCode: code });
});

test("Sources revalidates the publisher URL before admitting Exa fallback", async () => {
    const f = await sourcesAcquisition();
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () =>
        Response.json({ results: [{ id: "report", url, text }] }),
    );
    vi.stubGlobal("fetch", exa);
    simulatePublisher(() => {
        pinnedLookup.mockResolvedValueOnce([
            { address: "127.0.0.1", family: 4 },
        ]);
        return new Response(null, { status: 403 });
    });

    expect(await f.execute()).toMatchObject({
        kind: "unavailable",
        code: "source_url_not_public",
    });
    expect(exa).not.toHaveBeenCalled();
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            dispatchOutcome: "response_received",
            errorCode: "publisher_refused",
        },
    ]);
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        status: "unavailable",
        failureCode: "source_url_not_public",
    });
});

test("Sources retains the exact Exa link origin from the matching result", async () => {
    const f = await sourcesAcquisition({
        origin: "exa",
        category: "official_product",
    });
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const link = "https://example.org/issuer-policy";
    const body = `${text} ${link}`;
    const hash = createHash("sha256").update(body).digest("hex");
    vi.stubGlobal("fetch", async () =>
        Response.json({
            results: [
                {
                    id: "other",
                    url: "https://example.org/other",
                    text: "Unrelated publication.",
                },
                { id: "report", url, text: `  ${body}  \r\n` },
            ],
        }),
    );

    const result = await f.execute();
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({ contentHash: hash });
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const storageId = capture.storageId;
    expect(
        await f.t.run(async ({ storage }) =>
            (await storage.get(storageId))?.text(),
        ),
    ).toBe(body);
    expect(capture.observedDestinations).toEqual([
        {
            url: link,
            originText: link,
            startOffset: text.length + 1,
            representationHash: hash,
        },
    ]);
});

test.each([
    "acquire_document",
    "read_public_context",
    "verify_public_context",
] as const)("framing %s reads and dates the direct publisher representation", async (mode) => {
    simulatePublisher(
        () => new Response(html, { headers: { "content-type": "text/html" } }),
    );
    const f = await framingPage(mode);
    const result = await f.execute();
    assert(result?.kind === "success", JSON.stringify(result));
    const value = JSON.parse(result.valueJson);
    if (mode === "acquire_document") {
        expect(value).toMatchObject({
            canonicalUrl: url,
            contentHash,
            representationCompleteness: "complete",
        });
        const capture = await f.t.run(({ db }) =>
            db.query("sourceCaptures").unique(),
        );
        assert(capture?.storageId);
        const id = capture.storageId;
        expect(
            await f.t.run(async ({ storage }) =>
                (await storage.get(id))?.text(),
            ),
        ).toBe(text);
        expect(capture.observedDestinations).toBeUndefined();
        expect(value.document.publishedAt).toBe(Date.UTC(2026, 10, 17));
    } else {
        const reference =
            mode === "read_public_context"
                ? value.reference
                : value.references[0];
        expect(reference).toMatchObject({
            url,
            excerpt: text,
            publishedAt:
                mode === "read_public_context"
                    ? "2026-11-17T00:00:00.000Z"
                    : Date.UTC(2026, 10, 17),
        });
        if (mode === "read_public_context")
            expect(value.document).toMatchObject({
                contentHash,
                acquisitionCompleteness: "complete",
            });
    }
    expect(
        vi
            .mocked(requestPinnedPublicSource)
            .mock.calls.map(([target]) => target),
    ).toEqual([url]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            service: "url_metadata",
            operation: "framing_context_read",
            status: "succeeded",
            attempt: 1,
            dispatchOutcome: "response_received",
            ...(mode !== "acquire_document" && {
                inputHash: createHash("sha256")
                    .update(JSON.stringify(url))
                    .digest("hex"),
            }),
        },
    ]);
});

test.each([
    { workflow: "framing", bytesFromLimit: -1, suffix: "aa" },
    { workflow: "framing", bytesFromLimit: 0, suffix: "aé" },
    { workflow: "framing", bytesFromLimit: 1, suffix: "éé" },
    { workflow: "Sources", bytesFromLimit: 1, suffix: "éé" },
] as const)("$workflow preserves the capture at publication-scan byte offset $bytesFromLimit", async ({
    workflow,
    bytesFromLimit,
    suffix,
}) => {
    const extractionLimit = MAX_HTML_PUBLICATION_EVIDENCE_BYTES;
    const overLimit = bytesFromLimit > 0;
    // The accent changes the UTF-8 byte count without changing the string length.
    const emptyCommentBytes = Buffer.byteLength("<!--aa-->");
    const padding = " ".repeat(
        extractionLimit - 1 - Buffer.byteLength(html) - emptyCommentBytes,
    );
    const comment = `<!--${padding}${suffix}-->`;
    const page = `${comment}${html}`;
    expect(Buffer.byteLength(page)).toBe(extractionLimit + bytesFromLimit);
    simulatePublisher(
        () => new Response(page, { headers: { "content-type": "text/html" } }),
    );
    const f =
        workflow === "framing"
            ? await framingPage("acquire_document")
            : await sourcesAcquisition();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        contentHash,
        representationCompleteness: "complete",
        document: { publishedAt: overLimit ? null : Date.UTC(2026, 10, 17) },
    });
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const { storageId } = capture;
    expect(
        await f.t.run(async ({ storage }) =>
            (await storage.get(storageId))?.text(),
        ),
    ).toBe(text);
    const receipt = (await providerReceipts(f)).find(
        ({ stepKey }) => stepKey === "reading_direct",
    );
    expect(receipt?.status).toBe("succeeded");
    expect(receipt?.diagnostic).toEqual(
        overLimit
            ? {
                  reason: "html_publication_tags_not_examined_size_limit",
                  originalBytes: extractionLimit + bytesFromLimit,
                  truncated: false,
              }
            : undefined,
    );
});

test("Sources retains the Exa representation for a supplied PDF", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetch = vi.fn(async () =>
        Response.json({
            results: [{ id: "pdf", url, text: `  ${text}  \r\n` }],
        }),
    );
    vi.stubGlobal("fetch", fetch);
    simulatePublisher(
        () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
    );
    const f = await sourcesAcquisition();
    const result = await f.execute();
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: url,
        contentHash,
        representationCompleteness: "unknown",
    });
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const id = capture.storageId;
    expect(
        await f.t.run(async ({ storage }) => (await storage.get(id))?.text()),
    ).toBe(text);
    expect(capture.observedDestinations).toEqual([]);
    expect(
        vi
            .mocked(requestPinnedPublicSource)
            .mock.calls.map(([target]) => target),
    ).toEqual([url]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
        await f.t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            service: "url_metadata",
            stepKey: "reading_direct",
            status: "failed",
            errorCode: "unsupported_representation",
            dispatchOutcome: "response_received",
        },
        {
            service: "exa",
            stepKey: "reading_exa_fallback",
            operation: "get_contents",
            status: "succeeded",
            attempt: 1,
            dispatchOutcome: "response_received",
        },
    ]);
});

test("a Sources acquisition reads a supplied page directly and retains its publication tag and raw links", async () => {
    vi.stubEnv("EXA_API_KEY", "");
    const fetch = vi.fn(async () => {
        throw new Error("Exa is outside this read");
    });
    vi.stubGlobal("fetch", fetch);
    const f = await sourcesAcquisition();
    simulatePublisher(
        () =>
            new Response(html.replace(text, `<a href="/policy">${text}</a>`), {
                headers: { "content-type": "text/html" },
            }),
    );
    const outcome = await f.execute();
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        contentHash,
        representationCompleteness: "complete",
        document: {
            dates: {
                publication: {
                    status: "known",
                    evidence: [
                        {
                            value: "2026-11-17",
                            origin: { label: "JSON-LD datePublished" },
                        },
                    ],
                },
            },
        },
    });
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        observedDestinations: [{ url: "https://example.org/policy" }],
    });
    expect(
        await f.t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            service: "url_metadata",
            stepKey: "reading_direct",
            status: "succeeded",
        },
    ]);
    expect(fetch).not.toHaveBeenCalled();
});

test.each([
    "acquire_document",
    "read_public_context",
    "verify_public_context",
] as const)("framing %s uses Exa only after the publisher returns an unsupported PDF", async (mode) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () =>
        Response.json({
            results: [{ id: "pdf", url, text, publishedDate: "2026-11-17" }],
        }),
    );
    vi.stubGlobal("fetch", exa);
    simulatePublisher(
        () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
    );
    const f = await framingPage(mode);
    const outcome = await f.execute();
    assert(outcome?.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject(
        mode === "acquire_document"
            ? { contentHash, representationCompleteness: "unknown" }
            : mode === "read_public_context"
              ? { reference: { url, excerpt: text }, document: { contentHash } }
              : { references: [{ url, excerpt: text }] },
    );
    expect(exa).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: "response_received",
            errorCode: "unsupported_representation",
        },
        {
            stepKey: "reading_exa_fallback",
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
    ]);
});

test.each([
    { workflow: "framing", silence: "no response", outcome: "unknown" },
    { workflow: "Sources", silence: "no response", outcome: "unknown" },
    {
        workflow: "Sources",
        silence: "stalled body",
        outcome: "response_received",
    },
] as const)("$workflow reads through Exa when the publisher times out ($silence)", async ({
    workflow,
    silence,
    outcome,
}) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () =>
        Response.json({ results: [{ id: "report", url, text }] }),
    );
    vi.stubGlobal("fetch", exa);
    const f =
        workflow === "framing"
            ? await framingPage("acquire_document")
            : await sourcesAcquisition();
    simulateSilentPublisher({ afterHeaders: silence === "stalled body" });

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: url,
        contentHash,
        representationCompleteness: "unknown",
    });
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({ status: "committed", contentHash });
    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(exa).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: outcome,
            errorCode: "publisher_unresponsive",
        },
        {
            stepKey: "reading_exa_fallback",
            status: "succeeded",
            attempt: 1,
            dispatchOutcome: "response_received",
        },
    ]);
});

test.each([
    ["missing Exa", "missing_configuration"],
    ["exhausted grant", "public_context_allowance_exhausted"],
    ["publication hold", "provider_publication_held"],
] as const)("framing reports %s when Exa fallback is blocked", async (cause, code) => {
    vi.stubEnv("EXA_API_KEY", cause === "missing Exa" ? "" : "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await framingPage(
        "read_public_context",
        cause === "exhausted grant" ? 1 : 2,
    );
    simulatePublisher(async () => {
        if (cause === "publication hold")
            await f.t.run(({ db }) =>
                db.insert("piPublication", { key: "workers", held: true }),
            );
        return new Response("Forbidden", { status: 403 });
    });
    expect(await f.execute()).toMatchObject({ kind: "unavailable", code });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: "response_received",
            errorCode: "publisher_refused",
        },
    ]);
    expect(exa).not.toHaveBeenCalled();
});

test.each([
    "private redirect",
    "unexpected redirect status",
    "unknown dispatch",
    "cancelled",
] as const)("%s never dispatches Exa", async (cause) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await framingPage("acquire_document");
    simulatePublisher(async () => {
        if (cause === "private redirect")
            return new Response(null, {
                status: 302,
                headers: { location: "https://127.0.0.1/private" },
            });
        if (cause === "unknown dispatch") throw new Error("Connection reset");
        if (cause === "unexpected redirect status")
            return new Response(null, { status: 304 });
        const mission = await f.t.run(({ db }) => db.get(f.missionId));
        assert(mission?.conversationTurnId);
        await f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: mission.conversationTurnId,
        });
        return new Response("Forbidden", { status: 403 });
    });
    await f.execute();
    expect(exa).not.toHaveBeenCalled();
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).not.toMatchObject({ status: "committed" });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome:
                cause === "unknown dispatch" ? "unknown" : "response_received",
            errorCode:
                cause === "private redirect"
                    ? "source_url_not_public"
                    : cause === "unexpected redirect status"
                      ? "source_read_unavailable"
                      : cause === "cancelled"
                        ? "publisher_refused"
                        : "framing_provider_failed",
        },
    ]);
});

test.each([
    ["publisher_refused", "response_received", true],
    ["publisher_refused", "not_dispatched", false],
    ["publisher_unresponsive", "unknown", true],
    ["publisher_unresponsive", "not_dispatched", false],
] as const)("admission checks the direct receipt before Exa fallback (%s, %s)", async (errorCode, dispatchOutcome, admitted) => {
    const f = await framingPage("acquire_document");
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        requestId: f.requestId,
        expectedGeneration: 1,
        epoch: 1,
    });
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        {
            requestId: f.requestId,
            expectedGeneration: 1,
        },
    );
    const base = {
        runId: f.runId,
        missionId: authority.missionId,
        corpusRevisionId: authority.corpusRevisionId,
        workflowVersion: authority.workflowVersion,
        executionGeneration: 1,
        operationRequestId: f.requestId,
        operation: "framing_context_read",
        attempt: 1,
    };
    const direct = {
        ...base,
        ...readingStepIdentity(f, "reading_direct"),
        inputHash: framingProviderInputHash(
            url,
            authority.acquisitionInputHash,
        ),
    };
    const fallback = {
        ...base,
        ...readingStepIdentity(f, "reading_exa_fallback"),
        inputHash: framingProviderInputHash(
            {
                urls: [url],
                options: { text: { maxCharacters: MAX_EXA_TEXT_CHARACTERS } },
            },
            authority.acquisitionInputHash,
        ),
        status: "started" as const,
    };
    const record = internal.providerCalls.recordAttempt;
    await expect(f.t.mutation(record, fallback)).rejects.toThrow(
        "attempt_identity_conflict",
    );
    await expect(
        f.t.mutation(record, { ...direct, status: "started" }),
    ).resolves.toMatchObject({
        shouldExecute: true,
    });
    await f.t.mutation(record, {
        ...direct,
        status: "failed",
        dispatchOutcome,
        errorCode,
    });
    const result = f.t.mutation(record, fallback);
    if (admitted)
        await expect(result).resolves.toMatchObject({ shouldExecute: true });
    else await expect(result).rejects.toThrow("attempt_identity_conflict");
});

test("legacy Sources preparation can retain a directly read analyst page", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    await t.run(({ db }) =>
        db.patch(sourceId, { canonicalUrl: url, origin: "analyst_url" }),
    );
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    simulatePublisher(
        () => new Response(html, { headers: { "content-type": "text/html" } }),
    );
    const result = await t.action(
        internal.sourcePreparationActions.inspectSource,
        { preparationId, sourceId },
    );
    expect(result).toMatchObject({ status: "complete", contentHash });
    expect(await t.run(({ db }) => db.get(sourceId))).toMatchObject({
        dateEvidence: [
            { value: "2026-11-17", captureId: result.sourceCaptureId },
        ],
    });
});

test("a stale Sources generation cannot fall back after a publisher refusal", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await sourcesAcquisition();
    simulatePublisher(async () => {
        await f.t.run(({ db }) =>
            db.patch(f.runId, { executionGeneration: 4 }),
        );
        return new Response("Forbidden", { status: 403 });
    });
    await f.execute();
    expect(exa).not.toHaveBeenCalled();
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).not.toMatchObject({ status: "committed" });
    expect(
        await f.t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            stepKey: "reading_direct",
            errorCode: "publisher_refused",
            dispatchOutcome: "response_received",
            status: "failed",
        },
    ]);
});

test("a pre-change publisher receipt settles without admitting a new attempt under its old identity", async () => {
    const f = await framingPage("read_public_context");
    await f.t.run(({ db }) => db.patch(f.requestId, { status: "running" }));
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        {
            requestId: f.requestId,
            expectedGeneration: 1,
        },
    );
    const legacy = {
        runId: f.runId,
        missionId: authority.missionId,
        corpusRevisionId: authority.corpusRevisionId,
        workflowVersion: authority.workflowVersion,
        executionGeneration: 1,
        operationRequestId: f.requestId,
        service: "url_metadata" as const,
        operation: "framing_context_read",
        stepKey: "framing_context_read",
        operationKey: `workbench:${f.requestId}:framing_context_read`,
        inputHash: framingProviderInputHash({ url }),
        attempt: 1,
    };
    await expect(
        recordFixtureAttempt(f.t, {
            ...legacy,
            inputHash: framingProviderInputHash(url),
            status: "started",
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await providerReceipts(f)).toEqual([]);

    const providerCallId = await f.t.run(({ db }) =>
        db.insert("providerCalls", {
            ...legacy,
            status: "started",
            createdAt: Date.now(),
        }),
    );
    await expect(
        recordFixtureAttempt(f.t, {
            ...legacy,
            status: "succeeded",
            dispatchOutcome: "response_received",
        }),
    ).resolves.toMatchObject({
        providerCallId,
        status: "succeeded",
        shouldExecute: false,
    });
    expect(await providerReceipts(f)).toMatchObject([
        {
            _id: providerCallId,
            ...legacy,
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
    ]);
});

test.each([
    ["private address", "source_url_not_public"],
    ["DNS failure", "source_url_unavailable"],
] as const)("Sources retains the typed refusal when a publisher redirects to a host with %s", async (cause, code) => {
    const f = await sourcesAcquisition();
    pinnedLookup.mockResolvedValueOnce([
        { address: "93.184.216.34", family: 4 },
    ]);
    if (cause === "private address")
        pinnedLookup.mockResolvedValueOnce([
            { address: "10.0.0.1", family: 4 },
        ]);
    else pinnedLookup.mockRejectedValueOnce(new Error("DNS lookup failed"));
    simulatePublisher(
        () =>
            new Response(null, {
                status: 302,
                headers: { location: "https://redirect.example.org/report" },
            }),
    );
    expect(await f.execute()).toMatchObject({ kind: "unavailable", code });
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "failed", errorCode: code },
    ]);
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({ status: "unavailable", failureCode: code });
    expect(requestPinnedPublicSource).toHaveBeenCalledOnce();
});

test.each([
    { workflow: "framing", capacity: "array values" },
    { workflow: "Sources", capacity: "array values" },
    { workflow: "Sources", capacity: "document bytes" },
] as const)("$workflow refuses excess publication $capacity before storing a capture", async ({
    workflow,
    capacity,
}) => {
    const f =
        workflow === "framing"
            ? await framingPage("acquire_document")
            : await sourcesAcquisition();
    const tag = (value: string) =>
        `<meta property="article:published_time" content="${value}">`;
    const tags =
        capacity === "array values"
            ? Array.from({ length: CONVEX_MAX_ARRAY_VALUES + 1 }, (_, index) =>
                  tag(
                      new Date(Date.UTC(2000, 0, index + 1))
                          .toISOString()
                          .slice(0, 10),
                  ),
              ).join("")
            : tag(`2026-11-17${" ".repeat(CONVEX_MAX_DOCUMENT_BYTES)}`);
    const page = `${tags}<p>${text}</p>`;
    expect(Buffer.byteLength(page)).toBeLessThan(
        MAX_HTML_PUBLICATION_EVIDENCE_BYTES,
    );
    simulatePublisher(
        () => new Response(page, { headers: { "content-type": "text/html" } }),
    );
    expect(await f.execute()).toMatchObject({
        kind: "unavailable",
        code: "capture_invalid",
    });
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    expect(capture).toMatchObject({
        status: "unavailable",
        failureCode: "capture_invalid",
    });
    expect(capture?.storageId).toBeUndefined();
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "succeeded" },
    ]);
});

test("Sources deduplicates repeated publication tags before applying capture capacity", async () => {
    const f = await sourcesAcquisition();
    const tag = '<meta property="article:published_time" content="2026-11-17">';
    const page = `${tag.repeat(CONVEX_MAX_ARRAY_VALUES + 1)}<p>${text}</p>`;
    simulatePublisher(
        () => new Response(page, { headers: { "content-type": "text/html" } }),
    );
    const outcome = await f.execute();
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const saved = await f.t.run(async ({ db }) => ({
        capture: await db.query("sourceCaptures").unique(),
        source: await db.get(f.sourceId),
    }));
    expect(saved.capture).toMatchObject({ status: "committed", contentHash });
    expect(saved.source?.dateEvidence).toMatchObject([
        {
            kind: "publication",
            value: "2026-11-17",
            captureId: saved.capture?._id,
        },
    ]);
});
