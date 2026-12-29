import { api, internal } from "@convex/_generated/api";
import {
    boundedPageDeclarations,
    observedMetadataSize,
} from "@convex/domain/sourcesContracts";
import * as normalization from "@convex/integrations/evidenceNormalization";
import { MAX_CAPTURE_OBSERVED_METADATA_BYTES } from "@convex/resourcePolicy";
import { getDocumentSize } from "convex/values";
import { assert, expect, test } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

/** One uploaded capture that `finalize` can commit, with the identity it requires. */
async function uploadedCapture() {
    const f = await seedCapturedSources();
    const capture = await f.t.run((ctx) => ctx.db.get(f.captureId));
    assert(
        capture?.contentHash &&
            capture.byteCount &&
            capture.resolvedUrl &&
            capture.retrievalVersion &&
            capture.readingCompleteness &&
            capture.retrievedAt !== undefined,
    );
    await f.t.run((ctx) => ctx.db.patch(f.captureId, { status: "uploaded" }));
    return {
        f,
        capture,
        args: {
            preparationId: f.preparationId,
            captureId: f.captureId,
            contentHash: capture.contentHash,
            byteCount: capture.byteCount,
            resolvedUrl: capture.resolvedUrl,
            retrievalVersion: capture.retrievalVersion,
            normalizerVersion: capture.normalizerVersion,
            retrievedAt: capture.retrievedAt,
            readingCompleteness: capture.readingCompleteness,
            omittedPassageCount: capture.omittedPassageCount ?? 0,
        },
    };
}

test("capture finalization refuses oversized destination metadata and preserves exact bounded destinations", async () => {
    const { f, args } = await uploadedCapture();
    const urls = Array.from(
        { length: 64 },
        (_, i) => `https://example.com/${i}/${"a".repeat(1990)}`,
    );
    const links = normalization.extractObservedDestinations(
        urls
            .map((url) => `<a href="${" ".repeat(2200)}${url}">Guide</a>`)
            .join("\n"),
        "https://example.com",
    );
    await expect(
        f.t.mutation(internal.sourceCaptures.finalize, {
            dateEvidence: [],
            ...args,
            observedDestinations: links.map((link) => ({
                ...link,
                originText: " ".repeat(4096),
            })),
        }),
    ).rejects.toThrow("capture_invalid");
    expect((await f.t.run((ctx) => ctx.db.get(f.captureId)))?.status).toBe(
        "uploaded",
    );
    await f.t.mutation(internal.sourceCaptures.finalize, {
        dateEvidence: [],
        ...args,
        observedDestinations: links,
    });
    const retained = await f.t.run((ctx) => ctx.db.get(f.captureId));
    expect(retained?.status).toBe("committed");
    expect(retained?.observedDestinations?.map((link) => link.url)).toEqual(
        urls,
    );
});

test("the analyst reader receives each link's address and label, without its literal source", async () => {
    const { f, args } = await uploadedCapture();
    await f.t.mutation(internal.sourceCaptures.finalize, {
        dateEvidence: [],
        ...args,
        observedDestinations: normalization.extractObservedDestinations(
            '<a href="/deck">Investor deck</a><a href="/notes"></a>',
            "https://example.com",
        ),
    });
    const reading = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.getSource, {
            runId: f.runId,
            sourceId: f.sourceId,
        });
    expect(reading?.observedLinks).toEqual([
        {
            index: 0,
            url: "https://example.com/deck",
            label: "Investor deck",
            captured: false,
        },
        { index: 1, url: "https://example.com/notes", captured: false },
    ]);
});

