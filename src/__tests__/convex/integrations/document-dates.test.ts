import type { Id } from "@convex/_generated/dataModel";
import {
    documentDates,
    flattenDateEvidence,
    modelDateEvidence,
    newer,
    parseProviderDate,
    providerDateEvidence,
    textDateEvidence,
} from "@convex/domain/documentDates";
import { exaPublicationDate } from "@convex/integrations/exa";
import { htmlPublicationEvidence } from "@convex/integrations/webPageDates";
import { MAX_JSON_LD_SOURCE_LENGTH } from "@convex/resourcePolicy";
import { assert, expect, test } from "vitest";
import {
    attributes,
    CAPPED_READING_TEST_TIMEOUT_MS,
    datesReadInCappedHeap,
    fullSizePage,
} from "@/__tests__/setup/hostile-pages";

test("date reconciliation retains incompatible origins and separates date roles", () => {
    const dates = documentDates([
        {
            kind: "publication",
            value: "2026-10-28",
            precision: "day",
            origin: {
                kind: "metadata",
                label: "published",
                raw: "2026-10-28",
            },
        },
        ...textDateEvidence(
            "CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --\nDate of Report (Date of earliest event reported): October 27, 2026",
            "sec",
        ),
    ]);
    expect(dates.publication.status).toBe("conflict");
    expect(dates.publication.evidence).toHaveLength(2);
    expect(dates.event).toMatchObject({
        status: "known",
        evidence: [{ value: "2026-10-27" }],
    });
    expect(
        documentDates([
            ...flattenDateEvidence(dates),
            ...textDateEvidence("Later page"),
        ]),
    ).toEqual(dates);
});
test.each([
    ["CHICAGO - October 15, 2026 (GLOBE NEWSWIRE) — The company", "2026-10-15"],
    ["CHICAGO — Oct. 15, 2026 (GLOBE NEWSWIRE) -- The company", "2026-10-15"],
    ["CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) -- The company", "2026-10-29"],
])("a wire dateline after a city separator dates publication: %s", (text, value) => {
    expect(documentDates(textDateEvidence(text)).publication).toMatchObject({
        status: "known",
        evidence: [{ value, origin: { kind: "dateline" } }],
    });
});
test.each([
    "CHICAGO, Feb. 30, 2026 (GLOBE NEWSWIRE) --",
    "On October 29, 2026, we released a product.",
    "October 2026",
    "",
])("invalid or narrative dates remain unknown: %s", (text) => {
    expect(documentDates(textDateEvidence(text)).publication).toEqual({
        status: "unknown",
        evidence: [],
    });
});
test("matching day and instant retain their actual precision", () => {
    const dates = documentDates([
        {
            kind: "publication",
            value: "2026-10-29T12:00:00Z",
            precision: "instant",
            origin: {
                kind: "metadata",
                label: "published",
                raw: "2026-10-29T12:00:00Z",
            },
        },
        ...textDateEvidence("CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --"),
    ]);
    expect(dates.publication.status).toBe("known");
    expect(dates.publication.evidence.map((item) => item.precision)).toEqual([
        "day",
        "instant",
    ]);
});

test.each([
    ["known", ["2026-10-29T23:00:00-02:00", "2026-10-30T01:00:00Z"]],
    ["conflict", ["2026-10-29T01:00:00Z", "2026-10-29T02:00:00Z"]],
] as const)("instant reconciliation preserves timestamp meaning: %s", (status, values) => {
    const result = documentDates(
        values.map((value) => ({
            kind: "publication",
            value,
            precision: "instant",
            origin: { kind: "metadata", label: "published", raw: value },
        })),
    );
    expect(result.publication.status).toBe(status);
    expect(result.publication.evidence).toHaveLength(2);
});

