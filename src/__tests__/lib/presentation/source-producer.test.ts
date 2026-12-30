import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { assert, describe, expect, test } from "vitest";
import { overview, run } from "@/__tests__/setup/sources-workspace-fixtures";
import {
    sourceChoices,
    sourceTypeLabel,
} from "@/lib/presentation/source-producer";
import {
    filterSourcesRows,
    type SourcesRow,
    sourceKindSummaries,
    sourcesMatrixRow,
    sourcesPreparationView,
    sourcesReaderDocument,
} from "@/lib/presentation/sources";

const matrixRow = (source: SourcesRow) => sourcesMatrixRow(source, overview);
const filterKind = (
    list: readonly SourcesRow[],
    kind: string | undefined,
    query = "",
) => filterSourcesRows(list, query, { kind }, overview);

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

function stated(
    check: Check,
    nature: Nature = "news_organization",
    name = "Harbor Ledger",
): Producer {
    return { state: "stated", name, nature, check };
}

const declaredBySite = (name = "Story Aggregator"): Producer => ({
    state: "declared_by_site",
    name,
});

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
        [
            { state: "official", owner: "regulator" },
            "Regulatory filing",
            "SEC filing",
            undefined,
        ],
        [
            { state: "official", owner: "company" },
            "Company-authored",
            "Company statement",
            undefined,
        ],
        [
            stated(confirmed),
            "Source: Harbor Ledger · origin confirmed",
            "Harbor Ledger",
            undefined,
        ],
        [
            stated({ state: "not_confirmed", reason: "ambiguous_name" }),
            "Source: Harbor Ledger · origin not confirmed",
            "Harbor Ledger · on aggregator.example",
            undefined,
        ],
        [
            stated({ state: "pending" }),
            "Source: Harbor Ledger · origin not checked yet",
            "Harbor Ledger · on aggregator.example",
            undefined,
        ],
        [
            declaredBySite(),
            "Source: Story Aggregator · declared by the site",
            "Story Aggregator · on aggregator.example",
            undefined,
        ],
        [
            { state: "not_established" },
            "Source not established",
            "aggregator.example",
            "Source not established",
        ],
        [
            { state: "not_stated" },
            "Source not stated",
            "aggregator.example",
            "Source not established",
        ],
        // The table says nothing of a document nobody examined; the open document does.
        [
            { state: "not_examined" },
            "Source not known yet",
            "aggregator.example",
            undefined,
        ],
    ] satisfies [
        Producer,
        string,
        string,
        string | undefined,
    ][])("reads %o", (producer, label, line, badge) => {
        const matrix = matrixRow(row({ producer }));
        expect(matrix.line).toBe(line);
        expect(matrix.leadingBadge?.label).toBe(badge);
        expect(reader(producer).contributionLabel).toContain(label);
    });

    test("an analyst-added document leaves the row untagged but keeps who added it in the reader", () => {
        const added = row({
            analystSupplied: true,
            origin: "analyst_url",
            producer: stated(confirmed),
        });
        const matrix = matrixRow(added);
        expect(matrix.line).toBe("Harbor Ledger");
        expect(matrix.line).not.toContain("Added by analyst");
        expect(matrix.leadingBadge).toBeUndefined();
        const open = sourcesReaderDocument(readingOf(added), overview);
        expect(open.contributionLabel).toContain(
            "Source: Harbor Ledger · origin confirmed",
        );
        expect(open.contributionLabel).toContain("Added by analyst");
    });

    test("several joint producers are named in plain English, never with the raw separator", () => {
        const producer: Producer = {
            state: "stated",
            name: "ALPHA INC; BETA, INC",
            nature: "other_organization",
            check: { state: "not_confirmed", reason: "ambiguous_name" },
        };
        const passage = "ALPHA INC and BETA, INC filed this motion.";
        const matrix = matrixRow(row({ producer }));
        const open = reader(producer, passage);
        expect(matrix.line).toBe(
            "ALPHA INC and BETA, INC · on aggregator.example",
        );
        expect(open.producer?.line).toBe(
            "Several organizations are called ALPHA INC and BETA, INC.",
        );
        expect(open.producer?.passage?.label).toBe(
            "Where ALPHA INC and BETA, INC is named",
        );
        expect(open.producer?.passage?.parts).toEqual([
            { text: "ALPHA INC", named: true },
            { text: " and ", named: false },
            { text: "BETA, INC", named: true },
            { text: " filed this motion.", named: false },
        ]);
        expect(JSON.stringify([matrix.line, open.producer])).not.toContain(";");
    });

    test("three joint producers are shortened in the table and kept whole in the reader", () => {
        const producer: Producer = {
            state: "stated",
            name: "A; B; C",
            nature: "other_organization",
            check: { state: "pending" },
        };
        expect(matrixRow(row({ producer })).line).toBe(
            "A and 2 others · on aggregator.example",
        );
        expect(reader(producer).contributionLabel).toContain(
            "Source: A, B and C · origin not checked yet",
        );
    });
});

