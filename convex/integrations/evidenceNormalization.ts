import {
    type DateEvidence,
    pageDateEvidence,
} from "@convex/domain/documentDates";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { MAX_NORMALIZED_ARTIFACT_BYTES } from "@convex/resourcePolicy";
import {
    type DefaultTreeAdapterTypes,
    defaultTreeAdapter,
    parse,
} from "parse5";

export const SEC_NORMALIZER_VERSION = "sec-html-v1";
export const EXA_NORMALIZER_VERSION = "exa-text-v1";
export const WEB_PAGE_NORMALIZER_VERSION = "web-article-v1";
export const PDF_NORMALIZER_VERSION = "pdf-fixture-v1";
export const QUALIFICATION_NORMALIZER_VERSION = "qualification-text-v1";

/**
 * The normalizer identity a capture reserves before reading. It names the
 * reading method that serves the source as a whole; the retrieval version
 * records which reader actually answered.
 */
export function captureNormalizerVersion(isSec: boolean): string {
    return `${isSec ? SEC_NORMALIZER_VERSION : WEB_PAGE_NORMALIZER_VERSION}+${QUALIFICATION_NORMALIZER_VERSION}`;
}

const publicationMetaLabels = new Map([
    ["article:published_time", "article:published_time"],
    ["dcterms.issued", "dcterms.issued"],
    ["dc.issued", "DC.issued"],
    ["publisheddate", "publisheddate"],
]);

/** schema.org properties whose values are other documents (listed items, posts, parts, reviews, comments, embedded media). */
const containedDocumentProperties = new Set([
    "itemListElement",
    "blogPost",
    "blogPosts",
    "hasPart",
    "review",
    "reviews",
    "comment",
    "video",
    "audio",
]);

/**
 * Walks a JSON-LD payload and yields the page's own nodes, skipping documents
 * contained in the page (listed items, related posts, reviews, comments, media).
 * `topLevel` marks nodes reached from the root through arrays or `@graph`.
 */
export function* pageJsonLdNodes(
    text: string,
): Generator<{ node: Record<string, unknown>; topLevel: boolean }> {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return;
    }

    const pending: Array<{ value: unknown; topLevel: boolean }> = [
        { value: data, topLevel: true },
    ];
    while (pending.length > 0) {
        const next = pending.pop();
        if (!next) continue;
        if (Array.isArray(next.value)) {
            for (let index = next.value.length - 1; index >= 0; index--) {
                pending.push({
                    value: next.value[index],
                    topLevel: next.topLevel,
                });
            }
        } else if (next.value && typeof next.value === "object") {
            const node = next.value as Record<string, unknown>;
            yield { node, topLevel: next.topLevel };
            const entries = Object.entries(node);
            for (let index = entries.length - 1; index >= 0; index--) {
                const entry = entries[index];
                if (!entry || containedDocumentProperties.has(entry[0]))
                    continue;
                pending.push({
                    value: entry[1],
                    topLevel: entry[0] === "@graph" && next.topLevel,
                });
            }
        }
    }
}

function* jsonLdPublicationDates(text: string): Generator<string> {
    for (const { node } of pageJsonLdNodes(text)) {
        if (typeof node.datePublished === "string") yield node.datePublished;
    }
}