test.each([
    [
        "2026-05-07T23:30:00-0400",
        "2026-05-07T23:30:00-04:00",
        "2026-05-08T03:30:00.000Z",
    ],
    [
        "2026-05-08T00:30:00+0130",
        "2026-05-08T00:30:00+01:30",
        "2026-05-07T23:00:00.000Z",
    ],
])("normalizes a compact offset and keeps the original date text: %s", (raw, value, utc) => {
    const origin = { kind: "metadata", label: "published", raw } as const;
    const evidence = providerDateEvidence(raw, "publication", origin);
    expect(evidence).toEqual({
        kind: "publication",
        precision: "instant",
        value,
        origin,
    });
    expect(new Date(evidence?.value ?? "").toISOString()).toBe(utc);
});

test("only the first wire dateline dates the document and reject malformed markers", () => {
    const indications = Array.from(
        { length: 300 },
        (_, index) => `CITY ${index}--(BUSINESS WIRE)--Jul. 30, 2024--`,
    );
    const text = [`${"-".repeat(64000)}(BUSINESS WIRX)`, ...indications].join(
        "\n",
    );
    const dates = documentDates(textDateEvidence(text));
    expect(dates.publication.status).toBe("known");
    expect(dates.publication.evidence.map((item) => item.origin.raw)).toEqual([
        indications[0],
    ]);
    expect(
        dates.publication.evidence.every((item) => item.value === "2024-07-30"),
    ).toBe(true);
});

test.each([
    "2026-02-30",
    "2026-01-01T12:00:00",
    "12/31/2026",
    "2026-01-01T24:00:00Z",
])("rejects ambiguous or invalid provider date %s", (raw) => {
    expect(parseProviderDate(raw)).toBeUndefined();
});

test.each([
    "2026-10-29T12:34:56.123Z",
    "2026-10-29T12:34:56.123456+00:00",
    "2026-10-29T12:34:56.123456789Z",
])("provider dates retain fractional seconds up to nanoseconds: %s", (value) => {
    expect(parseProviderDate(value)).toEqual({ value, precision: "instant" });
});

test("provider dates reject fractional seconds beyond nanoseconds", () => {
    expect(
        parseProviderDate("2026-10-29T12:34:56.1234567890Z"),
    ).toBeUndefined();
});

test("calendar day ordering accounts for every supported timezone", () => {
    const evidence = (raw: string) => {
        const item = providerDateEvidence(raw, "publication", {
            kind: "metadata",
            label: "published",
            raw,
        });
        if (!item) throw new Error(raw);
        return item;
    };
    const day = evidence("2026-09-10");
    for (const [raw, before, after] of [
        ["2026-09-09T09:59:59.999Z", true, false],
        ["2026-09-09T10:00:00Z", false, false],
        ["2026-09-11T11:59:59.999Z", false, false],
        ["2026-09-11T12:00:00Z", false, true],
    ] as const) {
        const instant = evidence(raw);
        expect(newer(day, instant)).toBe(before);
        expect(newer(instant, day)).toBe(after);
        expect(documentDates([instant, day]).publication.status).toBe(
            before || after ? "conflict" : "known",
        );
    }
});

test.each([
    "CITY--(BUSINESS\n WIRE)--Sept. 10, 2026--",
    "CITY, Sept.  10, 2026 (GLOBE\n NEWSWIRE) --",
])("only the leading wire date counts across wire services", (line) => {
    const text = `${line}\nOTHER, Jan. 1, 2020 (GLOBE NEWSWIRE) --`;
    expect(
        documentDates(textDateEvidence(text)).publication.evidence.map(
            (e) => e.value,
        ),
    ).toEqual(["2026-09-10"]);
});