describe("producer declared by the site", () => {
    const producer = declaredBySite();
    const source = row({ siteName: "Story Aggregator", producer });

    test("shows the declaration alone as the source, with no guessed document kind", () => {
        const matrix = matrixRow(source);
        expect(matrix.line).toBe("Story Aggregator");
        expect(matrix.toCheck).toEqual({
            text: "The source's name comes from the site itself.",
            reading: "unknown",
        });
        expect(matrix.docType).toBe("DOC");
        expect(sourceTypeLabel(source)).toBeUndefined();
        const open = sourcesReaderDocument(readingOf(source), overview);
        expect(open.contributionLabel).toBe(
            "Source: Story Aggregator · declared by the site",
        );
        expect(open.producer).toBeUndefined();
    });

    test("does not repeat the site name in the publishing line, and finds the name in search", () => {
        expect(matrixRow(source).line).toBe("Story Aggregator");
        expect(
            sourcesReaderDocument(readingOf(source), overview).publication,
        ).toBe("Published on aggregator.example");
        expect(
            filterKind(
                [source, row({ sourceId: "other" })],
                undefined,
                "story aggregator",
            ).map(({ sourceId }) => sourceId),
        ).toEqual(["doc"]);
    });

    test("belongs with other sources, never with unknown sources", () => {
        expect(filterKind([source], "other")).toEqual([source]);
        expect(filterKind([source], "unknown")).toEqual([]);
        expect(
            sourcesPreparationView(overview, run, [
                source,
            ]).collect.families.map((family) => family.label),
        ).toEqual(["Other sources"]);
    });
});

describe("publishing site", () => {
    test.each([
        [
            "a site that republishes another producer's story",
            { siteName: "Story Aggregator", producer: stated(confirmed) },
            "Harbor Ledger",
            "Published on Story Aggregator (aggregator.example)",
        ],
        [
            "a site whose producer is not established",
            {
                siteName: "Story Aggregator",
                producer: { state: "not_established" },
            },
            "aggregator.example",
            "Published on Story Aggregator (aggregator.example)",
        ],
        [
            "a producer publishing on its own site",
            { siteName: "HARBOR LEDGER", producer: stated(confirmed) },
            "Harbor Ledger",
            "Published on aggregator.example",
        ],
        [
            "a site that gives no name",
            {},
            "aggregator.example",
            "Published on aggregator.example",
        ],
    ] satisfies [
        string,
        Partial<Omit<SourcesRow, "sourceId">>,
        string,
        string,
    ][])("names %s with its address, in the table and the reader", (_, patch, line, publication) => {
        const source = row(patch);
        expect(matrixRow(source).line).toBe(line);
        expect(
            sourcesReaderDocument(readingOf(source), overview).publication,
        ).toBe(publication);
    });

    test("is found by the document search", () => {
        const rows = [
            row({ sourceId: "one", siteName: "Story Portal" }),
            row({ sourceId: "two" }),
        ];
        expect(
            filterKind(rows, undefined, "story portal").map(
                ({ sourceId }) => sourceId,
            ),
        ).toEqual(["one"]);
    });
});

