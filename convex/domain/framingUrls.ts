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

export function framingMessageUrls(text: string) {
    return [
        ...new Set(
            (text.match(/https:\/\/[^\s<>()[\]{}"']+/giu) ?? []).flatMap(
                (link) => {
                    const url = canonicalFramingUrl(
                        link.replace(/[.,;!?]+$/u, ""),
                    );
                    return url ? [url] : [];
                },
            ),
        ),
    ];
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
