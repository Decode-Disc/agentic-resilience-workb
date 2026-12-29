import "@/__tests__/setup/firecrawl";
import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
import {
    readingStepIdentity,
    readingStepInput,
    sourcesReadingInputHash,
} from "@convex/domain/documentReadingPlan";
import { manualSourceIntakeError } from "@convex/domain/manualSourceIntake";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { readPreparationReadingPlan } from "@convex/domain/sourcePreparationAuthority";
import {
    createFirecrawlScrapeClient,
    FirecrawlPageError,
} from "@convex/integrations/firecrawl";
import {
    MAX_APPROVED_SOURCE_BYTES,
    MAX_OPERATION_RESULT_BYTES,
} from "@convex/resourcePolicy";
import { acquireDocument } from "@convex/sourceCaptureActions";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import { assert, expect, test, vi } from "vitest";
import {
    enableFirecrawl,
    firecrawlKey,
    firecrawlMock,
    type SettingsWriter,
} from "@/__tests__/setup/firecrawl";
import {
    dispatchLookup,
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import {
    simulatePublisher,
    simulateSilentPublisher,
} from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { killNextRun } from "@/__tests__/setup/process-death";
import {
    seedSecFilingAcquisition,
    seedSourcesAcquisition,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const url = "https://example.org/issuer-page";
const text = "The issuer disclosed the policy.";
const undatedPage = `<html><body><p>${text}</p></body></html>`;
/** Dated, so reading it needs no publication date request. */
const publishedDate = "2026-11-17";
const html = `<html><head><meta property="article:published_time" content="${publishedDate}"></head><body><p>${text}</p></body></html>`;

const articleParagraph =
    "The issuer said demand remained steady across its main markets and that its order book was healthy at the end of the quarter. Analysts at Example Research noted strong renewals in the northern region while new accounts grew at a measured pace. Management repeated its earlier guidance and declined to comment on product speculation.";
const declaredLink = "https://example.org/policy-detail";
const declaredPage = `<!doctype html><html><head>
    <title>Issuer policy</title>
    <link rel="canonical" href="${url}">
    <script type="application/ld+json">${JSON.stringify({
        "@type": "NewsArticle",
        headline: "Issuer policy",
        datePublished: "2026-11-17",
        publisher: { "@type": "Organization", name: "Example Press" },
        author: { "@type": "Person", name: "Ada Example" },
    })}</script>
</head><body>
    <nav><p>Navigation only text that must not be retained.</p></nav>
    <article>
        <h1>Issuer policy</h1>
        <p>${articleParagraph}</p>
        <p>${articleParagraph}</p>
        <p>Read <a href="${declaredLink}">the policy detail</a> for the table.</p>
    </article>
    <footer><p>Footer only text that must not be retained.</p></footer>
</body></html>`;

type Workflow = "framing" | "Sources";
type Arrival = "analyst" | "search";

restoreTestGlobalsAfterEach();

async function framingArrival(entry: Arrival, readings = 2) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const candidate = { id: "page", url, title: "Issuer page" };
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ results: [candidate] })),
    );
    const f = await enqueueLookup(
        entry === "search" ? "issuer page" : url,
        readings,
    );
    let reference = url;
    if (entry === "search") {
        const search = await dispatchLookup(f);
        assert(search.kind === "success", JSON.stringify(search));
        reference = JSON.parse(search.valueJson).searchResults[0].reference;
    }
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-page",
            input: { kind: "acquire_document", reference },
        },
    );
    const args = { requestId, expectedGeneration: 1 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    return {
        ...f,
        requestId,
        reference,
        execute: () =>
            f.t.action(internal.sourceCaptureActions.acquireDocument, {
                ...args,
                epoch: 1,
            }),
    };
}

async function sourcesArrival(entry: Arrival) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    return seedSourcesAcquisition({
        canonicalUrl: url,
        ...(entry === "search"
            ? { origin: "exa", category: "official_product" }
            : {}),
    });
}

function arrival(workflow: Workflow, entry: Arrival) {
    return workflow === "framing"
        ? framingArrival(entry)
        : sourcesArrival(entry);
}

function exaContents(exaText = text) {
    const exa = vi.fn(async () =>
        Response.json({
            results: [{ id: "page", url, text: exaText, publishedDate }],
        }),
    );
    vi.stubGlobal("fetch", exa);
    return exa;
}

test.each([
    ["framing", "analyst"],
    ["framing", "search"],
    ["Sources", "analyst"],
    ["Sources", "search"],
] as const)("%s reads a page arriving as %s through the publisher first, without Exa", async (workflow, entry) => {
    const f = await arrival(workflow, entry);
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

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa).not.toHaveBeenCalled();
    expect(
        (await providerReceipts(f))
            .map(({ stepKey }) => stepKey)
            .filter((step) => step?.startsWith("reading_")),
    ).toEqual(["reading_direct"]);
});

test.each([
    ["framing", "analyst"],
    ["framing", "search"],
    ["Sources", "analyst"],
    ["Sources", "search"],
] as const)("%s stores the article of a page arriving as %s, with raw dates, links and declarations", async (workflow, entry) => {
    const f = await arrival(workflow, entry);
    simulatePublisher(
        () =>
            new Response(declaredPage, {
                headers: { "content-type": "text/html" },
            }),
    );

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const storageId = capture.storageId;
    const stored = await f.t.run(async ({ storage }) =>
        (await storage.get(storageId))?.text(),
    );
    assert(stored);
    expect(stored).toContain(
        "The issuer said demand remained steady across its main markets",
    );
    expect(stored).not.toContain("Navigation only text");
    expect(stored).not.toContain("Footer only text");
    expect(result.valueJson).not.toContain("pageDeclarations");
    // Only a Sources reading records links, and their labels need the page's own markup.
    const literalOrigin = `href="${declaredLink}"`;
    expect(capture.observedDestinations).toEqual(
        workflow === "Sources"
            ? [
                  {
                      url: declaredLink,
                      label: "the policy detail",
                      originText: literalOrigin,
                      startOffset: declaredPage.indexOf(literalOrigin),
                      representationHash: sha256Hex(declaredPage),
                  },
              ]
            : undefined,
    );
    expect(capture).toMatchObject({
        pageDeclarations: {
            pageExamined: true,
            items: expect.arrayContaining([
                expect.objectContaining({ kind: "canonical_url", value: url }),
                expect.objectContaining({
                    kind: "publisher",
                    value: "Example Press",
                }),
            ]),
            omittedCount: 0,
        },
    });
    const value = JSON.parse(result.valueJson);
    if (workflow === "framing") {
        expect(value.document.publishedAt).toBe(Date.UTC(2026, 10, 17));
    } else {
        expect(value.document.dates.publication).toMatchObject({
            status: "known",
            evidence: [{ value: "2026-11-17" }],
        });
    }
});

test("a SEC filing reading records its links with their labels, and no stylesheet", async () => {
    const filing = `<!doctype html><html><head><link rel="stylesheet" href="/include/report.css"></head><body><p>${text}</p><p><a href="ex991.htm">Press release</a></p></body></html>`;
    simulatePublisher(
        () =>
            new Response(filing, {
                headers: { "content-type": "text/html" },
            }),
    );
    const f = await seedSecFilingAcquisition();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    expect(
        capture?.observedDestinations?.map(({ url, label }) => ({
            url,
            label,
        })),
    ).toEqual([
        {
            url: new URL("ex991.htm", f.canonicalUrl).href,
            label: "Press release",
        },
    ]);
});

