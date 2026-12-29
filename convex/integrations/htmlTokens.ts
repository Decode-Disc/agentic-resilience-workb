import { Tokenizer, type TokenizerCallbacks } from "htmlparser2";

const wantedAttributes = [
    "href",
    "aria-label",
    "alt",
    "property",
    "name",
    "content",
    "type",
    "itemprop",
    "itemscope",
    "itemtype",
    "datetime",
] as const;

export type HtmlAttributeName = (typeof wantedAttributes)[number];

export type HtmlTag = {
    /** In lower case. */
    name: string;
    /** Character references decoded; the first of repeated attributes wins, as in browsers. */
    attribute(name: HtmlAttributeName): string | undefined;
    /** Offset of the first character of the attribute's name in the page. */
    attributeStart(name: HtmlAttributeName): number | undefined;
};

export type HtmlHandlers = {
    openTag(tag: HtmlTag): void;
    closeTag(name: string): void;
    /**
     * One piece of text, by its offsets in the page. `decoded` is set when the piece is a character
     * reference. `heldBy` names the element whose content is text only (a script, a style, a title…).
     */
    text(piece: {
        startOffset: number;
        endOffset: number;
        decoded?: string;
        heldBy?: string;
    }): void;
};

const wanted = new Set<string>(wantedAttributes);
/** Elements whose content HTML reads as text, up to their own closing tag. */
const textContentElements = new Set([
    "script",
    "style",
    "title",
    "textarea",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
]);
/** Inside SVG their content is markup like any other, but its text is still not shown. */
const hiddenInSvg = new Set(["script", "style"]);

/** First closing tag for `name` after `from`, case-insensitive, followed by whitespace, `/` or `>`. */
function findClosingTag(
    source: string,
    from: number,
    name: string,
): { contentEnd: number; afterTag: number } | undefined {
    const endTag = new RegExp(`</${name}(?=[\\s/>])`, "gi");
    endTag.lastIndex = from;
    const match = endTag.exec(source);
    if (!match) return undefined;
    const gt = source.indexOf(">", match.index + 2 + name.length);
    return {
        contentEnd: match.index,
        afterTag: gt === -1 ? source.length : gt + 1,
    };
}

/**
 * Builds one string from many pieces. Added one by one, each piece of a V8 string stays an
 * object of its own: an address of 3 million `&amp;` would hold over 100 MiB.
 */
class PieceJoiner {
    private readonly joined: string[] = [];
    private pieces: string[] = [];

    add(piece: string): void {
        if (this.pieces.push(piece) < 4096) return;
        this.joined.push(this.pieces.join(""));
        this.pieces = [];
    }

    toString(): string {
        return this.joined.join("") + this.pieces.join("");
    }
}

/**
 * The page with each `--!>` replaced by `--->`: browsers end a comment at both, the
 * tokenizer only at the second. The length is the same, so every offset still holds.
 */
function withStandardCommentEnds(html: string): string {
    const page = new PieceJoiner();
    let start = 0;
    for (
        let end = html.indexOf("--!>");
        end !== -1;
        end = html.indexOf("--!>", start)
    ) {
        page.add(html.slice(start, end));
        page.add("--->");
        start = end + 4;
    }
    if (start === 0) return html;
    page.add(html.slice(start));
    return page.toString();
}

