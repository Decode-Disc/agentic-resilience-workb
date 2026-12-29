import { readHtmlTokens } from "@convex/integrations/htmlTokens";
import { expect, test } from "vitest";

type Recorded =
    | {
          kind: "open";
          name: string;
          attrs: Array<[string, string, number]>;
      }
    | { kind: "close"; name: string }
    | {
          kind: "text";
          startOffset: number;
          endOffset: number;
          decoded?: string;
          heldBy?: string;
      };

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

function tokens(html: string): Recorded[] {
    const out: Recorded[] = [];
    readHtmlTokens(html, {
        openTag(tag) {
            const attrs: Array<[string, string, number]> = [];
            for (const name of wantedAttributes) {
                const value = tag.attribute(name);
                const start = tag.attributeStart(name);
                if (value !== undefined && start !== undefined) {
                    attrs.push([name, value, start]);
                }
            }
            out.push({ kind: "open", name: tag.name, attrs });
        },
        closeTag(name) {
            out.push({ kind: "close", name });
        },
        text(piece) {
            out.push({ kind: "text", ...piece });
        },
    });
    return out;
}

function text(
    startOffset: number,
    endOffset: number,
    extra?: { decoded?: string; heldBy?: string },
): Recorded {
    return { kind: "text", startOffset, endOffset, ...extra };
}

function literalFrom(
    html: string,
    from: number,
    literal: string,
    extra?: { decoded?: string; heldBy?: string },
): Recorded {
    const startOffset = html.indexOf(literal, from);
    if (startOffset < 0) throw new Error(`missing literal: ${literal}`);
    return text(startOffset, startOffset + literal.length, extra);
}

function literalText(
    html: string,
    literal: string,
    extra?: { decoded?: string; heldBy?: string },
): Recorded {
    return literalFrom(html, 0, literal, extra);
}

const open = (
    name: string,
    attrs: Array<[string, string, number]> = [],
): Recorded => ({ kind: "open", name, attrs });
const close = (name: string): Recorded => ({ kind: "close", name });

test("tag and attribute names fold to lower case, values support three quoting styles and character references", () => {
    const html =
        '<A HREF="https://x.test/?a=1&amp;b=2" Aria-Label=\'&#x41;&amp;B\' itemscope data-skip="&amp;">';
    expect(tokens(html)).toEqual([
        open("a", [
            ["href", "https://x.test/?a=1&b=2", html.indexOf("HREF")],
            ["aria-label", "A&B", html.indexOf("Aria-Label")],
            ["itemscope", "", html.indexOf("itemscope")],
        ]),
    ]);
});

test("first of repeated attributes wins, and an address query keeps an entity-like name as written", () => {
    const html =
        '<a href="https://x.test/?a=1&copy=2" HREF="second" name=first NAME=second>ok</a>';
    expect(tokens(html)).toEqual([
        open("a", [
            ["href", "https://x.test/?a=1&copy=2", html.indexOf("href")],
            ["name", "first", html.indexOf("name=")],
        ]),
        literalText(html, "ok"),
        close("a"),
    ]);
});

test("attribute values normalize CRLF and lone CR to LF while text offsets stay in the original page", () => {
    const html = "<a href=\"x\r\ny\rz\" alt='a\rb\r\nc'>A\r\n😀&amp;<b>B</b>";
    expect(tokens(html)).toEqual([
        open("a", [
            ["href", "x\ny\nz", html.indexOf("href")],
            ["alt", "a\nb\nc", html.indexOf("alt")],
        ]),
        text(html.indexOf(">") + 1, html.indexOf("&amp;")),
        text(html.indexOf("&amp;"), html.indexOf("&amp;") + "&amp;".length, {
            decoded: "&",
        }),
        open("b"),
        literalText(html, "B"),
        close("b"),
    ]);
    const pieces = tokens(html).filter(
        (piece): piece is Extract<Recorded, { kind: "text" }> =>
            piece.kind === "text",
    );
    expect(
        pieces.map((piece) => html.slice(piece.startOffset, piece.endOffset)),
    ).toEqual(["A\r\n😀", "&amp;", "B"]);
});

test("a comment closed by --!> does not swallow the rest of the page", () => {
    const html = "<!doctype html><!--x--!><a href=1>hi</a>";
    expect(tokens(html)).toEqual([
        open("a", [["href", "1", html.indexOf("href")]]),
        literalText(html, "hi"),
        close("a"),
    ]);
});

test.each([
    "<!--!>",
    "<!---!>",
])("a comment opened by %s stays open until a standard comment end", (opener) => {
    const html = `${opener} <a href="/hidden">h</a> --><a href="/r">x</a>`;
    expect(tokens(html)).toEqual([
        open("a", [["href", "/r", html.indexOf('href="/r"')]]),
        literalText(html, "x"),
        close("a"),
    ]);
});

