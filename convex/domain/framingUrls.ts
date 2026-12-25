import { canonicalSecAccession, normalizeCik } from "./secUrls";

export function canonicalFramingUrl(value: string) {
    try {
        const url = new URL(value);
        if (
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            (url.port && url.port !== "443")
        )
            return undefined;
        url.hash = "";
        return url.toString();
    } catch {
        return undefined;
    }
}

/** Every link written in a message; `canonicalUrl` is absent when the address cannot be read. */
export function messageLinks(text: string) {
    const links = new Map<string, { url: string; canonicalUrl?: string }>();
    for (const match of text.match(/https?:\/\/[^\s<>()[\]{}"']+/giu) ?? []) {
        const url = match.replace(/[.,;!?]+$/u, "");
        const canonicalUrl = canonicalFramingUrl(url);
        const key = canonicalUrl ?? url;
        if (!links.has(key))
            links.set(key, { url, ...(canonicalUrl ? { canonicalUrl } : {}) });
    }
    return [...links.values()];
}

export function framingMessageUrls(text: string) {
    return messageLinks(text).flatMap(({ canonicalUrl }) =>
        canonicalUrl ? [canonicalUrl] : [],
    );
}

export function messageSuppliesFramingUrl(text: string, canonicalUrl: string) {
    return framingMessageUrls(text).includes(canonicalUrl);
}

export function secArchiveFiling(value: string) {
    const canonical = canonicalFramingUrl(value);
    if (!canonical) return undefined;
    const url = new URL(canonical);
    if (url.hostname !== "www.sec.gov" || url.search) return undefined;
    const filing =
        /^\/Archives\/edgar\/data\/(\d+)\/(\d{18})\/[^/]+\.(?:htm|html|txt)$/u.exec(
            url.pathname,
        );
    return filing?.[1] && filing[2]
        ? { cik: filing[1], accession: filing[2] }
        : undefined;
}

/**
 * Which filing document an address names, on any host, so that copies can be
 * recognised. It says nothing about origin or authority: only
 * `secArchiveFiling` does.
 */
export function filingDocumentIdentity(value: string) {
    const canonical = canonicalFramingUrl(value);
    if (!canonical) return undefined;
    const segments = new URL(canonical).pathname.split("/");
    const file = segments.at(-1);
    if (!file || !/.\.[a-z0-9]+$/iu.test(file)) return undefined;
    for (let index = 1; index < segments.length - 1; index++) {
        const cik = segments[index - 1];
        const accession = canonicalSecAccession(segments[index]);
        if (cik && /^\d{1,10}$/u.test(cik) && accession)
            return `${normalizeCik(cik)}/${accession}/${file}`;
    }
    return undefined;
}
