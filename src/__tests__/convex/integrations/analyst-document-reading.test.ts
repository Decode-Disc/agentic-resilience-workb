import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { createHash } from "node:crypto";
import { api, internal } from "@convex/_generated/api";
import { readingStepIdentity } from "@convex/domain/documentReadingPlan";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { run as runWorker } from "@convex/execution/piWorker";
import { WEB_PAGE_NORMALIZER_VERSION } from "@convex/integrations/evidenceNormalization";
import {
    CONVEX_MAX_ARRAY_VALUES,
    CONVEX_MAX_DOCUMENT_BYTES,
    MAX_EXA_TEXT_CHARACTERS,
    RATE_LIMITS,
} from "@convex/resourcePolicy";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { acquireDocument } from "@convex/sourceCaptureActions";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    dispatchLookup,
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import {
    secFiling,
    secSubmissions,
    simulatePublisher,
    simulateSilentPublisher,
} from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { pinnedLookup } from "@/__tests__/setup/public-dns";
import {
    seedSecFilingAcquisition,
    seedSourcesAcquisition,
} from "@/__tests__/setup/sources-mission";

const url = "https://example.org/analyst-report";
const text = "The issuer disclosed the policy.";
const contentHash = createHash("sha256").update(text).digest("hex");
const html = `<html><head><script type="application/ld+json">{"datePublished":"2026-11-17"}</script></head><body><p>${text}</p></body></html>`;

afterEach(() => {
    pinnedLookup.mockReset();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function framingPage(readings = 2) {
    const f = await enqueueLookup(url, readings);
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

const sourcesAcquisition = (
    source: Parameters<typeof seedSourcesAcquisition>[0] = {},
) => seedSourcesAcquisition({ canonicalUrl: url, ...source });

test.each([
    ["HTTP 403", 403, "source_read_unavailable"],
    ["HTTP 429", 429, "sec_rate_limit"],
    ["grant refusal", undefined, "sec_rate_limit"],
] as const)("Sources records the typed SEC filing failure on %s", async (_failure, status, code) => {
    const f = await seedSecFilingAcquisition();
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
    ).toEqual(status === undefined ? [] : [f.canonicalUrl]);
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
        Response.json({
            results: [{ id: "report", url, text, publishedDate: "2026-11-17" }],
        }),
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
    simulatePublisher(() => new Response(null, { status: 403 }));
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

test("framing acquire_document reads and dates the direct publisher representation", async () => {
    simulatePublisher(
        () => new Response(html, { headers: { "content-type": "text/html" } }),
    );
    const f = await framingPage();
    const result = await f.execute();
    assert(result?.kind === "success", JSON.stringify(result));
    const value = JSON.parse(result.valueJson);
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
        await f.t.run(async ({ storage }) => (await storage.get(id))?.text()),
    ).toBe(text);
    expect(capture.observedDestinations).toBeUndefined();
    expect(value.document.publishedAt).toBe(Date.UTC(2026, 10, 17));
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
        },
    ]);
});

test.each([
    { workflow: "framing" },
    { workflow: "Sources" },
] as const)("$workflow reads the publication date from a page over 2 MiB", async ({
    workflow,
}) => {
    const page = `<!--${" ".repeat(2 * 1024 * 1024)}-->${html}`;
    simulatePublisher(
        () => new Response(page, { headers: { "content-type": "text/html" } }),
    );
    const f =
        workflow === "framing"
            ? await framingPage()
            : await sourcesAcquisition();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        contentHash,
        representationCompleteness: "complete",
        document: { publishedAt: Date.UTC(2026, 10, 17) },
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
    expect(receipt?.diagnostic).toBeUndefined();
});

