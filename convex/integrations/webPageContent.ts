// `Intl.Segmenter` types; the Convex tsconfig library stops at ES2021.
/// <reference lib="es2022.intl" />
"use node";

import { endsSentence } from "@convex/domain/documentTextCompleteness";
import { TITLE_SEPARATOR, titleSignature } from "@convex/domain/publishingSite";
import type { PageDeclaration } from "@convex/domain/sourcesContracts";
import {
    normalizeSecHtml,
    replaceClosedHtml,
    SEC_NORMALIZER_VERSION,
    WEB_PAGE_NORMALIZER_VERSION,
} from "@convex/integrations/evidenceNormalization";
import { pageJsonLdNodes } from "@convex/integrations/webPageDates";
import {
    MAX_WEB_PAGE_ELEMENT_DEPTH,
    MAX_WEB_PAGE_MARKUP_TAGS,
    MIN_DECLARED_ARTICLE_WORD_SHARE,
} from "@convex/resourcePolicy";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

/**
 * What a reading found of the page's article. `partial`: the page declares the
 * article is not freely accessible and the restricted section is not in the
 * text, or the text is far shorter than the length the page declares.
 * `absent`: the page declares an article and the text has no body.
 * Otherwise `present`. A page not examined block by block is never `absent`,
 * and over the markup limit its declarations are not read either.
 */
type ArticleText = "present" | "partial" | "absent";

type WebPageContent = {
    articleText: ArticleText;
    text: string;
    normalizerVersion: string;
    pageExamined: boolean;
    declarations: PageDeclaration[];
    /** The article's own title as the page states it; untrusted page text. */
    title?: string;
};

type TextBlock = {
    id: number;
    element: Element;
    text: string;
    headingLevel: number | null;
    row: Element | null;
    cell: Element | null;
};

type CollectedText = {
    blocks: TextBlock[];
    markedTextNodes: Array<{ node: Text; blockId: number }>;
    tooDeep: boolean;
};

const BLOCK_ATTRIBUTE = "data-web-block";

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

const IGNORED_TAGS = new Set([
    "script",
    "style",
    "noscript",
    "svg",
    "template",
]);

const INLINE_TAGS = new Set([
    "a",
    "abbr",
    "b",
    "bdi",
    "bdo",
    "big",
    "br",
    "cite",
    "code",
    "data",
    "dfn",
    "em",
    "font",
    "i",
    "img",
    "kbd",
    "label",
    "mark",
    "meter",
    "output",
    "progress",
    "q",
    "rp",
    "rt",
    "ruby",
    "s",
    "samp",
    "small",
    "span",
    "strong",
    "sub",
    "sup",
    "time",
    "tt",
    "u",
    "var",
    "wbr",
]);

function isElement(node: Node): node is Element {
    return node.nodeType === ELEMENT_NODE;
}

function isText(node: Node): node is Text {
    return node.nodeType === TEXT_NODE;
}

function tagName(element: Element): string {
    return element.localName.toLowerCase();
}

type PageStructure = {
    root: Element | null;
    head: Element | null;
    body: Element | null;
};

/**
 * Reads the parsed structure without using linkedom's `head`/`body` getters,
 * which create the missing element instead of reporting its absence.
 */
function pageStructure(document: Document): PageStructure {
    const root = document.documentElement;
    if (!root) return { root: null, head: null, body: null };
    let head: Element | null = null;
    let body: Element | null = null;
    for (const child of Array.from(root.children)) {
        const name = tagName(child);
        if (name === "head") head ??= child;
        if (name === "body") body ??= child;
    }
    return { root, head, body };
}

type TraversalContext = {
    owner: Element;
    headingLevel: number | null;
    row: Element | null;
    cell: Element | null;
    depth: number;
};

