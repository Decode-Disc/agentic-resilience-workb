import { api, internal } from "@convex/_generated/api";
import {
    boundedPageDeclarations,
    observedMetadataSize,
} from "@convex/domain/sourcesContracts";
import { extractObservedDestinations } from "@convex/integrations/webPageLinks";
import {
    MAX_CAPTURE_OBSERVED_METADATA_BYTES,
    OBSERVED_LINK_ADDRESS_SOURCE_MAX_LENGTH,
    OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH,
} from "@convex/resourcePolicy";
import { getDocumentSize } from "convex/values";
import { assert, expect, test } from "vitest";
import {
    attributes,
    CAPPED_READING_TEST_TIMEOUT_MS,
    fullSizePage,
    linksReadInCappedHeap,
} from "@/__tests__/setup/hostile-pages";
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
    const links = extractObservedDestinations(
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
        observedDestinations: extractObservedDestinations(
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
    const links = extractObservedDestinations(raw, "https://example.com");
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
    const raw = '<a href="/guide?x=1&amp;y=2">Guide</a> Other guide label';
    const links = extractObservedDestinations(raw, "https://example.com/index");
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
        url: "https://example.com/guide?x=1&y=2",
        originText: 'href="/guide?x=1&amp;y=2"',
    });
    expect(
        extractObservedDestinations(
            "Product guide",
            "https://example.com/index",
        ),
    ).toEqual([]);
});

/** Extracts from one page and checks that every recorded origin is literal source text. */
function linksIn(representation: string, baseUrl = "https://example.com") {
    const links = extractObservedDestinations(representation, baseUrl);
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
    ['<HTML><BODY><A HREF="/r">Report</A>', "Report"],
    ["see <https://example.com/r> now", undefined],
    ["<p><5% https://example.com/r >10%</p>", undefined],
])("keeps the link in %s", (html, label) => {
    expect(urlsAndLabels(linksIn(html))).toEqual([
        { url: "https://example.com/r", label },
    ]);
});

test.each([
    {
        shown: "no direction override",
        html: '<a href="/r">moc.elpmaxe \u202e\u2066report\u2069\u200f</a>',
        label: "moc.elpmaxe report",
    },
    {
        shown: "spaces for control characters",
        html: '<a href="/r">Q3\u0007\u0085results</a>',
        label: "Q3 results",
    },
    {
        shown: "no zero-width space, word joiner, byte order mark or tag character",
        html: '<a href="/r">Re\u200bpo\u2060rt\ufeff\u{e0041}\u{e007f}</a>',
        label: "Report",
    },
    {
        shown: "one space around a character that shows nothing",
        html: '<a href="/r">One \u200b <p> </p> <div>two</div> </a>',
        label: "One two",
    },
    {
        shown: "the aria-label behind a text that shows nothing",
        html: '<a href="/r" aria-label="Annual\u202e report">\u200b\u2060</a>',
        label: "Annual report",
    },
    {
        shown: "a later image's alt behind one that shows nothing",
        html: '<a href="/r"><img alt="\u200b"><img alt="Investor\u0007day"></a>',
        label: "Investor day",
    },
    {
        shown: "the joiners that emoji and some scripts need",
        html: '<a href="/r">\u{1f469}\u200d\u{1f4bb} a\u200cb</a>',
        label: "\u{1f469}\u200d\u{1f4bb} a\u200cb",
    },
])("keeps in a label $shown", ({ html, label }) => {
    expect(urlsAndLabels(linksIn(html))).toEqual([
        { url: "https://example.com/r", label },
    ]);
});

test.each([
    { source: "link text", open: '<a href="/r">', close: "</a>" },
    {
        source: "aria-label",
        open: '<a href="/r" aria-label="',
        close: '"></a>',
    },
    { source: "image alt", open: '<a href="/r"><img alt="', close: '"></a>' },
])("reads only the beginning of a long $source", ({ open, close }) => {
    // What follows the bound is never read, so it cannot become the label.
    const unread = `${"\u200b".repeat(OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH)}Unread`;
    expect(urlsAndLabels(linksIn(`${open}${unread}${close}`))).toEqual([
        { url: "https://example.com/r", label: undefined },
    ]);
    expect(
        urlsAndLabels(linksIn(`${open}${"word ".repeat(1000)}${close}`)),
    ).toEqual([
        { url: "https://example.com/r", label: "word ".repeat(16).trimEnd() },
    ]);
});