/** Reads explicit publication tags from the fetched HTML, including body metadata. */
export function htmlPublicationEvidence(html: string): DateEvidence[] {
    const evidence: DateEvidence[] = [];
    const record = (label: string, raw: string | undefined) => {
        if (raw === undefined) return;
        const date = pageDateEvidence(raw.trim(), "publication", {
            kind: "metadata",
            label,
            raw,
        });
        if (date) evidence.push(date);
    };

    type MicrodataScope = "page" | "list" | "listed_item";
    const pending: Array<[DefaultTreeAdapterTypes.ChildNode, MicrodataScope]> =
        parse(html).childNodes.map((node) => [node, "page"]);
    pending.reverse();
    for (let next = pending.pop(); next; next = pending.pop()) {
        const [node, inheritedScope] = next;
        if (!defaultTreeAdapter.isElementNode(node)) continue;

        const attribute = (name: string) =>
            node.attrs.find((attr) => attr.name === name)?.value;
        let scope = inheritedScope;
        if (attribute("itemscope") !== undefined) {
            if (
                scope === "list" ||
                (attribute("itemprop") ?? "")
                    .split(/\s+/)
                    .some((name) => containedDocumentProperties.has(name))
            )
                scope = "listed_item";
            if (
                scope === "page" &&
                /(?:^|\s)https?:\/\/schema\.org\/ItemList(?:\s|$)/.test(
                    attribute("itemtype") ?? "",
                )
            ) {
                scope = "list";
            }
        }
        // Template contents live in a separate, inert fragment.
        for (let index = node.childNodes.length - 1; index >= 0; index--) {
            const child = node.childNodes[index];
            if (child) pending.push([child, scope]);
        }
        if (node.tagName === "meta") {
            const label =
                publicationMetaLabels.get(
                    attribute("property")?.toLowerCase() ?? "",
                ) ??
                publicationMetaLabels.get(
                    attribute("name")?.toLowerCase() ?? "",
                );
            if (label) record(label, attribute("content"));
        }
        if (
            node.tagName === "script" &&
            attribute("type")?.trim().toLowerCase() === "application/ld+json"
        ) {
            const text = node.childNodes
                .filter(defaultTreeAdapter.isTextNode)
                .map((child) => child.value)
                .join("");
            for (const raw of jsonLdPublicationDates(text)) {
                record("JSON-LD datePublished", raw);
            }
        }
        if (
            scope !== "listed_item" &&
            attribute("itemprop") === "datePublished"
        ) {
            record(
                "itemprop=datePublished",
                attribute("content") ?? attribute("datetime"),
            );
        }
    }
    return evidence;
}

export type NormalizedArtifact = {
    normalizedText: string;
    contentHash: string;
    normalizerVersion: string;
    mediaType: "text/plain";
    byteCount: number;
    normalizedPages?: ReadonlyArray<{
        pageNumber: number;
        text: string;
        headingPath?: string[];
    }>;
};

function replaceClosedHtml(
    text: string,
    open: RegExp,
    close: RegExp,
    heading?: string,
): string {
    let cursor = 0;
    const chunks: string[] = [];
    for (let opening = open.exec(text); opening; opening = open.exec(text)) {
        let contentStart = open.lastIndex;
        if (heading) {
            const openingEnd = text.indexOf(">", contentStart);
            if (openingEnd === -1) break;
            contentStart = openingEnd + 1;
        }
        close.lastIndex = contentStart;
        const closing = close.exec(text);
        // A later opener cannot match once the remaining text has no closer.
        if (!closing) break;
        chunks.push(text.slice(cursor, opening.index));
        if (heading)
            chunks.push(
                `\n\n${heading} ${text.slice(contentStart, closing.index)}\n\n`,
            );
        cursor = open.lastIndex = close.lastIndex;
    }
    if (cursor === 0) return text;
    chunks.push(text.slice(cursor));
    return chunks.join("");
}

/**
 * Normalizes raw SEC filing HTML into a clean, deterministic, UTF-8 text representation.
 * - Strips script, style, noscript, svg, canvas, and comment elements.
 * - Converts headings (h1-h6) to `# Heading` format for hierarchical structure.
 * - Formats paragraphs, list items, and table cells cleanly.
 * - Unescapes HTML entities.
 * - Enforces the 16 MiB normalized limit.
 */