const continueFailures = [
    {
        label: "the publisher refuses",
        respond: () => new Response(null, { status: 403 }),
        errorCode: "publisher_refused",
    },
    {
        label: "the publisher times out",
        respond: "silent",
        errorCode: "publisher_unresponsive",
    },
    {
        label: "the connection resets",
        respond: () => {
            throw Object.assign(new Error("Connection reset"), {
                code: "ECONNRESET",
            });
        },
        errorCode: "source_read_unavailable",
    },
    {
        label: "the TLS handshake fails",
        respond: () => {
            throw Object.assign(new Error("TLS failure"), { code: "EPROTO" });
        },
        errorCode: "source_read_unavailable",
    },
    {
        label: "a redirect has no location",
        respond: () => new Response(null, { status: 302 }),
        errorCode: "source_redirect_unavailable",
    },
    {
        label: "the redirect chain is too long",
        respond: () =>
            new Response(null, {
                status: 302,
                headers: { location: url },
            }),
        errorCode: "source_redirect_unavailable",
    },
    {
        label: "the status is unexpected",
        respond: () => new Response(null, { status: 304 }),
        errorCode: "source_read_unavailable",
    },
    {
        label: "the type is unsupported",
        respond: () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
        errorCode: "unsupported_representation",
    },
    {
        label: "the encoding is unsupported",
        respond: () => {
            throw manualSourceIntakeError("unsupported_content_type");
        },
        errorCode: "unsupported_representation",
    },
    {
        label: "the response is too large",
        respond: () => {
            throw manualSourceIntakeError("response_too_large");
        },
        errorCode: "source_read_unavailable",
    },
    {
        label: "the certificate expired",
        respond: () => {
            throw Object.assign(new Error("certificate has expired"), {
                code: "CERT_HAS_EXPIRED",
            });
        },
        errorCode: "source_read_unavailable",
    },
    {
        label: "the certificate names another host",
        respond: () => {
            throw Object.assign(new Error("Hostname/IP does not match"), {
                code: "ERR_TLS_CERT_ALTNAME_INVALID",
            });
        },
        errorCode: "source_read_unavailable",
    },
    {
        label: "the HTTP parser rejects the response",
        respond: () => {
            throw Object.assign(new Error("Parse Error"), {
                code: "HPE_INVALID_HEADER_TOKEN",
            });
        },
        errorCode: "source_read_unavailable",
    },
] as const;

test.each(
    (["framing", "Sources"] as const).flatMap((workflow) =>
        continueFailures.map((failure) => [workflow, failure] as const),
    ),
)("%s continues through Exa when %s", async (workflow, failure) => {
    const f = await arrival(workflow, "search");
    if (failure.respond === "silent") simulateSilentPublisher();
    else simulatePublisher(failure.respond);
    const exa = exaContents();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa).toHaveBeenCalled();
    expect(await providerReceipts(f)).toMatchObject([
        ...(workflow === "framing"
            ? [
                  {
                      operation: "framing_context_search",
                      status: "succeeded",
                  },
              ]
            : []),
        {
            stepKey: "reading_direct",
            status: "failed",
            errorCode: failure.errorCode,
        },
        {
            stepKey: "reading_exa_fallback",
            status: "succeeded",
        },
    ]);
});

test.each([
    "framing",
    "Sources",
] as const)("%s never continues to Exa after a non-public redirect", async (workflow) => {
    const f = await arrival(workflow, "search");
    simulatePublisher(
        () =>
            new Response(null, {
                status: 302,
                headers: { location: "https://127.0.0.1/private" },
            }),
    );
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);

    await f.execute();

    expect(exa).not.toHaveBeenCalled();
    expect(
        (await providerReceipts(f)).find(
            ({ stepKey }) => stepKey === "reading_direct",
        ),
    ).toMatchObject({
        status: "failed",
        errorCode: "source_url_not_public",
    });
});

const undisguisedErrors = [
    {
        label: "an uncoded programming error",
        error: () => new Error("Bug in the reader"),
    },
    {
        label: "a TypeError carrying a code",
        error: () =>
            Object.assign(new TypeError("Invalid argument"), {
                code: "ERR_INVALID_ARG_TYPE",
            }),
    },
    {
        label: "an address mismatch",
        error: () =>
            new Error("Source connection did not use the validated address"),
    },
] as const;

test.each(
    (["framing", "Sources"] as const).flatMap((workflow) =>
        undisguisedErrors.map(
            (failure) =>
                [
                    workflow,
                    failure.label,
                    failure.error,
                    workflow === "framing"
                        ? "framing_provider_failed"
                        : "retrieval_unavailable",
                ] as const,
        ),
    ),
)("%s keeps %s out of the Exa fallback", async (workflow, _label, error, errorCode) => {
    const f = await arrival(workflow, "search");
    simulatePublisher(() => {
        throw error();
    });
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);

    await f.execute();

    expect(exa).not.toHaveBeenCalled();
    expect(
        (await providerReceipts(f)).find(
            ({ stepKey }) => stepKey === "reading_direct",
        ),
    ).toMatchObject({ status: "failed", errorCode });
});

test("the ledger refuses an Exa read of a search result without a failed direct receipt", async () => {
    const f = await framingArrival("search");
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        requestId: f.requestId,
        expectedGeneration: 1,
        epoch: 1,
    });
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        { requestId: f.requestId, expectedGeneration: 1 },
    );

    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            runId: f.runId,
            missionId: authority.missionId,
            corpusRevisionId: authority.corpusRevisionId,
            workflowVersion: authority.workflowVersion,
            executionGeneration: 1,
            operationRequestId: f.requestId,
            attempt: 1,
            ...readingStepIdentity(
                { requestId: f.requestId },
                "reading_exa_fallback",
            ),
            inputHash: framingProviderInputHash(
                readingStepInput("reading_exa_fallback", { url }),
                authority.acquisitionInputHash,
            ),
            status: "started",
        }),
    ).rejects.toThrow("attempt_identity_conflict");
});

test("a search result stored under a non-canonical URL is read and admitted under one identity", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const stored = `${url}#section`;
    const f = await seedSourcesAcquisition({
        canonicalUrl: stored,
        origin: "exa",
        category: "official_product",
    });
    simulatePublisher(() => new Response(null, { status: 403 }));
    exaContents();

    const first = await f.execute();

    assert(first.kind === "success", JSON.stringify(first));
    const direct = (await providerReceipts(f)).find(
        ({ stepKey }) => stepKey === "reading_direct",
    );
    expect(direct?.operationKey).toContain(`retrieve_public_document:${url}`);
    expect(direct?.operationKey).not.toContain("#section");
    expect(await f.read("agent-asks-again")).toEqual(first);
});

const cutTail =
    "The issuer said demand remained steady across its main markets and that its order book was healthy at the end of the quarter";
const cutPage = (paragraph: string) =>
    `<!doctype html><html><body><article><h1>Issuer page</h1><p>${articleParagraph}</p><p>${paragraph}</p></article></body></html>`;

async function committedText(f: Awaited<ReturnType<typeof arrival>>) {
    const capture = await f.t.run(({ db }) =>
        db
            .query("sourceCaptures")
            .filter((q) => q.eq(q.field("status"), "committed"))
            .unique(),
    );
    assert(capture?.storageId);
    const storageId = capture.storageId;
    return f.t.run(async ({ storage }) =>
        (await storage.get(storageId))?.text(),
    );
}

const headline = "Issuer widens its repair policy";
const storyBody = `By Ada Example on November 17, 2026\n\n${articleParagraph}`;
const titledPage = (title: string) => `<!doctype html><html><head>
    <title>${title}</title>
    <meta property="article:published_time" content="${publishedDate}">
</head><body><article>
    <h1>${headline}</h1>
    <p>By Ada Example on November 17, 2026</p>
    <p>${articleParagraph}</p>
</article></body></html>`;

/** The page as Exa returns it: its reported title, then its own text. */
function exaPage(title: string, body: string) {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json({
                results: [
                    {
                        id: "page",
                        url,
                        title,
                        text: `${title}\n\n${body}`,
                        publishedDate,
                    },
                ],
            }),
        ),
    );
}

test("a page holding only a title is read by the next reader", async () => {
    const f = await sourcesArrival("analyst");
    simulatePublisher(
        () =>
            new Response(
                `<html><head><title>${headline}</title></head><body><div id="app"></div></body></html>`,
                { headers: { "content-type": "text/html" } },
            ),
    );
    exaPage(headline, `# ${headline}\n\n${storyBody}`);

    expect((await f.execute())?.kind).toBe("success");

    expect(await committedText(f)).toBe(`# ${headline}\n\n${storyBody}`);
});

async function titleByAddress(f: { t: SettingsWriter }) {
    await f.t.run(async ({ db }) => {
        const source = await db.query("sources").first();
        if (source) await db.patch(source._id, { title: "example.org" });
    });
}

const refusePublisher = () =>
    simulatePublisher(() => new Response("Forbidden", { status: 403 }));

