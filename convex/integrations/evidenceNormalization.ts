import {
    type DateEvidence,
    pageDateEvidence,
} from "@convex/domain/documentDates";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { visibleText } from "@convex/domain/visibleText";
import {
    HTML_TOKENIZER_PART_LENGTH,
    MAX_HTML_TAG_ATTRIBUTES,
    MAX_NORMALIZED_ARTIFACT_BYTES,
    MAX_OBSERVED_LINKS_PER_CAPTURE,
    OBSERVED_LINK_ADDRESS_SOURCE_MAX_LENGTH,
    OBSERVED_LINK_LABEL_MAX_CHARACTERS,
    OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH,
} from "@convex/resourcePolicy";
import {
    type DefaultTreeAdapterMap,
    type DefaultTreeAdapterTypes,
    defaultTreeAdapter,
    Parser,
    type Token,
    Tokenizer,
    TokenizerMode,
} from "parse5";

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

/**
 * `parse5`'s tokenizer with two bounds. It stops at the first tag with more than
 * `MAX_HTML_TAG_ATTRIBUTES` attributes, because it compares each new attribute with all
 * previous ones of the tag: the text before that tag is handed on; the tag and what follows
 * it are not. It reads the page in parts and flattens the text still being built after each
 * one, so that a token as long as the page fits in memory.
 */
class BoundedTokenizer extends Tokenizer {
    private overBound = false;
    /** Only receives what `flattenOpenText` reads, so that the read cannot be optimized away. */
    protected lastReadCodeUnit = 0;

    /** Reads the page part by part. False: a tag over the bound stopped it before the end. */
    readWithinBound(html: string): boolean {
        let end = 0;
        do {
            const start = end;
            end += HTML_TOKENIZER_PART_LENGTH;
            this.write(html.slice(start, end), end >= html.length);
            this.flattenOpenText();
        } while (!this.overBound && end < html.length);
        // Hands on the pending text; the tag itself is never emitted.
        if (this.overBound && this.currentToken)
            this.prepareToken(this.currentToken);
        return !this.overBound;
    }

    protected override _leaveAttrName(): void {
        super._leaveAttrName();
        const token = this.currentToken;
        if (
            token &&
            "attrs" in token &&
            token.attrs.length > MAX_HTML_TAG_ATTRIBUTES
        ) {
            this.overBound = true;
            this.pause();
        }
    }

    protected override emitCurrentTagToken(): void {
        if (!this.overBound) super.emitCurrentTagToken();
    }

    /**
     * Required for memory, although it changes no value. `parse5` appends to its strings one
     * character at a time, and V8 keeps every piece as a separate object until a character
     * of the string is read: without this read, one 16 MiB attribute, comment or text run
     * holds over 1 GiB. Every string of the open token is read, those of its already
     * complete attributes included, since the token retains them until it ends.
     */
    private flattenOpenText(): void {
        const token = this.currentToken;
        for (const holder of [
            this.currentCharacterToken,
            this.currentAttr,
            token,
            ...(token && "attrs" in token ? token.attrs : []),
        ]) {
            for (const value of Object.values(holder ?? {})) {
                if (typeof value === "string")
                    this.lastReadCodeUnit = value.charCodeAt(0);
            }
        }
    }
}

/** Elements whose content is text. The tokenizer alone does not know it: the tree builder normally tells it. */
const textContentStates = new Map([
    ["script", TokenizerMode.SCRIPT_DATA],
    ["style", TokenizerMode.RAWTEXT],
    ["iframe", TokenizerMode.RAWTEXT],
    ["noembed", TokenizerMode.RAWTEXT],
    ["noframes", TokenizerMode.RAWTEXT],
    ["xmp", TokenizerMode.RAWTEXT],
    ["textarea", TokenizerMode.RCDATA],
    ["title", TokenizerMode.RCDATA],
]);

/**
 * The `parse5` DOM parse, run on the bounded tokenizer so that exactly the tags it
 * reads are checked. Undefined: a tag is over the attribute bound.
 */
