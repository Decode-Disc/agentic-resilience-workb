import "@/__tests__/setup/firecrawl";
import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";

import { internal } from "@convex/_generated/api";
import { framingReadingAuthority, readDocument } from "@convex/documentReading";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    enableFirecrawl,
    firecrawlKey,
    firecrawlMock,
} from "@/__tests__/setup/firecrawl";
import {
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { pinnedLookup } from "@/__tests__/setup/public-dns";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const url = "https://example.org/issuer-report";
const elsewhere = "https://other.example/issuer-report";
const pdfUrl = "https://example.org/issuer-report.pdf";
const articleParagraph =
    "The issuer said demand remained steady across its main markets and that its order book was healthy at the end of the quarter. Analysts at Example Research noted strong renewals in the northern region while new accounts grew at a measured pace. Management repeated its earlier guidance and declined to comment on product speculation.";
const cutParagraph =
    "The issuer said demand remained steady across its main markets and that its order book was healthy at the end of the quarter";
const directDeclarations = `<link rel="canonical" href="${url}">
    <meta property="og:site_name" content="Example Media">
    <meta name="author" content="Ada Example">`;
const partialPage = `<!doctype html><html><head>${directDeclarations}</head><body><article><h1>Issuer policy</h1><p>${cutParagraph}</p></article></body></html>`;
const fullPage = `<!doctype html><html><head>${directDeclarations}</head><body><article><h1>Issuer policy</h1><p>${articleParagraph}</p><p>${articleParagraph}</p></article></body></html>`;
const exaText = `${articleParagraph}\n\n${articleParagraph}\n\n${articleParagraph}`;

restoreTestGlobalsAfterEach();

afterEach(() => {
    pinnedLookup.mockReset();
});

async function prepareRead(pageUrl = url, readings = 2) {
    const f = await enqueueLookup(pageUrl, readings);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "read-declarations",
            input: { kind: "acquire_document", reference: pageUrl },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "waiting" });
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        requestId,
        expectedGeneration: 1,
        epoch: 1,
    });
    const execution = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        { requestId, expectedGeneration: 1 },
    );
    return {
        ...f,
        execute: () =>
            f.t.action((ctx) =>
                readDocument(
                    ctx,
                    framingReadingAuthority(
                        ctx,
                        { requestId, expectedGeneration: 1 },
                        {
                            missionId: execution.missionId,
                            runId: execution.runId,
                            corpusRevisionId: execution.corpusRevisionId,
                            workflowVersion: execution.workflowVersion,
                        },
                        execution.deadlineAt,
                    ),
                    { url: pageUrl, entry: "analyst_page" },
                ),
            ),
    };
}

function exaContents(text = exaText, author?: string) {
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                {
                    id: "report",
                    url,
                    text,
                    ...(author ? { author } : {}),
                },
            ],
        }),
    );
    vi.stubGlobal("fetch", exa);
    return exa;
}

test("declarations from a cut direct page survive when Exa's longer text is kept", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    simulatePublisher(
        () =>
            new Response(partialPage, {
                headers: { "content-type": "text/html" },
            }),
    );
    exaContents(exaText, "Exa Author");

    const reading = await (await prepareRead()).execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(reading.value.text).toBe(exaText);
    expect(reading.value.pageDeclarations).toEqual({
        pageExamined: true,
        items: [
            {
                kind: "author",
                value: "Exa Author",
                origin: "Exa contents author",
            },
            {
                kind: "canonical_url",
                value: url,
                origin: "link rel=canonical",
            },
            {
                kind: "publisher",
                value: "Example Media",
                origin: "og:site_name",
            },
            {
                kind: "author",
                value: "Ada Example",
                origin: "meta author",
            },
        ],
    });
});

test("declarations from an article-less direct page survive through Exa", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const absentPage = `<!doctype html><html><head>
        ${directDeclarations}
        <meta property="og:type" content="article">
        <script type="application/ld+json">{"@type":"NewsArticle"}</script>
    </head><body><article><h1>Issuer policy</h1><p>Subscribe to continue</p></article></body></html>`;
    simulatePublisher(
        () =>
            new Response(absentPage, {
                headers: { "content-type": "text/html" },
            }),
    );
    exaContents(exaText, "Exa Author");

    const f = await prepareRead();
    const reading = await f.execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(reading.value.pageDeclarations).toEqual({
        pageExamined: true,
        items: [
            {
                kind: "author",
                value: "Exa Author",
                origin: "Exa contents author",
            },
            {
                kind: "canonical_url",
                value: url,
                origin: "link rel=canonical",
            },
            {
                kind: "publisher",
                value: "Example Media",
                origin: "og:site_name",
            },
            {
                kind: "author",
                value: "Ada Example",
                origin: "meta author",
            },
        ],
    });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            errorCode: "source_read_unavailable",
        },
        { stepKey: "reading_exa_fallback", status: "succeeded" },
    ]);
});