test.each([
    "framing",
    "Sources",
] as const)("%s gives the agent the same text and title whichever reader opens the page", async (workflow) => {
    const title = `${headline} | Example`;
    const supplied = async () => {
        const f = await arrival(workflow, "analyst");
        // Only its address is known of a supplied link.
        await titleByAddress(f);
        return f;
    };
    const direct = await supplied();
    simulatePublisher(
        () =>
            new Response(titledPage(title), {
                headers: { "content-type": "text/html" },
            }),
    );
    const directResult = await direct.execute();

    const viaExa = await supplied();
    refusePublisher();
    exaPage(title, `# ${headline}\n\n${storyBody}`);
    const exaResult = await viaExa.execute();

    const text = await committedText(viaExa);
    expect(text).toBe(await committedText(direct));
    expect(text).toBe(`# ${headline}\n\n${storyBody}`);
    // The title still reaches the agent, beside the text.
    for (const result of [directResult, exaResult])
        expect(published(result).document.title).toBe(title);
});

test.each([
    [
        "repeats it as an unmarked line",
        `${headline} - Trade Press`,
        `${headline}\n\n${storyBody}`,
    ],
    [
        "has its own differently worded top heading",
        "About the issuer - Leading repair platform",
        `# Turning repairs around\n\n${storyBody}`,
    ],
    [
        "signs it with the site's name",
        "How the issuer modernizes repairs. | Example",
        `Issuers modernize repairs\n\n${storyBody}`,
    ],
])("an Exa text drops the title the page declares when the page %s", async (_case, title, body) => {
    const f = await sourcesArrival("analyst");
    refusePublisher();
    exaPage(title, body);

    expect((await f.execute())?.kind).toBe("success");

    expect(await committedText(f)).toBe(body);
});

test.each([
    [
        "a court document whose first line is its title",
        "IN THE DISTRICT COURT FOR THE NORTHERN DISTRICT",
        `Example Center, Inc., Plaintiff\n\n${articleParagraph}`,
    ],
    [
        "a title that only a later paragraph repeats",
        headline,
        `${articleParagraph}\n\n${headline}`,
    ],
    [
        "a title signed by another organization",
        `${headline} | Other Organization`,
        storyBody,
    ],
])("an Exa text keeps its first line for %s", async (_case, title, body) => {
    const f = await sourcesArrival("analyst");
    refusePublisher();
    exaPage(title, body);

    expect((await f.execute())?.kind).toBe("success");

    expect(await committedText(f)).toBe(`${title}\n\n${body}`);
});

function published(result: { kind: string; valueJson?: string } | null) {
    assert(result?.kind === "success" && result.valueJson);
    return JSON.parse(result.valueJson);
}

test.each([
    ["framing", "analyst"],
    ["Sources", "search"],
] as const)("%s records an uncut publisher read as complete without a second reader", async (workflow, entry) => {
    const f = await arrival(workflow, entry);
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

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe("complete");
    expect(exa).not.toHaveBeenCalled();
});

/** An article whose only paragraph is followed by the publisher's end mark. */
const ornamentedPage = `<!doctype html><html><head><meta property="og:type" content="article"><meta property="article:published_time" content="${publishedDate}"></head><body><article><h1>Issuer page</h1><p>${cutTail}.” ♦</p></article></body></html>`;

test.each([
    ["framing", "analyst"],
    ["Sources", "search"],
] as const)("%s records an article closed by an ornament as complete without a second reader", async (workflow, entry) => {
    const f = await arrival(workflow, entry);
    simulatePublisher(
        () =>
            new Response(ornamentedPage, {
                headers: { "content-type": "text/html; charset=utf-8" },
            }),
    );
    const exa = vi.fn(async () => {
        throw new Error("Exa must not be read");
    });
    vi.stubGlobal("fetch", exa);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe("complete");
    expect(exa).not.toHaveBeenCalled();
    expect(await committedText(f)).toContain(`${cutTail}.” ♦`);
});

test.each([
    {
        label: "the cut publisher text is longer",
        exaText: "EXA-MARKER.",
        directParagraph: `DIRECT-MARKER ${cutTail}`,
        kept: "DIRECT-MARKER",
        dropped: "EXA-MARKER",
        completeness: "partial",
    },
    {
        label: "the Exa text is longer",
        exaText:
            `EXA-MARKER ${"The fallback copy carried the whole article and its closing remarks. ".repeat(20)}`.trim(),
        directParagraph: `DIRECT-MARKER ${"a".repeat(48)}`,
        kept: "EXA-MARKER",
        dropped: "DIRECT-MARKER",
        completeness: "unknown",
    },
] as const)("Sources keeps the longer reader text whole when %s", async ({
    exaText,
    directParagraph,
    kept,
    dropped,
    completeness,
}) => {
    const f = await arrival("Sources", "search");
    simulatePublisher(
        () =>
            new Response(cutPage(directParagraph), {
                headers: { "content-type": "text/html" },
            }),
    );
    exaContents(exaText);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe(completeness);
    const stored = await committedText(f);
    assert(stored);
    expect(stored).toContain(kept);
    expect(stored).not.toContain(dropped);
});

test("framing continues through Exa after a cut publisher read", async () => {
    const f = await framingArrival("analyst");
    simulatePublisher(
        () =>
            new Response(cutPage(`DIRECT-MARKER ${"a".repeat(48)}`), {
                headers: { "content-type": "text/html" },
            }),
    );
    exaContents(
        `EXA-MARKER ${"The fallback copy carried the whole article and its closing remarks. ".repeat(20)}`.trim(),
    );

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe("unknown");
    expect(await committedText(f)).toContain("EXA-MARKER");
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "succeeded", textCut: true },
        { stepKey: "reading_exa_fallback", status: "succeeded" },
    ]);
});

test("Sources keeps a cut publisher text when Exa fails", async () => {
    const f = await arrival("Sources", "search");
    simulatePublisher(
        () =>
            new Response(cutPage(`DIRECT-MARKER ${cutTail}`), {
                headers: { "content-type": "text/html" },
            }),
    );
    const exa = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", exa);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa).toHaveBeenCalled();
    expect(published(result).representationCompleteness).toBe("partial");
    expect(await committedText(f)).toContain("DIRECT-MARKER");
});

test("Sources keeps a cut publisher text when Exa is not configured", async () => {
    const f = await arrival("Sources", "search");
    vi.stubEnv("EXA_API_KEY", "");
    simulatePublisher(
        () =>
            new Response(cutPage(`DIRECT-MARKER ${cutTail}`), {
                headers: { "content-type": "text/html" },
            }),
    );

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe("partial");
    expect(await committedText(f)).toContain("DIRECT-MARKER");
});

test.each([
    ["cut", `EXA-MARKER ${"b".repeat(60)}`, "partial"],
    ["uncut", "EXA-MARKER.", "unknown"],
] as const)("an Exa-only read of a %s text is %s", async (_label, exaText, completeness) => {
    const f = await arrival("Sources", "search");
    simulatePublisher(() => new Response(null, { status: 403 }));
    exaContents(exaText);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe(completeness);
});

test("the ledger refuses an Exa read after an uncut direct success", async () => {
    const f = await framingArrival("search");
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        requestId: f.requestId,
        expectedGeneration: 1,
        epoch: 1,
    });
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        { requestId: f.requestId, expectedGeneration: 1 },
    );
    await f.t.run(({ db }) =>
        db.insert("providerCalls", {
            runId: f.runId,
            missionId: authority.missionId,
            corpusRevisionId: authority.corpusRevisionId,
            workflowVersion: authority.workflowVersion,
            executionGeneration: 1,
            operationRequestId: f.requestId,
            ...readingStepIdentity(
                { requestId: f.requestId },
                "reading_direct",
            ),
            inputHash: framingProviderInputHash(
                readingStepInput("reading_direct", { url }),
                authority.acquisitionInputHash,
            ),
            attempt: 1,
            status: "succeeded",
            dispatchOutcome: "response_received",
            createdAt: 1,
            completedAt: 2,
        }),
    );

    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            runId: f.runId,
            missionId: authority.missionId,
            corpusRevisionId: authority.corpusRevisionId,
            workflowVersion: authority.workflowVersion,
            executionGeneration: 1,
            operationRequestId: f.requestId,
            attempt: 1,
            ...readingStepIdentity(
                { requestId: f.requestId },
                "reading_exa_fallback",
            ),
            inputHash: framingProviderInputHash(
                readingStepInput("reading_exa_fallback", { url }),
                authority.acquisitionInputHash,
            ),
            status: "started",
        }),
    ).rejects.toThrow("attempt_identity_conflict");
});