const textHolding = [
    "script",
    "style",
    "title",
    "textarea",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
];

test.each(
    textHolding,
)("%s outside SVG holds markup as text until its own closing tag in any case", (name) => {
    const html = `<${name}>a <b>&amp;</b></${name.toUpperCase()}>`;
    expect(tokens(html)).toEqual([
        open(name),
        text(html.indexOf("a <b>"), html.lastIndexOf("</"), { heldBy: name }),
        close(name),
    ]);
});

const textElementCases: Array<[string, string, (html: string) => Recorded[]]> =
    [
        [
            "self-closed script",
            '<script type="text/javascript" src="a.js"/><b>after</b></script><i>x</i>',
            (html) => [
                open("script", [
                    ["type", "text/javascript", html.indexOf("type")],
                ]),
                literalFrom(html, html.indexOf(">") + 1, "<b>after</b>", {
                    heldBy: "script",
                }),
                close("script"),
                open("i"),
                literalFrom(html, html.lastIndexOf("<i>"), "x"),
                close("i"),
            ],
        ],
        [
            "self-closed title",
            "<title/><b>tail</b>",
            (html) => [
                open("title"),
                text(html.indexOf(">") + 1, html.length, { heldBy: "title" }),
            ],
        ],
        [
            "unclosed iframe",
            "<iframe>a<b>c</b>",
            (html) => [
                open("iframe"),
                text(html.indexOf(">") + 1, html.length, { heldBy: "iframe" }),
            ],
        ],
        [
            "closing tag with whitespace",
            "<iframe>x</iframe >tail",
            (html) => [
                open("iframe"),
                literalFrom(html, html.indexOf(">") + 1, "x", {
                    heldBy: "iframe",
                }),
                close("iframe"),
                literalFrom(
                    html,
                    html.indexOf("</iframe >") + "</iframe >".length,
                    "tail",
                ),
            ],
        ],
        [
            "closing tag with slash",
            "<iframe>x</iframe/>tail",
            (html) => [
                open("iframe"),
                literalFrom(html, html.indexOf(">") + 1, "x", {
                    heldBy: "iframe",
                }),
                close("iframe"),
                literalFrom(
                    html,
                    html.indexOf("</iframe/>") + "</iframe/>".length,
                    "tail",
                ),
            ],
        ],
        [
            "uppercase closing tag",
            "<script>x</SCRIPT >tail",
            (html) => [
                open("script"),
                literalFrom(html, html.indexOf(">") + 1, "x", {
                    heldBy: "script",
                }),
                close("script"),
                literalFrom(
                    html,
                    html.indexOf("</SCRIPT >") + "</SCRIPT >".length,
                    "tail",
                ),
            ],
        ],
    ];

test.each(
    textElementCases,
)("outside SVG text elements handle %s as HTML does", (_label, html, expected) => {
    expect(tokens(html)).toEqual(expected(html));
});

test("inside SVG, style and script report tags and hold their text until the element or SVG closes", () => {
    const html = "<svg><script><b>x</b></script><style>y</style>z</svg>";
    expect(tokens(html)).toEqual([
        open("svg"),
        open("script"),
        open("b"),
        literalText(html, "x", { heldBy: "script" }),
        close("b"),
        close("script"),
        open("style"),
        text(
            html.indexOf("<style>") + "<style>".length,
            html.indexOf("</style>"),
            { heldBy: "style" },
        ),
        close("style"),
        literalText(html, "z"),
        close("svg"),
    ]);
});

test("inside SVG, self-closed style and script hold nothing, and title text has no heldBy", () => {
    const html = "<svg><style/><script/>a<title><b>b</b></title></svg>";
    expect(tokens(html)).toEqual([
        open("svg"),
        open("style"),
        open("script"),
        literalText(html, "a"),
        open("title"),
        open("b"),
        text(html.indexOf(">b<") + 1, html.indexOf(">b<") + 2),
        close("b"),
        close("title"),
        close("svg"),
    ]);
});

test("nested svg keeps heldBy active until its own svg closes", () => {
    const html = "<svg><style>a<svg>b</svg>c</style>d</svg>e";
    expect(tokens(html)).toEqual([
        open("svg"),
        open("style"),
        literalText(html, "a", { heldBy: "style" }),
        open("svg"),
        literalText(html, "b", { heldBy: "style" }),
        close("svg"),
        literalText(html, "c", { heldBy: "style" }),
        close("style"),
        literalText(html, "d"),
        close("svg"),
        text(html.length - 1, html.length),
    ]);
});