test("bounded page declarations account exactly within the finalize metadata bound", async () => {
    const { f, args } = await uploadedCapture();
    const total = 4000;
    const declarations = Array.from({ length: total }, (_, index) => ({
        kind: "author" as const,
        value: `Author ${index} ${"x".repeat(40)}`,
        origin: "meta author",
    }));

    const bounded = boundedPageDeclarations(true, declarations, []);

    expect(bounded.items.length).toBeGreaterThan(0);
    expect(bounded.omittedCount).toBeGreaterThan(0);
    expect(bounded.items.length + bounded.omittedCount).toBe(total);
    expect(bounded.items).toEqual(declarations.slice(0, bounded.items.length));
    expect(observedMetadataSize([], bounded)).toBeLessThanOrEqual(
        MAX_CAPTURE_OBSERVED_METADATA_BYTES,
    );
    await f.t.mutation(internal.sourceCaptures.finalize, {
        dateEvidence: [],
        ...args,
        pageDeclarations: bounded,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.captureId))).toMatchObject({
        status: "committed",
        pageDeclarations: bounded,
    });
});

test.each([
    { label: "padded ASCII", path: "a".repeat(1990), padding: 2200 },
    { label: "Unicode", path: "🦉".repeat(150), padding: 0 },
])("maximum observed destinations retain exact URLs and bounded literal origins: $label", ({
    path,
    padding,
}) => {
    const rawUrls = Array.from(
        { length: 64 },
        (_, i) => `https://example.com/${i}/${path}`,
    );
    const urls = rawUrls.map((url) => new URL(url).href);
    const raw = rawUrls
        .map(
            (url) =>
                `<a href="${" ".repeat(padding)}${url}">${"🦉".repeat(90)}</a>`,
        )
        .join("\n");
    const links = normalization.extractObservedDestinations(
        raw,
        "https://example.com",
    );
    expect(links.map((link) => link.url)).toEqual(urls);
    expect(links.map((link) => link.label)).toEqual(
        Array.from({ length: 64 }, () => "🦉".repeat(80)),
    );
    expect(
        getDocumentSize({ observedDestinations: links }),
    ).toBeLessThanOrEqual(192 * 1024);
    for (const link of links) {
        expect(
            raw.slice(
                link.startOffset,
                link.startOffset + link.originText.length,
            ),
        ).toBe(link.originText);
        expect(link.originText).not.toContain("\uFFFD");
        expect(
            new TextEncoder().encode(link.originText).length,
        ).toBeLessThanOrEqual(512);
    }
});

test("observed destinations preserve their actual origin and never invent the URL of an index label", () => {
    expect(normalization).toHaveProperty("extractObservedDestinations");
    const raw = '<a href="/guide?x=1&amp;y=2">Guide</a> Other guide label';
    const links = normalization.extractObservedDestinations(
        raw,
        "https://example.com/index",
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
        url: "https://example.com/guide?x=1&y=2",
        originText: 'href="/guide?x=1&amp;y=2"',
    });
    expect(
        normalization.extractObservedDestinations(
            "Product guide",
            "https://example.com/index",
        ),
    ).toEqual([]);
});

/** Extracts from one page and checks that every recorded origin is literal source text. */
function linksIn(representation: string, baseUrl = "https://example.com") {
    const links = normalization.extractObservedDestinations(
        representation,
        baseUrl,
    );
    for (const link of links)
        expect(
            representation.slice(
                link.startOffset,
                link.startOffset + link.originText.length,
            ),
        ).toBe(link.originText);
    return links;
}

const urlsAndLabels = (links: ReturnType<typeof linksIn>) =>
    links.map(({ url, label }) => ({ url, label }));

test("records the pages a document links to, with their labels", () => {
    const links = linksIn(
        [
            "<!doctype html><html><head>",
            '<link rel="stylesheet" href="/site.css">',
            '<link rel="preload" href="https://cdn.example.com/font.woff2">',
            '<script src="https://cdn.example.com/app.js"></script>',
            "</head><body>",
            '<img src="https://cdn.example.com/logo.png">',
            '<!-- <a href="/retired">Retired</a> -->',
            '<a href="#item1">Item 1</a>',
            '<a href="/report#risk">Risk factors</a>',
            '<a href="/deck#p2"><img src="https://cdn.example.com/i.png"></a>',
            '<a href="/deck">\n  Q3 <b>earn</b>ings &amp;\n\t notes </a>',
            "<p>https://example.com/plain</p>",
            "</body></html>",
        ].join("\n"),
        "https://example.com/report",
    );
    expect(urlsAndLabels(links)).toEqual([
        { url: "https://example.com/deck", label: "Q3 earnings & notes" },
        { url: "https://example.com/plain", label: undefined },
    ]);
    expect(links.map((link) => link.originText)).toEqual([
        'href="/deck#p2"',
        "https://example.com/plain",
    ]);
});

