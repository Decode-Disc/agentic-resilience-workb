import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
    documentDates,
    parseProviderDate,
    unambiguousDocumentTime,
} from "@convex/domain/documentDates";
import {
    extractPassagesFromNormalizedText,
    LOCATOR_VERSION,
    preparePassageReproduction,
} from "@convex/domain/sourcePassages";
import {
    normalizeExaText,
    normalizeSecHtml,
} from "@convex/integrations/evidenceNormalization";
import { htmlPublicationEvidence } from "@convex/integrations/webPageDates";
import { describe, expect, test } from "vitest";

describe("prepared passage reproduction", () => {
    test("reuses an immutable document snapshot for independent citations", () => {
        const text = "Évidence α.\n\nAnother exact citation.";
        const bytes = new TextEncoder().encode(text);
        const sourceVersionHash = createHash("sha256")
            .update(bytes)
            .digest("hex");
        const reproduce = preparePassageReproduction(bytes);
        bytes.fill(0);

        for (const quotation of ["Évidence α.", "Another exact citation."]) {
            const startOffset = text.indexOf(quotation);
            expect(
                reproduce({
                    kind: "web",
                    canonicalUrl: "https://fixture.example/evidence",
                    sourceVersionHash,
                    startOffset,
                    endOffset: startOffset + quotation.length,
                    exactQuotation: quotation,
                }),
            ).toBe(quotation);
        }
    });

    test("checks each locator without reusing another citation's authority", () => {
        const text = "First page.\nDeuxième page α.";
        const sourceVersionHash = createHash("sha256")
            .update(text)
            .digest("hex");
        const reproduce = preparePassageReproduction(text);
        const startOffset = text.indexOf("Deuxième");
        const locator = {
            kind: "web" as const,
            canonicalUrl: "https://fixture.example/evidence",
            sourceVersionHash,
            startOffset,
            endOffset: text.length,
            exactQuotation: "Deuxième page α.",
        };

        expect(reproduce(locator)).toBe("Deuxième page α.");
        expect(() =>
            reproduce({ ...locator, sourceVersionHash: "0".repeat(64) }),
        ).toThrow("Source version hash mismatch");
        expect(() =>
            reproduce({ ...locator, exactQuotation: "Altered quote" }),
        ).toThrow("Passage quotation mismatch");
        expect(() =>
            reproduce({ ...locator, endOffset: text.length + 1 }),
        ).toThrow("Invalid passage character offsets");
    });

    test("extracts reproducible passages and verifies exact quotation replay", () => {
        const rawHtml = `
            <html>
            <body>
                <h1>Business Overview</h1>
                <p>The company provides mission-critical cloud software.</p>
                <p>Annual recurring revenue grew 15% year-over-year.</p>
            </body>
            </html>
        `;

        const { normalizedText, contentHash } = normalizeSecHtml(rawHtml);
        const passages = extractPassagesFromNormalizedText({
            text: normalizedText,
            canonicalUrl:
                "https://www.sec.gov/Archives/edgar/data/1818201/000181820124000010/cccs-20231231.htm",
            sourceVersionHash: contentHash,
        });

        expect(passages.length).toBeGreaterThanOrEqual(2);
        const firstPassage = passages[0];
        expect(firstPassage).toBeDefined();
        if (!firstPassage) throw new Error("Expected at least one passage");

        expect(firstPassage.order).toBe(0);
        expect(firstPassage.locatorVersion).toBe(LOCATOR_VERSION);
        expect(firstPassage.exactQuotation).toContain(
            "mission-critical cloud software",
        );

        // Replay verification against the raw normalized artifact
        const replayed = preparePassageReproduction(normalizedText)(
            firstPassage.locator,
        );
        expect(replayed).toBe(firstPassage.exactQuotation);

        // Replay verification against stored Uint8Array bytes (as returned by Convex storage)
        const storedBytes = new TextEncoder().encode(normalizedText);
        const replayedFromBytes = preparePassageReproduction(storedBytes)(
            firstPassage.locator,
        );
        expect(replayedFromBytes).toBe(firstPassage.exactQuotation);
    });

    test("Exa text loses control characters before hashing", () => {
        expect(normalizeExaText("First\x00 page\x0C.").normalizedText).toBe(
            "First page.",
        );
    });

    test("H8: normalizers throw oversize error instead of silently truncating", () => {
        const huge = "X".repeat(100);
        const options = { maxBytes: 50 };

        expect(() => normalizeSecHtml(`<p>${huge}</p>`, options)).toThrow(
            /exceeds.*limit/i,
        );
        expect(() => normalizeExaText(huge, options)).toThrow(
            /exceeds.*limit/i,
        );
    });
});