test("a publisher day and equivalent instants agree regardless of evidence order", () => {
    const values = [
        "2026-10-29",
        "2026-10-29T21:00:00-04:00",
        "2026-10-30T01:00:00Z",
    ] as const;
    let canonical: ReturnType<typeof documentDates> | undefined;
    for (const ordered of [
        values,
        [...values].reverse(),
        [values[1], values[0], values[2]],
    ]) {
        const result = documentDates(
            ordered.map((value) => ({
                kind: "publication",
                value,
                precision: value.length === 10 ? "day" : "instant",
                origin: { kind: "metadata", label: "published", raw: value },
            })),
        );
        expect(result.publication.status).toBe("known");
        expect(result.publication.evidence).toHaveLength(3);
        canonical ??= result;
        expect(result).toEqual(canonical);
    }
});

test("model evidence keeps date provenance without internal observation identifiers", () => {
    const result = modelDateEvidence({
        kind: "filing",
        value: "2026-05-08",
        precision: "day",
        captureId: "capture" as Id<"sourceCaptures">,
        origin: {
            kind: "sec_field",
            label: "filingDate",
            raw: "2026-05-08",
            fetchId: "fetch" as Id<"secFilingIndexFetches">,
        },
    });
    expect(result).toEqual({
        kind: "filing",
        value: "2026-05-08",
        precision: "day",
        origin: { kind: "sec_field", label: "filingDate", raw: "2026-05-08" },
    });
});

const publicationTag = (raw: string) =>
    htmlPublicationEvidence(
        `<meta property="article:published_time" content="${raw}">`,
    );

test.each([
    [
        "40,000 nested divs before the date tag",
        `${"<div>".repeat(40_000)}<meta property="article:published_time" content="2026-11-17">`,
    ],
    [
        "a tag of 30,000 attributes before the date tag",
        `<div ${attributes(30_000)}></div><meta property="article:published_time" content="2026-11-17">`,
    ],
])("reads the date of a page with %s", (_page, html) => {
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-11-17",
    ]);
});

const listedItem = 'itemscope itemprop="itemListElement"';
const published = (day: string) =>
    `<time itemprop="datePublished" datetime="${day}">d</time>`;

test.each([
    [
        "p by div",
        `<p itemscope itemprop="comment">x<div>${published("2026-10-01")}`,
    ],
    [
        "td by td",
        `<table><tr><td ${listedItem}>x<td>${published("2026-10-01")}</table>`,
    ],
    [
        "th by td",
        `<table><tr><th ${listedItem}>x<td>${published("2026-10-01")}</table>`,
    ],
    ["dd by dt", `<dl><dd ${listedItem}>x<dt>${published("2026-10-01")}</dl>`],
    [
        "thead by tbody",
        `<table><thead ${listedItem}>x<tbody><tr><td>${published("2026-10-01")}</table>`,
    ],
])("an unclosed listed %s followed by the page's own date", (_case, html) => {
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-10-01",
    ]);
});

test.each([
    "form",
    "dialog",
    "hgroup",
    "search",
    "center",
    "object",
    "canvas",
])("a listed p inside %s without an end tag is closed by the parent", (parent) => {
    const html = `<${parent}><p itemscope itemprop="review">x</${parent}><meta itemprop="datePublished" content="2026-10-01">`;
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-10-01",
    ]);
});

test.each(["object", "canvas"])("%s does not end an open listed p", (name) => {
    const html = `<p itemscope itemprop="review">x<${name}>${published("2026-10-01")}</${name}>`;
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([]);
});

test.each([
    ["option", "option"],
    ["option", "optgroup"],
    ["rt", "rt"],
    ["rt", "rp"],
    ["rp", "rt"],
    ["rp", "rp"],
])("a listed %s without an end tag is closed by %s", (open, closer) => {
    const html = `<${open} ${listedItem}>A<${closer}>${published("2026-10-01")}`;
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-10-01",
    ]);
});

test("a noscript inside noscript does not keep the following date inert", () => {
    const html = `<noscript><noscript><img></noscript><meta property="article:published_time" content="2026-01-01">`;
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-01-01",
    ]);
});