function parseWithinBound(html: string) {
    const parser = new Parser<DefaultTreeAdapterMap>();
    const tokenizer = new BoundedTokenizer(parser.options, parser);
    parser.tokenizer = tokenizer;
    return tokenizer.readWithinBound(html) ? parser.document : undefined;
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

    const page = parseWithinBound(html);
    if (!page) return evidence;

    type MicrodataScope = "page" | "list" | "listed_item";
    const pending: Array<[DefaultTreeAdapterTypes.ChildNode, MicrodataScope]> =
        page.childNodes.map((node) => [node, "page"]);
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

/** A representation without one of these is plain text, such as Exa Contents or a frozen document. */
const htmlMarker = /<(?:!doctype\s+html|html|head|body|a)[\s/>]/i;
const bareAddress = /https:\/\/[^\s<>"'\])]+/gi;
/** The literal attribute from its name on; parse5 ends its location early when the next attribute touches it. */
const literalHrefAttribute = /href(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/iy;
/** Tags that do not separate the words of a link label. */
const inlineElements = new Set([
    "abbr",
    "b",
    "code",
    "em",
    "font",
    "i",
    "mark",
    "nobr",
    "small",
    "span",
    "strong",
    "sub",
    "sup",
    "time",
    "u",
    "wbr",
]);

/** The visible text at the beginning of one run of text or attribute value of a link. */
function labelText(raw: string): string {
    return visibleText(
        raw
            .slice(0, OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH)
            // The cut may leave the first half of a character in two units.
            .replace(/[\uD800-\uDBFF]$/, ""),
    );
}

/** One link as written: its address, the label the page shows for it and where its literal source sits. */
type LinkOccurrence = {
    address: string;
    label: string;
    startOffset: number;
    endOffset: number;
};

/**
 * Reads the `a` links of an HTML page and hands every run of text outside them to
 * `readText` by its offsets. A tag over the attribute bound ends the reading there.
 */
function readHtmlLinks(
    html: string,
    record: (link: LinkOccurrence) => void,
    readText: (startOffset: number, endOffset: number) => void,
): void {
    let open:
        | {
              address: string;
              text: string;
              ariaLabel: string;
              imageAlt: string;
              startOffset: number;
              endOffset: number;
          }
        | undefined;
    let hiddenElement: string | undefined;
    let svgDepth = 0;
    let run: { startOffset: number; endOffset: number } | undefined;

    const flushRun = () => {
        if (run) readText(run.startOffset, run.endOffset);
        run = undefined;
    };
    const closeLink = () => {
        if (!open) return;
        record({
            address: open.address,
            label:
                [open.text.trim(), open.ariaLabel, open.imageAlt].find(
                    Boolean,
                ) ?? "",
            startOffset: open.startOffset,
            endOffset: open.endOffset,
        });
        open = undefined;
    };
    const appendToLabel = (chars: string) => {
        // A code point is at most two code units: beyond this the label is already full.
        if (!open || open.text.length > 2 * OBSERVED_LINK_LABEL_MAX_CHARACTERS)
            return;
        // Only the new characters are normalized; one space joins them to the label.
        const added = labelText(chars);
        open.text +=
            open.text === "" || open.text.endsWith(" ")
                ? added.trimStart()
                : added;
    };
    const readCharacters = (token: Token.CharacterToken) => {
        if (hiddenElement || !token.location) return;
        if (open) return appendToLabel(token.chars);
        run ??= { ...token.location };
        run.endOffset = token.location.endOffset;
    };

    const tokenizer = new BoundedTokenizer(
        { sourceCodeLocationInfo: true },
        {
            onStartTag(token) {
                flushRun();
                const name = token.tagName;
                const attribute = (wanted: string) =>
                    token.attrs.find((attr) => attr.name === wanted)?.value;
                if (name === "svg" && !token.selfClosing) svgDepth += 1;
                // Without a tree builder, the tokenizer is told here that an element holds
                // text. Inside SVG these elements hold markup, yet `style` and `script`
                // text is still not a label.
                const textState =
                    svgDepth === 0 ? textContentStates.get(name) : undefined;
                if (textState !== undefined) {
                    tokenizer.state = textState;
                    tokenizer.lastStartTagName = name;
                }
                if (
                    textState !== undefined ||
                    ((name === "style" || name === "script") &&
                        !token.selfClosing)
                )
                    hiddenElement = name;
                if (name === "a") {
                    closeLink();
                    const address = attribute("href");
                    const location = token.location?.attrs?.href;
                    if (address === undefined || !location) return;
                    literalHrefAttribute.lastIndex = location.startOffset;
                    if (!literalHrefAttribute.test(html)) return;
                    open = {
                        address,
                        text: "",
                        ariaLabel: labelText(
                            attribute("aria-label") ?? "",
                        ).trim(),
                        imageAlt: "",
                        startOffset: location.startOffset,
                        endOffset: literalHrefAttribute.lastIndex,
                    };
                    return;
                }
                if (open && name === "img")
                    open.imageAlt ||= labelText(attribute("alt") ?? "").trim();
                if (!inlineElements.has(name)) appendToLabel(" ");
            },
            onEndTag(token) {
                flushRun();
                const name = token.tagName;
                if (name === "svg" && svgDepth > 0) svgDepth -= 1;
                if (name === hiddenElement || name === "svg")
                    hiddenElement = undefined;
                if (name === "a") closeLink();
                else if (!inlineElements.has(name)) appendToLabel(" ");
            },
            onCharacter: readCharacters,
            onWhitespaceCharacter: readCharacters,
            onNullCharacter: () => {},
            onComment: flushRun,
            onDoctype: flushRun,
            onEof: () => {},
        },
    );
    tokenizer.readWithinBound(html);
    // The end of the reading, whether the page ended or a tag over the bound stopped it.
    flushRun();
    closeLink();
}

/**
 * Retains the page links of the acquired representation; resolution grants no retrieval authority.
 * HTML yields its `a` links and the addresses written in its text, never its assets; plain text
 * yields the addresses written in it. Addresses carry no fragment and never name the current page.
 */
export function extractObservedDestinations(
    representation: string,
    baseUrl: string,
) {
    const representationHash = sha256Hex(representation);
    let currentDocument: URL;
    try {
        currentDocument = new URL(baseUrl);
    } catch {
        return [];
    }
    currentDocument.hash = "";
    const kept = new Map<
        string,
        {
            url: string;
            label?: string;
            originText: string;
            startOffset: number;
            representationHash: string;
        }
    >();

    const record = (link: LinkOccurrence) => {
        if (link.address.length > OBSERVED_LINK_ADDRESS_SOURCE_MAX_LENGTH)
            return;
        let url: URL;
        try {
            url = new URL(link.address, baseUrl);
        } catch {
            return;
        }
        url.hash = "";
        if (
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            (url.port && url.port !== "443") ||
            url.href.length > 2048 ||
            url.href === currentDocument.href
        )
            return;
        const label = Array.from(link.label)
            .slice(0, OBSERVED_LINK_LABEL_MAX_CHARACTERS)
            .join("")
            .trimEnd();
        const known = kept.get(url.href);
        if (known) {
            if (!known.label && label) known.label = label;
            return;
        }
        if (kept.size === MAX_OBSERVED_LINKS_PER_CAPTURE) return;
        kept.set(url.href, {
            url: url.href,
            ...(label ? { label } : {}),
            originText: Array.from(
                representation.slice(
                    link.startOffset,
                    Math.min(link.endOffset, link.startOffset + 256),
                ),
            )
                .slice(0, 128)
                .join(""),
            startOffset: link.startOffset,
            representationHash,
        });
    };
    const readText = (startOffset: number, endOffset: number) => {
        for (const match of representation
            .slice(startOffset, endOffset)
            .matchAll(bareAddress)) {
            const start = startOffset + match.index;
            record({
                address: match[0].replaceAll("&amp;", "&"),
                label: "",
                startOffset: start,
                endOffset: start + match[0].length,
            });
        }
    };

    if (htmlMarker.test(representation))
        readHtmlLinks(representation, record, readText);
    else readText(0, representation.length);
    return [...kept.values()];
}