test("SEC HTML normalization retains the analyst page fixture's content hash", () => {
    const html = readFileSync(
        "scripts/evaluations/qualification/fixtures/directed-framing-20261118/nvidia-h20.html",
        "utf8",
    );
    expect(normalizeSecHtml(html).contentHash).toBe(
        "196c4b1d8b3da706f4047dea94e7ef343a6b281bb368859006fbc4a3746977a3",
    );
});

test.each([
    [
        "<h1>Title</h1><script>leaked<style>removed</style><h2>Hello &amp; bye</h2><svg><div>Visible<p>text</p>",
        "# Title\n\nleaked\n\n## Hello & bye\n\nVisible text",
    ],
    [
        "before <!-- unclosed <h1 class=x <h1 broken>Title</h1><h4>A<h5>B</h6><b>",
        "before B",
    ],
    ["<h1 <h1 <h1 </h1> left <<p <span>tail <broken", "left tail <broken"],
    [
        "<script>outer<script>inner</script>tail</script><!-- comment > --><div>body</div>",
        "tail body",
    ],
])("SEC HTML normalization preserves exact text for malformed markup %s", (html, text) => {
    expect(normalizeSecHtml(html).normalizedText).toBe(text);
});

test.each([
    ['<meta name="dcterms.issued" content="2026-10-29">', "dcterms.issued"],
    ['<meta property="DC.issued" content="2026-10-29">', "DC.issued"],
    [
        '<script type="application/ld+json">{"datePublished":"2026-10-29","dateModified":"2026-11-01"}</script>',
        "JSON-LD datePublished",
    ],
    [
        '<script type="application/ld+json">[null,{"datePublished":"2026-10-29"}]</script>',
        "JSON-LD datePublished",
    ],
    [
        '<script type="application/ld+json">{"datePublished":"2026-10-28",}</script><script type="application/ld+json">{"@graph":[{"datePublished":"2026-10-29"}]}</script>',
        "JSON-LD datePublished",
    ],
    [
        '<script type="application/ld+json">{"@type":"WebPage","mainEntity":{"@type":"NewsArticle","datePublished":"2026-10-29"}}</script>',
        "JSON-LD datePublished",
    ],
    [
        '<body><meta itemprop="datePublished" content="2026-10-29">',
        "itemprop=datePublished",
    ],
    [
        '<body><time datetime="2026-11-01">November 1</time><time itemprop="datePublished" datetime="2026-10-29">October 29</time>',
        "itemprop=datePublished",
    ],
])("HTML publication evidence retains the date and tag in %s", (html, label) => {
    expect(htmlPublicationEvidence(html)).toEqual([
        {
            kind: "publication",
            value: "2026-10-29",
            precision: "day",
            origin: { kind: "metadata", label, raw: "2026-10-29" },
        },
    ]);
});

test("HTML publication indications retain conflicts instead of choosing one tag", () => {
    const html =
        '<head><meta property="article:published_time" content="2026-10-28"><meta property="article:published_time" content="2026-10-29"></head>';
    expect(htmlPublicationEvidence(html).map((item) => item.value)).toEqual([
        "2026-10-28",
        "2026-10-29",
    ]);
    const dates = documentDates(htmlPublicationEvidence(html));
    expect(dates.publication.status).toBe("conflict");
    expect(dates.publication.evidence.map((item) => item.value)).toEqual([
        "2026-10-28",
        "2026-10-29",
    ]);
    expect(unambiguousDocumentTime(dates.publication)).toBeUndefined();
});

