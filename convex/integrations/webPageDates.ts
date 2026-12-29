import {
    type DateEvidence,
    pageDateEvidence,
} from "@convex/domain/documentDates";
import { type HtmlTag, readHtmlTokens } from "@convex/integrations/htmlTokens";
import { MAX_JSON_LD_SOURCE_LENGTH } from "@convex/resourcePolicy";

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
    if (text.length > MAX_JSON_LD_SOURCE_LENGTH) return;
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
 * Elements whose closing tag also closes what was left open inside them, such as list items
 * without `</li>`.
 */
const containerNames = new Set([
    "address",
    "article",
    "aside",
    "blockquote",
    "canvas",
    "center",
    "dd",
    "details",
    "dialog",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "hgroup",
    "header",
    "li",
    "main",
    "menu",
    "nav",
    "object",
    "ol",
    "search",
    "section",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
]);

const voidElements = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "source",
    "track",
    "wbr",
]);

/** Opening tags that implicitly close an open `p`, alongside the containers that do. */
const pEndingTags = new Set([
    ...[...containerNames].filter(
        (name) => name !== "object" && name !== "canvas",
    ),
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "pre",
    "summary",
    "dir",
]);

/**
 * The opening tags that end an element whose optional closing tag is left out. Only the last
 * open element is checked, so that the cost of a tag does not grow with the nesting.
 */
const implicitlyEndedBy = new Map<string, Set<string>>([
    ["li", new Set(["li"])],
    ["dt", new Set(["dt", "dd"])],
    ["dd", new Set(["dt", "dd"])],
    ["td", new Set(["td", "th", "tr", "tbody", "thead", "tfoot"])],
    ["th", new Set(["td", "th", "tr", "tbody", "thead", "tfoot"])],
    ["tr", new Set(["tr", "tbody", "thead", "tfoot"])],
    ["tbody", new Set(["tbody", "thead", "tfoot"])],
    ["thead", new Set(["tbody", "thead", "tfoot"])],
    ["tfoot", new Set(["tbody", "thead", "tfoot"])],
    ["option", new Set(["option", "optgroup"])],
    ["rt", new Set(["rt", "rp"])],
    ["rp", new Set(["rt", "rp"])],
    ["p", pEndingTags],
]);

/** Their content is not part of the page a reader sees with scripts running. */
const inertContentElements = new Set(["template", "noscript"]);

/** Whether the page itself, a list or an item of one is being read: an item's date is not the page's. */
type MicrodataScope = "page" | "list" | "listed_item";

/** The scope of an element and its descendants, given the scope around it. */
function microdataScope(tag: HtmlTag, outer: MicrodataScope): MicrodataScope {
    if (tag.attribute("itemscope") === undefined) return outer;
    if (
        outer === "list" ||
        (tag.attribute("itemprop") ?? "")
            .split(/\s+/)
            .some((property) => containedDocumentProperties.has(property))
    )
        return "listed_item";
    if (
        outer === "page" &&
        /(?:^|\s)https?:\/\/schema\.org\/ItemList(?:\s|$)/.test(
            tag.attribute("itemtype") ?? "",
        )
    )
        return "list";
    return outer;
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

    /** Open containers and, for a scope on any other element, that element and those of its name inside it. */
    const openElements: string[] = [];
    /** How many of them have each name, so that a closing tag without a match needs no search. */
    const openByName = new Map<string, number>();
    /** Each scope with the number of elements open around the one that starts it. */
    const scopes: Array<{ depth: number; scope: MicrodataScope }> = [];
    let inertElement: string | undefined;
    let inertDepth = 0;
    let inJsonLd = false;

    /** Closes `name` and everything opened after it, then drops the scopes that ended. */
    const closeOpenElement = (name: string) => {
        if (!openByName.get(name)) return;
        for (let last = openElements.pop(); last; last = openElements.pop()) {
            openByName.set(last, (openByName.get(last) ?? 0) - 1);
            if (last === name) break;
        }
        while ((scopes.at(-1)?.depth ?? -1) >= openElements.length)
            scopes.pop();
    };

    readHtmlTokens(html, {
        openTag(tag) {
            const { name } = tag;
            if (inertElement !== undefined) {
                if (name === inertElement && name === "template") inertDepth++;
                return;
            }
            if (inertContentElements.has(name)) {
                inertElement = name;
                inertDepth = 1;
                return;
            }
            for (
                let last = openElements.at(-1);
                last && implicitlyEndedBy.get(last)?.has(name);
                last = openElements.at(-1)
            )
                closeOpenElement(last);

            const outer = scopes.at(-1)?.scope ?? "page";
            const scope = microdataScope(tag, outer);
            const openCount = openByName.get(name) ?? 0;
            const tracked =
                containerNames.has(name) || scope !== outer || openCount > 0;
            if (tracked && !voidElements.has(name)) {
                if (scope !== outer)
                    scopes.push({ depth: openElements.length, scope });
                openElements.push(name);
                openByName.set(name, openCount + 1);
            }

            if (name === "meta") {
                const label =
                    publicationMetaLabels.get(
                        tag.attribute("property")?.toLowerCase() ?? "",
                    ) ??
                    publicationMetaLabels.get(
                        tag.attribute("name")?.toLowerCase() ?? "",
                    );
                if (label) record(label, tag.attribute("content"));
            }
            inJsonLd =
                name === "script" &&
                tag.attribute("type")?.trim().toLowerCase() ===
                    "application/ld+json";
            if (
                scope !== "listed_item" &&
                tag.attribute("itemprop") === "datePublished"
            )
                record(
                    "itemprop=datePublished",
                    tag.attribute("content") ?? tag.attribute("datetime"),
                );
        },
        closeTag(name) {
            if (inertElement !== undefined) {
                if (name === inertElement && --inertDepth === 0)
                    inertElement = undefined;
                return;
            }
            closeOpenElement(name);
        },
        text({ startOffset, endOffset, heldBy }) {
            if (inertElement !== undefined || !inJsonLd || heldBy !== "script")
                return;
            for (const raw of jsonLdPublicationDates(
                html.slice(startOffset, endOffset),
            ))
                record("JSON-LD datePublished", raw);
        },
    });
    return evidence;
}
