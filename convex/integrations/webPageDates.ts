import {
    type DateEvidence,
    pageDateEvidence,
} from "@convex/domain/documentDates";
import { BoundedTokenizer } from "@convex/integrations/boundedHtmlTokenizer";
import {
    type DefaultTreeAdapterMap,
    type DefaultTreeAdapterTypes,
    defaultTreeAdapter,
    Parser,
} from "parse5";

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