export function normalizeSecHtml(
    rawHtml: string,
    options: { maxBytes?: number; normalizerVersion?: string } = {},
): NormalizedArtifact {
    const maxBytes = options.maxBytes ?? MAX_NORMALIZED_ARTIFACT_BYTES;
    const normalizerVersion =
        options.normalizerVersion ?? SEC_NORMALIZER_VERSION;

    let text = replaceClosedHtml(rawHtml, /<!--/g, /-->/g);
    text = replaceClosedHtml(text, /<script\b/gi, /<\/script>/gi);
    text = replaceClosedHtml(text, /<style\b/gi, /<\/style>/gi);
    text = replaceClosedHtml(text, /<noscript\b/gi, /<\/noscript>/gi);
    text = replaceClosedHtml(text, /<svg\b/gi, /<\/svg>/gi);

    text = replaceClosedHtml(text, /<h1\b/gi, /<\/h1>/gi, "#");
    text = replaceClosedHtml(text, /<h2\b/gi, /<\/h2>/gi, "##");
    text = replaceClosedHtml(text, /<h3\b/gi, /<\/h3>/gi, "###");
    text = replaceClosedHtml(text, /<h[4-6]\b/gi, /<\/h[4-6]>/gi, "###");

    // 3. Block elements to newlines
    text = text.replace(/<br\s*\/?>/gi, "\n");
    text = text.replace(
        /<\/(p|div|tr|li|blockquote|section|article)>/gi,
        "\n\n",
    );
    text = text.replace(/<\/(td|th)>/gi, " | ");

    // The unclosed suffix cannot contain a tag, and scanning each "<" in it
    // for a missing ">" would revisit the same suffix.
    const lastTagEnd = text.lastIndexOf(">") + 1;
    text =
        text.slice(0, lastTagEnd).replace(/<[^>]+>/g, " ") +
        text.slice(lastTagEnd);

    // 5. Decode common HTML entities
    text = text
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&mdash;/gi, "—")
        .replace(/&ndash;/gi, "–")
        .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)));

    // Match trailing whitespace from the preceding non-space to scan each run once.
    const normalizedText = text
        .replace(/[ \t]{2,}|\t/g, " ")
        .trim()
        .replace(/(?<=\n)[^\S\n]+|(\S)[^\S\n]+(?=\n)/g, "$1")
        .replace(/\n{3,}/g, "\n\n");

    // Check byte limit
    const encoder = new TextEncoder();
    const encoded = encoder.encode(normalizedText);

    if (encoded.byteLength > maxBytes) {
        throw new Error(
            `Normalized SEC HTML byte size ${encoded.byteLength} exceeds limit of ${maxBytes} bytes`,
        );
    }

    const contentHash = sha256Hex(encoded);

    return {
        normalizedText,
        contentHash,
        normalizerVersion,
        mediaType: "text/plain",
        byteCount: encoded.byteLength,
    };
}

function stripControlCharacters(input: string): string {
    return input.replace(
        // biome-ignore lint/suspicious/noControlCharactersInRegex: sanitize control chars in raw documents
        /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g,
        "",
    );
}

/**
 * Normalizes raw Exa text into a clean, deterministic UTF-8 text representation.
 * Cleans control characters, standardizes line breaks, and bounds to 16 MiB.
 */
export function normalizeExaText(
    rawText: string,
    options: { maxBytes?: number; normalizerVersion?: string } = {},
): NormalizedArtifact {
    const maxBytes = options.maxBytes ?? MAX_NORMALIZED_ARTIFACT_BYTES;
    const normalizerVersion =
        options.normalizerVersion ?? EXA_NORMALIZER_VERSION;

    const text = stripControlCharacters(
        rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
    );

    const lines = text
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " ").trim());

    const resultLines: string[] = [];
    let consecutiveBlanks = 0;

    for (const line of lines) {
        if (line.length === 0) {
            consecutiveBlanks += 1;
            if (consecutiveBlanks <= 1 && resultLines.length > 0) {
                resultLines.push("");
            }
        } else {
            consecutiveBlanks = 0;
            resultLines.push(line);
        }
    }

    const normalizedText = resultLines.join("\n").trim();

    const encoder = new TextEncoder();
    const encoded = encoder.encode(normalizedText);

    if (encoded.byteLength > maxBytes) {
        throw new Error(
            `Normalized Exa text byte size ${encoded.byteLength} exceeds limit of ${maxBytes} bytes`,
        );
    }

    const contentHash = sha256Hex(encoded);

    return {
        normalizedText,
        contentHash,
        normalizerVersion,
        mediaType: "text/plain",
        byteCount: encoded.byteLength,
    };
}