test("declarations from an article-less Firecrawl page survive through Exa", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const absentPage = `<!doctype html><html><head>
        ${directDeclarations}
        <meta property="og:type" content="article">
        <script type="application/ld+json">{"@type":"NewsArticle"}</script>
    </head><body><article><h1>Issuer policy</h1><p>Subscribe to continue</p></article></body></html>`;
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue({
        rawHtml: absentPage,
        metadata: {
            statusCode: 200,
            contentType: "text/html",
            url,
            creditsUsed: 3,
            proxyUsed: "basic",
        },
    });
    exaContents(exaText, "Exa Author");

    const f = await prepareRead();
    await enableFirecrawl(f);
    const reading = await f.execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(reading.value.pageDeclarations).toEqual({
        pageExamined: true,
        items: [
            {
                kind: "author",
                value: "Exa Author",
                origin: "Exa contents author",
            },
            {
                kind: "canonical_url",
                value: url,
                origin: "link rel=canonical",
            },
            {
                kind: "publisher",
                value: "Example Media",
                origin: "og:site_name",
            },
            {
                kind: "author",
                value: "Ada Example",
                origin: "meta author",
            },
        ],
    });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            errorCode: "publisher_refused",
        },
        {
            stepKey: "reading_firecrawl",
            status: "failed",
            errorCode: "source_read_unavailable",
        },
        { stepKey: "reading_exa_fallback", status: "succeeded" },
    ]);
});

test("a cross-site redirect leaves its declarations out of the kept reading", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const otherDeclarations = `<link rel="canonical" href="${elsewhere}">
        <meta property="og:site_name" content="Other Media">`;
    const otherPage = `<!doctype html><html><head>${otherDeclarations}</head><body><article><h1>Issuer policy</h1><p>${cutParagraph}</p></article></body></html>`;
    simulatePublisher((target) =>
        target === url
            ? new Response(null, {
                  status: 302,
                  headers: { location: elsewhere },
              })
            : new Response(otherPage, {
                  headers: { "content-type": "text/html" },
              }),
    );
    exaContents(exaText, "Exa Author");

    const reading = await (await prepareRead()).execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(reading.value.text).toBe(exaText);
    expect(reading.value.pageDeclarations).toEqual({
        pageExamined: true,
        items: [
            {
                kind: "author",
                value: "Exa Author",
                origin: "Exa contents author",
            },
        ],
    });
});

test("declarations repeated by two readers are kept once", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    simulatePublisher(
        () =>
            new Response(partialPage, {
                headers: { "content-type": "text/html" },
            }),
    );
    const exa = vi.fn(async () => {
        throw new Error("Exa must not be read");
    });
    vi.stubGlobal("fetch", exa);
    firecrawlMock.scrape.mockResolvedValue({
        rawHtml: fullPage,
        metadata: {
            statusCode: 200,
            contentType: "text/html",
            url,
            creditsUsed: 3,
            proxyUsed: "basic",
        },
    });

    const f = await prepareRead();
    await enableFirecrawl(f);
    const reading = await f.execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "succeeded", textCut: true },
        { stepKey: "reading_firecrawl", status: "succeeded" },
    ]);
    expect(reading.value.text).toContain(articleParagraph);
    expect(reading.value.pageDeclarations).toEqual({
        pageExamined: true,
        items: [
            {
                kind: "canonical_url",
                value: url,
                origin: "link rel=canonical",
            },
            {
                kind: "publisher",
                value: "Example Media",
                origin: "og:site_name",
            },
            {
                kind: "author",
                value: "Ada Example",
                origin: "meta author",
            },
        ],
    });
    expect(exa).not.toHaveBeenCalled();
});

test.each([
    [
        "an application/pdf response",
        url,
        () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf; charset=utf-8" },
            }),
    ],
    [
        "a .pdf address refused with a 403 web page",
        pdfUrl,
        () =>
            new Response("<html><body>Access denied</body></html>", {
                status: 403,
                headers: { "content-type": "text/html" },
            }),
    ],
    [
        "a .pdf address that cannot be reached",
        pdfUrl,
        () => {
            throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
        },
    ],
] as const)("%s records format pdf", async (_label, pageUrl, publisher) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    simulatePublisher(publisher);
    const exa = vi.fn(async () =>
        Response.json({
            results: [{ id: "pdf", url: pageUrl, text: exaText }],
        }),
    );
    vi.stubGlobal("fetch", exa);

    const reading = await (await prepareRead(pageUrl)).execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(reading.value.format).toBe("pdf");
    expect(reading.value.text).toBe(exaText);
    expect(reading.value.pageDeclarations).toEqual({
        pageExamined: false,
        items: [],
    });
    expect(exa).toHaveBeenCalledTimes(1);
});

test("an HTML page at a .pdf address has no pdf format", async () => {
    const html = `<!doctype html><html><head>${directDeclarations}</head><body><p>${articleParagraph}</p></body></html>`;
    simulatePublisher(
        () =>
            new Response(html, {
                headers: { "content-type": "text/html" },
            }),
    );
    const exa = vi.fn(async () => {
        throw new Error("Exa must not be read");
    });
    vi.stubGlobal("fetch", exa);

    const reading = await (await prepareRead(pdfUrl)).execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(reading.value.format).toBeUndefined();
    expect(reading.value.pageDeclarations?.pageExamined).toBe(true);
    expect(exa).not.toHaveBeenCalled();
});

test("a web page refused with 403 has no pdf format", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    simulatePublisher(() => new Response(null, { status: 403 }));
    exaContents();

    const reading = await (await prepareRead()).execute();

    assert(reading.kind === "observed", JSON.stringify(reading));
    expect(reading.value.format).toBeUndefined();
});
