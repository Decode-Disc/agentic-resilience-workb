/**
 * The site a document is published on, from what the page and its title say.
 * It never says who produced the document: a site can republish another
 * organization's work.
 */

import { registrableIdentity } from "@convex/integrations/websiteResolver";
import type { PageDeclaration } from "./sourcesContracts";

export const TITLE_SEPARATOR = /\s[|\-–—:»›/]\s|\s?\|\s?/g;

function compact(text: string): string {
    return text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "");
}

function siteIdentity(url: string) {
    return URL.canParse(url)
        ? registrableIdentity(new URL(url).hostname)
        : null;
}

/** The last part of a title, when it is the name of the site at this address. */
export function titleSignature(title: string, url: string): string | undefined {
    const parts = title.split(TITLE_SEPARATOR);
    const signature = parts.at(-1)?.trim() ?? "";
    const brand = siteIdentity(url)?.brand;
    return parts.length > 1 &&
        brand !== undefined &&
        compact(signature) === compact(brand)
        ? signature
        : undefined;
}

/**
 * The name the site gives itself, or nothing when only its address is known.
 * The JSON-LD publisher is left out: on a republished article it can name the
 * organization that wrote it.
 */
export function publishingSiteName(source: {
    url: string;
    title: string;
    capture?: {
        resolvedUrl?: string;
        declarations: readonly PageDeclaration[];
    };
}): string | undefined {
    const { url, title, capture } = source;
    const site = siteIdentity(url);
    // A redirected reading describes the site it ended on, not the address shown.
    const sameSite =
        capture !== undefined &&
        site !== null &&
        site.domain === siteIdentity(capture.resolvedUrl ?? url)?.domain;
    const declared = sameSite
        ? capture.declarations
              .find(({ origin }) => origin === "og:site_name")
              ?.value.replace(/\s+/g, " ")
              .trim()
        : undefined;
    const isAddress =
        declared !== undefined &&
        (/^https?:\/\//i.test(declared) ||
            compact(declared.replace(/^www\./i, "")) ===
                compact(new URL(url).hostname.replace(/^www\./, "")));
    return declared && !isAddress ? declared : titleSignature(title, url);
}

const HOST_SHAPE =
    /^(?:www\.)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.[a-z]{2,}$/iu;

function bylineWords(value: string): string[] {
    return value
        .trim()
        .replace(/^By\s+/i, "")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean);
}

/**
 * Whether the page's declarations sign the article with a personal byline.
 * A site, host, desk, organization or one-word label does not sign it; these are
 * untrusted statements by the page, never a confirmed producer.
 */
export function hasPersonalByline(source: {
    url: string;
    siteName: string | undefined;
    capture?: {
        resolvedUrl?: string;
        declarations: readonly PageDeclaration[];
    };
}): boolean {
    const { siteName, capture } = source;
    if (!siteName || !capture) return false;
    const excluded = new Set<string>([compact(siteName)]);
    const identity = siteIdentity(capture.resolvedUrl ?? source.url);
    if (identity) excluded.add(compact(identity.brand));
    for (const { kind, value } of capture.declarations) {
        if (kind === "publisher") excluded.add(compact(value));
    }
    return capture.declarations.some(({ kind, origin, value }) => {
        if (kind !== "author" || origin === "JSON-LD organization author")
            return false;
        if (/^https?:\/\//i.test(value) || HOST_SHAPE.test(value.trim()))
            return false;
        const words = bylineWords(value);
        return words.length >= 2 && !excluded.has(compact(words.join(" ")));
    });
}