function collectTextBlocks(body: Element | null): CollectedText {
    const blocks: TextBlock[] = [];
    const markedTextNodes: Array<{ node: Text; blockId: number }> = [];
    if (!body) return { blocks, markedTextNodes, tooDeep: false };

    let owner: Element | null = null;
    let blockId = -1;
    let blockHeading: number | null = null;
    let blockRow: Element | null = null;
    let blockCell: Element | null = null;
    let nextBlockId = 0;
    let pieces: string[] = [];
    let tooDeep = false;

    const finishBlock = () => {
        if (!owner) return;
        const text = pieces.join("").replace(/\s+/g, " ").trim();
        if (text !== "") {
            blocks.push({
                id: blockId,
                element: owner,
                text,
                headingLevel: blockHeading,
                row: blockRow,
                cell: blockCell,
            });
        }
        owner = null;
        blockId = -1;
        blockHeading = null;
        blockRow = null;
        blockCell = null;
        pieces = [];
    };

    const stack: Array<TraversalContext & { node: Node }> = [
        {
            node: body,
            owner: body,
            headingLevel: null,
            row: null,
            cell: null,
            depth: 0,
        },
    ];
    while (stack.length > 0) {
        const entry = stack.pop();
        if (!entry) continue;
        const node = entry.node;
        if (isElement(node)) {
            if (entry.depth > MAX_WEB_PAGE_ELEMENT_DEPTH) {
                tooDeep = true;
                break;
            }
            const tag = tagName(node);
            if (IGNORED_TAGS.has(tag)) continue;
            if (tag === "br") {
                if (owner) pieces.push(" ");
                continue;
            }
            if (!INLINE_TAGS.has(tag)) finishBlock();
            const heading = /^h([1-6])$/.exec(tag);
            const headingLevel = heading?.[1]
                ? Number(heading[1])
                : entry.headingLevel;
            const row = tag === "tr" ? node : entry.row;
            const cell = tag === "td" || tag === "th" ? node : entry.cell;
            const childOwner = INLINE_TAGS.has(tag) ? entry.owner : node;
            const children = node.childNodes;
            for (let index = children.length - 1; index >= 0; index--) {
                const child = children[index];
                if (child) {
                    stack.push({
                        node: child,
                        owner: childOwner,
                        headingLevel,
                        row,
                        cell,
                        depth: entry.depth + 1,
                    });
                }
            }
        } else if (isText(node)) {
            if (!owner || owner !== entry.owner) {
                finishBlock();
                owner = entry.owner;
                blockId = nextBlockId++;
                blockHeading = entry.headingLevel;
                blockRow = entry.row;
                blockCell = entry.cell;
            }
            pieces.push(node.data);
            if (node.data.trim() !== "") {
                markedTextNodes.push({ node, blockId });
            }
        }
    }
    finishBlock();

    return { blocks, markedTextNodes, tooDeep };
}

// Markers sit on text nodes because Readability replaces some block elements
// and drops their attributes.
function markBlockTextNodes(
    markedTextNodes: ReadonlyArray<{ node: Text; blockId: number }>,
    document: Document,
): void {
    for (const { node, blockId } of markedTextNodes) {
        const marker = document.createElement("span");
        marker.setAttribute(BLOCK_ATTRIBUTE, String(blockId));
        node.parentNode?.insertBefore(marker, node);
        marker.appendChild(node);
    }
}

// Readability's own byline test: these names, on text shorter than this.
const BYLINE_MARKER = /byline|author|dateline|writtenby|p-author/i;
const BYLINE_MAX_CHARACTERS = 100;

function isShort(text: string): boolean {
    return text.trim().length < BYLINE_MAX_CHARACTERS;
}

// Reading an element's text walks its whole subtree, so each is measured once.
function shortElements(): (element: Element) => boolean {
    const known = new Map<Element, boolean>();
    return (element) => {
        let short = known.get(element);
        if (short === undefined) {
            short = isShort(element.textContent ?? "");
            known.set(element, short);
        }
        return short;
    };
}