test("nested templates stay inert until the outer one closes", () => {
    const html = `<template><template></template><meta property="article:published_time" content="2026-01-01"></template>`;
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([]);
});

test("a JSON-LD block over the memory limit gives no date, and the meta date after it is read", () => {
    const block = `[{"datePublished":"2026-01-01"}${",{}".repeat(
        Math.ceil((MAX_JSON_LD_SOURCE_LENGTH + 1) / 3),
    )}]`;
    expect(block.length).toBeGreaterThan(MAX_JSON_LD_SOURCE_LENGTH);
    const html = `<script type="application/ld+json">${block}</script><meta property="article:published_time" content="2026-11-17">`;
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-11-17",
    ]);
});

test("a JSON-LD block of exactly the memory limit is still read", () => {
    const node = '{"datePublished":"2026-01-01"}';
    const block = `[${node}${" ".repeat(
        MAX_JSON_LD_SOURCE_LENGTH - node.length - 2,
    )}]`;
    expect(block.length).toBe(MAX_JSON_LD_SOURCE_LENGTH);
    expect(
        htmlPublicationEvidence(
            `<script type="application/ld+json">${block}</script>`,
        ).map(({ value }) => value),
    ).toEqual(["2026-01-01"]);
});

test(
    "a full-size page of one JSON-LD block of empty objects reads within a capped heap",
    async () => {
        const page = fullSizePage(
            '<script type="application/ld+json">[',
            "{},",
            "]</script>",
        );
        expect(await datesReadInCappedHeap(page, 96)).toEqual([]);
    },
    CAPPED_READING_TEST_TIMEOUT_MS,
);

test(
    "400,000 unmatched closing tags do not slow the date reader",
    async () => {
        const page =
            "<div>".repeat(400_000) +
            "</span>".repeat(400_000) +
            '<meta property="article:published_time" content="2026-11-17">';
        expect(await datesReadInCappedHeap(page, 96)).toEqual(["2026-11-17"]);
    },
    CAPPED_READING_TEST_TIMEOUT_MS,
);