test("Sources retains the Exa representation for a supplied PDF", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetch = vi.fn(async () =>
        Response.json({
            results: [
                {
                    id: "pdf",
                    url,
                    text: `  ${text}  \r\n`,
                    publishedDate: "2026-11-17",
                },
            ],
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

const articleBody =
    "The issuer said demand remained steady across its main markets and that its order book was healthy at the end of the quarter. Analysts at Example Research noted strong renewals in the northern region while new accounts grew at a measured pace. Management repeated its earlier guidance and declined to comment on product speculation.";

test("a direct HTML page that declares nothing records an examined page with no declarations", async () => {
    const f = await sourcesAcquisition();
    simulatePublisher(
        () =>
            new Response(
                `<html><head><title>Issuer policy</title></head><body><article><p>${articleBody}</p><p>${articleBody}</p></article></body></html>`,
                { headers: { "content-type": "text/html" } },
            ),
    );

    const outcome = await f.execute();

    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        status: "committed",
        pageDeclarations: {
            pageExamined: true,
            items: [],
            omittedCount: 0,
        },
    });
});

test("a direct HTML page without a head element records an unexamined page", async () => {
    const f = await sourcesAcquisition();
    const page = `<!doctype html><title>Issuer policy</title><link rel="canonical" href="${url}"><p>${articleBody}</p><p>${articleBody}</p>`;
    simulatePublisher(
        () =>
            new Response(page, {
                headers: { "content-type": "text/html" },
            }),
    );

    const outcome = await f.execute();

    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        status: "committed",
        pageDeclarations: {
            pageExamined: false,
            items: [],
            omittedCount: 0,
        },
    });
});

test("an empty HTML response ends as the existing no-text failure", async () => {
    const f = await sourcesAcquisition();
    simulatePublisher(
        () =>
            new Response("", {
                headers: { "content-type": "text/html" },
            }),
    );

    const outcome = await f.execute();

    expect(outcome).toMatchObject({
        kind: "unavailable",
        code: "retrieval_unavailable",
    });
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        status: "unavailable",
        failureCode: "retrieval_unavailable",
    });
});

test("a plain-text direct read keeps its text and records no page declarations", async () => {
    const f = await sourcesAcquisition();
    simulatePublisher(
        () =>
            new Response(`  ${text}  `, {
                headers: { "content-type": "text/plain" },
            }),
    );

    const outcome = await f.execute();

    assert(outcome.kind === "success", JSON.stringify(outcome));
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const storageId = capture.storageId;
    expect(
        await f.t.run(async ({ storage }) =>
            (await storage.get(storageId))?.text(),
        ),
    ).toBe(text);
    expect(capture).toMatchObject({ status: "committed" });
    expect(capture).not.toHaveProperty("pageDeclarations");
});

test.each([
    ["with an author", "Ada Example"],
    ["without an author", undefined],
] as const)("an Exa fallback records an unexamined page %s", async (_label, author) => {
    const f = await sourcesAcquisition();
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json({
                results: [
                    { id: "report", url, text, ...(author ? { author } : {}) },
                ],
            }),
        ),
    );
    simulatePublisher(() => new Response(null, { status: 403 }));

    const outcome = await f.execute();

    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        status: "committed",
        pageDeclarations: {
            pageExamined: false,
            items: author
                ? [
                      {
                          kind: "author",
                          value: author,
                          origin: "Exa contents author",
                      },
                  ]
                : [],
            omittedCount: 0,
        },
    });
});

test("an oversized page declaration is omitted without failing the capture", async () => {
    const f = await sourcesAcquisition();
    const oversizedAuthor = "x".repeat(200_000);
    const page = `<html><head>
        <link rel="canonical" href="${url}">
        <meta property="og:site_name" content="Example Media">
        <meta name="author" content="${oversizedAuthor}">
    </head><body><article><p>${articleBody}</p><p>${articleBody}</p></article></body></html>`;
    simulatePublisher(
        () =>
            new Response(page, {
                headers: { "content-type": "text/html" },
            }),
    );

    const outcome = await f.execute();

    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        status: "committed",
        pageDeclarations: {
            pageExamined: true,
            items: [
                { kind: "canonical_url", value: url },
                { kind: "publisher", value: "Example Media" },
            ],
            omittedCount: 1,
        },
    });
});

