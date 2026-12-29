import { sha256Hex } from "@convex/domain/sourcePassages";
import { visibleText } from "@convex/domain/visibleText";
import {
    BoundedTokenizer,
    textContentStates,
} from "@convex/integrations/boundedHtmlTokenizer";
import {
    MAX_OBSERVED_LINKS_PER_CAPTURE,
    OBSERVED_LINK_ADDRESS_SOURCE_MAX_LENGTH,
    OBSERVED_LINK_LABEL_MAX_CHARACTERS,
    OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH,
} from "@convex/resourcePolicy";
import type { Token } from "parse5";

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
