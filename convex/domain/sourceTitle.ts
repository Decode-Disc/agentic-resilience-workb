/** The title of a source whose address is all that is known about it. */
export function addressTitle(url: string): string {
    return new URL(url).hostname;
}

function siteName(value: string): string {
    return value.toLowerCase().replace(/^www\./, "");
}

/**
 * The page's own title when it can replace the source's address title; a title
 * from a search, a filing or an earlier reading stays.
 */
export function replacementTitle(
    source: { title: string; canonicalUrl: string },
    pageTitle: string | undefined,
): string | undefined {
    if (!pageTitle) return;
    const host = addressTitle(source.canonicalUrl);
    if (source.title !== host) return;
    if (siteName(pageTitle) === siteName(host) || URL.canParse(pageTitle))
        return;
    return pageTitle;
}