async function nextPage(
    f: Awaited<ReturnType<typeof framingArrival>>,
    pageUrl: string,
    exaText = "The Exa copy of the page.",
) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const target = input instanceof Request ? input.url : String(input);
            if (target.endsWith("/contents")) {
                const [read] = JSON.parse(String(init?.body)).urls as string[];
                return Response.json({
                    results: [
                        { id: "page", url: read, text: exaText, publishedDate },
                    ],
                });
            }
            return Response.json({
                results: [{ id: "page", url: pageUrl, title: "Next page" }],
            });
        }),
    );
    const searchId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 1,
        cause: "search-next-page",
        input: {
            kind: "search_public_context",
            messageId: f.messageId,
            query: pageUrl,
        },
    });
    const search = await dispatchFixtureOperation(f.t, {
        requestId: searchId,
        expectedGeneration: 1,
    });
    assert(search.kind === "success", JSON.stringify(search));
    const reference = JSON.parse(search.valueJson).searchResults[0].reference;
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-page",
            input: { kind: "acquire_document", reference },
        },
    );
    const args = { requestId, expectedGeneration: 1 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    return f.t.action(internal.sourceCaptureActions.acquireDocument, {
        ...args,
        epoch: 1,
    });
}

test("one refused page read through Exa counts as one framing reading", async () => {
    const f = await framingArrival("analyst", 1);
    simulatePublisher(() => new Response(null, { status: 403 }));
    const exa = exaContents("The Exa copy of the page.");

    expect(await f.execute()).toMatchObject({ kind: "success" });
    expect(exa).toHaveBeenCalledTimes(1);

    expect(await nextPage(f, "https://example.org/second-page")).toEqual({
        kind: "unavailable",
        code: "public_context_allowance_exhausted",
    });
});

test("two refused pages both count once and a third is refused", async () => {
    const f = await framingArrival("analyst", 2);
    simulatePublisher(() => new Response(null, { status: 403 }));
    exaContents("The Exa copy of the page.");

    expect(await f.execute()).toMatchObject({ kind: "success" });
    expect(await nextPage(f, "https://example.org/second-page")).toMatchObject({
        kind: "success",
    });
    expect(await nextPage(f, "https://example.org/third-page")).toEqual({
        kind: "unavailable",
        code: "public_context_allowance_exhausted",
    });
});

test("a cut page counts once and still reaches Exa", async () => {
    const f = await framingArrival("analyst", 1);
    simulatePublisher(
        () =>
            new Response(
                `<html><body><article><p>A first complete paragraph of the issuer page.</p><p>${cutTail}</p></article></body></html>`,
                { headers: { "content-type": "text/html" } },
            ),
    );
    const exa = exaContents(
        `The Exa copy ${"carried the whole article and its closing remarks. ".repeat(20)}`.trim(),
    );

    expect(await f.execute()).toMatchObject({ kind: "success" });
    expect(exa).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------------------
// Firecrawl as an optional fallback reader
// ---------------------------------------------------------------------------

function firecrawlPage({
    html: pageHtml = declaredPage,
    metadata = {},
    warning,
}: {
    html?: string;
    metadata?: Record<string, unknown>;
    warning?: string;
} = {}) {
    return {
        rawHtml: pageHtml,
        ...(warning ? { warning } : {}),
        metadata: {
            statusCode: 200,
            contentType: "text/html",
            url,
            creditsUsed: 3,
            proxyUsed: "basic",
            ...metadata,
        },
    };
}

test.each([
    "framing",
    "Sources",
] as const)("%s never calls Firecrawl when the default setting keeps Exa", async (workflow) => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival(workflow, "search");
    simulatePublisher(() => new Response(null, { status: 403 }));
    exaContents();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(firecrawlMock.scrape).not.toHaveBeenCalled();
});

test.each([
    "framing",
    "Sources",
] as const)("%s reads through Firecrawl when enabled and keeps its article without Exa", async (workflow) => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival(workflow, "analyst");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(firecrawlPage());
    const exa = vi.fn(async () => {
        throw new Error("Exa must not be read");
    });
    vi.stubGlobal("fetch", exa);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(exa).not.toHaveBeenCalled();
    expect(await committedText(f)).toContain(
        "The issuer said demand remained steady",
    );
    expect(published(result).representationCompleteness).toBe("complete");
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "failed" },
        { stepKey: "reading_firecrawl", status: "succeeded" },
    ]);
});

test.each([
    ["basic", "basic"],
    ["automatic", "auto"],
] as const)("Firecrawl requests the %s access mode with the exact ledger-decided options", async (access, proxy) => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("framing", "analyst");
    await enableFirecrawl(f, access);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(firecrawlPage());

    assert((await f.execute())?.kind === "success");
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(firecrawlMock.scrape).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
            formats: ["rawHtml"],
            storeInCache: false,
            maxAge: 0,
            proxy,
            autoResume: false,
            timeout: expect.any(Number),
        }),
    );
    expect(firecrawlMock.clientOptions).toContainEqual(
        expect.objectContaining({ maxRetries: 1 }),
    );
    const receipt = (await providerReceipts(f)).find(
        ({ stepKey }) => stepKey === "reading_firecrawl",
    );
    expect(receipt?.usage).toMatchObject({
        firecrawl: {
            requestedAccess: access,
            creditsUsed: 3,
            proxyUsed: "basic",
        },
    });
    expect(receipt?.reportedCost).toBeUndefined();
});

test("Firecrawl is attempted once on 429, then Exa reads the page", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("framing", "analyst");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockRejectedValue(
        new firecrawlMock.SdkError("rate limited", 429),
    );
    exaContents();

    assert((await f.execute())?.kind === "success");
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "failed" },
        {
            stepKey: "reading_firecrawl",
            status: "failed",
            errorCode: "http_429",
        },
        { stepKey: "reading_exa_fallback", status: "succeeded" },
    ]);
});

test.each([
    "framing",
    "Sources",
] as const)("%s skips Firecrawl without a key, without a call or a failed receipt", async (workflow) => {
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    const f = await arrival(workflow, "search");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    exaContents();

    assert((await f.execute())?.kind === "success");
    expect(firecrawlMock.scrape).not.toHaveBeenCalled();
    expect(
        (await providerReceipts(f)).some(
            ({ stepKey }) => stepKey === "reading_firecrawl",
        ),
    ).toBe(false);
});

test.each([
    "framing",
    "Sources",
] as const)("%s calls neither paid reader when paid work is off", async (workflow) => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival(workflow, "analyst");
    await enableFirecrawl(f);
    await f.t.run(({ db }) =>
        db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: Date.now(),
        }),
    );
    simulatePublisher(
        () =>
            new Response(cutPage(`DIRECT-MARKER ${"a".repeat(48)}`), {
                headers: { "content-type": "text/html" },
            }),
    );
    firecrawlMock.scrape.mockResolvedValue(firecrawlPage());
    const exa = vi.fn(async () => {
        throw new Error("Exa must not be read");
    });
    vi.stubGlobal("fetch", exa);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(firecrawlMock.scrape).not.toHaveBeenCalled();
    expect(exa).not.toHaveBeenCalled();
    expect(published(result).representationCompleteness).toBe("partial");
});

