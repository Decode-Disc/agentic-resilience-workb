import { sha256Hex } from "@convex/domain/sourcePassages";
import { MAX_NORMALIZED_ARTIFACT_BYTES } from "@convex/resourcePolicy";

export const SEC_NORMALIZER_VERSION = "sec-html-v1";
export const EXA_NORMALIZER_VERSION = "exa-text-v1";
export const WEB_PAGE_NORMALIZER_VERSION = "web-article-v5";
export const QUALIFICATION_NORMALIZER_VERSION = "qualification-text-v1";

/**
 * The normalizer identity a capture reserves before reading. It names the
 * reading method that serves the source as a whole; the retrieval version
 * records which reader actually answered.
 */
export function captureNormalizerVersion(isSec: boolean): string {
    return `${isSec ? SEC_NORMALIZER_VERSION : WEB_PAGE_NORMALIZER_VERSION}+${QUALIFICATION_NORMALIZER_VERSION}`;
}

export type NormalizedArtifact = {
    normalizedText: string;
    contentHash: string;
    normalizerVersion: string;
    mediaType: "text/plain";
    byteCount: number;
};

export function replaceClosedHtml(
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