test("a capture stored under the previous reading identity is not reused", async () => {
    const f = await sourcesAcquisition();
    const previous = await f.t.run(({ db }) =>
        db.insert("sourceCaptures", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            preparationId: f.preparationId,
            executionGeneration: 3,
            captureKey: "capture-from-previous-reading-identity",
            requestInputHash: "capture-from-previous-reading-identity",
            status: "committed",
            requestedUrl: url,
            normalizerVersion: "exa-text-v1+qualification-text-v1",
            createdAt: 1,
            updatedAt: 1,
        }),
    );
    simulatePublisher(
        () =>
            new Response(
                `<html><body><article><p>${articleBody}</p><p>${articleBody}</p></article></body></html>`,
                { headers: { "content-type": "text/html" } },
            ),
    );

    const second = await f.execute();

    assert(second.kind === "success", JSON.stringify(second));
    const captures = await f.t.run(({ db }) =>
        db.query("sourceCaptures").collect(),
    );
    expect(captures).toHaveLength(2);
    const fresh = captures.find((capture) => capture._id !== previous);
    expect(fresh).toMatchObject({ status: "committed" });
    expect(fresh?.normalizerVersion).toContain(WEB_PAGE_NORMALIZER_VERSION);
    expect(fresh?.requestInputHash).not.toBe(
        "capture-from-previous-reading-identity",
    );
    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
});

test("a cleaned direct text stays searchable and citable by offset", async () => {
    const f = await sourcesAcquisition();
    simulatePublisher(
        () =>
            new Response(
                `<html><body><article><p>${articleBody}</p><p>${articleBody}</p></article></body></html>`,
                { headers: { "content-type": "text/html" } },
            ),
    );
    const outcome = await f.execute();
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const storageId = capture.storageId;
    const stored = await f.t.run(async ({ storage }) =>
        (await storage.get(storageId))?.text(),
    );
    assert(stored);

    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 3,
            cause: "search-cleaned-text",
            input: {
                kind: "search_available_material",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: capture._id,
                }),
                query: "steady demand",
            },
        },
    );
    const read = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 3,
    });

    assert(read.kind === "success", JSON.stringify(read));
    const passages = await f.t.run(({ db }) =>
        db.query("sourceSearchPassages").collect(),
    );
    const mine = passages.filter(
        (passage) => passage.captureId === capture._id,
    );
    expect(mine.length).toBeGreaterThan(0);
    expect(
        mine.some((passage) =>
            passage.quotation.includes("demand remained steady"),
        ),
    ).toBe(true);
    for (const passage of mine)
        expect(stored.slice(passage.startOffset, passage.endOffset)).toBe(
            passage.quotation,
        );
});

test("framing acquire_document uses Exa only after the publisher returns an unsupported PDF", async () => {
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
    const f = await framingPage();
    const outcome = await f.execute();
    assert(outcome?.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        contentHash,
        representationCompleteness: "unknown",
    });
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
        Response.json({
            results: [{ id: "report", url, text, publishedDate: "2026-11-17" }],
        }),
    );
    vi.stubGlobal("fetch", exa);
    const f =
        workflow === "framing"
            ? await framingPage()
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
    ["publication hold", "provider_publication_held"],
] as const)("framing reports %s when Exa fallback is blocked", async (cause, code) => {
    vi.stubEnv("EXA_API_KEY", cause === "missing Exa" ? "" : "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await framingPage(2);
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
    "cancelled",
] as const)("%s never dispatches Exa", async (cause) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await framingPage();
    simulatePublisher(async () => {
        if (cause === "private redirect")
            return new Response(null, {
                status: 302,
                headers: { location: "https://127.0.0.1/private" },
            });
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
            dispatchOutcome: "response_received",
            errorCode:
                cause === "private redirect"
                    ? "source_url_not_public"
                    : "publisher_refused",
        },
    ]);
});

