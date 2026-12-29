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
/** htmlparser2 10.1.0 reads what follows these as raw text; none is a raw-text element. */
const misreadAsTextContent = new Set(["tmp", "xitle", "xextarea"]);

/** First closing tag for `name` after `from`, case-insensitive, followed by HTML blank, `/` or `>`. */
function findClosingTag(
    source: string,
    from: number,
    name: string,
): { contentEnd: number; afterTag: number } | undefined {
    const endTag = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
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

/** Adds the attribute data with CRLF and lone CR normalized, without copying the whole value. */
function appendNormalizedAttribute(joiner: PieceJoiner, value: string): void {
    let start = 0;
    for (
        let cr = value.indexOf("\r");
        cr !== -1;
        cr = value.indexOf("\r", start)
    ) {
        if (cr > start) joiner.add(value.slice(start, cr));
        joiner.add("\n");
        start = cr + (value.charCodeAt(cr + 1) === 10 ? 2 : 1);
    }
    if (start === 0) {
        joiner.add(value);
        return;
    }
    if (start < value.length) joiner.add(value.slice(start));
}

/**
 * The page with each `--!>` replaced by `--->`: browsers end a comment at both, the
 * tokenizer only at the second. A `!>` that opens a comment (`<!--!>`, `<!---!>`) stays.
 * The length is the same, so every offset still holds.
 */
function withStandardCommentEnds(html: string): string {
    const page = new PieceJoiner();
    let start = 0;
    for (
        let end = html.indexOf("--!>");
        end !== -1;
        end = html.indexOf("--!>", start)
    ) {
        const openedComment =
            (end >= 2 && html.startsWith("<!--", end - 2)) ||
            (end >= 3 && html.startsWith("<!---", end - 3));
        if (end > start) page.add(html.slice(start, end));
        page.add(openedComment ? html.slice(end, end + 4) : "--->");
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
            } else if (misreadAsTextContent.has(name)) {
                // Restart before htmlparser2's raw-text state consumes the rest of the page.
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
                if (attr)
                    appendNormalizedAttribute(
                        attr.value,
                        html.slice(offset + s, offset + e),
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
                const raw = source.slice(offset + s, offset + e).toLowerCase();
                const slash = raw.indexOf("/");
                const n = slash === -1 ? raw : raw.slice(0, slash);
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
