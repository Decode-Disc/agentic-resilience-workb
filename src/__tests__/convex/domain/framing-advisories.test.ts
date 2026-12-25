import {
    documentDates,
    providerDateEvidence,
} from "@convex/domain/documentDates";
import { compareFramingEvidence } from "@convex/domain/framingAdvisories";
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
    const facts = compareFramingEvidence(searchResults, reads, cited);
    expect(facts).toEqual({
        citedDates: ["2026-06-01", "2026-06-02T10:00:00Z"],
        unread: [
            {
                url: "https://example.org/later",
                title: "later",
                publishedAt: "2026-06-04",
            },
            {
                url: "https://example.org/uncertain",
                title: "uncertain",
                publishedAt: null,
            },
        ],
        newerRead: [
            {
                url: "https://example.org/uncited",
                title: "https://example.org/uncited",
                publishedAt: "2026-06-05",
            },
        ],
    });
    expect(
        compareFramingEvidence(
            searchResults.reverse(),
            reads.reverse(),
            cited.reverse(),
        ),
    ).toEqual(facts);
});

test("the same page found by two searches is one unread result", () => {
    const page = {
        title: "Update",
        url: "https://example.org/update",
        publishedAt: "2026-06-04",
    };
    expect(
        compareFramingEvidence(
            [
                { ...page, reference: "first:0" },
                { ...page, reference: "second:3" },
            ],
            [],
            [reading("cited", "2026-06-02")],
        ).unread,
    ).toEqual([{ ...page, reference: "second:3" }]);
});

test("a page that one search dates no later than the cited documents is not unread, however another lists it", () => {
    const page = { title: "Update", url: "https://example.org/update" };
    for (const searchResults of [
        [{ ...page, publishedAt: "2026-06-01" }, page],
        [page, { ...page, publishedAt: "2026-06-01" }],
        [{ ...page, publishedAt: "2026-06-02" }],
    ])
        expect(
            compareFramingEvidence(
                searchResults,
                [],
                [reading("cited", "2026-06-02")],
            ).unread,
        ).toEqual([]);
});

test("competing evidence with conflicting dates supplies no ordering fact", () => {
    const conflict = reading("conflict", "2025-01-01");
    conflict.dates.publication.status = "conflict";
    const nothing = { citedDates: [], unread: [], newerRead: [] };
    expect(compareFramingEvidence([], [conflict], [])).toEqual(nothing);
    expect(
        compareFramingEvidence(
            [],
            [reading("other", "2024-01-01")],
            [conflict],
        ),
    ).toEqual(nothing);
    expect(
        compareFramingEvidence(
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
        citedDates: [],
        unread: [{ url: "https://example.org/release" }],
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
        compareFramingEvidence(
            [],
            [reading("other", "2025-05-11")],
            [conflictingReading],
        ).newerRead,
    ).toEqual([]);
});

test("a changed date on the same search result changes the comparison independently of arrival order", () => {
    const original = {
        url: "https://example.org/update",
        title: "Release",
        publishedAt: "2026-12-01",
    };
    const revised = { ...original, publishedAt: "2026-12-02" };
    const facts = compareFramingEvidence([original, revised], [], []);
    expect(facts).not.toEqual(compareFramingEvidence([original], [], []));
    expect(facts).toEqual(
        compareFramingEvidence([revised, original, revised], [], []),
    );
});

test("an unresolved event without any cited candidate does not turn previously read background into competing evidence", () => {
    const background = reading("background", "2026-01-01");
    expect(compareFramingEvidence([], [background], []).newerRead).toEqual([]);
    expect(
        compareFramingEvidence(
            [],
            [background],
            [reading("cited", "2025-01-01")],
        ).newerRead,
    ).toMatchObject([{ url: "https://example.org/background" }]);
});