test.each([
    {
        cause: "unexpected redirect status",
        response: () => new Response(null, { status: 304 }),
        dispatchOutcome: "response_received",
        errorCode: "source_read_unavailable",
    },
    {
        cause: "connection reset",
        response: () => {
            throw Object.assign(new Error("Connection reset"), {
                code: "ECONNRESET",
            });
        },
        dispatchOutcome: "unknown",
        errorCode: "source_read_unavailable",
    },
    {
        cause: "redirect without location",
        response: () => new Response(null, { status: 302 }),
        dispatchOutcome: "response_received",
        errorCode: "source_redirect_unavailable",
    },
] as const)("$cause after dispatch continues through Exa", async ({
    response,
    dispatchOutcome,
    errorCode,
}) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () =>
        Response.json({
            results: [{ id: "report", url, text, publishedDate: "2026-11-17" }],
        }),
    );
    vi.stubGlobal("fetch", exa);
    const f = await framingPage();
    simulatePublisher(response);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome,
            errorCode,
        },
        {
            stepKey: "reading_exa_fallback",
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
    ]);
});

test.each([
    ["publisher_refused", "response_received", true],
    ["publisher_refused", "not_dispatched", false],
    ["publisher_unresponsive", "unknown", true],
    ["publisher_unresponsive", "not_dispatched", false],
] as const)("admission checks the direct receipt before Exa fallback (%s, %s)", async (errorCode, dispatchOutcome, admitted) => {
    const f = await framingPage();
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

test("a framing document whose reading process dies is read once more without holding the conversation", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const handler = (action: unknown) =>
        vi.spyOn(
            action as { _handler(...args: unknown[]): Promise<unknown> },
            "_handler",
        );
    handler(runWorker).mockResolvedValue(null);
    const reader = handler(acquireDocument).mockRejectedValueOnce(
        new Error("Process died"),
    );
    const reported = vi.spyOn(console, "error").mockReturnValueOnce();
    simulatePublisher(
        () =>
            new Response(
                '<meta property="article:published_time" content="2026-11-17"><p>The issuer disclosed the policy.</p>',
                { headers: { "content-type": "text/html" } },
            ),
    );
    const f = await framingPage();
    await vi.advanceTimersByTimeAsync(1);
    await f.t.finishInProgressScheduledFunctions();
    expect(reported).toHaveBeenCalledTimes(1);

    const check = () =>
        dispatchFixtureOperation(f.t, {
            requestId: f.requestId,
            expectedGeneration: 1,
        });
    expect(await check()).toMatchObject({ kind: "waiting" });
    await vi.advanceTimersByTimeAsync(1);
    await f.t.finishInProgressScheduledFunctions();

    expect(await check()).toMatchObject({ kind: "success" });
    expect(reader).toHaveBeenCalledTimes(2);
    const requests = await f.t.run(({ db }) =>
        db.query("agentOperationRequests").collect(),
    );
    expect(
        requests.filter(({ input }) => input.kind === "acquire_document"),
    ).toMatchObject([{ status: "completed" }]);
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
            ? await framingPage()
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

function expectRetryAfterAt(retryAfterAt: number | undefined, before: number) {
    expect(retryAfterAt).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(retryAfterAt).toBeLessThanOrEqual(Date.now() + 3_600_000 + 60_000);
}

test.each([
    ["HTTP 429", 429, "sec_rate_limit", true],
    ["HTTP 500", 500, "source_read_unavailable", false],
] as const)("framing SEC filing failure on %s persists httpStatus and retryAfterAt", async (_label, status, code, hasRetry) => {
    simulatePublisher((target) => {
        if (target === secSubmissions)
            return Response.json({
                cik: "1818201",
                name: "Fixture issuer",
                tickers: ["FIX"],
                exchanges: ["NYSE"],
                filings: {
                    recent: {
                        accessionNumber: ["0000950170-25-000001"],
                        form: ["8-K"],
                        filingDate: ["2025-04-15"],
                        primaryDocument: ["filing.htm"],
                    },
                },
            });
        expect(target).toBe(secFiling);
        return new Response(null, {
            status,
            headers: hasRetry ? { "retry-after": "3600" } : {},
        });
    });
    const f = await enqueueLookup(secFiling, 2);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-sec-filing",
            input: { kind: "acquire_document", reference: secFiling },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "waiting" });
    const before = Date.now();
    const result = await f.t.action(
        internal.sourceCaptureActions.acquireDocument,
        { requestId, expectedGeneration: 1, epoch: 1 },
    );
    expect(result).toMatchObject({ kind: "unavailable", code });
    const failed = (await providerReceipts(f)).filter(
        (receipt) =>
            receipt.stepKey === "sec_filing" && receipt.status === "failed",
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
        httpStatus: status,
        errorCode: code,
        dispatchOutcome: "response_received",
    });
    if (hasRetry) expectRetryAfterAt(failed[0]?.retryAfterAt, before);
    else expect(failed[0]?.retryAfterAt).toBeUndefined();
});

