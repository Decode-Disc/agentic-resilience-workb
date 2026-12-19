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
};

export function comparisonDate({ dates }: ChronologyReading) {
    const group =
        dates?.filing.status === "known" ? dates.filing : dates?.publication;
    return group?.status === "known"
        ? (group.evidence.find((item) => item.precision === "instant") ??
              group.evidence[0])
        : undefined;
}

/** Returns canonical documentary facts for an open candidate comparison. */
export function competingSearchResultFacts(
    searchResults: ChronologySearchResult[],
    readings: ChronologyReading[],
    cited: ChronologyReading[],
    basis: "open" | "public" | "unresolved_event" = "open",
) {
    const citedUrls = new Set(
        cited.map((item) => canonicalFramingUrl(item.url)),
    );
    const readUrls = new Set(
        readings.map((item) => canonicalFramingUrl(item.url)),
    );
    const dates = cited
        .map(comparisonDate)
        .filter((date) => date !== undefined);
    const facts: {
        url: string;
        title: string;
        publishedAt: string | null;
        reason: "undated" | "unread" | "uncited";
    }[] = [];
    function add(
        url: string,
        title: string,
        date: ComparisonDate | undefined,
        reason: "unread" | "uncited",
    ) {
        if (date && !dates.every((citedDate) => newer(date, citedDate))) return;
        facts.push({
            url,
            title,
            publishedAt: date?.value ?? null,
            reason: date ? reason : "undated",
        });
    }
    for (const searchResult of searchResults) {
        const url = canonicalFramingUrl(searchResult.url);
        if (url && !citedUrls.has(url) && !readUrls.has(url))
            add(
                url,
                searchResult.title,
                searchResult.publishedDate ??
                    parseProviderDate(searchResult.publishedAt ?? ""),
                "unread",
            );
    }
    for (const reading of readings) {
        const url = canonicalFramingUrl(reading.url);
        const date = comparisonDate(reading);
        if (
            date &&
            url &&
            !citedUrls.has(url) &&
            (basis === "open" || dates.length > 0)
        )
            add(url, reading.title ?? url, date, "uncited");
    }
    facts.sort(
        (a, b) =>
            a.url.localeCompare(b.url) ||
            JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
    return facts.length
        ? {
              candidateDates: [
                  ...new Set(dates.map((date) => date.value)),
              ].sort(),
              searchResults: facts.filter(
                  (item, index) =>
                      JSON.stringify(item) !== JSON.stringify(facts[index - 1]),
              ),
          }
        : null;
}
