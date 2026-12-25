import {
    type DateEvidence,
    type DocumentDates,
    newer,
    parseProviderDate,
} from "./documentDates";
import { canonicalFramingUrl } from "./framingUrls";

type ComparisonDate = Pick<DateEvidence, "value" | "precision">;
export type ChronologyReading = {
    url: string;
    title?: string;
    dates?: DocumentDates;
};
export type ChronologySearchResult = {
    url: string;
    title: string;
    publishedDate?: ComparisonDate;
    publishedAt?: string | null;
    reference?: string;
};
/** A search result that was neither cited nor read and is either undated or dated newer than every cited document. */
export type UnreadResult = {
    url: string;
    title: string;
    reference?: string;
    publishedAt: string | null;
};
export type NewerReadDocument = {
    url: string;
    title: string;
    publishedAt: string;
};

export function boundResultTitle(title: string) {
    return title.length > 96 ? `${title.slice(0, 93)}...` : title;
}

export function comparisonDate({ dates }: ChronologyReading) {
    const group =
        dates?.filing.status === "known" ? dates.filing : dates?.publication;
    return group?.status === "known"
        ? (group.evidence.find((item) => item.precision === "instant") ??
              group.evidence[0])
        : undefined;
}

/** Compares what the searches returned and what was read with the documents a basis cites. */
export function compareFramingEvidence(
    searchResults: ChronologySearchResult[],
    readings: ChronologyReading[],
    cited: ChronologyReading[],
): {
    citedDates: string[];
    unread: UnreadResult[];
    newerRead: NewerReadDocument[];
} {
    const citedUrls = new Set(
        cited.map((item) => canonicalFramingUrl(item.url)),
    );
    const readUrls = new Set(
        readings.map((item) => canonicalFramingUrl(item.url)),
    );
    const dates = cited
        .map(comparisonDate)
        .filter((date) => date !== undefined);
    const newerThanCited = (date: ComparisonDate) =>
        dates.every((citedDate) => newer(date, citedDate));

    // A date from any search makes the page dated, even where another search omits it.
    const found = new Map<string, UnreadResult>();
    const datedUrls = new Set<string>();
    for (const result of searchResults) {
        const url = canonicalFramingUrl(result.url);
        if (!url || citedUrls.has(url) || readUrls.has(url)) continue;
        const date =
            result.publishedDate ?? parseProviderDate(result.publishedAt ?? "");
        if (date) datedUrls.add(url);
        const previous = found.get(url);
        const reference = result.reference ?? previous?.reference;
        const publishedAt = [
            previous?.publishedAt,
            date && newerThanCited(date) ? date.value : undefined,
        ]
            .filter((value) => typeof value === "string")
            .sort()
            .at(-1);
        found.set(url, {
            url,
            title: result.title,
            ...(reference ? { reference } : {}),
            publishedAt: publishedAt ?? null,
        });
    }
    const unread = [...found.values()].filter(
        ({ url, publishedAt }) => publishedAt !== null || !datedUrls.has(url),
    );

    const newerRead = new Map<string, NewerReadDocument>();
    for (const reading of readings) {
        const url = canonicalFramingUrl(reading.url);
        const date = comparisonDate(reading);
        if (!date || !url || citedUrls.has(url) || dates.length === 0) continue;
        if (!newerThanCited(date)) continue;
        const document = {
            url,
            title: reading.title ?? url,
            publishedAt: date.value,
        };
        newerRead.set(JSON.stringify(document), document);
    }

    return {
        citedDates: [...new Set(dates.map((date) => date.value))].sort(),
        unread: unread.sort((a, b) => a.url.localeCompare(b.url)),
        newerRead: [...newerRead]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([, document]) => document),
    };
}

/** Page titles are untrusted text: repairs quote them as bounded data. */
export function unhandledResultIssues(unhandled: readonly UnreadResult[]) {
    if (!unhandled.length) return [];
    const one = unhandled.length === 1;
    return [
        {
            path: "setAsideResults",
            expected: `${unhandled.length} search ${one ? "result is unread and is dated newer than the cited documents. Read it, or list its reference" : "results are unread and are dated newer than the cited documents. Read each one, or list its reference"} in setAsideResults with the reason it does not change the event or program. Undated results need no entry: the application lists the unopened ones. Any result not listed below is returned by the next save.`,
        },
        ...unhandled.map(({ url, title, reference, publishedAt }) => ({
            path: "setAsideResults",
            expected: `${reference ?? url}: published ${publishedAt}, title ${JSON.stringify(boundResultTitle(title))}`,
        })),
    ];
}
