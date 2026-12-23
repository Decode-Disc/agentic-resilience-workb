/** SEC addresses and identifiers, free of the parsers that read SEC documents: every hot-path mutation loads this file. */

export function normalizeCik(value: string | number): string {
    return String(value).replace(/^0+/, "") || "0";
}

/** SEC archive paths use compact accessions, while filing records use dashed accessions. */
export function canonicalSecAccession(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    if (/^\d{10}-\d{2}-\d{6}$/.test(value)) return value;
    if (!/^\d{18}$/.test(value)) return undefined;
    return `${value.slice(0, 10)}-${value.slice(10, 12)}-${value.slice(12)}`;
}

/** SEC submissions for the same CIK used to identify a filing. */
export function secSubmissionsUrl(cik: string): string {
    return secSubmissionsFileUrl(
        `CIK${normalizeCik(cik).padStart(10, "0")}.json`,
    );
}

export function secSubmissionsFileUrl(name: string): string {
    return `https://data.sec.gov/submissions/${name}`;
}

export function resolveDirectFilingUrl(canonicalUrl: string): string | null {
    if (
        canonicalUrl.startsWith("https://www.sec.gov/Archives/edgar/data/") &&
        (canonicalUrl.endsWith(".htm") ||
            canonicalUrl.endsWith(".html") ||
            canonicalUrl.endsWith(".txt"))
    ) {
        return canonicalUrl;
    }
    return null;
}