test.each([
    [
        "a listed item's date is ignored and the article's own date is kept",
        `<article><div ${listedItem}>${published("2026-10-01")}</div>${published("2026-10-02")}</article>`,
        ["2026-10-02"],
    ],
    [
        "an element of the same name nested inside the item",
        `<div ${listedItem}><div>x</div>${published("2026-10-01")}</div>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "a span item with a span inside it",
        `<span ${listedItem}><span>x</span>${published("2026-10-01")}</span>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "a span item left unclosed inside a div",
        `<div><span ${listedItem}><span>x</span></div>${published("2026-10-01")}`,
        ["2026-10-01"],
    ],
    [
        "a breadcrumb list whose li items have no closing tag",
        `<ol itemscope itemtype="https://schema.org/BreadcrumbList"><li ${listedItem}>A<li ${listedItem}>B${published("2026-10-01")}</ol><article>${published("2026-10-02")}</article>`,
        ["2026-10-02"],
    ],
    [
        "table rows without closing tags",
        `<table><tr ${listedItem}><td>x${published("2026-10-01")}<tr><td>y</table>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "an article item left unclosed inside a div",
        `<div><article ${listedItem}>x${published("2026-10-01")}</div>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "stray closing tags inside an item do not end it",
        `<article ${listedItem}></p></section></li>${published("2026-10-01")}</article>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "an ItemList container keeps its own date and drops its items' dates",
        `<div itemscope itemtype="https://schema.org/ItemList">${published("2026-10-01")}<li ${listedItem}>${published("2026-10-03")}</li></div>${published("2026-10-02")}`,
        ["2026-10-01", "2026-10-02"],
    ],
    [
        "a scope on a void element concerns only itself",
        `<div><meta ${listedItem}><img ${listedItem}>${published("2026-10-01")}</div>`,
        ["2026-10-01"],
    ],
    [
        "template content is ignored and the date after it is kept",
        `<template><div ${listedItem}><meta property="article:published_time" content="2026-11-17">${published("2026-10-01")}</template>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "JSON-LD with an ampersand and a comment opener in a string",
        `<script type="application/ld+json">{"datePublished":"2026-10-01","name":"a &amp; b <!-- c"}</script>`,
        ["2026-10-01"],
    ],
    [
        "an unclosed JSON-LD script at the end of the page",
        `<script type="application/ld+json">{"datePublished":"2026-10-01"}`,
        ["2026-10-01"],
    ],
    [
        "a content attribute with character references for the hyphens",
        `<meta property="article:published_time" content="2026&#x2D;11&#x2D;17">`,
        ["2026-11-17"],
    ],
    [
        "a plain li ending a listed li whose end tag is omitted",
        `<ul><li ${listedItem}>A<li>${published("2026-10-01")}</ul>${published("2026-10-02")}`,
        ["2026-10-01", "2026-10-02"],
    ],
    [
        "a new row ending a listed tr whose end tag is omitted",
        `<table><tr ${listedItem}><td>x<tr><td>${published("2026-10-01")}</table>${published("2026-10-02")}`,
        ["2026-10-01", "2026-10-02"],
    ],
    [
        "a dd ending a listed dt whose end tag is omitted",
        `<dl><dt ${listedItem}>A<dd>${published("2026-10-01")}</dl>${published("2026-10-02")}`,
        ["2026-10-01", "2026-10-02"],
    ],
    [
        "a plain p ending a listed p whose end tag is omitted",
        `<p itemscope itemprop="comment">A<p>${published("2026-10-01")}`,
        ["2026-10-01"],
    ],
    [
        "a dialog ending a listed p whose end tag is omitted",
        `<p itemscope itemprop="comment">A<dialog>x</dialog>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "a heading ending a listed p whose end tag is omitted",
        `<p itemscope itemprop="comment">A<h2>${published("2026-10-01")}</h2>`,
        ["2026-10-01"],
    ],
    [
        "a nested ul inside a listed li not ending the outer item",
        `<ul><li ${listedItem}>A<ul><li>${published("2026-10-01")}</li></ul>${published("2026-10-02")}</li>${published("2026-10-03")}</ul>`,
        ["2026-10-03"],
    ],
    [
        "a date in a head noscript ignored and the date after it kept",
        `<head><noscript><meta property="article:published_time" content="2026-11-17">${published("2026-10-01")}</noscript></head>${published("2026-10-02")}`,
        ["2026-10-02"],
    ],
    [
        "a date in a body noscript ignored and the date after it kept",
        `<body><noscript><meta property="article:published_time" content="2026-11-17">${published("2026-10-01")}</noscript>${published("2026-10-02")}</body>`,
        ["2026-10-02"],
    ],
    [
        "a template left open inside noscript not swallowing the date after it",
        `<noscript><template></noscript><meta property="article:published_time" content="2026-11-17">`,
        ["2026-11-17"],
    ],
])("reads publication dates in %s", (_case, html, expected) => {
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual(
        expected,
    );
});

test.each([
    ["November 23, 2026, 5:20 PM EST", "2026-11-23"],
    ["Nov. 23, 2026", "2026-11-23"],
    ["Sept 3, 2026, 09:05", "2026-09-03"],
    ["December 1, 2026 12:00 a.m. GMT", "2026-12-01"],
    ["2026-12-02T11:59:08", "2026-12-02"],
    ["2026-12-02T23:59", "2026-12-02"],
])("keeps the written calendar day of the page date %s", (raw, value) => {
    expect(publicationTag(raw)).toEqual([
        {
            kind: "publication",
            value,
            precision: "day",
            origin: {
                kind: "metadata",
                label: "article:published_time",
                raw,
            },
        },
    ]);
});

test("a page date with a time zone offset stays an instant", () => {
    expect(publicationTag("2026-12-02T11:59:08-05:00")).toMatchObject([
        { value: "2026-12-02T11:59:08-05:00", precision: "instant" },
    ]);
});

test.each([
    "February 30, 2026",
    "February 30, 2026, 5:20 PM EST",
    "November 23, 2026, 25:00",
    "November 23, 2026, 13:00 PM",
    "2026-02-30T11:59:08",
    "2026-12-02T25:00:00",
    "03/04/2026",
    "23 November 2026",
    "Published November 23, 2026",
    "November 23, 2026 was a busy day",
    "Novem 23, 2026",
])("refuses the unclear or impossible page date %s", (raw) => {
    expect(publicationTag(raw)).toEqual([]);
});

test.each([
    "publisheddate",
    "PublishedDate",
])("reads the publication date a page declares in meta name %s", (name) => {
    const raw = "November 23, 2026, 5:20 PM EST";

    expect(
        htmlPublicationEvidence(`<meta name="${name}" content="${raw}">`),
    ).toEqual([
        {
            kind: "publication",
            value: "2026-11-23",
            precision: "day",
            origin: { kind: "metadata", label: "publisheddate", raw },
        },
    ]);
});

const jsonLd = (node: unknown) =>
    `<script type="application/ld+json">${JSON.stringify(node)}</script>`;

test.each([
    "video",
    "audio",
])("an article's embedded %s does not date the article", (property) => {
    const html = jsonLd({
        "@type": "NewsArticle",
        datePublished: "2026-11-23",
        [property]: {
            "@type": "MediaObject",
            datePublished: "2026-11-24",
        },
    });

    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-11-23",
    ]);
});

test("a microdata video inside an article does not date the article", () => {
    const html = `<article itemscope itemtype="https://schema.org/NewsArticle">
        <meta itemprop="datePublished" content="2026-11-23">
        <div itemprop="video" itemscope itemtype="https://schema.org/VideoObject">
            <meta itemprop="datePublished" content="2026-11-24">
        </div>
    </article>`;

    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-11-23",
    ]);
});

test.each([
    [
        "JSON-LD",
        jsonLd({ "@type": "VideoObject", datePublished: "2026-11-24" }),
    ],
    [
        "microdata",
        `<div itemscope itemtype="https://schema.org/VideoObject"><meta itemprop="datePublished" content="2026-11-24"></div>`,
    ],
])("a page that is itself a video keeps its %s date", (_form, html) => {
    expect(htmlPublicationEvidence(html).map(({ value }) => value)).toEqual([
        "2026-11-24",
    ]);
});

test.each([
    "2026-11-08T00:00:00.000Z",
    "2026-11-08T00:00:00Z",
    "2026-11-08T00:00+00:00",
])("keeps only the day of the Exa date %s", (raw) => {
    expect(exaPublicationDate(raw, "search")).toEqual({
        kind: "publication",
        value: "2026-11-08",
        precision: "day",
        origin: { kind: "metadata", label: "Exa search publishedDate", raw },
    });
});

test.each([
    "2026-11-08T13:05:00.000Z",
    "2026-11-08T00:00:00.001Z",
    "2026-11-07T19:00:00-05:00",
])("keeps the Exa date %s as an instant", (raw) => {
    expect(exaPublicationDate(raw, "contents")).toMatchObject({
        value: raw,
        precision: "instant",
    });
});

test("a date stored as a midnight instant agrees with the same day observed again", () => {
    const raw = "2026-11-08T00:00:00.000Z";
    const stored = providerDateEvidence(raw, "publication", {
        kind: "metadata",
        label: "Exa search publishedDate",
        raw,
    });
    const observed = exaPublicationDate(raw, "search");
    assert(stored && observed);

    expect(documentDates([stored, observed]).publication).toMatchObject({
        status: "known",
        evidence: [{ precision: "day" }, { precision: "instant" }],
    });
});