test("does not resolve an address written far longer than any recorded one", () => {
    const detour = "a/../".repeat(OBSERVED_LINK_ADDRESS_SOURCE_MAX_LENGTH / 4);
    // Resolved, it would be a short address.
    const links = linksIn(
        `<a href="/${detour}long">Long</a><a href="/r">Report</a>`,
    );
    expect(urlsAndLabels(links)).toEqual([
        { url: "https://example.com/r", label: "Report" },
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

const before = { url: "https://example.com/before", label: "Before" };
const after = { url: "https://example.com/after", label: "After" };

test.each([
    {
        place: "a start tag",
        html: `<a href="/before">Before</a><div ${attributes(30_000)}></div><a href="/after">After</a>`,
        expected: [before, after],
    },
    {
        place: "an end tag",
        html: `<a href="/before">Before</a><div></div ${attributes(30_000)}><a href="/after">After</a>`,
        expected: [before, after],
    },
    {
        place: "the link tag itself",
        html: `<a href="/before">Before</a><a href="/after" ${attributes(30_000)}>After</a>`,
        expected: [before, after],
    },
    {
        place: "a tag inside a link still open",
        html: `<a href="/before">Before<div ${attributes(30_000)}></div></a><a href="/after">After</a>`,
        expected: [before, after],
    },
    {
        place: "a tag after an address written in the text",
        html: `<p>https://example.com/before</p><div ${attributes(30_000)}></div><a href="/after">After</a>`,
        expected: [
            { url: "https://example.com/before", label: undefined },
            after,
        ],
    },
])("reads the links before and after $place with 30,000 attributes", ({
    html,
    expected,
}) => {
    expect(urlsAndLabels(linksIn(`<body>${html}</body>`))).toEqual(expected);
});

test("reads a link after hundreds of words following a < inside a script", () => {
    expect(
        urlsAndLabels(
            linksIn(
                `<body><script>if (a<b ${attributes(600)}) {}</script><a href="/r">After</a></body>`,
            ),
        ),
    ).toEqual([{ url: "https://example.com/r", label: "After" }]);
});

test("preserves labels and literal origins around character references, emoji and line breaks", () => {
    const raw = [
        '<a href="/entity?x=1&amp;y=2">R&amp;D</a>',
        '<a href="/emoji">Owl 🦉 report</a>',
        "<p>see https://example.com/written?a=1&amp;b=2 </p>",
        'line\r\n<a href="/after">After</a>',
    ].join("");
    const links = linksIn(raw);
    expect(urlsAndLabels(links)).toEqual([
        { url: "https://example.com/entity?x=1&y=2", label: "R&D" },
        { url: "https://example.com/emoji", label: "Owl 🦉 report" },
        { url: "https://example.com/written?a=1&b=2", label: undefined },
        after,
    ]);
    expect(links.map((link) => link.originText)).toEqual([
        'href="/entity?x=1&amp;y=2"',
        'href="/emoji"',
        "https://example.com/written?a=1&amp;b=2",
        'href="/after"',
    ]);
});

test("reads a link after a comment closed by --!>", () => {
    expect(urlsAndLabels(linksIn('<!-- x --!><a href="/r">After</a>'))).toEqual(
        [{ url: "https://example.com/r", label: "After" }],
    );
});

test("keeps the first of two href attributes on one link", () => {
    expect(
        urlsAndLabels(linksIn('<a href="/r1" href="/other">One</a>')),
    ).toEqual([{ url: "https://example.com/r1", label: "One" }]);
});

test.each([
    "iframe",
    "noembed",
    "noframes",
])("reads no link inside <%s> and reads the link after it", (name) => {
    expect(
        urlsAndLabels(
            linksIn(
                `<${name}><a href="/in">in</a></${name}><a href="/out">out</a>`,
            ),
        ),
    ).toEqual([{ url: "https://example.com/out", label: "out" }]);
});

test("reads no link in the held content of a self-closed script", () => {
    expect(
        urlsAndLabels(
            linksIn(
                '<script src="a.js"/><a href="/in">in</a></script><a href="/out">out</a>',
            ),
        ),
    ).toEqual([{ url: "https://example.com/out", label: "out" }]);
});

test("drops NUL characters from a link label instead of spacing them", () => {
    expect(urlsAndLabels(linksIn('<a href="/r">Q\0R</a>'))).toEqual([
        { url: "https://example.com/r", label: "QR" },
    ]);
});

test("uses the text of an SVG title inside a link as its label", () => {
    expect(
        urlsAndLabels(
            linksIn('<a href="/r"><svg><title>Logo</title></svg></a>'),
        ),
    ).toEqual([{ url: "https://example.com/r", label: "Logo" }]);
});

const link = { url: "https://example.com/r" };
/** 250 attributes of one tag, all but the last complete while the tag stays open. */
const manyLongAttributes = () => {
    const value = "v".repeat(64 * 1024);
    const tag = attributes(250).replaceAll(" ", `="${value}" `);
    return `<a href="/r">x</a><div ${tag}="${value}"></div>`;
};

// A Convex Node action has 512 MiB of memory in all; one page must need far less.
test.each([
    {
        holding: "one long attribute",
        page: () =>
            fullSizePage('<a href="/r" aria-label="', "abcd efgh ", '"></a>'),
        label: "abcd efgh ".repeat(8).trimEnd(),
    },
    {
        holding: "one comment",
        page: () =>
            fullSizePage('<html><a href="/r">x</a><!--', "comment ", "-->"),
        label: "x",
    },
    {
        holding: "one text run without spaces",
        page: () => fullSizePage('<a href="/r">', "abcdefgh", "</a>"),
        label: "abcdefgh".repeat(10),
    },
    {
        holding: "one DOCTYPE identifier",
        page: () =>
            fullSizePage(
                '<!doctype html PUBLIC "',
                "abcdefgh",
                '"><a href="/r">x</a>',
            ),
        label: "x",
    },
    // Neither of the next two is ever added to its tag.
    {
        holding: "one attribute name",
        page: () => fullSizePage('<a href="/r">x</a><div ', "abcdefgh", ""),
        label: "x",
    },
    {
        holding: "one repeated attribute",
        page: () =>
            fullSizePage(
                '<a href="/r">x</a><div id="1" id="',
                "abcdefgh",
                '"></div>',
            ),
        label: "x",
    },
    {
        holding: "a tag of many long attributes",
        page: manyLongAttributes,
        label: "x",
    },
    {
        holding: "an href of character references",
        page: () =>
            fullSizePage('<a href="/r">x</a><a href="', "&amp;", '">y</a>'),
        label: "x",
    },
    {
        holding: "many repeated links",
        page: () => fullSizePage("", '<a href="/r">x</a>', ""),
        label: "x",
    },
])(
    "reads a full-size page holding $holding within a capped heap",
    async ({ page, label }) => {
        expect(await linksReadInCappedHeap(page(), 32)).toEqual([
            { ...link, label },
        ]);
    },
    CAPPED_READING_TEST_TIMEOUT_MS,
);

test.each([
    {
        part: "leading blanks",
        html: `<a href="/r">${" ".repeat(1100)}Annual report</a>`,
        label: "Annual report",
    },
    {
        part: "leading blanks under the source bound",
        html: `<a href="/r">${" ".repeat(1020)}Quarterly results</a>`,
        label: "Quarterly results",
    },
    {
        part: "leading blanks before an entity",
        html: `<a href="/r">${" ".repeat(1100)}R&amp;D report</a>`,
        label: "R&D report",
    },
    {
        part: "blanks between words",
        html: `<a href="/r">Annual${" ".repeat(1100)}report</a>`,
        label: "Annual report",
    },
])("reads a link label past a long run of $part", ({ html, label }) => {
    expect(urlsAndLabels(linksIn(html))).toEqual([
        { url: "https://example.com/r", label },
    ]);
});

test(
    "reads a 16 MiB aria-label of carriage returns within a capped heap",
    async () => {
        const page = fullSizePage('<a href="/r" aria-label="', "\r", '"></a>');
        expect(await linksReadInCappedHeap(page, 64)).toEqual([link]);
    },
    CAPPED_READING_TEST_TIMEOUT_MS,
);

test("reads a link after a tag htmlparser2 misreads as raw text", () => {
    expect(
        urlsAndLabels(
            linksIn(
                '<p>mkdir <tmp></p><img src="https://cdn.example/x.png"><a href="https://ex.org/a">Alpha</a>',
            ),
        ),
    ).toEqual([{ url: "https://ex.org/a", label: "Alpha" }]);
});

test("closes a link at an end tag carrying a slash", () => {
    expect(urlsAndLabels(linksIn('<a href="/r">x</a/> tail'))).toEqual([
        { url: "https://example.com/r", label: "x" },
    ]);
});

test.each([
    "<!--!>",
    "<!---!>",
])("reads no hidden link in a comment opened by %s", (opener) => {
    expect(
        urlsAndLabels(
            linksIn(`${opener} <a href="/hidden">h</a> --><a href="/r">x</a>`),
        ),
    ).toEqual([{ url: "https://example.com/r", label: "x" }]);
});

test(
    "reads a link after 16 MiB of comment end bangs within a capped heap",
    async () => {
        const page = fullSizePage('<a href="/r">x</a>', "--!>", "");
        expect(await linksReadInCappedHeap(page, 32)).toEqual([
            { ...link, label: "x" },
        ]);
    },
    CAPPED_READING_TEST_TIMEOUT_MS,
);

test(
    "reads a link holding 16 MiB of character references within a capped heap",
    async () => {
        const page = fullSizePage('<a href="/r">', "&amp;", "</a>");
        expect(await linksReadInCappedHeap(page, 32)).toEqual([
            { ...link, label: "&".repeat(80) },
        ]);
    },
    CAPPED_READING_TEST_TIMEOUT_MS,
);

test.each([
    `<svg/><script>var a='<a href="/in">x</a>'</script>`,
    `</svg><iframe><a href="/in">x</a></iframe>`,
])("records no link inside %s", (html) => {
    expect(linksIn(html)).toEqual([]);
});

test("does not close a script at a name sharing its prefix", () => {
    expect(linksIn(`<script>"</scripts><a href='/in'>x</a>"</script>`)).toEqual(
        [],
    );
});

test("terminates at an unterminated end tag at the end of a page", () => {
    expect(
        urlsAndLabels(linksIn('<body><a href="/r">x</a><iframe>y</iframe ')),
    ).toEqual([{ url: "https://example.com/r", label: "x" }]);
});
