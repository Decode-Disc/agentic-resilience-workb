import {
    documentDates,
    providerDateEvidence,
} from "@convex/domain/documentDates";
import { competingSearchResultFacts } from "@convex/domain/framingAdvisories";
import { expect, test } from "vitest";

function reading(path: string, publication: string, filing?: string) {
    const metadata = (
        [
            ["publication", publication],
            ["filing", filing],
        ] as const
    ).flatMap(([kind, raw]) => {
        const evidence =
            raw &&
            providerDateEvidence(raw, kind, {
                kind: "metadata",
                label: kind,
                raw,
            });
        return evidence ? [evidence] : [];
    });
    return {
        url: `https://example.org/${path}`,
        dates: documentDates(metadata),
    };
}

test("compares an unread search result against every cited date and judges a read search result by its document", () => {
    const cited = [
        reading("filing", "2026-09-01", "2026-06-01"),
        reading("instant", "2026-06-02T10:00:00Z"),
    ];
    const searchResult = (name: string, publishedAt: string | null) => ({
        title: name,
        url: `https://example.org/${name}`,
        publishedAt,
    });
    const searchResults = [
        searchResult("uncertain", null),
        searchResult("overlap", "2026-06-02"),
        searchResult("later", "2026-06-04"),
        searchResult("already-read", "2026-12-31"),
    ];
    const reads = [
        reading("already-read", "2026-05-01"),
        reading("uncited", "2026-06-05"),
    ];
    const facts = competingSearchResultFacts(searchResults, reads, cited);
    expect(facts?.candidateDates).toEqual([
        "2026-06-01",
        "2026-06-02T10:00:00Z",
    ]);
    expect(facts?.searchResults.map((l) => [l.title, l.reason])).toEqual([
        ["later", "unread"],
        ["uncertain", "undated"],
        ["https://example.org/uncited", "uncited"],
    ]);
    expect(
        competingSearchResultFacts(
            searchResults.reverse(),
            reads.reverse(),
            cited.reverse(),
        ),
    ).toEqual(facts);
});

test("competing evidence with conflicting dates supplies no ordering fact", () => {
    const conflict = reading("conflict", "2025-01-01");
    conflict.dates.publication.status = "conflict";
    expect(competingSearchResultFacts([], [conflict], [])).toBeNull();
    expect(
        competingSearchResultFacts(
            [],
            [reading("other", "2024-01-01")],
            [conflict],
        ),
    ).toBeNull();
    expect(
        competingSearchResultFacts(
            [
                {
                    title: "Release",
                    url: "https://example.org/release",
                    publishedAt: "2024-01-01",
                },
            ],
            [],
            [conflict],
        ),
    ).toMatchObject({
        candidateDates: [],
        searchResults: [{ reason: "unread" }],
    });
});

test("uses a known publication date when no filing date is established", () => {
    const conflictingReading = reading(
        "conflicting",
        "2025-05-12",
        "2025-05-10",
    );
    conflictingReading.dates.filing.status = "conflict";
    expect(
        competingSearchResultFacts(
            [],
            [reading("other", "2025-05-11")],
            [conflictingReading],
        ),
    ).toBeNull();
});

test("a changed date on the same search result changes advice independently of arrival order", () => {
    const original = {
        url: "https://example.org/update",
        title: "Release",
        publishedAt: "2026-12-01",
    };
    const revised = { ...original, publishedAt: "2026-12-02" };
    const facts = competingSearchResultFacts([original, revised], [], []);
    expect(facts).not.toEqual(competingSearchResultFacts([original], [], []));
    expect(facts).toEqual(
        competingSearchResultFacts([revised, original, revised], [], []),
    );
});

test("an unresolved event without any cited candidate does not turn previously read background into competing evidence", () => {
    const background = reading("background", "2026-01-01");
    expect(competingSearchResultFacts([], [background], [])).toBeNull();
    expect(
        competingSearchResultFacts(
            [],
            [background],
            [reading("cited", "2025-01-01")],
        ),
    ).toMatchObject({
        searchResults: [{ reason: "uncited" }],
    });
});