function isBylineElement(element: Element): boolean {
    return (
        element.getAttribute("rel") === "author" ||
        (element.getAttribute("itemprop") ?? "").includes("author") ||
        BYLINE_MARKER.test(
            `${element.getAttribute("class") ?? ""} ${element.getAttribute("id") ?? ""}`,
        )
    );
}

function isHidden(element: Element): boolean {
    return (
        element.hasAttribute("hidden") ||
        /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(
            element.getAttribute("style") ?? "",
        )
    );
}

/** What the page's markup says about a block; read before Readability rewrites the page. */
type BlockPlace = {
    visible: boolean;
    markedByline: boolean;
    aside: boolean;
    article: Element | null;
};

function blockPlace(
    element: Element,
    isShortElement: (element: Element) => boolean,
): BlockPlace {
    const place: BlockPlace = {
        visible: true,
        markedByline: false,
        aside: element.closest("aside, nav, footer") !== null,
        article: element.closest("article"),
    };
    for (
        let current: Element | null = element;
        current;
        current = current.parentElement
    ) {
        if (isHidden(current)) place.visible = false;
        if (isBylineElement(current) && isShortElement(current))
            place.markedByline = true;
    }
    if (
        isShortElement(element) &&
        Array.from(element.querySelectorAll("*")).some(isBylineElement)
    )
        place.markedByline = true;
    return place;
}

function words(text: string): string {
    return (
        text
            .normalize("NFKC")
            .toLowerCase()
            .match(/[\p{L}\p{N}]+/gu)
            ?.join(" ") ?? ""
    );
}

/** The title, and the title without each trailing site or section name. */
function titleForms(title: string): Set<string> {
    const forms = new Set([words(title)]);
    for (const separator of title.matchAll(TITLE_SEPARATOR)) {
        forms.add(words(title.slice(0, separator.index)));
    }
    forms.delete("");
    return forms;
}

/**
 * Removes the page title that a reader returning plain text writes above the
 * page's own words, so its text matches the one read from the page's HTML.
 * The line is that title when the site signs it, or when the page states its
 * own headline before its first paragraph. Any other first line, such as the
 * heading of a PDF, belongs to the document and stays.
 */
