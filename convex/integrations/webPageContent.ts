"use node";

import {
    normalizeSecHtml,
    pageJsonLdNodes,
    SEC_NORMALIZER_VERSION,
    WEB_PAGE_NORMALIZER_VERSION,
} from "@convex/integrations/evidenceNormalization";
import {
    MAX_WEB_PAGE_ELEMENT_DEPTH,
    MAX_WEB_PAGE_MARKUP_TAGS,
} from "@convex/resourcePolicy";
import type { PageDeclaration } from "@convex/domain/sourcesContracts";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

type WebPageContent = {
    text: string;
    normalizerVersion: string;
    pageExamined: boolean;
    declarations: PageDeclaration[];
};

type TextBlock = {
    id: number;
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

function selectArticle(
    document: Document,
): { retained: Set<number>; byline: string | null } | null {
    const reader = new Readability<Node>(document, {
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
    return { retained, byline: byline ? byline : null };
}

function renderBlock(block: TextBlock): string {
    if (block.headingLevel === null) return block.text;
    return `${"#".repeat(Math.min(block.headingLevel, 3))} ${block.text}`;
}

function joinRetainedBlocks(
    blocks: TextBlock[],
    retained: Set<number>,
): string {
    const kept = blocks.filter((block) => retained.has(block.id));
    const headline = blocks.find((block) => block.headingLevel === 1);
    if (headline && !retained.has(headline.id)) kept.unshift(headline);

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

function isCopyrightText(text: string): boolean {
    if (text.startsWith("©")) return true;
    return /^(?:\(c\)|copyright)(?=\s*(?:©|\(c\)|\d{4}\b|by\b))/i.test(text);
}

// These are statements by the page about itself, not verified facts.
function readDeclarations(
    document: Document,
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

    for (const script of document.querySelectorAll(
        'script[type="application/ld+json"]',
    )) {
        for (const { node, topLevel } of pageJsonLdNodes(
            script.textContent ?? "",
        )) {
            if (
                !topLevel &&
                !("headline" in node) &&
                !("datePublished" in node)
            )
                continue;
            for (const value of declarationNames(node.publisher)) {
                add("publisher", value, "JSON-LD publisher");
            }
            for (const value of declarationNames(node.author)) {
                add("author", value, "JSON-LD author");
            }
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
): WebPageContent {
    return {
        text: normalizeSecHtml(html).normalizedText,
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
        return fallbackContent(html, [], false);
    }

    const { document } = parseHTML(html);
    const structure = pageStructure(document);
    const pageExamined = structure.root !== null && structure.head !== null;

    const collected = collectTextBlocks(structure.body);
    const declarations = readDeclarations(
        document,
        collected.blocks,
        structure.head,
    );
    if (collected.tooDeep) {
        return fallbackContent(html, declarations, pageExamined);
    }
    if (collected.blocks.length === 0) {
        return fallbackContent(html, declarations, pageExamined);
    }

    markBlockTextNodes(collected.markedTextNodes, document);
    const selection = selectArticle(document);
    if (!selection || selection.retained.size === 0) {
        return fallbackContent(html, declarations, pageExamined);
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

    return {
        text: joinRetainedBlocks(collected.blocks, selection.retained),
        normalizerVersion: WEB_PAGE_NORMALIZER_VERSION,
        pageExamined,
        declarations,
    };
}