test("a listings page does not inherit publication dates from its news items", () => {
    const html = `
        <head><script type="application/ld+json">
            {"@context":"https://schema.org","@graph":[{"@type":"ItemList","itemListElement":[
                {"@type":"ListItem","position":1,"item":{"@type":"NewsArticle","datePublished":"2026-10-28"}},
                {"@type":"NewsArticle","datePublished":"2026-10-29"}
            ]}]}
        </script></head>
        <body><main itemscope itemtype="https://schema.org/ItemList">
            <article itemprop="itemListElement" itemscope itemtype="https://schema.org/NewsArticle">
                <h2>October product update</h2>
                <time itemprop="datePublished" datetime="2026-10-28">October 28</time>
            </article>
            <article itemprop="itemListElement" itemscope itemtype="https://schema.org/NewsArticle">
                <h2>October policy update</h2>
                <time itemprop="datePublished" datetime="2026-10-29">October 29</time>
            </article>
        </main></body>
    `;

    expect(htmlPublicationEvidence(html)).toEqual([]);
});

test.each([
    ["blogPost", "Blog"],
    ["hasPart", "CollectionPage"],
    ["review", "Product"],
    ["comment", "Article"],
])("dates of items reached through %s belong to those items, not the page", (property, pageType) => {
    const html = `
        <head><script type="application/ld+json">
            {"@context":"https://schema.org","@type":"${pageType}","datePublished":"2026-10-01",
             "${property}":[{"@type":"CreativeWork","datePublished":"2026-10-28"}]}
        </script></head>
        <body><div itemscope itemtype="https://schema.org/${pageType}">
            <meta itemprop="datePublished" content="2026-10-01">
            <div itemprop="${property}" itemscope itemtype="https://schema.org/CreativeWork">
                <time itemprop="datePublished" datetime="2026-10-29">October 29</time>
            </div>
        </div></body>
    `;

    expect(htmlPublicationEvidence(html).map((item) => item.value)).toEqual([
        "2026-10-01",
        "2026-10-01",
    ]);
});

test("an ItemList page retains dates on the list itself and outside it", () => {
    const html = `
        <div itemscope itemtype="https://schema.org/ItemList">
            <meta itemprop="datePublished" content="2026-10-29">
        </div>
        <article itemscope itemtype="https://schema.org/NewsArticle">
            <time itemprop="datePublished" datetime="2026-10-29">October 29</time>
        </article>
    `;

    expect(htmlPublicationEvidence(html).map((item) => item.value)).toEqual([
        "2026-10-29",
        "2026-10-29",
    ]);
});

test("HTML publication tags follow the parsed document's element order and inert contents", () => {
    const html = `
        <template><meta property="article:published_time" content="2026-01-01"></template>
        <select><meta property="article:published_time" content="2026-01-02"></select>
        <textarea><meta property="article:published_time" content="2026-01-03"></textarea>
        <table>
            <tr><td><meta name="DC.issued" content="2026-01-04"></td></tr>
            <time itemprop="datePublished" datetime="2026-01-05"></time>
        </table>
        <script type="application/ld+json">
            {"datePublished":"2026-01-06","@graph":[{"datePublished":"2026-01-07"}]}
        </script>
    `;
    expect(
        htmlPublicationEvidence(html).map(({ origin, value }) => [
            origin.label,
            value,
        ]),
    ).toEqual([
        ["itemprop=datePublished", "2026-01-05"],
        ["DC.issued", "2026-01-04"],
        ["JSON-LD datePublished", "2026-01-06"],
        ["JSON-LD datePublished", "2026-01-07"],
    ]);
});

test("provider dates normalize a compact offset and reject an out-of-range offset", () => {
    expect(parseProviderDate("2026-10-29T23:59:47+2359")).toEqual({
        value: "2026-10-29T23:59:47+23:59",
        precision: "instant",
    });
    expect(parseProviderDate("2026-10-29T23:59:47+2500")).toBeUndefined();
});