/** Reads a page once, in order, without a tree, reporting only the tags and text the consumers need. */
export function readHtmlTokens(html: string, handlers: HtmlHandlers): void {
    const source = withStandardCommentEnds(html);
    let base = 0;
    let svgDepth = 0;
    let heldBy: string | undefined;
    let heldSvgDepth = 0;

    const heldText = (start: number, end: number, by: string) => {
        if (end > start)
            handlers.text({ startOffset: start, endOffset: end, heldBy: by });
    };

    while (base < source.length) {
        const offset = base;
        /** Where a new tokenizer goes on, once this one is paused. */
        let nextBase: number | undefined;
        let name = "";
        let attrs = new Map<string, { value: string; start: number }>();
        /** The attribute being read, when a consumer needs it. */
        let attr:
            | { name: HtmlAttributeName; start: number; value: PieceJoiner }
            | undefined;
        let tokenizer: Tokenizer;

        const emitText = (start: number, end: number, decoded?: string) => {
            if (end <= start) return;
            handlers.text({
                startOffset: offset + start,
                endOffset: offset + end,
                ...(decoded !== undefined ? { decoded } : {}),
                ...(heldBy !== undefined ? { heldBy } : {}),
            });
        };
        const pauseAt = (at: number) => {
            tokenizer.pause();
            nextBase = at;
        };
        const opened = (endIndex: number, selfClosing: boolean) => {
            const own = attrs;
            handlers.openTag({
                name,
                attribute: (wantedName) => own.get(wantedName)?.value,
                attributeStart: (wantedName) => own.get(wantedName)?.start,
            });
            const afterTag = offset + endIndex + 1;
            if (svgDepth === 0 && textContentElements.has(name)) {
                // HTML ignores a slash on these elements: `<script src="a.js"/>` still holds text.
                const closing = findClosingTag(source, afterTag, name);
                if (!closing) {
                    heldText(afterTag, html.length, name);
                    pauseAt(html.length);
                    return;
                }
                heldText(afterTag, closing.contentEnd, name);
                handlers.closeTag(name);
                pauseAt(closing.afterTag);
                return;
            }
            if (name === "svg" && !selfClosing) svgDepth++;
            if (svgDepth > 0 && textContentElements.has(name)) {
                if (
                    heldBy === undefined &&
                    !selfClosing &&
                    hiddenInSvg.has(name)
                ) {
                    heldBy = name;
                    heldSvgDepth = svgDepth;
                }
                // A new tokenizer reads the content as markup; this one would read it as text.
                pauseAt(afterTag);
            }
        };

        const cbs: TokenizerCallbacks = {
            onopentagname(s, e) {
                name = source.slice(offset + s, offset + e).toLowerCase();
                attrs = new Map();
                attr = undefined;
            },
            onattribname(s, e) {
                const n = source.slice(offset + s, offset + e).toLowerCase();
                attr =
                    wanted.has(n) && !attrs.has(n)
                        ? {
                              name: n as HtmlAttributeName,
                              start: offset + s,
                              value: new PieceJoiner(),
                          }
                        : undefined;
            },
            onattribdata(s, e) {
                attr?.value.add(
                    html.slice(offset + s, offset + e).replace(/\r\n?/g, "\n"),
                );
            },
            onattribentity(cp) {
                attr?.value.add(String.fromCodePoint(cp));
            },
            onattribend() {
                if (attr)
                    attrs.set(attr.name, {
                        value: attr.value.toString(),
                        start: attr.start,
                    });
                attr = undefined;
            },
            onopentagend(e) {
                opened(e, false);
            },
            onselfclosingtag(e) {
                opened(e, true);
            },
            onclosetag(s, e) {
                const n = source.slice(offset + s, offset + e).toLowerCase();
                handlers.closeTag(n);
                if (n === "svg" && svgDepth > 0) {
                    svgDepth--;
                    if (heldBy !== undefined && svgDepth < heldSvgDepth)
                        heldBy = undefined;
                } else if (n === heldBy) {
                    heldBy = undefined;
                }
            },
            ontext(s, e) {
                emitText(s, e);
            },
            ontextentity(cp, endIndex) {
                const end = offset + endIndex;
                const amp = source.lastIndexOf("&", end - 2);
                emitText(
                    (amp < 0 ? end - 1 : amp) - offset,
                    endIndex,
                    String.fromCodePoint(cp),
                );
            },
            oncomment() {},
            ondeclaration() {},
            onprocessinginstruction() {},
            oncdata() {},
            onend() {},
        };
        tokenizer = new Tokenizer(
            { xmlMode: false, decodeEntities: true },
            cbs,
        );
        tokenizer.write(source.slice(offset));
        tokenizer.end();
        if (nextBase === undefined) break;
        base = nextBase;
    }
}
