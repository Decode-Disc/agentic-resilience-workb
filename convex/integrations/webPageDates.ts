import {
    type DateEvidence,
    pageDateEvidence,
} from "@convex/domain/documentDates";
import { type HtmlTag, readHtmlTokens } from "@convex/integrations/htmlTokens";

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
 * Elements whose closing tag also closes what was left open inside them, such as list items
 * without `</li>`. A map, so that millions of open elements share one string per name.
 */
const containerNames = new Map(
    [
        "address",
        "article",
        "aside",
        "blockquote",
        "dd",
        "details",
        "div",
        "dl",
        "dt",
        "fieldset",
        "figcaption",
        "figure",
        "footer",
        "header",
        "li",
        "main",
        "menu",
        "nav",
        "ol",
        "section",
        "table",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "tr",
        "ul",
    ].map((name) => [name, name] as const),
);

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
    let templateDepth = 0;
    let inJsonLd = false;

    readHtmlTokens(html, {
        openTag(tag) {
            const { name } = tag;
            if (name === "template") templateDepth++;
            if (templateDepth > 0) return;

            const outer = scopes.at(-1)?.scope ?? "page";
            const scope = microdataScope(tag, outer);
            const openCount = openByName.get(name) ?? 0;
            const tracked =
                containerNames.get(name) ??
                (scope !== outer || openCount > 0 ? name : undefined);
            if (tracked && !voidElements.has(name)) {
                if (scope !== outer)
                    scopes.push({ depth: openElements.length, scope });
                openElements.push(tracked);
                openByName.set(tracked, openCount + 1);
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
            if (templateDepth > 0) {
                if (name === "template") templateDepth--;
                return;
            }
            if (!openByName.get(name)) return;
            for (
                let last = openElements.pop();
                last;
                last = openElements.pop()
            ) {
                openByName.set(last, (openByName.get(last) ?? 0) - 1);
                if (last === name) break;
            }
            while ((scopes.at(-1)?.depth ?? -1) >= openElements.length)
                scopes.pop();
        },
        text({ startOffset, endOffset, heldBy }) {
            if (!inJsonLd || heldBy !== "script" || templateDepth > 0) return;
            for (const raw of jsonLdPublicationDates(
                html.slice(startOffset, endOffset),
            ))
                record("JSON-LD datePublished", raw);
        },
    });
    return evidence;
}