const firecrawlFailures = [
    {
        label: "a 402",
        response: () =>
            Promise.reject(new firecrawlMock.SdkError("payment required", 402)),
        code: "http_402",
    },
    {
        label: "a 429",
        response: () =>
            Promise.reject(new firecrawlMock.SdkError("rate limited", 429)),
        code: "http_429",
    },
    {
        label: "a 401",
        response: () =>
            Promise.reject(new firecrawlMock.SdkError("unauthorized", 401)),
        code: "http_401",
    },
    {
        label: "a page status of 403 inside an API success",
        response: () =>
            Promise.resolve(firecrawlPage({ metadata: { statusCode: 403 } })),
        code: "publisher_refused",
        usage: { creditsUsed: 3, proxyUsed: "basic" },
    },
    {
        label: "a non-HTML page",
        response: () =>
            Promise.resolve(
                firecrawlPage({
                    html: "PDF",
                    metadata: { contentType: "application/pdf" },
                }),
            ),
        code: "unsupported_representation",
        usage: { creditsUsed: 3, proxyUsed: "basic" },
    },
    {
        label: "a timeout",
        response: () =>
            Promise.reject(new firecrawlMock.SdkError("request timeout")),
        code: "firecrawl_unavailable",
    },
    {
        label: "an unsafe final URL",
        response: () =>
            Promise.resolve(
                firecrawlPage({
                    metadata: { url: "https://127.0.0.1/private" },
                }),
            ),
        code: "source_url_not_public",
    },
] as const;

test.each(
    (["framing", "Sources"] as const).flatMap((workflow) =>
        firecrawlFailures.map((failure) => [workflow, failure] as const),
    ),
)("%s continues through Exa after Firecrawl returns %s", async (workflow, failure) => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival(workflow, "search");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockImplementation(failure.response);
    exaContents();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        ...(workflow === "framing"
            ? [
                  {
                      operation: "framing_context_search",
                      status: "succeeded",
                  },
              ]
            : []),
        { stepKey: "reading_direct", status: "failed" },
        {
            stepKey: "reading_firecrawl",
            status: "failed",
            errorCode: failure.code,
        },
        { stepKey: "reading_exa_fallback", status: "succeeded" },
    ]);
    if ("usage" in failure)
        expect(
            (await providerReceipts(f)).find(
                ({ stepKey }) => stepKey === "reading_firecrawl",
            )?.usage,
        ).toMatchObject({ firecrawl: failure.usage });
});

test.each([
    {
        label: "the Exa text is longer",
        exaText: `EXA-MARKER ${"b".repeat(600)}`,
        kept: "EXA-MARKER",
        completeness: "partial",
    },
    {
        label: "the Firecrawl text is longer",
        exaText: "EXA-MARKER.",
        kept: "FIRECRAWL-MARKER",
        completeness: "partial",
    },
] as const)("Sources keeps the longest text when a cut Firecrawl read meets %s", async ({
    exaText,
    kept,
    completeness,
}) => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("Sources", "search");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(
        firecrawlPage({
            html: cutPage(`FIRECRAWL-MARKER ${"c".repeat(48)}`),
        }),
    );
    exaContents(exaText);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe(completeness);
    expect(await committedText(f)).toContain(kept);
});

// ---------------------------------------------------------------------------
// Firecrawl admission and the signal-first timeout
// ---------------------------------------------------------------------------

type FramingFixture = Awaited<ReturnType<typeof framingArrival>>;

async function framingReadAuthority(f: FramingFixture) {
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        requestId: f.requestId,
        expectedGeneration: 1,
        epoch: 1,
    });
    return f.t.query(internal.workbenchPublicContext.forExecution, {
        requestId: f.requestId,
        expectedGeneration: 1,
    });
}

function framingAttemptArgs(
    f: FramingFixture,
    authority: Awaited<ReturnType<typeof framingReadAuthority>>,
    step: "reading_firecrawl" | "reading_exa_fallback",
    overrides: Record<string, unknown> = {},
) {
    return {
        runId: f.runId,
        missionId: authority.missionId,
        corpusRevisionId: authority.corpusRevisionId,
        workflowVersion: authority.workflowVersion,
        executionGeneration: 1,
        operationRequestId: f.requestId,
        attempt: 1,
        ...readingStepIdentity({ requestId: f.requestId }, step),
        inputHash: framingProviderInputHash(
            readingStepInput(step, { url }),
            authority.acquisitionInputHash,
        ),
        status: "started" as const,
        ...overrides,
    };
}

async function insertDirectReceipt(
    f: FramingFixture,
    authority: Awaited<ReturnType<typeof framingReadAuthority>>,
    overrides: Record<string, unknown> = {},
) {
    await f.t.run(({ db }) =>
        db.insert("providerCalls", {
            runId: f.runId,
            missionId: authority.missionId,
            corpusRevisionId: authority.corpusRevisionId,
            workflowVersion: authority.workflowVersion,
            executionGeneration: 1,
            operationRequestId: f.requestId,
            ...readingStepIdentity(
                { requestId: f.requestId },
                "reading_direct",
            ),
            inputHash: framingProviderInputHash(
                readingStepInput("reading_direct", { url }),
                authority.acquisitionInputHash,
            ),
            attempt: 1,
            status: "failed",
            dispatchOutcome: "response_received",
            errorCode: "publisher_refused",
            createdAt: 1,
            completedAt: 2,
            ...overrides,
        }),
    );
}

async function insertFirecrawlReceipt(
    f: FramingFixture,
    authority: Awaited<ReturnType<typeof framingReadAuthority>>,
    overrides: Record<string, unknown> = {},
) {
    await f.t.run(({ db }) =>
        db.insert("providerCalls", {
            runId: f.runId,
            missionId: authority.missionId,
            corpusRevisionId: authority.corpusRevisionId,
            workflowVersion: authority.workflowVersion,
            executionGeneration: 1,
            operationRequestId: f.requestId,
            ...readingStepIdentity(
                { requestId: f.requestId },
                "reading_firecrawl",
            ),
            inputHash: framingProviderInputHash(
                readingStepInput("reading_firecrawl", { url }),
                authority.acquisitionInputHash,
            ),
            attempt: 1,
            status: "succeeded",
            dispatchOutcome: "response_received",
            createdAt: 1,
            completedAt: 2,
            ...overrides,
        }),
    );
}

test("the ledger admits Firecrawl only after a qualifying direct receipt and the enabled setting", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await framingArrival("search");
    const authority = await framingReadAuthority(f);

    // Enabled, but no direct receipt.
    await enableFirecrawl(f);
    await expect(
        f.t.mutation(
            internal.providerCalls.recordAttempt,
            framingAttemptArgs(f, authority, "reading_firecrawl"),
        ),
    ).rejects.toThrow("attempt_identity_conflict");

    // The setting keeps Exa even after the qualifying direct failure.
    await insertDirectReceipt(f, authority);
    await f.t.mutation(internal.deploymentSettings.setForTest, {
        settings: {
            webPageReader: { fallback: "exa", firecrawlAccess: "automatic" },
        },
    });
    await expect(
        f.t.mutation(
            internal.providerCalls.recordAttempt,
            framingAttemptArgs(f, authority, "reading_firecrawl"),
        ),
    ).rejects.toThrow("attempt_identity_conflict");

    // Enabled and preceded by the qualifying direct failure.
    await enableFirecrawl(f);
    expect(
        await f.t.mutation(
            internal.providerCalls.recordAttempt,
            framingAttemptArgs(f, authority, "reading_firecrawl"),
        ),
    ).toMatchObject({ shouldExecute: true, status: "started" });
});

test("the ledger refuses a second Firecrawl attempt", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await framingArrival("search");
    await enableFirecrawl(f);
    const authority = await framingReadAuthority(f);
    await insertDirectReceipt(f, authority);
    await insertFirecrawlReceipt(f, authority, { status: "failed" });

    await expect(
        f.t.mutation(
            internal.providerCalls.recordAttempt,
            framingAttemptArgs(f, authority, "reading_firecrawl", {
                attempt: 2,
            }),
        ),
    ).rejects.toThrow("attempt_identity_conflict");
});

test("the ledger refuses Exa after an uncut Firecrawl success", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await framingArrival("search");
    await enableFirecrawl(f);
    const authority = await framingReadAuthority(f);
    await insertDirectReceipt(f, authority, {
        status: "succeeded",
        textCut: true,
    });
    await insertFirecrawlReceipt(f, authority);

    await expect(
        f.t.mutation(
            internal.providerCalls.recordAttempt,
            framingAttemptArgs(f, authority, "reading_exa_fallback"),
        ),
    ).rejects.toThrow("attempt_identity_conflict");
});