test.each([
    ['<a class="btn [&>svg]:size-4" href="/r">Report</a>', "Report"],
    ['<a title="Revenue > $1B" href="/r">Q3</a>', "Q3"],
    ['<a href="/r" data-label="<b>Deck</b>">Deck</a>', "Deck"],
    ["<a href=https://example.com/r>PDF</a>", "PDF"],
    ['<!--><a href="/r">After</a>', "After"],
    ['<svg><style/></svg><a href="/r">After</a>', "After"],
    ['<a href="/r"><img src="/i.png" alt="Investor day"></a>', "Investor day"],
    [
        '<a href="/r" aria-label="Annual report"><svg></svg></a>',
        "Annual report",
    ],
    ['<a href="/r"><h3>Title</h3><p>Summary</p></a>', "Title Summary"],
    ['<a href="/r"><svg><style>.a{fill:red}</style></svg>Logo</a>', "Logo"],
    ['<a href="/r">https://example.com/shown</a>', "https://example.com/shown"],
    ['<a href="/r">Unclosed', "Unclosed"],
    ["see <https://example.com/r> now", undefined],
    ["<p><5% https://example.com/r >10%</p>", undefined],
])("keeps the link in %s", (html, label) => {
    expect(urlsAndLabels(linksIn(html))).toEqual([
        { url: "https://example.com/r", label },
    ]);
});

test("records the literal href attribute when the next attribute touches it", () => {
    const [link] = linksIn('<a href="/r"data-track="1">Next</a>');
    expect(link?.originText).toBe('href="/r"');
});

test("ignores data-href and links inside comments, scripts and styles", () => {
    expect(
        linksIn(
            [
                '<body><div data-href="/data">Card</div>',
                '<!-- <a href="/comment">c</a> https://example.com/comment -->',
                "<script>var a = '<a href=\"/script\">s</a> https://example.com/script';</script>",
                "<style>a { background: url(https://example.com/style) }</style>",
                "<title>https://example.com/title</title></body>",
            ].join("\n"),
        ),
    ).toEqual([]);
});

test("drops the fragment and the current document from a text representation", () => {
    expect(
        urlsAndLabels(
            linksIn(
                "Read https://example.com/r#part and https://example.com/index#top",
                "https://example.com/index",
            ),
        ),
    ).toEqual([{ url: "https://example.com/r", label: undefined }]);
});

test("counts the link limit after filtering and completes a kept label found past it", () => {
    const skipped =
        '<a href="#top">Top</a><a href="http://example.com/insecure">x</a>';
    const pages = Array.from(
        { length: 65 },
        (_, i) => `<a href="/p/${i}"></a>`,
    ).join("");
    const links = linksIn(
        `<body>${skipped.repeat(2)}${pages}<a href="/p/0">First page</a></body>`,
    );
    expect(links.map((link) => link.url)).toEqual(
        Array.from({ length: 64 }, (_, i) => `https://example.com/p/${i}`),
    );
    expect(links[0]?.label).toBe("First page");
});

test.each([
    "<!--",
    "<script>",
    '<a href="/x',
    "<a ",
])("reads 2 MiB of unclosed %s without quadratic work", (unit) => {
    const html = `<body>${unit.repeat(Math.ceil((2 * 1024 * 1024) / unit.length))}`;
    const started = performance.now();
    linksIn(html);
    expect(performance.now() - started).toBeLessThan(2000);
});