test.each([
    {
        label: "429 publisher_refused",
        response: () =>
            new Response(null, {
                status: 429,
                headers: { "retry-after": "3600" },
            }),
        errorCode: "publisher_refused",
        httpStatus: 429,
        hasRetry: true,
    },
    {
        label: "500 publisher_refused",
        response: () => new Response(null, { status: 500 }),
        errorCode: "publisher_refused",
        httpStatus: 500,
        hasRetry: false,
    },
    {
        label: "304 source_read_unavailable",
        response: () => new Response(null, { status: 304 }),
        errorCode: "source_read_unavailable",
        httpStatus: 304,
        hasRetry: false,
    },
    {
        label: "redirect without location",
        response: () => new Response(null, { status: 302 }),
        errorCode: "source_redirect_unavailable",
        httpStatus: 302,
        hasRetry: false,
    },
    {
        label: "unsupported media type",
        response: () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
        errorCode: "unsupported_representation",
        httpStatus: 200,
        hasRetry: false,
    },
] as const)("framing direct publisher failure ($label) persists httpStatus and retryAfterAt", async ({
    response,
    errorCode,
    httpStatus,
    hasRetry,
}) => {
    vi.stubEnv("EXA_API_KEY", "");
    simulatePublisher(response);
    const f = await framingPage();
    const before = Date.now();
    await f.execute();
    const failed = (await providerReceipts(f)).filter(
        (receipt) =>
            receipt.stepKey === "reading_direct" && receipt.status === "failed",
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
        httpStatus,
        errorCode,
        dispatchOutcome: "response_received",
    });
    if (hasRetry) expectRetryAfterAt(failed[0]?.retryAfterAt, before);
    else expect(failed[0]?.retryAfterAt).toBeUndefined();
});

test.each([
    [429, true],
    [500, false],
] as const)("framing Exa search failure on HTTP %s persists httpStatus and retryAfterAt", async (status, hasRetry) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json(
                {},
                {
                    status,
                    headers: hasRetry ? { "retry-after": "3600" } : {},
                },
            ),
        ),
    );
    const f = await enqueueLookup("recent announcement", 1);
    const before = Date.now();
    expect(await dispatchLookup(f)).toMatchObject({
        kind: "unavailable",
        code: "framing_provider_failed",
    });
    const failed = (await providerReceipts(f)).filter(
        (receipt) =>
            receipt.operation === "framing_context_search" &&
            receipt.status === "failed",
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
        httpStatus: status,
        errorCode: `http_${status}`,
        dispatchOutcome: "response_received",
    });
    if (hasRetry) expectRetryAfterAt(failed[0]?.retryAfterAt, before);
    else expect(failed[0]?.retryAfterAt).toBeUndefined();
});

const pageTitle = "Harbor operator expands night shipments";
const host = "example.org";

function servePage(title = pageTitle) {
    simulatePublisher(
        () =>
            new Response(
                `<html><head><title>${title}</title></head><body><article><p>${articleBody}</p><p>${articleBody}</p></article></body></html>`,
                { headers: { "content-type": "text/html" } },
            ),
    );
}

test.each([
    ["the page's title replaces the address", pageTitle, pageTitle],
    ["a page without a title keeps the address", "", host],
    [
        "a page titled by its own host keeps the address",
        "www.example.org",
        host,
    ],
])("a supplied link: %s", async (_case, served, expected) => {
    servePage(served);
    const f = await framingPage();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson).document.title).toBe(expected);
    const [source, capture] = await f.t.run(async ({ db }) => [
        await db.query("sources").unique(),
        await db.query("sourceCaptures").unique(),
    ]);
    expect(source).toMatchObject({ title: expected });
    expect(capture).toMatchObject({ document: { title: expected } });
});