test("a qualification campaign refuses Firecrawl at admission", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await framingArrival("search");
    await enableFirecrawl(f);
    const authority = await framingReadAuthority(f);
    await insertDirectReceipt(f, authority);
    await f.t.run(({ db }) => db.patch(f.runId, { purpose: "browser_test" }));

    await expect(
        f.t.mutation(
            internal.providerCalls.recordAttempt,
            framingAttemptArgs(f, authority, "reading_firecrawl"),
        ),
    ).rejects.toThrow("paid_work_disabled");
});

test("a Firecrawl response after our signal is ignored as an unknown outcome", async () => {
    const client = createFirecrawlScrapeClient("fixture-key");
    let settle: ((page: unknown) => void) | undefined;
    firecrawlMock.scrape.mockReturnValue(
        new Promise((resolve) => {
            settle = resolve;
        }),
    );
    const controller = new AbortController();
    const observe = vi.fn();
    const reading = client.scrapePage(url, {
        proxy: "auto",
        timeoutMs: 1_000,
        signal: controller.signal,
        observeDispatch: observe,
    });
    controller.abort(new Error("reading time ended"));

    await expect(reading).rejects.toThrow(FirecrawlPageError);
    expect(observe.mock.calls.map(([outcome]) => outcome)).toEqual(["unknown"]);
    // The late result must not be used.
    settle?.(firecrawlPage());
});

test("the Firecrawl key never appears in receipts or the reading error", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("framing", "analyst");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockRejectedValue(
        new firecrawlMock.SdkError("unauthorized", 401),
    );
    exaContents();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.stringify(await providerReceipts(f))).not.toContain(
        firecrawlKey,
    );
    expect(JSON.stringify(result)).not.toContain(firecrawlKey);
});

test("direct, Firecrawl and Exa calls of one page count as one reading", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await framingArrival("analyst", 1);
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(
        firecrawlPage({ html: cutPage(`FIRECRAWL-MARKER ${"c".repeat(48)}`) }),
    );
    exaContents(
        `The Exa copy ${"carried the whole article and its closing remarks. ".repeat(20)}`.trim(),
    );

    expect(await f.execute()).toMatchObject({ kind: "success" });
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "failed" },
        { stepKey: "reading_firecrawl", status: "succeeded" },
        { stepKey: "reading_exa_fallback", status: "succeeded" },
    ]);

    expect(await nextPage(f, "https://example.org/second-page")).toEqual({
        kind: "unavailable",
        code: "public_context_allowance_exhausted",
    });
});

test.each(
    (["framing", "Sources"] as const).flatMap((workflow) => [
        [
            workflow,
            "keeps the requested address when the final address stays on its host",
            "https://example.org/5f374b32b07b/issuer-page",
            url,
        ] as const,
        [
            workflow,
            "uses the final address after a redirect to another host",
            "https://www.example.org/issuer-page",
            "https://www.example.org/issuer-page",
        ] as const,
    ]),
)("%s %s", async (workflow, _label, finalUrl, expected) => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival(workflow, "search");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(
        firecrawlPage({ metadata: { url: finalUrl } }),
    );
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
            throw new Error("Exa must not be read");
        }),
    );

    assert((await f.execute())?.kind === "success");

    const capture = await f.t.run(({ db }) =>
        db
            .query("sourceCaptures")
            .filter((q) => q.eq(q.field("status"), "committed"))
            .unique(),
    );
    expect(capture?.resolvedUrl).toBe(expected);
});

test("Firecrawl is given 60 seconds and our own wait ends after that", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("framing", "analyst");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(firecrawlPage());
    const waits = vi.spyOn(AbortSignal, "timeout");

    assert((await f.execute())?.kind === "success");

    expect(firecrawlMock.scrape).toHaveBeenCalledWith(
        url,
        expect.objectContaining({ timeout: 60_000 }),
    );
    // The SDK itself waits five seconds beyond the timeout it sends.
    expect(waits).toHaveBeenCalledWith(65_000);
    waits.mockRestore();
});

test("a warning alone leaves the text complete and stays in the receipt", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("Sources", "search");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(
        firecrawlPage({ warning: "A secondary format was not requested." }),
    );
    const exa = vi.fn(async () => {
        throw new Error("Exa must not be read");
    });
    vi.stubGlobal("fetch", exa);

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(published(result).representationCompleteness).toBe("complete");
    expect(exa).not.toHaveBeenCalled();
    expect((await providerReceipts(f)).at(-1)).toMatchObject({
        stepKey: "reading_firecrawl",
        status: "succeeded",
        diagnostic: {
            reason: "firecrawl_warning",
            output: "A secondary format was not requested.",
            truncated: false,
        },
    });
});

test("a page Firecrawl marks as partial continues to Exa", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("Sources", "search");
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    firecrawlMock.scrape.mockResolvedValue(
        firecrawlPage({ metadata: { partial: true } }),
    );
    const exa = exaContents();

    assert((await f.execute())?.kind === "success");
    expect(exa).toHaveBeenCalled();
});

test("a settled Firecrawl failure is not repeated and the plan continues with Exa", async () => {
    const f = await sourcesArrival("analyst");
    const plan = await f.t.run(async ({ db }) => {
        const preparation = await db.get(f.preparationId);
        const source = await db.get(f.sourceId);
        const request = await db.get(f.requestId);
        const pin = request?.pin;
        const requestInputHash =
            pin && "target" in pin && "requestInputHash" in pin.target
                ? pin.target.requestInputHash
                : undefined;
        assert(preparation && source && requestInputHash);
        await db.insert("providerCalls", {
            runId: f.runId,
            sourceId: f.sourceId,
            preparationId: f.preparationId,
            executionGeneration: preparation.executionGeneration,
            service: "firecrawl",
            operation: "scrape_page",
            stepKey: "reading_firecrawl",
            operationKey: "fixture:reading_firecrawl",
            inputHash: sourcesReadingInputHash(
                "reading_firecrawl",
                url,
                requestInputHash,
            ),
            attempt: 1,
            status: "failed",
            dispatchOutcome: "response_received",
            // A transient status would otherwise admit attempt 2.
            httpStatus: 429,
            errorCode: "http_429",
            createdAt: 1,
            completedAt: 2,
        });
        return readPreparationReadingPlan(
            db,
            source,
            { url, entry: "analyst_page" },
            requestInputHash,
            preparation,
            Date.now(),
        );
    });

    expect(plan.plan).toEqual({ attempt: 1 });
    expect(plan.calls).toEqual([]);
});

// ---------------------------------------------------------------------------
// Publication dates
// ---------------------------------------------------------------------------

const dateStep = "reading_publication_date";

/** Exa's Contents endpoint: the ordinary read and the fresh date request are answered apart. */
function exaDates({
    read = {},
    dated = { publishedDate: "2026-11-23T00:00:00.000Z" },
    source = "crawled",
    dateResponse,
}: {
    read?: { text?: string; publishedDate?: string };
    dated?: { publishedDate?: string };
    source?: string;
    dateResponse?: () => Response | Promise<Response>;
} = {}) {
    const requests: Array<{ maxAgeHours?: number }> = [];
    let answerDate = dateResponse;
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body));
            requests.push(body);
            const fresh = body.maxAgeHours === 0;
            if (fresh && answerDate) return answerDate();
            return Response.json({
                results: [
                    {
                        id: url,
                        url,
                        text: fresh ? "A newer copy of the page." : text,
                        ...(fresh ? dated : read),
                    },
                ],
                statuses: [
                    {
                        id: url,
                        status: "success",
                        ...(fresh ? { source } : {}),
                    },
                ],
                costDollars: { total: 0.001 },
            });
        }),
    );
    return {
        dateRequests: () => requests.filter((body) => body.maxAgeHours === 0),
        answerDateWith(respond: () => Response | Promise<Response>) {
            answerDate = respond;
        },
    };
}

function servePage(pageHtml = undatedPage) {
    simulatePublisher(
        () =>
            new Response(pageHtml, {
                headers: { "content-type": "text/html" },
            }),
    );
}

async function storedPublication(f: { t: SettingsWriter }) {
    const source = await f.t.run(async ({ db }) => {
        const capture = await db
            .query("sourceCaptures")
            .filter((q) => q.eq(q.field("status"), "committed"))
            .unique();
        return capture && db.get(capture.sourceId);
    });
    assert(source);
    return source.dateEvidence
        .filter((item) => item.kind === "publication")
        .map(({ value, origin }) => ({ value, label: origin.label }));
}

