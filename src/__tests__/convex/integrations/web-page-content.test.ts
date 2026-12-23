import {
    normalizeSecHtml,
    SEC_NORMALIZER_VERSION,
    WEB_PAGE_NORMALIZER_VERSION,
} from "@convex/integrations/evidenceNormalization";
import { readWebPage } from "@convex/integrations/webPageContent";
import {
    MAX_WEB_PAGE_ELEMENT_DEPTH,
    MAX_WEB_PAGE_MARKUP_TAGS,
} from "@convex/resourcePolicy";
import { describe, expect, test } from "vitest";

const marketParagraph =
    "The company said demand remained steady across its main markets and that its order book was healthy at the end of the quarter. Analysts at Example Research noted strong renewals in the northern region while new accounts grew at a measured pace. Management repeated its earlier guidance and declined to comment on product speculation.";

function htmlPage(body: string, head = ""): string {
    return `<!doctype html><html><head><title>Example page</title>${head}</head><body>${body}</body></html>`;
}

function article(body: string): string {
    return `<article>${body}</article>`;
}

function jsonLdScript(value: unknown): string {
    return `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
}

function withMarkupTags(html: string, count: number): string {
    const padding = count - (html.split("<").length - 1);
    return html.replace(
        "</body>",
        `${"< ".repeat(Math.max(0, padding))}</body>`,
    );
}

describe("readWebPage page structure", () => {
    test.each([
        ["plain text", "Just a sentence without markup."],
        ["an empty document", ""],
        ["text with angle brackets", "a < b and text"],
    ] as const)("does not throw without an html root: %s", (_label, input) => {
        expect(() => readWebPage(input)).not.toThrow();
        expect(readWebPage(input).text).toBe(
            normalizeSecHtml(input).normalizedText,
        );
    });

    test("reports an unexamined page when the markup tag limit is exceeded", () => {
        const html = withMarkupTags(
            htmlPage(article(`<p>${marketParagraph}</p>`)),
            MAX_WEB_PAGE_MARKUP_TAGS + 1,
        );

        expect(readWebPage(html).pageExamined).toBe(false);
    });

    test("reports examination only when an html root and a real head were parsed", () => {
        expect(
            readWebPage(htmlPage(article(`<p>${marketParagraph}</p>`)))
                .pageExamined,
        ).toBe(true);
        expect(
            readWebPage(
                `<!doctype html><title>T</title><link rel="canonical" href="https://example.com/story"><p>${marketParagraph}</p>`,
            ),
        ).toMatchObject({ pageExamined: false });
    });

    test("still reads JSON-LD declarations when no head was parsed", () => {
        const html = `<!doctype html><html><body>
            ${jsonLdScript({
                "@type": "NewsArticle",
                headline: "Story",
                publisher: { "@type": "Organization", name: "Body Media" },
            })}
            <article><p>${marketParagraph}</p><p>${marketParagraph}</p></article>
        </body></html>`;

        const result = readWebPage(html);
        expect(result.pageExamined).toBe(false);
        expect(result.declarations).toContainEqual({
            kind: "publisher",
            value: "Body Media",
            origin: "JSON-LD publisher",
        });
    });
});

describe("readWebPage text", () => {
    test("keeps linked names inside a retained paragraph", () => {
        const linked =
            "US chip giant Acme's customers bought more this year than last, according to the annual review of the market.";
        const html = htmlPage(
            article(`
                <h1>Quarterly chip review</h1>
                <p>US chip giant <a href="https://example.com/acme">Acme</a>'s customers bought more this year than last, according to the annual review of the market.</p>
                <p>Acme reported higher revenue. ${marketParagraph}</p>
                <p>Margins improved in the second half. ${marketParagraph}</p>
            `),
        );

        const result = readWebPage(html);
        expect(result.normalizerVersion).toBe(WEB_PAGE_NORMALIZER_VERSION);
        expect(result.text).toBe(
            [
                "# Quarterly chip review",
                linked,
                `Acme reported higher revenue. ${marketParagraph}`,
                `Margins improved in the second half. ${marketParagraph}`,
            ].join("\n\n"),
        );
    });

    test("treats paragraphs made of divs as separate blocks", () => {
        const html = htmlPage(`
            <div class="story">
                <div>The first paragraph arrives as a div.</div>
                <div>The second paragraph also arrives as a div.</div>
                <div>${marketParagraph}</div>
                <div>${marketParagraph}</div>
            </div>
        `);

        expect(readWebPage(html).text).toBe(
            [
                "The first paragraph arrives as a div.",
                "The second paragraph also arrives as a div.",
                marketParagraph,
                marketParagraph,
            ].join("\n\n"),
        );
    });

    test("drops navigation, share controls, newsletter boxes and footer", () => {
        const html = htmlPage(`
            <nav><a href="/">Home</a><a href="/markets">Markets</a></nav>
            <header><div class="share-buttons"><button>Share</button><a href="/share">Post</a></div></header>
            ${article(`
                <h1>Steady market</h1>
                <p>${marketParagraph}</p>
                <p>${marketParagraph}</p>
                <aside class="newsletter"><p>Subscribe to the daily newsletter.</p></aside>
            `)}
            <footer><p>Example Media footer</p></footer>
        `);

        expect(readWebPage(html).text).toBe(
            ["# Steady market", marketParagraph, marketParagraph].join("\n\n"),
        );
    });

    test("keeps a wire dateline and closing credits", () => {
        const dateline = "CITY, Nov 24 (Example Wire) - ";
        const credits = "Example Wire contributed to this report.";
        const html = htmlPage(
            article(`
                <h1>Wire story</h1>
                <p>${dateline}A regional utility said it would repair the substation this week.</p>
                <p>${marketParagraph}</p>
                <p>${marketParagraph}</p>
                <p>${credits}</p>
            `),
        );

        expect(readWebPage(html).text).toBe(
            [
                "# Wire story",
                `${dateline}A regional utility said it would repair the substation this week.`,
                marketParagraph,
                marketParagraph,
                credits,
            ].join("\n\n"),
        );
    });

    test("emits nested blocks and captions once", () => {
        const html = htmlPage(
            article(`
                <div class="entry">
                    Outer introduction.
                    <div class="inner">Inner aside.</div>
                    Outer conclusion.
                </div>
                <figure>
                    <img src="https://example.com/photo.jpg" alt="A view">
                    <figcaption>Figure caption text.</figcaption>
                </figure>
                <p>${marketParagraph}</p>
                <p>${marketParagraph}</p>
            `),
        );

        expect(readWebPage(html).text).toBe(
            [
                "Outer introduction.",
                "Inner aside.",
                "Outer conclusion.",
                "Figure caption text.",
                marketParagraph,
                marketParagraph,
            ].join("\n\n"),
        );
    });

    test("prefixes headings with Markdown markers", () => {
        const html = htmlPage(
            article(`
                <h1>Main title</h1>
                <h2>Section title</h2>
                <h3>Subsection title</h3>
                <h4>Detail title</h4>
                <p>${marketParagraph}</p>
                <p>${marketParagraph}</p>
            `),
        );

        expect(readWebPage(html).text).toBe(
            [
                "# Main title",
                "## Section title",
                "### Subsection title",
                "### Detail title",
                marketParagraph,
                marketParagraph,
            ].join("\n\n"),
        );
    });

    test("joins the cells of one table row on one line", () => {
        const html = htmlPage(
            article(`
                <h1>Results table</h1>
                <table>
                    <tr><th>Measure</th><th>Amount</th></tr>
                    <tr><td>Revenue</td><td>120</td></tr>
                    <tr><td>Margin</td><td>18%</td></tr>
                </table>
                <p>${marketParagraph}</p>
                <p>${marketParagraph}</p>
            `),
        );

        expect(readWebPage(html).text).toBe(
            [
                "# Results table",
                "Measure | Amount",
                "Revenue | 120",
                "Margin | 18%",
                marketParagraph,
                marketParagraph,
            ].join("\n\n"),
        );
    });

    test("keeps paragraphs of one table cell apart", () => {
        const html = htmlPage(
            article(`
                <h1>Cell layout</h1>
                <table>
                    <tr>
                        <td>
                            <p>First paragraph in the cell.</p>
                            <p>Second paragraph in the cell.</p>
                            <p>Third paragraph in the cell.</p>
                        </td>
                    </tr>
                </table>
                <p>${marketParagraph}</p>
                <p>${marketParagraph}</p>
            `),
        );

        expect(readWebPage(html).text).toBe(
            [
                "# Cell layout",
                "First paragraph in the cell.",
                "Second paragraph in the cell.",
                "Third paragraph in the cell.",
                marketParagraph,
                marketParagraph,
            ].join("\n\n"),
        );
    });

    test("restores a headline that the article selection dropped", () => {
        const html = htmlPage(`
            <header><h1>Standalone headline</h1></header>
            ${article(`<p>${marketParagraph}</p><p>${marketParagraph}</p>`)}
        `);

        expect(readWebPage(html).text).toBe(
            ["# Standalone headline", marketParagraph, marketParagraph].join(
                "\n\n",
            ),
        );
    });

    test("normalizes a short press release", () => {
        const release =
            "Today the company announced that its board approved a quarterly dividend of one dollar per share, payable to holders of record at the close of business next month. The company also said it would continue to invest in its existing facilities, that it expects no change to its full-year outlook and that its ordinary shares remain listed on the same exchange under the same symbol.";
        const html = htmlPage(`
            <nav>Home</nav>
            ${article(`<h1>Dividend declared</h1><p>${release}</p>`)}
        `);

        expect(readWebPage(html).text).toBe(
            ["# Dividend declared", release].join("\n\n"),
        );
    });

    test("falls back to the SEC normalizer when no text block is retained", () => {
        const html = htmlPage(`<button>Share</button>`);

        const result = readWebPage(html);
        expect(result.normalizerVersion).toBe(SEC_NORMALIZER_VERSION);
        expect(result.text).toBe(normalizeSecHtml(html).normalizedText);
    });

    test("falls back to the SEC normalizer for a document without text", () => {
        const html = htmlPage("");

        const result = readWebPage(html);
        expect(result.normalizerVersion).toBe(SEC_NORMALIZER_VERSION);
        expect(result.text).toBe(normalizeSecHtml(html).normalizedText);
    });

    test("reads a page exactly at the markup tag limit", () => {
        const base = htmlPage(
            article(
                `<h1>Markup page</h1><p>${marketParagraph}</p><p>${marketParagraph}</p>`,
            ),
            `<link rel="canonical" href="https://example.com/markup">`,
        );

        const result = readWebPage(
            withMarkupTags(base, MAX_WEB_PAGE_MARKUP_TAGS),
        );
        expect(result.normalizerVersion).toBe(WEB_PAGE_NORMALIZER_VERSION);
        expect(result.declarations).toEqual([
            {
                kind: "canonical_url",
                value: "https://example.com/markup",
                origin: "link rel=canonical",
            },
        ]);
    });

    test("refuses to parse one markup tag above the limit", () => {
        const base = htmlPage(
            article(`<h1>Markup page</h1><p>${marketParagraph}</p>`),
            `<link rel="canonical" href="https://example.com/markup">`,
        );

        const html = withMarkupTags(base, MAX_WEB_PAGE_MARKUP_TAGS + 1);
        const result = readWebPage(html);
        expect(result.normalizerVersion).toBe(SEC_NORMALIZER_VERSION);
        expect(result.text).toBe(normalizeSecHtml(html).normalizedText);
        expect(result.declarations).toEqual([]);
    });

    test("reads a page exactly at the element depth limit", () => {
        const html = htmlPage(
            `${"<div>".repeat(MAX_WEB_PAGE_ELEMENT_DEPTH - 1)}<p>${marketParagraph}</p><p>${marketParagraph}</p>${"</div>".repeat(MAX_WEB_PAGE_ELEMENT_DEPTH - 1)}`,
        );

        expect(readWebPage(html).normalizerVersion).toBe(
            WEB_PAGE_NORMALIZER_VERSION,
        );
    });

    test("does not run the article selection one level beyond the depth limit", () => {
        const html = htmlPage(
            `${"<div>".repeat(MAX_WEB_PAGE_ELEMENT_DEPTH)}<p>${marketParagraph}</p><p>${marketParagraph}</p>${"</div>".repeat(MAX_WEB_PAGE_ELEMENT_DEPTH)}`,
        );

        expect(readWebPage(html).normalizerVersion).toBe(
            SEC_NORMALIZER_VERSION,
        );
    });
});

describe("readWebPage declarations", () => {
    test("does not attribute an embedded video's or audio's publisher and author to the page", () => {
        const media = (name: string) => ({
            "@type": "MediaObject",
            datePublished: "2026-11-24",
            publisher: { name: `${name} Studio` },
            author: { name: `${name} Host` },
        });
        const html = htmlPage(
            "",
            jsonLdScript({
                "@type": "NewsArticle",
                publisher: { name: "Example Media" },
                video: media("Video"),
                audio: media("Audio"),
            }),
        );

        expect(
            readWebPage(html).declarations.map(({ value }) => value),
        ).toEqual(["Example Media"]);
    });

    test("reports canonical URL declarations with their origins", () => {
        const html = htmlPage(
            "",
            `<link rel="canonical" href=" https://example.com/story ">
             <meta property="og:url" content="https://example.com/story">`,
        );

        expect(readWebPage(html).declarations).toEqual([
            {
                kind: "canonical_url",
                value: "https://example.com/story",
                origin: "link rel=canonical",
            },
            {
                kind: "canonical_url",
                value: "https://example.com/story",
                origin: "og:url",
            },
        ]);
    });

    test("reads link and meta declarations only from the page's own head", () => {
        const html = htmlPage(
            `<div class="embedded-frame">
                <link rel="canonical" href="https://widget.example/chart">
                <meta property="og:url" content="https://widget.example/chart">
                <meta property="og:site_name" content="Chart Widget">
                <meta name="author" content="Widget Author">
            </div>`,
            `<link rel="canonical" href="https://example.com/story">
             <meta property="og:url" content="https://example.com/story">
             <meta property="og:site_name" content="Example Media">
             <meta name="author" content="Ada Example">`,
        );

        expect(readWebPage(html).declarations).toEqual([
            {
                kind: "canonical_url",
                value: "https://example.com/story",
                origin: "link rel=canonical",
            },
            {
                kind: "canonical_url",
                value: "https://example.com/story",
                origin: "og:url",
            },
            {
                kind: "publisher",
                value: "Example Media",
                origin: "og:site_name",
            },
            { kind: "author", value: "Ada Example", origin: "meta author" },
        ]);
    });

    test("reports publisher declarations from JSON-LD and Open Graph", () => {
        const html = htmlPage(
            "",
            `<meta property="og:site_name" content="Example Gazette">
             ${jsonLdScript({
                 "@type": "NewsArticle",
                 headline: "Story",
                 publisher: { "@type": "Organization", name: "Example Media" },
             })}`,
        );

        expect(readWebPage(html).declarations).toEqual([
            {
                kind: "publisher",
                value: "Example Media",
                origin: "JSON-LD publisher",
            },
            {
                kind: "publisher",
                value: "Example Gazette",
                origin: "og:site_name",
            },
        ]);
    });

    test("reads a publisher from a top-level node without an article identity", () => {
        const html = htmlPage(
            "",
            jsonLdScript([
                {
                    "@type": "WebSite",
                    publisher: {
                        "@type": "Organization",
                        name: "Example Media",
                    },
                },
            ]),
        );

        expect(readWebPage(html).declarations).toEqual([
            {
                kind: "publisher",
                value: "Example Media",
                origin: "JSON-LD publisher",
            },
        ]);
    });

    test("reads JSON-LD authors written as strings, objects and arrays", () => {
        const authorOf = (author: unknown) =>
            readWebPage(
                htmlPage(
                    "",
                    jsonLdScript({
                        "@type": "NewsArticle",
                        headline: "Story",
                        author,
                    }),
                ),
            ).declarations;

        expect(authorOf("Ada Example")).toEqual([
            {
                kind: "author",
                value: "Ada Example",
                origin: "JSON-LD author",
            },
        ]);
        expect(authorOf({ "@type": "Person", name: "Bo Example" })).toEqual([
            {
                kind: "author",
                value: "Bo Example",
                origin: "JSON-LD author",
            },
        ]);
        expect(
            authorOf([
                "Ada Example",
                { "@type": "Person", name: "Bo Example" },
            ]),
        ).toEqual([
            {
                kind: "author",
                value: "Ada Example",
                origin: "JSON-LD author",
            },
            {
                kind: "author",
                value: "Bo Example",
                origin: "JSON-LD author",
            },
        ]);
    });

    test("reports meta author and removes exact duplicates", () => {
        const html = htmlPage(
            "",
            `<meta name="author" content=" Ada Example ">
             <meta name="author" content="Ada Example">`,
        );

        expect(readWebPage(html).declarations).toEqual([
            { kind: "author", value: "Ada Example", origin: "meta author" },
        ]);
    });

    test("uses the byline only when no author was declared elsewhere", () => {
        const body = article(`
            <p class="byline">By Casey Example</p>
            <p>${marketParagraph}</p>
            <p>${marketParagraph}</p>
        `);

        const byline = readWebPage(htmlPage(body)).declarations;
        expect(byline).toHaveLength(1);
        expect(byline[0]).toMatchObject({ kind: "author", origin: "byline" });
        expect(byline[0]?.value).toContain("Casey Example");

        expect(
            readWebPage(
                htmlPage(body, `<meta name="author" content="Ada Example">`),
            ).declarations,
        ).toEqual([
            { kind: "author", value: "Ada Example", origin: "meta author" },
        ]);
    });

    test("reports a visible copyright block", () => {
        const html = htmlPage(`
            <p>© 2026 Example Media. All rights reserved.</p>
            <p>Copyright 2026 The Example Press. All Rights Reserved.</p>
            <p>Copyright © 2026 Example Corporation</p>
            <p>© Example Agency.</p>
            <p>(c) 2026 Example</p>
        `);

        expect(readWebPage(html).declarations).toEqual([
            {
                kind: "copyright",
                value: "© 2026 Example Media. All rights reserved.",
                origin: "page text",
            },
            {
                kind: "copyright",
                value: "Copyright 2026 The Example Press. All Rights Reserved.",
                origin: "page text",
            },
            {
                kind: "copyright",
                value: "Copyright © 2026 Example Corporation",
                origin: "page text",
            },
            {
                kind: "copyright",
                value: "© Example Agency.",
                origin: "page text",
            },
            {
                kind: "copyright",
                value: "(c) 2026 Example",
                origin: "page text",
            },
        ]);
    });

    test("does not treat ordinary sentences as copyright lines", () => {
        const html = htmlPage(`
            <p>Copyright lawsuits against AI companies rose this year.</p>
            <p>(c) the Company shall indemnify its officers.</p>
        `);

        expect(readWebPage(html).declarations).toEqual([]);
    });

    test("does not attribute a related article's publisher or author to the page", () => {
        const html = htmlPage(
            "",
            jsonLdScript({
                "@type": "NewsArticle",
                headline: "Story",
                publisher: { name: "Example Media" },
                author: { name: "Ada Example" },
                blogPost: {
                    "@type": "NewsArticle",
                    headline: "Related story",
                    publisher: { name: "Other Media" },
                    author: { name: "Other Author" },
                },
            }),
        );

        expect(readWebPage(html).declarations).toEqual([
            {
                kind: "publisher",
                value: "Example Media",
                origin: "JSON-LD publisher",
            },
            { kind: "author", value: "Ada Example", origin: "JSON-LD author" },
        ]);
    });

    test("does not read an author's publisher as the page publisher", () => {
        const html = htmlPage(
            "",
            jsonLdScript({
                "@type": "NewsArticle",
                headline: "Story",
                author: {
                    "@type": "Person",
                    name: "Ada Example",
                    publisher: { name: "Wrong Publisher" },
                },
            }),
        );

        expect(readWebPage(html).declarations).toEqual([
            { kind: "author", value: "Ada Example", origin: "JSON-LD author" },
        ]);
    });

    test("reports the originals a JSON-LD article says it is based on", () => {
        const html = htmlPage(
            "",
            jsonLdScript({
                "@type": "NewsArticle",
                headline: "Story",
                isBasedOn: [
                    "https://harbor-ledger.example/story",
                    { url: "https://harbor-ledger.example/dispatch" },
                    { "@id": "https://harbor-ledger.example/notice" },
                    { name: "An untitled source" },
                    42,
                ],
            }),
        );

        expect(readWebPage(html).declarations).toEqual(
            ["story", "dispatch", "notice"].map((slug) => ({
                kind: "based_on",
                value: `https://harbor-ledger.example/${slug}`,
                origin: "JSON-LD isBasedOn",
            })),
        );
    });

    test("does not read the original of a listed item", () => {
        const html = htmlPage(
            "",
            jsonLdScript({
                "@type": "ItemList",
                itemListElement: {
                    "@type": "NewsArticle",
                    headline: "Related",
                    isBasedOn: "https://harbor-ledger.example/related",
                },
            }),
        );

        expect(readWebPage(html).declarations).toEqual([]);
    });

    test("ignores malformed JSON-LD", () => {
        const html = htmlPage(
            "",
            `<script type="application/ld+json">{not json</script>`,
        );

        expect(readWebPage(html).declarations).toEqual([]);
    });

    test("returns no declarations for a page that declares nothing", () => {
        const html = htmlPage(article(`<p>${marketParagraph}</p>`));

        expect(readWebPage(html).declarations).toEqual([]);
    });
});

