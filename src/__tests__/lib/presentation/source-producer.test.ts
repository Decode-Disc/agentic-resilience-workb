import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { describe, expect, test } from "vitest";
import { overview, run } from "@/__tests__/setup/sources-workspace-fixtures";
import {
    filterSourcesRows,
    type SourcesRow,
    sourcesFilterValues,
    sourcesMatrixRow,
    sourcesPreparationView,
    sourcesReaderDocument,
} from "@/lib/presentation/sources";

type Producer = SourcesRow["producer"];
type Check = Extract<Producer, { state: "stated" }>["check"];
type Nature = Extract<Producer, { state: "stated" }>["nature"];
type Reading = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.getSource>
>;

const SITE = "https://harbor-ledger.example/original";

function row(
    patch: Partial<Omit<SourcesRow, "sourceId">> & { sourceId?: string } = {},
): SourcesRow {
    const sourceId = patch.sourceId ?? "doc";
    return {
        preparationId: overview.preparationId,
        capture: null,
        retainedSnapshot: null,
        qualification: { status: "not_recorded" },
        title: sourceId,
        url: `https://aggregator.example/${sourceId}`,
        host: "aggregator.example",
        origin: "exa",
        analystSupplied: false,
        producer: { state: "not_examined" },
        reading: "full",
        membership: "retained",
        contextOnly: false,
        contributions: null,
        limitations: [],
        ...patch,
        sourceId: sourceId as Id<"sources">,
    };
}

function stated(check: Check, nature: Nature = "news_organization"): Producer {
    return { state: "stated", name: "Harbor Ledger", nature, check };
}

function readingOf(source: SourcesRow, producerPassage?: string): Reading {
    return {
        source,
        ...(producerPassage ? { producerPassage } : {}),
        capture: null,
        excerpts: "none",
        sections: [],
        contributions: [],
        observedLinks: [],
        historyStatus: "available",
    };
}

const reader = (producer: Producer, passage?: string) =>
    sourcesReaderDocument(readingOf(row({ producer }), passage), overview);

const confirmed: Check = {
    state: "confirmed",
    check: "address",
    address: SITE,
};

describe("row label", () => {
    test.each([
        [{ state: "official", owner: "regulator" }, "Regulatory filing"],
        [{ state: "official", owner: "company" }, "Company-authored"],
        [stated(confirmed), "Harbor Ledger · confirmed"],
        [
            stated({ state: "not_confirmed", reason: "ambiguous_name" }),
            "Harbor Ledger · not confirmed",
        ],
        [stated({ state: "pending" }), "Harbor Ledger · not checked yet"],
        [{ state: "not_established" }, "Producer not established"],
        [{ state: "not_stated" }, "Producer not stated"],
        [{ state: "not_examined" }, "Producer not examined"],
    ] satisfies [Producer, string][])("reads %o", (producer, label) => {
        expect(sourcesMatrixRow(row({ producer })).relationship).toBe(label);
        expect(reader(producer).contributionLabel).toContain(label);
    });

    test("an analyst-added document shows its producer and keeps who added it", () => {
        const added = row({
            analystSupplied: true,
            origin: "analyst_url",
            producer: stated(confirmed),
        });
        const matrix = sourcesMatrixRow(added);
        expect(matrix.relationship).toBe("Harbor Ledger · confirmed");
        expect(matrix.meta).toContain("Added by analyst");
        const open = sourcesReaderDocument(readingOf(added), overview);
        expect(open.contributionLabel).toContain("Harbor Ledger · confirmed");
        expect(open.contributionLabel).toContain("Added by analyst");
    });
});