test("held style text stops at the SVG end when the style element is unclosed", () => {
    const html = "<svg><style>a<svg>b</svg>c</svg>d";
    expect(tokens(html)).toEqual([
        open("svg"),
        open("style"),
        literalText(html, "a", { heldBy: "style" }),
        open("svg"),
        literalText(html, "b", { heldBy: "style" }),
        close("svg"),
        literalText(html, "c", { heldBy: "style" }),
        close("svg"),
        text(html.length - 1, html.length),
    ]);
});

test("comments, doctypes, processing instructions and CDATA report nothing", () => {
    const html =
        '<!doctype html><?php echo 1 ?><![CDATA[<a href="x">]]><!-- c -->ok';
    expect(tokens(html)).toEqual([literalText(html, "ok")]);
});

// Quadratic work on 2 MiB takes minutes: the test timeout is the check.
test.each([
    "<!--",
    "<script>",
    "<iframe>",
    "<iframe></iframe>",
    "<svg><style>",
    "<svg><title></title></svg>",
    "<a ",
    "<div>",
    "&amp;",
    "<x a=1 ",
])("reads 2 MiB of %s without quadratic work", (unit) => {
    readHtmlTokens(unit.repeat(Math.ceil((2 * 1024 * 1024) / unit.length)), {
        openTag() {},
        closeTag() {},
        text() {},
    });
});

test("a tag with 30,000 attributes does not stop the rest of the page", () => {
    const html = `<a ${Array.from({ length: 30000 }, (_, i) => `x${i}=1`).join(" ")} href="ok"><b>tail</b>`;
    expect(tokens(html)).toEqual([
        open("a", [["href", "ok", html.indexOf("href=")]]),
        open("b"),
        literalText(html, "tail"),
        close("b"),
    ]);
});

test("normalizes a carriage return pair across 64 KiB in an attribute value", () => {
    const prefix = "a".repeat(64 * 1024 - 1);
    const html = `<a href="${prefix}\r\n\r\n\r">x</a>`;
    expect(tokens(html)).toEqual([
        open("a", [["href", `${prefix}\n\n\n`, html.indexOf("href")]]),
        literalText(html, "x"),
        close("a"),
    ]);
});

test("a closing tag's name ends at a slash", () => {
    expect(tokens("</noscript/>")).toEqual([close("noscript")]);
});

test("HTML blanks do not close a text-holding element before its real closing tag", () => {
    const html = "<script>x</script\u00a0>tail";
    expect(tokens(html)).toEqual([
        open("script"),
        text("<script>".length, html.length, { heldBy: "script" }),
    ]);
});

test.each([
    "tmp",
    "xitle",
    "xextarea",
])("restarts the tokenizer after <%s> so what follows is markup", (name) => {
    const html = `<p>mkdir <${name}></p><img src="https://cdn.example/x.png"><a href="https://ex.org/a">Alpha</a>`;
    expect(tokens(html)).toEqual([
        open("p"),
        literalFrom(html, 0, "mkdir "),
        open(name),
        close("p"),
        open("img"),
        open("a", [["href", "https://ex.org/a", html.indexOf("href")]]),
        literalText(html, "Alpha"),
        close("a"),
    ]);
});

test.each([
    "tmp",
    "xitle",
    "xextarea",
])("restarts the tokenizer after <%s> inside SVG so what follows is markup", (name) => {
    const html = `<svg><${name}></${name}><a href="/r">Alpha</a></svg>`;
    expect(tokens(html)).toEqual([
        open("svg"),
        open(name),
        close(name),
        open("a", [["href", "/r", html.indexOf("href")]]),
        literalText(html, "Alpha"),
        close("a"),
        close("svg"),
    ]);
});

test("text and attribute offsets stay exact across CRLF, emoji, character references and tags", () => {
    const html = '\r\n😀<a href="&amp;&#x41;">&copy;&amp;x</a>\r\n';
    const actual = tokens(html);
    expect(actual).toEqual([
        text(0, 4),
        open("a", [["href", "&A", html.indexOf("href")]]),
        text(html.indexOf("&copy;"), html.indexOf("&copy;") + "&copy;".length, {
            decoded: "©",
        }),
        text(html.indexOf("&amp;x"), html.indexOf("&amp;x") + "&amp;".length, {
            decoded: "&",
        }),
        text(html.indexOf("&amp;x") + "&amp;".length, html.indexOf("</a>")),
        close("a"),
        text(html.lastIndexOf("\r\n"), html.length),
    ]);
    expect(
        actual
            .filter(
                (piece): piece is Extract<Recorded, { kind: "text" }> =>
                    piece.kind === "text",
            )
            .map((piece) => html.slice(piece.startOffset, piece.endOffset)),
    ).toEqual(["\r\n😀", "&copy;", "&amp;", "x", "\r\n"]);
});
