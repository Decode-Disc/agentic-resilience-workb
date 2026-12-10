import {
    type DateEvidence,
    providerDateEvidence,
} from "@convex/domain/documentDates";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { MAX_NORMALIZED_ARTIFACT_BYTES } from "@convex/resourcePolicy";
import { defaultTreeAdapter, parse } from "parse5";

export const SEC_NORMALIZER_VERSION = "sec-html-v1";
export const EXA_NORMALIZER_VERSION = "exa-text-v1";
export const PDF_NORMALIZER_VERSION = "pdf-fixture-v1";
export const QUALIFICATION_NORMALIZER_VERSION = "qualification-text-v1";

const publicationMetaLabels = new Map([
    ["article:published_time", "article:published_time"],
    ["dcterms.issued", "dcterms.issued"],
    ["dc.issued", "DC.issued"],
]);

function* jsonLdPublicationDates(text: string): Generator<string> {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return;
    }

    const pending = [data];
    while (pending.length > 0) {
        const node = pending.pop();
        if (Array.isArray(node)) {
            for (let index = node.length - 1; index >= 0; index--) {
                pending.push(node[index]);
            }
        } else if (node && typeof node === "object") {
            if (
                "datePublished" in node &&
                typeof node.datePublished === "string"
            ) {
                yield node.datePublished;
            }
            if ("@graph" in node) pending.push(node["@graph"]);
        }
    }
}

/** Reads explicit publication tags from the fetched HTML, including body metadata. */
export function htmlPublicationEvidence(html: string): DateEvidence[] {
    const evidence: DateEvidence[] = [];
    const record = (label: string, raw: string | undefined) => {
        if (raw === undefined) return;
        const date = providerDateEvidence(raw.trim(), "publication", {
            kind: "metadata",
            label,
            raw,
        });
        if (date) evidence.push(date);
    };

    const pending = [...parse(html).childNodes].reverse();
    for (let node = pending.pop(); node; node = pending.pop()) {
        if (!defaultTreeAdapter.isElementNode(node)) continue;

        // Template contents live in a separate, inert fragment.
        for (let index = node.childNodes.length - 1; index >= 0; index--) {
            const child = node.childNodes[index];
            if (child) pending.push(child);
        }
        const attribute = (name: string) =>
            node.attrs.find((attr) => attr.name === name)?.value;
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
        if (attribute("itemprop") === "datePublished") {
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

    // 1. Remove non-content tags and their contents
    let text = rawHtml
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
        .replace(
            /<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi,
            "",
        )
        .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, "");

    // 2. Convert headings to markdown-style markers
    text = text.replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "\n\n# $1\n\n");
    text = text.replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "\n\n## $1\n\n");
    text = text.replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "\n\n### $1\n\n");
    text = text.replace(
        /<h[4-6]\b[^>]*>([\s\S]*?)<\/h[4-6]>/gi,
        "\n\n### $1\n\n",
    );

    // 3. Block elements to newlines
    text = text.replace(/<br\s*\/?>/gi, "\n");
    text = text.replace(
        /<\/(p|div|tr|li|blockquote|section|article)>/gi,
        "\n\n",
    );
    text = text.replace(/<\/(td|th)>/gi, " | ");

    // 4. Strip all remaining HTML tags
    text = text.replace(/<[^>]+>/g, " ");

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

    // 6. Clean up whitespace per line and collapse excessive blank lines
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