/** Removes embedded image bytes while retaining captions in a captured text representation. */
export function normalizeQualificationText(
    rawText: string,
): NormalizedArtifact {
    const text = rawText
        .replace(/!\[([^\]]*)\]\(data:image\/[^)]+\)/gi, "$1")
        .replace(/<img\b[^>]*>/gi, (tag) => {
            const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(tag);
            return alt?.[1] ?? "";
        })
        .replace(
            /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi,
            "[embedded image omitted]",
        );
    return normalizeExaText(text, {
        normalizerVersion: QUALIFICATION_NORMALIZER_VERSION,
    });
}

/**
 * Normalizes PDF pages into a deterministic UTF-8 text representation separated by form-feed (`\f\n`).
 */
export function normalizePdfPages(
    pages: ReadonlyArray<{
        pageNumber: number;
        text: string;
        headingPath?: string[];
    }>,
    options: { maxBytes?: number; normalizerVersion?: string } = {},
): NormalizedArtifact {
    const maxBytes = options.maxBytes ?? MAX_NORMALIZED_ARTIFACT_BYTES;
    const normalizerVersion =
        options.normalizerVersion ?? PDF_NORMALIZER_VERSION;

    if (pages.length === 0) {
        throw new Error("PDF page normalization requires at least one page");
    }

    const normalizedPages: Array<{
        pageNumber: number;
        text: string;
        headingPath?: string[];
    }> = [];

    for (let index = 0; index < pages.length; index += 1) {
        const page = pages[index];
        if (!page || page.pageNumber !== index + 1) {
            throw new Error(
                `Invalid PDF page numbers: page at index ${index} has pageNumber ${page?.pageNumber}, expected ${index + 1}`,
            );
        }

        const text = stripControlCharacters(
            page.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
        );

        const lines = text
            .split("\n")
            .map((line) => line.replace(/[ \t]+/g, " ").trim());

        const resultLines: string[] = [];
        let consecutiveBlanks = 0;

        for (const line of lines) {
            if (line.length === 0) {
                consecutiveBlanks += 1;
                if (consecutiveBlanks <= 1 && resultLines.length > 0) {
                    resultLines.push("");
                }
            } else {
                consecutiveBlanks = 0;
                resultLines.push(line);
            }
        }

        const normalizedPageText = resultLines.join("\n").trim();
        normalizedPages.push({
            pageNumber: page.pageNumber,
            text: normalizedPageText,
            headingPath: page.headingPath,
        });
    }

    const normalizedText = normalizedPages
        .map((p) => p.text)
        .join("\f\n")
        .trim();

    const encoder = new TextEncoder();
    const encoded = encoder.encode(normalizedText);

    if (encoded.byteLength > maxBytes) {
        throw new Error(
            `Normalized PDF text byte size ${encoded.byteLength} exceeds limit of ${maxBytes} bytes`,
        );
    }

    const contentHash = sha256Hex(encoded);

    return {
        normalizedText,
        normalizedPages,
        contentHash,
        normalizerVersion,
        mediaType: "text/plain",
        byteCount: encoded.byteLength,
    };
}

/** Retains only literal destinations in the acquired representation; resolution grants no retrieval authority. */
export function extractObservedDestinations(
    representation: string,
    baseUrl: string,
) {
    const result: Array<{
        url: string;
        originText: string;
        startOffset: number;
        representationHash: string;
    }> = [];
    const representationHash = sha256Hex(representation);
    const seen = new Set<string>();
    const pattern = /href\s*=\s*(["'])(.*?)\1|https:\/\/[^\s<>"'\])]+/gi;
    for (const match of representation.matchAll(pattern)) {
        const raw = match[2] ?? match[0];
        let url: URL;
        try {
            url = new URL(raw.replaceAll("&amp;", "&"), baseUrl);
        } catch {
            continue;
        }
        if (
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            (url.port && url.port !== "443") ||
            url.href.length > 2048 ||
            seen.has(url.href)
        )
            continue;
        seen.add(url.href);
        result.push({
            url: url.href,
            originText: Array.from(match[0].slice(0, 256))
                .slice(0, 128)
                .join(""),
            startOffset: match.index,
            representationHash,
        });
        if (result.length === 64) break;
    }
    return result;
}