/** Leaves the source row's dates no longer fitting one operation result. */
async function fillSourceDates(f: { t: SettingsWriter }) {
    await f.t.run(async ({ db }) => {
        const capture = await db.query("sourceCaptures").unique();
        assert(capture);
        await db.patch(capture.sourceId, {
            dateEvidence: [
                {
                    kind: "event",
                    value: "2026-11-01",
                    precision: "day",
                    origin: {
                        kind: "metadata",
                        label: "eventDate",
                        raw: "x".repeat(MAX_OPERATION_RESULT_BYTES),
                    },
                },
            ],
        });
    });
}

const dateReceipts = async (f: Awaited<ReturnType<typeof arrival>>) =>
    (await providerReceipts(f)).filter(({ stepKey }) => stepKey === dateStep);

const readerDate = {
    value: "2026-11-23",
    label: "Exa contents publishedDate, date request, freshly crawled copy",
};

test.each([
    ["framing", "analyst"],
    ["framing", "search"],
    ["Sources", "analyst"],
    ["Sources", "search"],
] as const)("%s asks Exa once for the date of an undated page arriving as %s", async (workflow, entry) => {
    const f = await arrival(workflow, entry);
    servePage();
    const exa = exaDates();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa.dateRequests()).toHaveLength(1);
    expect(await committedText(f)).toContain(text);
    expect(await committedText(f)).not.toContain("A newer copy");
    expect(published(result).representationCompleteness).toBe("complete");
    expect(await storedPublication(f)).toEqual([readerDate]);
    expect(JSON.stringify(published(result).document)).toContain(
        readerDate.value,
    );
    expect(await dateReceipts(f)).toMatchObject([
        {
            service: "exa",
            operation: "read_publication_date",
            status: "succeeded",
            usage: { publicationDate: { source: "crawled" } },
            reportedCost: 0.001,
        },
    ]);
});

test("a cached copy is never labelled fresh", async () => {
    const f = await arrival("Sources", "search");
    servePage();
    exaDates({ source: "cached" });

    assert((await f.execute())?.kind === "success");

    expect(await storedPublication(f)).toEqual([
        {
            value: "2026-11-23",
            label: "Exa contents publishedDate, date request, cached copy",
        },
    ]);
});

test.each(
    (["framing", "Sources"] as const).flatMap((workflow) =>
        [
            { label: "the page tags", page: declaredPage, read: {} },
            {
                label: "the page dateline",
                page: `<article><p>BOSTON, Nov. 20, 2026 (GLOBE NEWSWIRE) -- ${articleParagraph}</p></article>`,
                read: {},
            },
        ].map((found) => [workflow, found.label, found] as const),
    ),
)("%s asks for no date when %s give one", async (workflow, _label, found) => {
    const f = await arrival(workflow, "search");
    servePage(found.page);
    const exa = exaDates();

    assert((await f.execute())?.kind === "success");

    expect(exa.dateRequests()).toEqual([]);
    expect(await dateReceipts(f)).toEqual([]);
});

test.each([
    "framing",
    "Sources",
] as const)("%s asks for no date when the Exa read gave one", async (workflow) => {
    const f = await arrival(workflow, "search");
    simulatePublisher(() => new Response(null, { status: 403 }));
    const exa = exaDates({
        read: { publishedDate: "2026-11-21T00:00:00.000Z" },
    });

    assert((await f.execute())?.kind === "success");

    expect(exa.dateRequests()).toEqual([]);
    expect(await storedPublication(f)).toEqual([
        { value: "2026-11-21", label: "Exa contents publishedDate" },
    ]);
});

test("a date the search result supplied needs no date request", async () => {
    const f = await sourcesArrival("search");
    await f.t.run(({ db }) =>
        db.patch(f.sourceId, {
            dateEvidence: [
                {
                    kind: "publication",
                    value: "2026-11-19",
                    precision: "day",
                    origin: {
                        kind: "metadata",
                        label: "Exa search publishedDate",
                        raw: "2026-11-19",
                    },
                },
            ],
        }),
    );
    servePage();
    const exa = exaDates();

    assert((await f.execute())?.kind === "success");

    expect(exa.dateRequests()).toEqual([]);
});

test.each(
    (["framing", "Sources"] as const).flatMap((workflow) =>
        [
            {
                label: "a 500",
                response: () => new Response(null, { status: 500 }),
            },
            {
                label: "a 401",
                response: () => new Response(null, { status: 401 }),
            },
            {
                label: "no answer",
                response: () => {
                    throw new DOMException("Timed out", "TimeoutError");
                },
            },
            {
                label: "a copy without a date",
                response: () =>
                    Response.json({ results: [{ id: url, url, text }] }),
            },
        ].map((failure) => [workflow, failure.label, failure] as const),
    ),
)("%s keeps the obtained reading after %s to the date request", async (workflow, _label, failure) => {
    const f = await arrival(workflow, "search");
    servePage();
    const exa = exaDates({ dateResponse: failure.response });

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa.dateRequests()).toHaveLength(1);
    expect(published(result).representationCompleteness).toBe("complete");
    expect(await committedText(f)).toContain(text);
    expect(await storedPublication(f)).toEqual([]);
});

test.each([
    "framing",
    "Sources",
] as const)("%s keeps the reading without a date request when Exa is not configured", async (workflow) => {
    const f = await arrival(workflow, "analyst");
    vi.stubEnv("EXA_API_KEY", "");
    servePage();
    const exa = exaDates();

    assert((await f.execute())?.kind === "success");

    expect(exa.dateRequests()).toEqual([]);
    expect(await dateReceipts(f)).toEqual([]);
});

test.each([
    "framing",
    "Sources",
] as const)("%s sends no date request when paid work is off", async (workflow) => {
    const f = await arrival(workflow, "analyst");
    await f.t.run(({ db }) =>
        db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: Date.now(),
        }),
    );
    servePage();
    const exa = exaDates();

    assert((await f.execute())?.kind === "success");

    expect(exa.dateRequests()).toEqual([]);
});

test("the date request leaves the framing reading allowance at one per page", async () => {
    const f = await framingArrival("analyst", 2);
    servePage();
    exaDates();
    assert((await f.execute())?.kind === "success");
    expect(await dateReceipts(f)).toHaveLength(1);

    simulatePublisher(() => new Response(null, { status: 403 }));
    expect(await nextPage(f, "https://example.org/second-page")).toMatchObject({
        kind: "success",
    });
});

test("the date request takes no acquisition from another document", async () => {
    const f = await sourcesArrival("search");
    servePage();
    exaDates();
    assert((await f.execute())?.kind === "success");

    expect(await dateReceipts(f)).toHaveLength(1);
    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(1);
});

async function dateAttempt(f: FramingFixture) {
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        { requestId: f.requestId, expectedGeneration: 1 },
    );
    return {
        authority,
        args: {
            runId: f.runId,
            missionId: authority.missionId,
            corpusRevisionId: authority.corpusRevisionId,
            workflowVersion: authority.workflowVersion,
            executionGeneration: 1,
            operationRequestId: f.requestId,
            attempt: 1,
            ...readingStepIdentity({ requestId: f.requestId }, dateStep),
            inputHash: framingProviderInputHash(
                readingStepInput(dateStep, { url }),
                authority.acquisitionInputHash,
            ),
            status: "started" as const,
        },
    };
}

test("the ledger refuses a date request from a framing request without a committed capture, and admits one once", async () => {
    const f = await framingArrival("search");
    const authority = await framingReadAuthority(f);
    const { args } = await dateAttempt(f);
    const record = () =>
        f.t.mutation(internal.providerCalls.recordAttempt, args);

    await expect(record()).rejects.toThrow("attempt_identity_conflict");
    // A failed publisher read is no reading.
    await insertDirectReceipt(f, authority);
    await expect(record()).rejects.toThrow("attempt_identity_conflict");

    await insertFirecrawlReceipt(f, authority);
    // An acquisition saves its document before it asks for the date.
    await expect(record()).rejects.toThrow("attempt_identity_conflict");
    const { capture } = await f.t.mutation(
        internal.sourceCaptures.reserveFramingUpload,
        { requestId: f.requestId, expectedGeneration: 1 },
    );
    await expect(record()).rejects.toThrow("attempt_identity_conflict");
    await f.t.run(({ db }) => db.patch(capture._id, { status: "committed" }));
    expect(await record()).toMatchObject({ shouldExecute: true });
    expect(await record()).toMatchObject({ shouldExecute: false });
    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            ...args,
            attempt: 2,
        }),
    ).rejects.toThrow("attempt_identity_conflict");
});

