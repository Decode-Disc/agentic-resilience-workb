/** Read the active environment, which Convex can replace between Node invocations. */
export function readFirecrawlApiKey(): string | undefined {
    return (
        (typeof process === "undefined"
            ? undefined
            : process.env?.FIRECRAWL_API_KEY?.trim()) || undefined
    );
}

export function isFirecrawlConfigured(): boolean {
    return readFirecrawlApiKey() !== undefined;
}
