import {
    documentDates,
    providerDateEvidence,
} from "@convex/domain/documentDates";
import { competingLeadFacts } from "@convex/domain/framingAdvisories";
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
        dates: documentDates({ metadata, text: "" }),
    };
}

test("compares an unread lead against every cited date and judges a read lead by its document", () => {
    const cited = [
        reading("filing", "2026-09-01", "2026-06-01"),
        reading("instant", "2026-06-02T10:00:00Z"),
    ];
    const lead = (name: string, publishedAt: string | null) => ({
        title: name,
        url: `https://example.org/${name}`,
        publishedAt,
    });
    const leads = [
        lead("uncertain", null),
        lead("overlap", "2026-06-02"),
        lead("later", "2026-06-04"),
        lead("already-read", "2026-12-31"),
    ];
    const reads = [
        reading("already-read", "2026-05-01"),
        reading("uncited", "2026-06-05"),
    ];
    const facts = competingLeadFacts(leads, reads, cited);
    expect(facts?.candidateDates).toEqual([
        "2026-06-01",
        "2026-06-02T10:00:00Z",
    ]);
    expect(facts?.leads.map((l) => [l.title, l.reason])).toEqual([
        ["later", "unread"],
        ["uncertain", "undated"],
        ["https://example.org/uncited", "uncited"],
    ]);
    expect(
        competingLeadFacts(leads.reverse(), reads.reverse(), cited.reverse()),
    ).toEqual(facts);
});

test("competing evidence with conflicting dates supplies no ordering fact", () => {
    const conflict = reading("conflict", "2025-01-01");
    conflict.dates.publication.status = "conflict";
    expect(competingLeadFacts([], [conflict], [])).toBeNull();
    expect(
        competingLeadFacts([], [reading("other", "2024-01-01")], [conflict]),
    ).toMatchObject({ candidateDates: [], leads: [{ reason: "uncited" }] });
});

test("uses a known publication date when no filing date is established", () => {
    const candidate = reading("candidate", "2025-05-12", "2025-05-10");
    candidate.dates.filing.status = "conflict";
    expect(
        competingLeadFacts([], [reading("other", "2025-05-11")], [candidate]),
    ).toBeNull();
});

test("a changed date on the same lead changes advice independently of arrival order", () => {
    const original = {
        url: "https://example.org/update",
        title: "Release",
        publishedAt: "2026-12-01",
    };
    const revised = { ...original, publishedAt: "2026-12-02" };
    const facts = competingLeadFacts([original, revised], [], []);
    expect(facts).not.toEqual(competingLeadFacts([original], [], []));
    expect(facts).toEqual(
        competingLeadFacts([revised, original, revised], [], []),
    );
});

test("an unresolved event without any cited candidate does not turn previously read background into competing evidence", () => {
    const background = reading("background", "2026-01-01");
    expect(
        competingLeadFacts([], [background], [], "unresolved_event"),
    ).toBeNull();
    expect(competingLeadFacts([], [background], [], "open")).toMatchObject({
        leads: [{ reason: "uncited" }],
    });
});