test.each([
    "framing",
    "Sources",
] as const)("%s keeps the page date of a cut read whose text a longer reading replaces", async (workflow) => {
    const f = await arrival(workflow, "search");
    servePage(
        `<head><meta property="article:published_time" content="2026-11-18"></head>${cutPage(`DIRECT-MARKER ${"a".repeat(48)}`)}`,
    );
    const longer =
        `The Exa copy ${"carried the whole article and its closing remarks. ".repeat(20)}`.trim();
    const exa = exaDates({ read: { text: longer } });

    assert((await f.execute())?.kind === "success");

    expect(await committedText(f)).toContain("The Exa copy");
    expect(await storedPublication(f)).toEqual([
        { value: "2026-11-18", label: "article:published_time" },
    ]);
    expect(exa.dateRequests()).toEqual([]);
});

test("a framing acquisition whose process dies while asking for the date keeps its saved document", async () => {
    const f = await framingArrival("analyst");
    servePage();
    const exa = exaDates();
    const lost = killNextRun(acquireDocument, (die) => exa.answerDateWith(die));

    await expect(f.execute()).rejects.toThrow(lost);

    expect(exa.dateRequests()).toHaveLength(1);
    expect(await committedText(f)).toContain(text);
    expect(await storedPublication(f)).toEqual([]);
    expect(await dateReceipts(f)).toMatchObject([{ status: "started" }]);
});

test("a framing answer stopped while the date is asked for keeps the saved document, undated", async () => {
    const f = await framingArrival("analyst");
    servePage();
    const exa = exaDates();
    exa.answerDateWith(async () => {
        const mission = await f.t.run(({ db }) => db.get(f.missionId));
        assert(mission?.conversationTurnId);
        await f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: mission.conversationTurnId,
        });
        return Response.json({
            results: [{ id: url, url, publishedDate: "2026-11-23" }],
        });
    });

    await f.execute();

    expect(exa.dateRequests()).toHaveLength(1);
    expect(await committedText(f)).toContain(text);
    expect(await storedPublication(f)).toEqual([]);
});

test.each([
    "framing",
    "Sources",
] as const)("%s keeps the saved document when its date cannot be recorded", async (workflow) => {
    const f = await arrival(workflow, "search");
    servePage();
    const exa = exaDates();
    exa.answerDateWith(async () => {
        await fillSourceDates(f);
        return Response.json({
            results: [{ id: url, url, publishedDate: "2026-11-23" }],
        });
    });
    const warned = vi.spyOn(console, "warn").mockReturnValue();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa.dateRequests()).toHaveLength(1);
    expect(warned).toHaveBeenCalledWith("publication_date_not_recorded", {
        code: "operation_result_capacity",
    });
    expect(await committedText(f)).toContain(text);
    expect(await storedPublication(f)).toEqual([]);
});

test.each([
    ["at the size limit", 0, "firecrawl"],
    ["one byte over the size limit", 1, "exa"],
] as const)("a Firecrawl page %s is read by %s", async (_label, excess, reader) => {
    const f = await arrival("Sources", "search");
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    await enableFirecrawl(f);
    simulatePublisher(() => new Response(null, { status: 403 }));
    // Two-byte characters: the limit counts UTF-8 bytes, not characters.
    const page = (filler: string) =>
        `<html><head><meta property="article:published_time" content="${publishedDate}"></head><body><article><p>FIRECRAWL-MARKER ${articleParagraph}</p></article><!--${filler}--></body></html>`;
    const room =
        MAX_APPROVED_SOURCE_BYTES - Buffer.byteLength(page(""), "utf8");
    const html = page(
        "é".repeat(Math.floor(room / 2)) + "x".repeat((room % 2) + excess),
    );
    expect(Buffer.byteLength(html, "utf8")).toBe(
        MAX_APPROVED_SOURCE_BYTES + excess,
    );
    firecrawlMock.scrape.mockResolvedValue(firecrawlPage({ html }));
    exaContents("EXA-MARKER");

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(await committedText(f)).toContain(
        reader === "exa" ? "EXA-MARKER" : "FIRECRAWL-MARKER",
    );
    const receipts = await providerReceipts(f);
    expect(receipts.map(({ stepKey }) => stepKey)).toStrictEqual(
        reader === "exa"
            ? ["reading_direct", "reading_firecrawl", "reading_exa_fallback"]
            : ["reading_direct", "reading_firecrawl"],
    );
    expect(receipts[1]).toMatchObject({
        status: reader === "exa" ? "failed" : "succeeded",
        usage: { firecrawl: { creditsUsed: 3 } },
        ...(reader === "exa" ? { errorCode: "response_too_large" } : {}),
    });
});

// ---------------------------------------------------------------------------
// Pages that do not give their article
// ---------------------------------------------------------------------------

const wallOpening =
    "DIRECT-MARKER the port authority said dredging resumed this week.";
const declaredArticlePage = (body: string, declared = {}) =>
    `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify(
        { "@type": "NewsArticle", headline: "Harbour works", ...declared },
    )}</script></head><body><article><h1>Harbour works</h1>${body}</article></body></html>`;
const restrictedPage = declaredArticlePage(`<p>${wallOpening}</p>`, {
    isAccessibleForFree: false,
});
const shortOfDeclaredPage = declaredArticlePage(`<p>${wallOpening}</p>`, {
    wordCount: 900,
});
const absentPage = declaredArticlePage("");

const serveHtml = (pageHtml: string) =>
    simulatePublisher(
        () =>
            new Response(pageHtml, {
                headers: { "content-type": "text/html" },
            }),
    );

function failingExa() {
    const exa = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", exa);
    return exa;
}

test.each(
    (["framing", "Sources"] as const).flatMap((workflow) =>
        (
            [
                ["declares its article restricted", restrictedPage],
                [
                    "holds far less than its declared length",
                    shortOfDeclaredPage,
                ],
            ] as const
        ).map(([label, page]) => [workflow, label, page] as const),
    ),
)("%s tries Exa when a page %s and keeps the opening as partial when Exa fails", async (workflow, _label, page) => {
    const f = await arrival(workflow, "search");
    serveHtml(page);
    const exa = failingExa();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(exa).toHaveBeenCalled();
    expect(published(result).representationCompleteness).toBe("partial");
    expect(await committedText(f)).toContain(wallOpening);
});

test.each([
    "framing",
    "Sources",
] as const)("%s stores Exa's text when the publisher page has no article", async (workflow) => {
    const f = await arrival(workflow, "search");
    serveHtml(absentPage);
    exaContents("EXA-MARKER.");

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(await committedText(f)).toContain("EXA-MARKER.");
    expect(
        (await providerReceipts(f)).find(
            ({ stepKey }) => stepKey === "reading_direct",
        ),
    ).toMatchObject({
        status: "failed",
        errorCode: "source_read_unavailable",
    });
});

test.each([
    "framing",
    "Sources",
] as const)("%s leaves a page unread when no reader obtains its article", async (workflow) => {
    const f = await arrival(workflow, "search");
    serveHtml(absentPage);
    const exa = failingExa();

    const result = await f.execute();

    expect(result?.kind).not.toBe("success");
    expect(exa).toHaveBeenCalled();
    expect(
        await f.t.run(({ db }) =>
            db
                .query("sourceCaptures")
                .filter((q) => q.eq(q.field("status"), "committed"))
                .collect(),
        ),
    ).toEqual([]);
});

test("a partial publisher text is kept when Firecrawl's page has no article", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    const f = await arrival("Sources", "search");
    await enableFirecrawl(f);
    serveHtml(restrictedPage);
    firecrawlMock.scrape.mockResolvedValue(firecrawlPage({ html: absentPage }));
    failingExa();

    const result = await f.execute();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(published(result).representationCompleteness).toBe("partial");
    expect(await committedText(f)).toContain(wallOpening);
});