describe("readWebPage headline and byline", () => {
    const headline = "Harbor operator expands night shipments";
    const titled = `<title>${headline} - Example Daily</title>`;
    const prose = [marketParagraph, marketParagraph];
    const paragraphs = prose.map((text) => `<p>${text}</p>`).join("");

    function read(body: string, head = titled) {
        return readWebPage(
            `<!doctype html><html><head>${head}</head><body>${body}</body></html>`,
        );
    }

    test("keeps the visible byline that the article selection drops", () => {
        const result = read(
            article(
                `<h1>${headline}</h1><p class="byline">By Example Desk</p>${paragraphs}`,
            ),
        );

        expect(result.text).toBe(
            [`# ${headline}`, "By Example Desk", ...prose].join("\n\n"),
        );
    });

    test("keeps a visible byline that names the declared author", () => {
        const result = read(
            article(
                `<h1>${headline}</h1><div class="menu">Example Wire news desk</div>${paragraphs}`,
            ),
            `${titled}<meta name="author" content="Example Wire">`,
        );

        expect(result.text).toBe(
            [`# ${headline}`, "Example Wire news desk", ...prose].join("\n\n"),
        );
    });

    test("never inserts an author found only in metadata", () => {
        const result = read(
            article(`<h1>${headline}</h1>${paragraphs}`),
            `${titled}<meta name="author" content="Hidden Author">`,
        );

        expect(result.text).toBe([`# ${headline}`, ...prose].join("\n\n"));
    });

    test("chooses the headline by the article title rather than the first h1", () => {
        const result = read(`
            <h1>Example Daily</h1>
            <h1>Trending now</h1>
            <header><h2 class="share">${headline}</h2></header>
            ${article(paragraphs)}
        `);

        expect(result.text).toBe([`## ${headline}`, ...prose].join("\n\n"));
    });

    test("does not repeat a headline or byline already retained", () => {
        const result = read(
            article(`
                <h1>${headline}</h1>
                <p>By Example Desk</p>
                <div class="menu"><p class="byline">By Example Desk</p></div>
                ${paragraphs}
            `),
        );

        expect(result.text).toBe(
            [`# ${headline}`, "By Example Desk", ...prose].join("\n\n"),
        );
    });

    test("never takes the byline of another story listed on the page", () => {
        const result = read(`
            <aside><p class="byline">By Sidebar Writer</p></aside>
            <header><h1>${headline}</h1></header>
            <aside><p class="byline">By Teaser Writer</p></aside>
            <div class="share"><article><h3>Another story</h3><p class="byline">By Card Writer</p></article></div>
            ${article(paragraphs)}
            <section class="share"><h3>More stories</h3><p class="byline">By Later Writer</p></section>
        `);

        expect(result.text).toBe([`# ${headline}`, ...prose].join("\n\n"));
    });

    test("does not take a byline hidden from readers", () => {
        const result = read(
            article(
                `<h1>${headline}</h1><p class="byline" hidden>By Hidden Writer</p>${paragraphs}`,
            ),
        );

        expect(result.text).toBe([`# ${headline}`, ...prose].join("\n\n"));
    });

    test("carries the article's own title", () => {
        const result = read(
            article(`<h1>${headline}</h1>${paragraphs}`),
            `<meta property="og:title" content="  ${headline}  ">`,
        );

        expect(result.title).toBe(headline);
    });
});