describe("reader", () => {
    test.each([
        ["address", "The document is on the producer's official site."],
        [
            "declared_original",
            "The page declares its original on the producer's site.",
        ],
        ["title_search", "The same title was found on the producer's site."],
    ] as const)("says how a %s check confirmed", (check, detail) => {
        expect(
            reader(
                stated({ state: "confirmed", check, address: SITE }),
                "(Harbor Ledger) -",
            ).producer,
        ).toEqual({
            status: "Confirmed on the producer's site",
            detail,
            link: { href: SITE, label: "Open supporting page" },
            passage: "(Harbor Ledger) -",
        });
    });

    test("offers no link for an address that is not a web page", () => {
        expect(
            reader(
                stated({
                    state: "confirmed",
                    check: "address",
                    address: "javascript:alert(1)",
                }),
            ).producer?.link,
        ).toBeUndefined();
    });

    test.each([
        [
            { reason: "no_known_official_site" },
            "No official site is known for this producer.",
        ],
        [
            { reason: "ambiguous_name" },
            "Several organizations share this name.",
        ],
        [
            { reason: "not_found_on_official_site" },
            "The same title was not found on the producer's site.",
        ],
        [
            { reason: "lookup_unavailable" },
            "The producer's official site could not be looked up.",
        ],
        [
            { reason: "search_not_run" },
            "The search on the producer's site was not run.",
        ],
        [
            { reason: "search_not_run", limit: "no_searchable_title" },
            "The search on the producer's site was not run. The document has no title to search for.",
        ],
        [
            { reason: "search_not_run", limit: "search_unavailable" },
            "The search on the producer's site was not run. The search service was unavailable.",
        ],
    ] as const)("explains an unconfirmed statement: %o", (cause, detail) => {
        const open = reader(
            stated({ state: "not_confirmed", ...cause }),
            "(Harbor Ledger) -",
        );
        expect(open.producer).toEqual({
            status: "Stated by the document, not confirmed",
            detail,
            passage: "(Harbor Ledger) -",
        });
        expect(JSON.stringify(open)).not.toMatch(
            /no_known_official_site|ambiguous_name|not_found_on_official_site|lookup_unavailable|search_not_run|no_searchable_title|search_unavailable/,
        );
    });

    test("says a pending statement is not checked yet", () => {
        expect(reader(stated({ state: "pending" })).producer).toEqual({
            status: "Stated by the document, not checked yet",
        });
    });

    test.each([
        { state: "official", owner: "company" },
        { state: "not_established" },
        { state: "not_stated" },
        { state: "not_examined" },
    ] satisfies Producer[])("adds nothing for %o", (producer) => {
        expect(reader(producer).producer).toBeUndefined();
    });
});

describe("groups", () => {
    const groups: [string, string, SourcesRow][] = [
        [
            "regulatory",
            "10-K",
            row({
                sourceId: "filing",
                secForm: "10-k",
                filingKind: "regulatory_annual",
                producer: { state: "official", owner: "regulator" },
            }),
        ],
        [
            "company",
            "CO",
            row({
                sourceId: "official",
                producer: { state: "official", owner: "company" },
            }),
        ],
        [
            "company",
            "CO",
            row({
                sourceId: "release",
                producer: stated(confirmed, "company"),
            }),
        ],
        [
            "news",
            "NEWS",
            row({ sourceId: "story", producer: stated(confirmed) }),
        ],
        [
            "research",
            "RES",
            row({
                sourceId: "note",
                producer: stated(confirmed, "research_or_analysis_firm"),
            }),
        ],
        [
            "public_body",
            "GOV",
            row({
                sourceId: "ruling",
                producer: stated(confirmed, "public_body"),
            }),
        ],
        [
            "other",
            "DOC",
            row({
                sourceId: "association",
                producer: stated(confirmed, "other_organization"),
            }),
        ],
        [
            "other",
            "DOC",
            row({
                sourceId: "unclassified",
                producer: stated(confirmed, "not_established"),
            }),
        ],
        [
            "unknown",
            "DOC",
            row({
                sourceId: "silent",
                producer: { state: "not_established" },
            }),
        ],
        [
            "unknown",
            "DOC",
            row({ sourceId: "older", producer: { state: "not_stated" } }),
        ],
        ["unknown", "DOC", row({ sourceId: "unread" })],
    ];
    const rows = groups.map(([, , entry]) => entry);

    test.each(groups)("files %s with the %s tag", (group, tag, entry) => {
        expect(sourcesMatrixRow(entry).docType).toBe(tag);
        expect(
            filterSourcesRows(rows, "", sourcesFilterValues({ kind: group })),
        ).toContain(entry);
    });

    test("each filter keeps only its group", () => {
        const sizes = [
            "regulatory",
            "company",
            "news",
            "research",
            "public_body",
            "other",
            "unknown",
        ].map(
            (kind) =>
                filterSourcesRows(rows, "", sourcesFilterValues({ kind }))
                    .length,
        );
        expect(sizes).toEqual([1, 2, 1, 1, 1, 2, 3]);
    });

    test("the preparation overview lists the groups found, and who added documents", () => {
        const view = sourcesPreparationView(overview, run, [
            row({
                sourceId: "story",
                analystSupplied: true,
                producer: stated(confirmed),
            }),
            row({ sourceId: "unread" }),
        ]);
        expect(view.collect.families.map((family) => family.label)).toEqual([
            "News",
            "Producer not known",
            "Added by analyst",
        ]);
    });

    test("search finds a producer's name", () => {
        expect(
            filterSourcesRows(rows, "harbor ledger", sourcesFilterValues({}))
                .length,
        ).toBe(6);
    });

    test("nothing calls a document independent from its site or nature", () => {
        const text = JSON.stringify(
            rows.map((entry) => {
                const matrix = sourcesMatrixRow(entry);
                return [matrix.meta, matrix.relationship, matrix.docType];
            }),
        );
        expect(text).not.toMatch(/independent/i);
    });
});