describe("reader", () => {
    const passage = "(Harbor Ledger) -";
    const quoted = {
        label: "Where Harbor Ledger is named",
        parts: [
            { text: "(", named: false },
            { text: "Harbor Ledger", named: true },
            { text: ") -", named: false },
        ],
    };

    test("adds only the passage to a confirmation by address", () => {
        expect(reader(stated(confirmed), passage).producer).toEqual({
            passage: quoted,
        });
        expect(reader(stated(confirmed)).producer).toBeUndefined();
    });

    test.each([
        ["title_search", "Also published on harbor-ledger.example"],
        ["declared_original", "Original on harbor-ledger.example"],
    ] as const)("links the page a %s check found", (check, label) => {
        const href = "https://www.harbor-ledger.example/original";
        expect(
            reader(
                stated({ state: "confirmed", check, address: href }),
                passage,
            ).producer,
        ).toEqual({ link: { href, label }, passage: quoted });
    });

    test("offers no link for an address that is not a web page", () => {
        expect(
            reader(
                stated({
                    state: "confirmed",
                    check: "title_search",
                    address: "javascript:alert(1)",
                }),
            ).producer,
        ).toBeUndefined();
    });

    test.each([
        [
            { reason: "no_known_official_site" },
            "No official site found for Harbor Ledger.",
        ],
        [
            { reason: "ambiguous_name" },
            "Several organizations are called Harbor Ledger.",
        ],
        [
            { reason: "not_found_on_official_site" },
            "This title was not found on Harbor Ledger's site.",
        ],
        [{ reason: "lookup_unavailable" }, "The origin could not be checked."],
        [
            { reason: "search_not_run", limit: "search_unavailable" },
            "The origin could not be checked.",
        ],
        [
            { reason: "search_not_run", limit: "no_searchable_title" },
            "The origin could not be checked: this document has no title.",
        ],
        [
            { reason: "search_not_run" },
            "Harbor Ledger's site was not searched.",
        ],
    ] as const)("explains an unconfirmed origin in one line: %o", (cause, line) => {
        const open = reader(
            stated({ state: "not_confirmed", ...cause }),
            passage,
        );
        expect(open.producer).toEqual({ line, passage: quoted });
        expect(JSON.stringify(open)).not.toMatch(
            /no_known_official_site|ambiguous_name|not_found_on_official_site|lookup_unavailable|search_not_run|no_searchable_title|search_unavailable/,
        );
    });

    test("uses the possessive of a name ending in s", () => {
        expect(
            reader({
                state: "stated",
                name: "Harbor Times",
                nature: "news_organization",
                check: {
                    state: "not_confirmed",
                    reason: "not_found_on_official_site",
                },
            }).producer?.line,
        ).toBe("This title was not found on Harbor Times' site.");
    });

    test("capitalizes a leading article only where the name starts the text", () => {
        const named = (name: string): Producer => ({
            state: "stated",
            name,
            nature: "public_body",
            check: { state: "not_confirmed", reason: "ambiguous_name" },
        });
        const article = named("the Harbor Department");
        expect(matrixRow(row({ producer: article })).line).toBe(
            "The Harbor Department · on aggregator.example",
        );
        const open = reader(article, "Said the Harbor Department.").producer;
        expect(open?.line).toBe(
            "Several organizations are called the Harbor Department.",
        );
        expect(open?.passage?.label).toBe(
            "Where the Harbor Department is named",
        );
        expect(
            reader({
                state: "stated",
                name: "the Harbor Department",
                nature: "public_body",
                check: { state: "not_confirmed", reason: "search_not_run" },
            }).producer?.line,
        ).toBe("The Harbor Department's site was not searched.");
        expect(matrixRow(row({ producer: named("eHarbor") })).line).toContain(
            "eHarbor",
        );
    });

    test("adds only the passage while a check is pending", () => {
        expect(reader(stated({ state: "pending" }), passage).producer).toEqual({
            passage: quoted,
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

describe("naming passage excerpt", () => {
    /** The excerpt as read, with each marked name in brackets. */
    const excerpt = (passage: string, name = "Harbor Ledger") =>
        reader(
            {
                state: "stated",
                name,
                nature: "news_organization",
                check: { state: "pending" },
            },
            passage,
        )
            .producer?.passage?.parts.map((part) =>
                part.named ? `[${part.text}]` : part.text,
            )
            .join("");

    test("keeps the byline sentence and says text was left out", () => {
        expect(
            excerpt(
                "EXAMPLE CITY, March 3 (Reuters) - A tool was described. It runs claims. Shares rose.",
                "Reuters",
            ),
        ).toBe("EXAMPLE CITY, March 3 ([Reuters]) - A tool was described. …");
    });

    test("keeps every naming sentence, such as a photo credit and a dateline", () => {
        expect(
            excerpt(
                "A worker checks a rack. AFP\n\nThe photo was taken in May.\n\nEXAMPLE CITY (AFP) - An onslaught of tools arrived. Buyers waited.",
                "AFP",
            ),
        ).toBe(
            "… [AFP] … EXAMPLE CITY ([AFP]) - An onslaught of tools arrived. …",
        );
    });

    test("never cuts inside a sentence the platform splitter keeps whole", () => {
        // A dash after a full stop continues the sentence.
        expect(
            excerpt(
                "The photo was taken in May. — AFP EXAMPLE CITY: Tools arrived. Buyers waited.",
                "AFP",
            ),
        ).toBe(
            "The photo was taken in May. — [AFP] EXAMPLE CITY: Tools arrived. …",
        );
    });

    test("joins adjacent kept sentences as the document writes them", () => {
        expect(
            excerpt("Harbor Ledger reported it. Harbor Ledger said no more."),
        ).toBe("[Harbor Ledger] reported it. [Harbor Ledger] said no more.");
    });

    test("matches the name as the acceptance rule does: case and spacing", () => {
        expect(excerpt("By HARBOR\n LEDGER staff.")).toBe(
            "By [HARBOR\n LEDGER] staff.",
        );
        expect(excerpt("Copyright HARBOR  LEDGER.")).toBe(
            "Copyright [HARBOR  LEDGER].",
        );
    });

    test("keeps both sentences of a name the sentence splitter cuts", () => {
        expect(
            excerpt("It was ruled. So said the U.S. Office.", "U.S. Office"),
        ).toContain("[U.S. Office]");
    });

    test("shows the whole passage unmarked when the name is not located", () => {
        const passage = "First sentence. Second Harbor Ledgers sentence.";
        expect(excerpt(passage)).toBe(passage);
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
            "individual",
            "DOC",
            row({
                sourceId: "person",
                producer: stated(confirmed, "individual", "Jane Roe"),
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
        expect(matrixRow(entry).docType).toBe(tag);
        expect(filterKind(rows, group)).toContain(entry);
    });

    test("each filter keeps only its group", () => {
        const sizes = [
            "regulatory",
            "company",
            "news",
            "research",
            "public_body",
            "individual",
            "other",
            "unknown",
        ].map((kind) => filterKind(rows, kind).length);
        expect(sizes).toEqual([1, 2, 1, 1, 1, 1, 2, 3]);
    });

    test("individuals form their own group after public bodies", () => {
        const person = rows.find(({ sourceId }) => sourceId === "person");
        assert(person);
        expect(sourceTypeLabel(person)).toBe("Individual");
        const ids = sourceChoices.map(({ id }) => id);
        expect(ids.indexOf("individual")).toBeGreaterThan(
            ids.indexOf("public_body"),
        );
        expect(ids.indexOf("individual")).toBeLessThan(ids.indexOf("other"));
        expect(sourceChoices.find(({ id }) => id === "individual")?.label).toBe(
            "Individuals",
        );
    });

    test("the three source kinds split a dossier without overlap", () => {
        const kinds = ["regulatory", "company", "news_and_other"];
        expect(kinds.map((kind) => filterKind(rows, kind).length)).toEqual([
            1, 2, 9,
        ]);
        expect(
            sourceKindSummaries(rows).map(({ id, found }) => [id, found]),
        ).toEqual([
            ["regulatory", 1],
            ["company", 2],
            ["news_and_other", 9],
        ]);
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
            "Source not known",
            "Added by analyst",
        ]);
    });

    test("search finds a producer's name", () => {
        expect(filterKind(rows, undefined, "harbor ledger").length).toBe(6);
    });

    test("nothing calls a document independent from its site or nature", () => {
        const text = JSON.stringify(
            rows.map((entry) => {
                const matrix = matrixRow(entry);
                return [
                    matrix.line,
                    matrix.leadingBadge,
                    matrix.badges,
                    matrix.docType,
                ];
            }),
        );
        expect(text).not.toMatch(/independent/i);
    });
});