test.each([
    ["replaces an address title", host, pageTitle],
    [
        "keeps a search result's title",
        "Issuer filing note",
        "Issuer filing note",
    ],
])("a Sources reading %s", async (_case, stored, expected) => {
    servePage();
    const f = await sourcesAcquisition();
    await f.t.run(({ db }) => db.patch(f.sourceId, { title: stored }));

    const outcome = await f.execute();

    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).document.title).toBe(expected);
    const [source, capture] = await f.t.run(async ({ db }) => [
        await db.get(f.sourceId),
        await db.query("sourceCaptures").unique(),
    ]);
    expect(source).toMatchObject({ title: expected });
    expect(capture).toMatchObject({ document: { title: expected } });
});

const searchTitle = "Alpha Form 8-K, Ex. 99-2 at 24, at https://sec.example";
test.each([
    ["framing", framingPage, host],
    ["Sources", () => sourcesAcquisition({ title: searchTitle }), searchTitle],
] as const)("%s keeps the title and dates a stamped court filing as a filing", async (_workflow, arrive, title) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await arrive();
    const stamp =
        "Case: 1:18-cv-07246 Document #: 135 Filed: 06/13/23 Page 1 of 14 PageID #:1062";
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                {
                    id: url,
                    url,
                    title,
                    text: `# Document 135, Alpha Inc v. Beta Inc.\n\n---\n\n${stamp}\n\n${articleBody}\n\n1 ${title}`,
                },
            ],
            statuses: [{ id: url, status: "success" }],
            costDollars: { total: 0.001 },
        }),
    );
    simulatePublisher(
        () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
    );
    vi.stubGlobal("fetch", exa);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson).document).toMatchObject({
        title,
        dateKind: "filing",
        dates: {
            publication: { status: "unknown" },
            filing: {
                status: "known",
                evidence: [
                    {
                        value: "2023-06-13",
                        origin: { label: "Court filing stamp", raw: stamp },
                    },
                ],
            },
        },
    });
    expect(exa).toHaveBeenCalledTimes(1);
    expect(
        (await providerReceipts(f)).some(
            ({ operation }) => operation === "read_publication_date",
        ),
    ).toBe(false);
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({ documentFormat: "pdf" });
});

const decisionLine = "ARGUED MAY 16, 2022 — DECIDED JUNE 6, 2022";
const opinionText = `In the

## United States Court of Appeals For the Seventh Circuit ____________________

No. 19-1997 CCC INTELLIGENT SOLUTIONS INC.,

Plaintiff-Appellee,

v.

TRACTABLE INC.,

Defendant-Appellant.

____________________
Appeal from the United States District Court for the
Northern District of Illinois, Eastern Division.
No. 18 C 7246 — Robert W. Gettleman, Judge.
____________________
${decisionLine}
____________________

Before EASTERBROOK, BRENNAN, and ST.EVE, Circuit Judges. ${articleBody}`;
test.each([
    ["framing", framingPage, host],
    ["Sources", () => sourcesAcquisition({ title: searchTitle }), searchTitle],
] as const)("%s records a court decision date without a paid date request", async (_workflow, arrive, title) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await arrive();
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                {
                    id: url,
                    url,
                    title,
                    text: opinionText,
                },
            ],
            statuses: [{ id: url, status: "success" }],
            costDollars: { total: 0.001 },
        }),
    );
    simulatePublisher(
        () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
    );
    vi.stubGlobal("fetch", exa);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson).document).toMatchObject({
        title,
        dateKind: "publication",
        dates: {
            publication: {
                status: "known",
                evidence: [
                    {
                        value: "2022-06-06",
                        origin: {
                            label: "Court decision date",
                            raw: decisionLine,
                        },
                    },
                ],
            },
            filing: { status: "unknown" },
        },
    });
    expect(exa).toHaveBeenCalledTimes(1);
    expect(
        (await providerReceipts(f)).some(
            ({ operation }) => operation === "read_publication_date",
        ),
    ).toBe(false);
});
