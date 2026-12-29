import { sha256Hex } from "@convex/domain/sourcePassages";
import { visibleText } from "@convex/domain/visibleText";
import { readHtmlTokens } from "@convex/integrations/htmlTokens";
import {
    MAX_OBSERVED_LINKS_PER_CAPTURE,
    OBSERVED_LINK_ADDRESS_SOURCE_MAX_LENGTH,
    OBSERVED_LINK_LABEL_MAX_CHARACTERS,
    OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH,
} from "@convex/resourcePolicy";

/** A representation without one of these is plain text, such as Exa Contents or a frozen document. */
const htmlMarker = /<(?:!doctype\s+html|html|head|body|a)[\s/>]/i;
const bareAddress = /https:\/\/[^\s<>"'\])]+/gi;
/** The literal attribute from its name on, up to the value's quote, whitespace or `>`. */
const literalHrefAttribute = /href(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/iy;
/** HTML blanks separate a label's parts; the source bound applies to each part. */
const labelParts = /[\t\n\f\r ]+|[^\t\n\f\r ]+/g;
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
 * `readText` by its offsets.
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
    /** Appends one part and reports whether the label can take more. */
    const appendToLabel = (chars: string): boolean => {
        // A code point is at most two code units: beyond this the label is already full.
        if (!open || open.text.length > 2 * OBSERVED_LINK_LABEL_MAX_CHARACTERS)
            return false;
        // Only the new characters are normalized; one space joins them to the label.
        // Browsers drop the NUL characters of a page's text.
        const added = labelText(
            chars
                .slice(0, OBSERVED_LINK_LABEL_SOURCE_MAX_LENGTH)
                .replaceAll("\0", ""),
        );
        open.text +=
            open.text === "" || open.text.endsWith(" ")
                ? added.trimStart()
                : added;
        return open.text.length <= 2 * OBSERVED_LINK_LABEL_MAX_CHARACTERS;
    };
    const appendText = (chars: string) => {
        labelParts.lastIndex = 0;
        for (
            let part = labelParts.exec(chars);
            part !== null && appendToLabel(part[0]);
            part = labelParts.exec(chars)
        );
    };

    readHtmlTokens(html, {
        openTag(tag) {
            flushRun();
            const name = tag.name;
            if (name === "a") {
                closeLink();
                const address = tag.attribute("href");
                const startOffset = tag.attributeStart("href");
                if (address === undefined || startOffset === undefined) return;
                literalHrefAttribute.lastIndex = startOffset;
                if (!literalHrefAttribute.test(html)) return;
                open = {
                    address,
                    text: "",
                    ariaLabel: labelText(
                        tag.attribute("aria-label") ?? "",
                    ).trim(),
                    imageAlt: "",
                    startOffset,
                    endOffset: literalHrefAttribute.lastIndex,
                };
                return;
            }
            if (open && name === "img")
                open.imageAlt ||= labelText(tag.attribute("alt") ?? "").trim();
            if (!inlineElements.has(name)) appendToLabel(" ");
        },
        closeTag(name) {
            flushRun();
            if (name === "a") closeLink();
            else if (!inlineElements.has(name)) appendToLabel(" ");
        },
        text({ startOffset, endOffset, decoded, heldBy }) {
            if (heldBy) return;
            if (open)
                return appendText(
                    decoded ?? html.slice(startOffset, endOffset),
                );
            // Something other than text, such as a comment, sits in a gap and ends the run.
            if (run && startOffset > run.endOffset) flushRun();
            run ??= { startOffset, endOffset };
            run.endOffset = endOffset;
        },
    });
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