export function withoutPageTitle(
    text: string,
    title: string,
    url: string,
): string {
    const [first = "", ...rest] = text.trim().split("\n");
    if (first.trim() === "" || words(first) !== words(title)) return text;
    // A marked first line is the page's own heading.
    if (/^#+\s/.test(first)) return text;
    const body = rest.join("\n").trim();
    if (body === "") return text;
    if (titleSignature(title, url)) return body;

    const forms = titleForms(title);
    for (const line of body.split("\n").map((entry) => entry.trim())) {
        if (/^#\s/.test(line) || forms.has(words(line))) return body;
        if (endsSentence(line)) break;
    }
    return text;
}

/**
 * The heading that states the article's title. A page whose only `h1` words it
 * differently still has one headline; several unrelated ones do not.
 */
function findHeadline(
    blocks: TextBlock[],
    retained: Set<number>,
    title: string,
): TextBlock | undefined {
    const forms = titleForms(title);
    const titled = blocks
        .filter(
            (block) =>
                block.headingLevel !== null && forms.has(words(block.text)),
        )
        .sort((a, b) => (a.headingLevel ?? 0) - (b.headingLevel ?? 0));
    if (titled.length > 0) {
        return titled.find((block) => retained.has(block.id)) ?? titled[0];
    }
    const topHeadings = blocks.filter((block) => block.headingLevel === 1);
    return topHeadings.length === 1 ? topHeadings[0] : undefined;
}

/**
 * The visible byline lines between the headline and the article's first
 * paragraph. Further down, or in another story's container, a byline may
 * belong to a different story.
 */
function findBylines(
    blocks: TextBlock[],
    retained: Set<number>,
    places: Map<number, BlockPlace>,
    headline: TextBlock,
    declaredByline: string | null,
): TextBlock[] {
    const firstParagraph = blocks.find(
        (block) =>
            block.id > headline.id &&
            block.headingLevel === null &&
            retained.has(block.id) &&
            !isShort(block.text),
    );
    if (!firstParagraph) return [];

    const ownArticles = [
        places.get(headline.id)?.article,
        places.get(firstParagraph.id)?.article,
    ];
    const declared = declaredByline ? words(declaredByline) : "";
    return blocks.filter((block) => {
        if (block.id <= headline.id || block.id >= firstParagraph.id)
            return false;
        const place = places.get(block.id);
        if (
            !place?.visible ||
            place.aside ||
            (place.article && !ownArticles.includes(place.article)) ||
            block.headingLevel !== null ||
            !isShort(block.text)
        )
            return false;
        return (
            place.markedByline ||
            /^[Bb]y\s+\p{Lu}/u.test(block.text) ||
            (declared !== "" &&
                `${words(block.text).replace(/^by /, "")} `.startsWith(
                    `${declared} `,
                ))
        );
    });
}

type Article = {
    retained: Set<number>;
    byline: string | null;
    title: string;
};

function selectArticle(document: Document): Article | null {
    // Under its character threshold Readability drops its protections and keeps
    // the longest attempt, which can be another story.
    const reader = new Readability<Node>(document, {
        charThreshold: 1,
        serializer: (node) => node,
    });
    const article = reader.parse();
    const content = article?.content;
    if (!content) return null;

    const retained = new Set<number>();
    const root = content as Node & ParentNode;
    for (const marker of root.querySelectorAll(`[${BLOCK_ATTRIBUTE}]`)) {
        const id = Number(marker.getAttribute(BLOCK_ATTRIBUTE));
        if (Number.isInteger(id)) retained.add(id);
    }

    const byline = article?.byline?.trim();
    const title = article?.title?.replace(/[\s\p{Cc}]+/gu, " ").trim();
    return { retained, byline: byline ? byline : null, title: title ?? "" };
}

function renderBlock(block: TextBlock): string {
    if (block.headingLevel === null) return block.text;
    return `${"#".repeat(Math.min(block.headingLevel, 3))} ${block.text}`;
}

/** The retained blocks and the article's headline and byline, in page order. */
function articleBlocks(
    blocks: TextBlock[],
    article: Article,
    places: Map<number, BlockPlace>,
): TextBlock[] {
    const { retained } = article;
    const headline = findHeadline(blocks, retained, article.title);
    const restored = headline
        ? [
              headline,
              ...findBylines(
                  blocks,
                  retained,
                  places,
                  headline,
                  article.byline,
              ),
          ]
        : [];
    const present = new Set(
        blocks
            .filter((block) => retained.has(block.id))
            .map((block) => words(block.text)),
    );
    const added = new Set<number>();
    for (const block of restored) {
        if (retained.has(block.id) || present.has(words(block.text))) continue;
        present.add(words(block.text));
        added.add(block.id);
    }
    return blocks.filter(
        (block) => retained.has(block.id) || added.has(block.id),
    );
}

function joinBlocks(kept: TextBlock[]): string {
    const parts: string[] = [];
    let previousRow: Element | null = null;
    let previousCell: Element | null = null;
    for (const block of kept) {
        const rendered = renderBlock(block);
        const last = parts.length - 1;
        if (
            block.row &&
            block.row === previousRow &&
            block.cell !== previousCell &&
            last >= 0
        ) {
            parts[last] += ` | ${rendered}`;
        } else {
            parts.push(rendered);
        }
        previousRow = block.row;
        previousCell = block.cell;
    }
    return parts.join("\n\n");
}

function declarationNames(value: unknown): string[] {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.flatMap(declarationNames);
    if (value && typeof value === "object" && "name" in value) {
        return typeof value.name === "string" ? [value.name] : [];
    }
    return [];
}

function isOrganizationType(type: unknown): boolean {
    if (Array.isArray(type)) return type.some(isOrganizationType);
    return (
        typeof type === "string" &&
        /(?:organization|corporation|business)/i.test(type)
    );
}

function authorDeclarations(
    value: unknown,
): Array<{ name: string; organization: boolean }> {
    if (typeof value === "string")
        return [{ name: value, organization: false }];
    if (Array.isArray(value)) return value.flatMap(authorDeclarations);
    if (value && typeof value === "object" && "name" in value) {
        return typeof value.name === "string"
            ? [
                  {
                      name: value.name,
                      organization: isOrganizationType(
                          (value as Record<string, unknown>)["@type"],
                      ),
                  },
              ]
            : [];
    }
    return [];
}

function declarationUrls(value: unknown): string[] {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.flatMap(declarationUrls);
    if (!value || typeof value !== "object") return [];
    const url = "url" in value ? value.url : undefined;
    const id = "@id" in value ? value["@id"] : undefined;
    if (typeof url === "string") return [url];
    return typeof id === "string" ? [id] : [];
}

type JsonLdNode = { node: Record<string, unknown>; topLevel: boolean };

function jsonLdNodes(document: Document): JsonLdNode[] {
    return Array.from(
        document.querySelectorAll('script[type="application/ld+json"]'),
    ).flatMap((script) =>
        Array.from(pageJsonLdNodes(script.textContent ?? "")),
    );
}

function isArticleType(type: unknown): boolean {
    if (Array.isArray(type)) return type.some(isArticleType);
    return (
        typeof type === "string" &&
        (type.endsWith("Article") ||
            type === "BlogPosting" ||
            type === "Report")
    );
}

function isDeclaredNotFree(value: unknown): boolean {
    return (
        value === false ||
        (typeof value === "string" &&
            /^(?:https?:\/\/schema\.org\/)?false$/i.test(value))
    );
}

/** The selectors of the sections an article declares as restricted. */
function restrictedSelectors(hasPart: unknown): string[] {
    return (Array.isArray(hasPart) ? hasPart : [hasPart]).flatMap((part) => {
        if (!part || typeof part !== "object") return [];
        const { isAccessibleForFree, cssSelector } = part as Record<
            string,
            unknown
        >;
        return isDeclaredNotFree(isAccessibleForFree) &&
            typeof cssSelector === "string"
            ? [cssSelector]
            : [];
    });
}

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function wordCount(text: string): number {
    let count = 0;
    for (const { isWordLike } of wordSegmenter.segment(text)) {
        if (isWordLike) count += 1;
    }
    return count;
}

/** The words an article node declares its article to hold; 0 when it declares none. */
function declaredWordCount({
    wordCount: stated,
    articleBody,
}: Record<string, unknown>): number {
    const number =
        typeof stated === "string" && /^\s*\d+\s*$/.test(stated)
            ? Number(stated)
            : stated;
    const body =
        typeof articleBody === "string" && articleBody !== ""
            ? wordCount(normalizeSecHtml(articleBody).normalizedText)
            : 0;
    return Math.max(
        typeof number === "number" && Number.isInteger(number) ? number : 0,
        body,
    );
}

/** What the page states about its own article; untrusted page statements. */
type ArticleClaims = {
    declaresArticle: boolean;
    notFree: boolean;
    restrictedSelectors: string[];
    /** 0 when the page declares no length. */
    declaredWords: number;
};

function articleClaims(
    nodes: JsonLdNode[],
    head: Element | null,
): ArticleClaims {
    const articles = nodes
        .filter(
            ({ node, topLevel }) => topLevel && isArticleType(node["@type"]),
        )
        .map(({ node }) => node);
    const locked = articles.filter((node) =>
        isDeclaredNotFree(node.isAccessibleForFree),
    );
    const openGraphArticle = Array.from(
        head?.querySelectorAll("meta") ?? [],
    ).some(
        (meta) =>
            meta.getAttribute("property")?.toLowerCase() === "og:type" &&
            meta.getAttribute("content")?.trim().toLowerCase() === "article",
    );
    return {
        declaresArticle: articles.length > 0 || openGraphArticle,
        notFree: locked.length > 0,
        restrictedSelectors: locked.flatMap((node) =>
            restrictedSelectors(node.hasPart),
        ),
        declaredWords: articles.reduce(
            (largest, node) => Math.max(largest, declaredWordCount(node)),
            0,
        ),
    };
}

/** The blocks inside a restricted section; read before Readability rewrites the page. */
function restrictedBlockIds(
    document: Document,
    blocks: TextBlock[],
    selectors: string[],
): Set<number> {
    const sections = new Set<Element>();
    for (const selector of selectors) {
        try {
            for (const element of document.querySelectorAll(selector))
                sections.add(element);
        } catch {
            // An invalid selector from the page names no section.
        }
    }
    const ids = new Set<number>();
    if (sections.size === 0) return ids;
    for (const block of blocks) {
        for (
            let current: Element | null = block.element;
            current;
            current = current.parentElement
        ) {
            if (!sections.has(current)) continue;
            ids.add(block.id);
            break;
        }
    }
    return ids;
}

function isShorterThanDeclared(
    declaredWords: number,
    kept: TextBlock[],
): boolean {
    if (declaredWords === 0) return false;
    const keptWords = kept.reduce(
        (sum, block) => sum + wordCount(block.text),
        0,
    );
    return keptWords < declaredWords * MIN_DECLARED_ARTICLE_WORD_SHARE;
}

/** `kept` is null when the page was not examined block by block. */
function assessArticleText(
    claims: ArticleClaims,
    kept: TextBlock[] | null,
    restricted: Set<number>,
): ArticleText {
    const isProse = (block: TextBlock) =>
        block.headingLevel === null && endsSentence(block.text);
    if (
        kept &&
        claims.declaresArticle &&
        !kept.some((block) => block.cell !== null || isProse(block))
    )
        return "absent";
    const restrictedKept = kept?.some(
        (block) => restricted.has(block.id) && isProse(block),
    );
    const restrictedMissing = claims.notFree && !restrictedKept;
    const cutShort =
        kept !== null && isShorterThanDeclared(claims.declaredWords, kept);
    return restrictedMissing || cutShort ? "partial" : "present";
}

function isCopyrightText(text: string): boolean {
    if (text.startsWith("©")) return true;
    return /^(?:\(c\)|copyright)(?=\s*(?:©|\(c\)|\d{4}\b|by\b))/i.test(text);
}

// These are statements by the page about itself, not verified facts.
function readDeclarations(
    nodes: JsonLdNode[],
    blocks: TextBlock[],
    head: Element | null,
): PageDeclaration[] {
    const declarations: PageDeclaration[] = [];
    const seen = new Set<string>();
    const add = (
        kind: PageDeclaration["kind"],
        rawValue: string,
        origin: string,
    ) => {
        const value = rawValue.trim();
        if (value === "") return;
        const key = `${kind}\u0000${value}\u0000${origin}`;
        if (seen.has(key)) return;
        seen.add(key);
        declarations.push({ kind, value, origin });
    };

    for (const link of head?.querySelectorAll("link") ?? []) {
        const rel = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
        if (!rel.includes("canonical")) continue;
        add(
            "canonical_url",
            link.getAttribute("href") ?? "",
            "link rel=canonical",
        );
    }

    for (const { node, topLevel } of nodes) {
        if (!topLevel && !("headline" in node) && !("datePublished" in node))
            continue;
        for (const value of declarationUrls(node.isBasedOn)) {
            add("based_on", value, "JSON-LD isBasedOn");
        }
        for (const value of declarationNames(node.publisher)) {
            add("publisher", value, "JSON-LD publisher");
        }
        for (const { name, organization } of authorDeclarations(node.author)) {
            add(
                "author",
                name,
                organization ? "JSON-LD organization author" : "JSON-LD author",
            );
        }
    }

    for (const meta of head?.querySelectorAll("meta") ?? []) {
        const property = (meta.getAttribute("property") ?? "").toLowerCase();
        const name = (meta.getAttribute("name") ?? "").toLowerCase();
        const content = meta.getAttribute("content") ?? "";
        if (property === "og:url") add("canonical_url", content, "og:url");
        if (property === "og:site_name")
            add("publisher", content, "og:site_name");
        if (name === "author") add("author", content, "meta author");
    }

    for (const block of blocks) {
        if (isCopyrightText(block.text)) {
            add("copyright", block.text, "page text");
        }
    }

    return declarations;
}

function markupTagCount(html: string): number {
    let count = 0;
    for (
        let index = html.indexOf("<");
        index !== -1;
        index = html.indexOf("<", index + 1)
    ) {
        count += 1;
    }
    return count;
}

function fallbackContent(
    html: string,
    declarations: PageDeclaration[],
    pageExamined: boolean,
    articleText: ArticleText,
): WebPageContent {
    return {
        articleText,
        // The title is recorded beside the text, never inside it.
        text: normalizeSecHtml(
            replaceClosedHtml(html, /<title\b/gi, /<\/title>/gi),
        ).normalizedText,
        normalizerVersion: SEC_NORMALIZER_VERSION,
        pageExamined,
        declarations,
    };
}

/**
 * Reads a public web page into quotable article text and the declarations the
 * page makes about itself. Readability selects the article region, but the text
 * is rebuilt from the original blocks so linked names and exact wording survive.
 */
export function readWebPage(html: string): WebPageContent {
    if (markupTagCount(html) > MAX_WEB_PAGE_MARKUP_TAGS) {
        return fallbackContent(html, [], false, "present");
    }

    const { document } = parseHTML(html);
    const structure = pageStructure(document);
    const pageExamined = structure.root !== null && structure.head !== null;
    const pageTitle = structure.head
        ?.querySelector("title")
        ?.textContent?.replace(/[\s\p{Cc}]+/gu, " ")
        .trim();

    const collected = collectTextBlocks(structure.body);
    const nodes = jsonLdNodes(document);
    const claims = articleClaims(nodes, structure.head);
    const declarations = readDeclarations(
        nodes,
        collected.blocks,
        structure.head,
    );
    const restricted = restrictedBlockIds(
        document,
        collected.blocks,
        claims.restrictedSelectors,
    );
    const wholePage = (kept: TextBlock[] | null): WebPageContent => ({
        ...fallbackContent(
            html,
            declarations,
            pageExamined,
            assessArticleText(claims, kept, restricted),
        ),
        ...(pageTitle ? { title: pageTitle } : {}),
    });
    if (collected.tooDeep) return wholePage(null);
    if (collected.blocks.length === 0) {
        return wholePage(structure.body ? [] : null);
    }

    const isShortElement = shortElements();
    const places = new Map(
        collected.blocks.map((block) => [
            block.id,
            blockPlace(block.element, isShortElement),
        ]),
    );
    markBlockTextNodes(collected.markedTextNodes, document);
    const selection = selectArticle(document);
    if (!selection || selection.retained.size === 0) {
        return wholePage(collected.blocks);
    }

    if (
        selection.byline &&
        !declarations.some((declaration) => declaration.kind === "author")
    ) {
        declarations.push({
            kind: "author",
            value: selection.byline,
            origin: "byline",
        });
    }

    const kept = articleBlocks(collected.blocks, selection, places);
    // Readability drops the site's name, which the other readers report.
    const title = pageTitle || selection.title;
    return {
        articleText: assessArticleText(claims, kept, restricted),
        text: joinBlocks(kept),
        ...(title ? { title } : {}),
        normalizerVersion: WEB_PAGE_NORMALIZER_VERSION,
        pageExamined,
        declarations,
    };
}
