import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { expect, test } from "vitest";
import {
    overview,
    overviewNeed,
    run,
} from "@/__tests__/setup/sources-workspace-fixtures";
import {
    filterSourcesRows,
    type SourcesFilterValues,
    type SourcesRow,
    sortSourcesRows,
    sourceFollowUpDraft,
    sourceKindSummaries,
    sourcesMatrixFilters,
    sourcesMatrixRow,
    sourcesPhasePresentation,
    sourcesPreparationView,
    sourcesReaderDocument,
    sourcesReaderGroups,
} from "@/lib/presentation/sources";
import { sourcesLocation, workspaceSearch } from "@/lib/workspace/navigation";

type Row = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.listSources>
>[number];
const row = (
    patch: Omit<Partial<Row>, "sourceId"> & { sourceId: string },
): SourcesRow => ({
    preparationId: "prep" as Row["preparationId"],
    capture: null,
    retainedSnapshot: null,
    qualification: { status: "not_recorded" },
    title: patch.sourceId,
    url: `https://example.com/${patch.sourceId}`,
    host: "example.com",
    origin: "exa",
    analystSupplied: false,
    producer: { state: "not_examined" },
    reading: "full",
    membership: "retained",
    contextOnly: false,
    contributions: null,
    limitations: [],
    ...patch,
    sourceId: patch.sourceId as Id<"sources">,
});
const rows = [
    row({
        sourceId: "filing",
        producer: { state: "official", owner: "regulator" },
    }),
    row({
        sourceId: "context",
        producer: { state: "official", owner: "company" },
        contextOnly: true,
    }),
    row({
        sourceId: "unread",
        reading: "not_captured",
        membership: "not_retained",
    }),
    row({
        sourceId: "failed",
        reading: "unavailable",
        membership: "not_retained",
    }),
    row({
        sourceId: "excluded",
        producer: {
            state: "stated",
            name: "Harbor Ledger",
            nature: "news_organization",
            check: { state: "pending" },
        },
        membership: "excluded",
    }),
];
const filterRows = (
    list: readonly SourcesRow[],
    values: SourcesFilterValues,
    query = "",
    base = overview,
) => filterSourcesRows(list, query, values, base);
const ids = (values: SourcesFilterValues, query = "") =>
    filterRows(rows, values, query).map((r) => r.sourceId);

test("selection filters keep retained, context-only, not retained and excluded apart", () => {
    expect(ids({ use: "retained" })).toEqual(["filing"]);
    expect(ids({ use: "context" })).toEqual(["context"]);
    expect(ids({ use: "not_read" })).toEqual(["unread"]);
    expect(ids({ use: "unreadable" })).toEqual(["failed"]);
    expect(ids({ use: "not_retained" })).toEqual([]);
    expect(ids({ use: "excluded" })).toEqual(["excluded"]);
    expect(ids({ kind: "company" })).toEqual(["context"]);
    expect(ids({ kind: "news" })).toEqual(["excluded"]);
    expect(ids({}, "FILING")).toEqual(["filing"]);
    expect(ids({ use: "unknown-option" })).toHaveLength(rows.length);
});

test("a manually added SEC filing matches both its provenance and its document kind", () => {
    const manual = row({
        sourceId: "manual-filing",
        producer: { state: "official", owner: "regulator" },
        secForm: "10-K",
        origin: "sec",
        analystSupplied: true,
    });
    const filings = [manual, ...rows];
    expect(filterRows(filings, { kind: "analyst_supplied" })).toEqual([manual]);
    expect(filterRows(filings, { kind: "regulatory" })).toEqual([
        manual,
        rows[0],
    ]);
});

const capture = {
    captureId: "capture-1" as Id<"sourceCaptures">,
    contentHash: "hash",
};
const recorded = {
    status: "recorded" as const,
    taskId: "task-1" as Id<"aiTaskResults">,
    version: 1,
    ...capture,
};

test("an incomplete capture stays a captured document and says so beside its source", () => {
    const saved = row({ sourceId: "saved", reading: "unknown", capture });
    expect(sourcesMatrixRow(saved, overview)).toMatchObject({
        missing: false,
        meta: expect.stringContaining("May be incomplete"),
    });
    expect(
        sourcesMatrixRow(row({ sourceId: "cut", reading: "partial" }), overview)
            .meta,
    ).toContain("Excerpt only");
    expect(
        sourcesMatrixRow(
            row({ sourceId: "busy", reading: "capturing" }),
            overview,
        ).meta,
    ).toContain("Capturing");
    expect(
        sourcesMatrixRow(row({ sourceId: "full", capture }), overview).meta,
    ).toBe("Published on example.com");
    expect(filterRows([saved], { use: "not_read" })).toEqual([]);
});

const framed = {
    ...overview,
    questions: [
        {
            id: "q-b",
            text: "Who controls coordination?",
            shortLabel: "Control",
        },
        { id: "q-a", text: "Where does value accrue?", shortLabel: "Value" },
    ],
    needs: [
        overviewNeed({
            id: "value",
            questionIds: ["q-a", "q-b"],
            sourceIds: ["both" as Id<"sources">],
        }),
        overviewNeed({
            id: "control",
            questionIds: ["q-b"],
            sourceIds: ["both" as Id<"sources">],
        }),
        overviewNeed({
            id: "segments",
            sourceIds: ["common" as Id<"sources">],
        }),
    ],
};

test("a row names each framed question it helps answer once, in question order", () => {
    expect(sourcesMatrixRow(row({ sourceId: "both" }), framed)).toMatchObject({
        questions: [
            { id: "q-b", label: "Q1", text: "Who controls coordination?" },
            { id: "q-a", label: "Q2", text: "Where does value accrue?" },
        ],
    });
    expect(
        sourcesMatrixRow(row({ sourceId: "both" }), framed).commonContext,
    ).toBeUndefined();
    expect(sourcesMatrixRow(row({ sourceId: "common" }), framed)).toMatchObject(
        { questions: [], commonContext: true },
    );
});

const optionsOf = (
    list: readonly SourcesRow[],
    id: string,
    values: SourcesFilterValues = {},
) =>
    sourcesMatrixFilters(framed, list, values)
        .find((filter) => filter.id === id)
        ?.options.map(({ label, count }) => [label, count]);

test("the question filter names each framed question and finds the documents serving it", () => {
    const served = [row({ sourceId: "both" }), row({ sourceId: "common" })];
    expect(optionsOf(served, "question")).toEqual([
        ["Any question", undefined],
        ["Q1 · Who controls coordination?", 1],
        ["Q2 · Where does value accrue?", 1],
        ["Common context", 1],
    ]);
    const found = (question: string) =>
        filterRows(served, { question }, "", framed).map((r) => r.sourceId);
    expect(found("q-a")).toEqual(["both"]);
    expect(found("common_context")).toEqual(["common"]);
    expect(found("gone")).toEqual(["both", "common"]);
});

test("filters offer only the choices found in the dossier, with their document count", () => {
    expect(optionsOf(rows, "use")).toEqual([
        ["Any selection", undefined],
        ["Retained", 1],
        ["Context", 1],
        ["Not read", 1],
        ["Could not be read", 1],
        ["Excluded", 1],
    ]);
    expect(optionsOf(rows, "kind")).toEqual([
        ["Any source", undefined],
        ["SEC filings", 1],
        ["Company statements", 1],
        ["News and other sources", 3],
        ["News", 1],
        ["Producer not known", 2],
    ]);
});

test("a filter that cannot narrow the table is left out, unless it is applied", () => {
    const unread = rows.filter(({ sourceId }) => sourceId === "unread");
    expect(sourcesMatrixFilters(framed, unread, {})).toEqual([]);
    expect(
        sourcesMatrixFilters(framed, unread, { use: "retained" }),
    ).toMatchObject([
        {
            id: "use",
            value: "retained",
            options: [{ id: "any" }, { id: "retained", count: 0 }, {}],
        },
    ]);
    expect(
        sourcesMatrixFilters(framed, rows, { use: "gone" }).find(
            ({ id }) => id === "use",
        )?.value,
    ).toBe("any");
});

test("a source group that repeats its kind is not listed twice", () => {
    expect(
        optionsOf(
            rows.filter(({ sourceId }) => sourceId !== "excluded"),
            "kind",
        )?.map(([label]) => label),
    ).toEqual([
        "Any source",
        "SEC filings",
        "Company statements",
        "News and other sources",
    ]);
});

test("the documents to check are found by what an analyst must verify", () => {
    const checked = [
        row({ sourceId: "sound", contributions: tallied(2) }),
        row({
            sourceId: "contradicted",
            contributions: { ...tallied(2), conflict: 1 },
        }),
        row({
            sourceId: "unsupported",
            contributions: { ...tallied(2), notEstablished: 1 },
        }),
        row({
            sourceId: "unchecked",
            contributions: { ...tallied(2), unchecked: 1 },
        }),
        row({
            sourceId: "limited",
            contributions: { ...tallied(2), restricted: 1 },
        }),
        row({
            sourceId: "republished",
            producer: {
                state: "stated",
                name: "Harbor Ledger",
                nature: "news_organization",
                check: { state: "not_confirmed", reason: "ambiguous_name" },
            },
        }),
        row({ sourceId: "cut", reading: "partial" }),
    ];
    const found = (check: string) =>
        filterRows(checked, { check }).map(({ sourceId }) => sourceId);
    expect(
        [
            "conflict",
            "not_established",
            "unchecked",
            "limited_use",
            "origin",
            "partial",
        ].map(found),
    ).toEqual([
        ["contradicted"],
        ["unsupported"],
        ["unchecked"],
        ["limited"],
        ["republished"],
        ["cut"],
    ]);
    expect(optionsOf(checked, "check")?.map(([label]) => label)).toEqual([
        "Any document",
        "Contradicted",
        "Not confirmed by the text",
        "Not checked",
        "Limited in use",
        "Origin not confirmed",
        "Excerpt only",
    ]);
});

test("a document no handoff has settled reads the same in the filter and the reader", () => {
    const undecided = [row({ sourceId: "undecided", membership: "pending" })];
    expect(sourcesReaderGroups(undecided).map(({ label }) => label)).toEqual([
        "Not decided yet",
    ]);
    expect(optionsOf([...undecided, ...rows], "use")).toContainEqual([
        "Not decided yet",
        1,
    ]);
});

test("each source kind accounts for every document found", () => {
    const summaries = sourceKindSummaries([
        ...rows,
        row({
            sourceId: "report",
            producer: { state: "official", owner: "regulator" },
            contributions: tallied(4),
        }),
        row({
            sourceId: "left",
            producer: { state: "official", owner: "regulator" },
            capture,
            membership: "not_retained",
            qualification: recorded,
            contributions: tallied(3),
        }),
    ]);
    expect(summaries).toEqual([
        {
            id: "regulatory",
            label: "SEC filings",
            found: 3,
            retained: 2,
            contributions: 4,
            left: "1 not retained",
        },
        {
            id: "company",
            label: "Company statements",
            found: 1,
            retained: 1,
            contributions: 0,
        },
        {
            id: "news_and_other",
            label: "News and other sources",
            found: 3,
            retained: 0,
            contributions: 0,
            noneRetained: true,
            left: "1 not read · 1 could not be read · 1 excluded",
        },
    ]);
});

test("a source kind still awaiting a decision is not reported as having none retained", () => {
    const [, company] = sourceKindSummaries([
        row({
            sourceId: "waiting",
            producer: { state: "official", owner: "company" },
            capture,
            membership: "pending",
        }),
    ]);
    expect(company).toEqual({
        id: "company",
        label: "Company statements",
        found: 1,
        retained: 0,
        contributions: 0,
        left: "1 not decided yet",
    });
});

test("a contributions cell leads with what needs attention and one readable statement", () => {
    const contributed = row({
        sourceId: "doc",
        capture,
        qualification: recorded,
        leadStatement: "Two repair networks skip the intake module.",
        contributions: {
            ...tallied(10),
            kinds: {
                asserted_fact: 6,
                attributed_argument: 4,
                forecast: 0,
                context: 0,
            },
            supported: 4,
            conflict: 1,
            notEstablished: 2,
            unchecked: 3,
            restricted: 5,
            effectiveUses: {
                documentary: 6,
                attributed_argument_only: 0,
                context_only: 0,
                blocked: 4,
            },
        },
    });
    expect(sourcesMatrixRow(contributed, overview).contributions).toEqual({
        count: 10,
        kinds: "6 stated as fact · 4 attributed to someone",
        alerts: [
            { id: "conflict", tone: "counter", label: "1 contradicted" },
            {
                id: "not_established",
                tone: "unknown",
                label: "2 not confirmed by the text",
            },
            { id: "unchecked", tone: "dashed", label: "3 not checked" },
            {
                id: "limited_use",
                tone: "dashed",
                label: "Some limited in use",
            },
        ],
        statement: "Two repair networks skip the intake module.",
    });
    expect(
        filterRows([contributed], {}, "intake module").map((r) => r.sourceId),
    ).toEqual(["doc"]);

    const internal = row({
        ...contributed,
        sourceId: "doc",
        leadStatement: "The check returned invalid_output for passage_3.",
    });
    expect(
        sourcesMatrixRow(internal, overview).contributions?.statement,
    ).toBeUndefined();
    expect(filterRows([internal], {}, "invalid_output")).toEqual([]);

    const empty = sourcesMatrixRow(
        row({ sourceId: "empty", capture, contributions: tallied(0) }),
        overview,
    );
    expect(empty.contributions).toEqual({ count: 0, alerts: [] });
    expect(empty.emptyContributionsLabel).toBeUndefined();
});

test.each([
    [
        { reading: "not_captured" },
        "Never read. Only the title and link are known.",
    ],
    [
        { reading: "unavailable" },
        "The capture failed. Only the title and link are known.",
    ],
    [{ reading: "capturing" }, "Capture under way."],
    [
        { reading: "full", capture },
        "Text saved, not evaluated. No contribution yet.",
    ],
] as const)("without contributions, %o says why", (patch, label) => {
    expect(
        sourcesMatrixRow(row({ sourceId: "doc", ...patch }), overview)
            .emptyContributionsLabel,
    ).toBe(label);
});

test("Sources locations survive the URL only within the Sources section", () => {
    expect(
        workspaceSearch({
            section: "sources",
            sourcesView: "reader",
            source: "abc",
            q: "filing",
            use: "context",
            check: "conflict",
        }),
    ).toEqual({
        section: "sources",
        sourcesView: "reader",
        source: "abc",
        q: "filing",
        use: "context",
        check: "conflict",
    });
    expect(
        workspaceSearch({ section: "overview", sourcesView: "matrix", q: "x" }),
    ).toEqual({ section: "overview" });
    expect(
        workspaceSearch({ section: "sources", sourcesView: "elsewhere" }),
    ).toEqual({ section: "sources" });
});

const allSourcesPhases = [
    "collecting",
    "waiting",
    "paused",
    "time_limit",
    "completed",
    "completed_with_gaps",
    "partly_prepared",
    "ended_without_material",
    "interrupted",
    "failed",
    "insufficient_evidence",
] as const;

test.each(
    allSourcesPhases,
)("the %s Sources phase reads as analyst copy", (phase) => {
    const copy = sourcesPhasePresentation(phase);
    for (const text of [copy.label, copy.title, copy.detail]) {
        expect(text).not.toMatch(/_|sources_prepared|execution|mission/i);
        expect(text).not.toMatch(
            /^Sources (is|used|handed|stopped|continues|reached)/,
        );
    }
    if (phase === "failed")
        expect(copy.detail).not.toMatch(/Start a new analysis|cannot continue/);
    if (phase === "time_limit") {
        expect(copy.detail).toContain("used its time window");
        expect(copy.title).toBe("The Source researcher reached its time limit");
    }
    if (phase === "ended_without_material")
        expect(copy).toMatchObject({
            workState: "blocked",
            label: "No material",
            title: "No usable material prepared",
        });
});

const tallied = (total: number) => ({
    total,
    kinds: {
        asserted_fact: total,
        attributed_argument: 0,
        forecast: 0,
        context: 0,
    },
    supported: total,
    conflict: 0,
    notEstablished: 0,
    unchecked: 0,
    restricted: 0,
    effectiveUses: {
        documentary: total,
        attributed_argument_only: 0,
        context_only: 0,
        blocked: 0,
    },
    inspectionOnly: 0,
});

test("the matrix leads with the documents that contribute most", () => {
    const sorted = sortSourcesRows([
        row({
            sourceId: "lead",
            membership: "not_retained",
            reading: "not_captured",
        }),
        row({ sourceId: "few", contributions: tallied(3) }),
        row({ sourceId: "many", contributions: tallied(15) }),
        row({
            sourceId: "unused",
            membership: "not_retained",
            contributions: tallied(3),
        }),
        row({ sourceId: "excluded", membership: "excluded" }),
        row({ sourceId: "pending", membership: "pending" }),
    ]).map((r) => r.sourceId);
    expect(sorted).toEqual([
        "many",
        "few",
        "unused",
        "pending",
        "lead",
        "excluded",
    ]);
});

test("the reader receives every Sources location key, including its starting point", () => {
    expect(
        sourcesLocation(
            workspaceSearch({
                section: "sources",
                sourcesView: "reader",
                source: "abc",
                need: "workflow",
                focus: "conflict",
                inventory: "1",
            }),
        ),
    ).toEqual({
        sourcesView: "reader",
        source: "abc",
        need: "workflow",
        focus: "conflict",
    });
});

test("links to the former Progress view open Overview, keeping their History alias", () => {
    expect(workspaceSearch({ section: "progress" })).toEqual({
        section: "overview",
    });
    expect(
        workspaceSearch({ section: "progress", detail: "timeline" }),
    ).toEqual({ section: "overview", detail: "timeline" });
    expect(workspaceSearch({ section: "sources", detail: "timeline" })).toEqual(
        {
            section: "sources",
        },
    );
});

const handedOffRun = { ...run, sourcesPhase: "completed" as const };

test("the preparation summary counts prepared needs that state a gap", () => {
    const single = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "complete",
            needs: [
                overviewNeed({
                    id: "insurer",
                    gap: "Only the issuer's own statements.",
                }),
            ],
        },
        handedOffRun,
        [],
    );
    expect(single.summary).toContain("1 prepared need records a gap.");

    const several = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "complete",
            needs: [
                overviewNeed({
                    id: "insurer",
                    gap: "Only the issuer's own statements.",
                }),
                overviewNeed({
                    id: "producer",
                    gap: "No independent producer was found.",
                }),
                overviewNeed({ id: "plain" }),
                overviewNeed({ id: "empty", outcome: "gap" }),
                overviewNeed({
                    id: "patent",
                    outcome: "unperformed",
                    unperformed: ["The patent register was unreachable."],
                }),
            ],
        },
        handedOffRun,
        [],
    );
    const summary = several.summary ?? "";
    expect(summary).toContain("2 prepared needs record a gap.");
    expect(summary.indexOf("found no usable public document")).toBeLessThan(
        summary.indexOf("record a gap"),
    );
    expect(summary.indexOf("record a gap")).toBeLessThan(
        summary.indexOf("no material"),
    );

    const none = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "complete",
            needs: [overviewNeed({ id: "plain" })],
        },
        handedOffRun,
        [],
    );
    expect(none.summary).not.toContain("a gap");
});

test("an agent note shared by two needs stays under both and yields no notice", () => {
    const sharedNote = "The patent register was unreachable.";
    const sharedGap = "Only the issuer's own statements describe these steps.";
    const view = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "partial",
            stopReasons: [],
            settlementNotes: [],
            needs: [
                overviewNeed({
                    id: "a",
                    outcome: "unperformed",
                    contributions: 0,
                    unperformed: [sharedNote],
                }),
                overviewNeed({
                    id: "b",
                    outcome: "unperformed",
                    contributions: 0,
                    unperformed: [sharedNote],
                }),
                overviewNeed({ id: "gap", gap: sharedGap }),
            ],
        },
        handedOffRun,
        [],
    );
    expect(view.notice).toBeUndefined();
    expect(view.needs.find((need) => need.id === "a")?.detail).toBe(sharedNote);
    expect(view.needs.find((need) => need.id === "b")?.detail).toBe(sharedNote);
    // The gap stays readable as the need's own detail, without a handoff prefix.
    expect(view.needs.find((need) => need.id === "gap")?.detail).toBe(
        sharedGap,
    );
});

test("the stop notice states the reasons and counts captured documents not evaluated", () => {
    const capture = {
        captureId: "capture-1" as Id<"sourceCaptures">,
        contentHash: "hash",
    };
    const unevaluated = (sourceId: string) =>
        row({
            sourceId,
            membership: "not_retained",
            capture,
        });
    const view = (rows: SourcesRow[]) =>
        sourcesPreparationView(
            {
                ...overview,
                materialOutcome: "partial",
                stopReasons: ["Its time window ended."],
                settlementNotes: [],
                needs: [],
            },
            handedOffRun,
            rows,
        );
    expect(view([unevaluated("one")]).notice?.reasons).toEqual([
        "Its time window ended.",
        "1 captured document was not evaluated.",
    ]);
    expect(
        view([unevaluated("one"), unevaluated("two")]).notice?.reasons,
    ).toEqual([
        "Its time window ended.",
        "2 captured documents were not evaluated.",
    ]);
    expect(view([]).notice?.reasons).toEqual(["Its time window ended."]);
});

test("a complete handoff shows no stop notice while a blocked one does", () => {
    const view = (materialOutcome: "complete" | "blocked") =>
        sourcesPreparationView(
            {
                ...overview,
                materialOutcome,
                stopReasons: ["Its time window ended."],
                settlementNotes: [],
                needs: [],
            },
            handedOffRun,
            [],
        );
    expect(view("complete").notice).toBeUndefined();
    expect(view("blocked").notice?.title).toBe(
        "The Source researcher stopped before finishing",
    );
});

test("a captured row without a recorded evaluation is not evaluated, not not retained", () => {
    const unevaluated = row({
        sourceId: "unevaluated",
        membership: "not_retained",
        capture,
    });
    const rejected = row({
        sourceId: "rejected",
        membership: "not_retained",
        capture,
        qualification: recorded,
    });
    const neverCaptured = row({
        sourceId: "unread",
        membership: "not_retained",
    });
    const all = [unevaluated, rejected, neverCaptured];
    const filtered = (use: string) =>
        filterRows(all, { use }).map((entry) => entry.sourceId);
    expect(filtered("not_evaluated")).toEqual(["unevaluated"]);
    expect(filtered("not_retained")).toEqual(["rejected"]);
    expect(filtered("not_read")).toEqual(["unread"]);
    expect(sourcesReaderGroups(all).map((group) => group.label)).toEqual([
        "Not evaluated",
        "Not read",
        "Not retained",
    ]);
    expect(
        sortSourcesRows([rejected, neverCaptured, unevaluated]).map(
            (entry) => entry.sourceId,
        ),
    ).toEqual(["unevaluated", "unread", "rejected"]);
    expect(sourceFollowUpDraft("challenge", neverCaptured)).toContain(
        "currently not read",
    );
    expect(all.map((entry) => sourcesMatrixRow(entry, overview).quiet)).toEqual(
        [true, true, true],
    );
});

test("the preparation summary states needs without material and no prepared incompleteness", () => {
    const view = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "partial",
            needs: [
                overviewNeed({
                    id: "incomplete",
                    unperformed: ["The patent register was unreachable."],
                }),
                overviewNeed({
                    id: "none",
                    outcome: "unperformed",
                    contributions: 0,
                    unperformed: ["The time window ended."],
                }),
                overviewNeed({
                    id: "empty",
                    outcome: "gap",
                    contributions: 0,
                }),
            ],
        },
        handedOffRun,
        [],
    );
    expect(view.summary).not.toContain("incomplete");
    expect(view.summary).toContain(
        "1 need has no material: its work was not carried out.",
    );
    const many = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "partial",
            needs: [
                overviewNeed({ id: "a", unperformed: ["One note."] }),
                overviewNeed({ id: "b", unperformed: ["Another note."] }),
                overviewNeed({
                    id: "c",
                    outcome: "unperformed",
                    contributions: 0,
                    unperformed: ["Third note."],
                }),
                overviewNeed({
                    id: "d",
                    outcome: "unperformed",
                    contributions: 0,
                    unperformed: ["Fourth note."],
                }),
            ],
        },
        handedOffRun,
        [],
    );
    expect(many.summary).not.toContain("incomplete");
    expect(many.summary).toContain(
        "2 needs have no material: their work was not carried out.",
    );
});

test("only prepared material with unperformed notes carries the incomplete mark", () => {
    const view = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "partial",
            needs: [
                overviewNeed({ id: "partial", unperformed: ["One note."] }),
                overviewNeed({ id: "blank", unperformed: ["  "] }),
                overviewNeed({ id: "plain" }),
                overviewNeed({
                    id: "stopped",
                    outcome: "unperformed",
                    contributions: 0,
                    unperformed: ["One note."],
                }),
            ],
        },
        handedOffRun,
        [],
    );
    const byId = new Map(view.needs.map((need) => [need.id, need]));
    expect(byId.get("partial")?.incomplete).toBe(true);
    expect(byId.get("blank")?.incomplete).toBeUndefined();
    expect(byId.get("plain")?.incomplete).toBeUndefined();
    expect(byId.get("stopped")?.incomplete).toBeUndefined();
});

test("only prepared material with a stated gap carries a stated-gap mark", () => {
    const view = sourcesPreparationView(
        {
            ...overview,
            materialOutcome: "complete",
            needs: [
                overviewNeed({
                    id: "prepared",
                    gap: "Only the issuer's own statements.",
                }),
                overviewNeed({ id: "blank", gap: "  " }),
                overviewNeed({ id: "plain" }),
                overviewNeed({
                    id: "gap",
                    outcome: "gap",
                    gap: "Nothing public was found.",
                }),
            ],
        },
        handedOffRun,
        [],
    );
    const byId = new Map(view.needs.map((need) => [need.id, need]));
    expect(byId.get("prepared")?.statedGap).toBe(true);
    expect(byId.get("blank")?.statedGap).toBeUndefined();
    expect(byId.get("plain")?.statedGap).toBeUndefined();
    expect(byId.get("gap")?.statedGap).toBeUndefined();
});

test("a contribution keeps its kind when contradicted, and any contradiction marks the shared passage", () => {
    type Reading = Parameters<typeof sourcesReaderDocument>[0];
    const contribution = (
        id: string,
        conclusion: Reading["contributions"][number]["conclusion"],
        passageOrders: number[],
    ): Reading["contributions"][number] => ({
        id,
        version: 1,
        kind: "asserted_fact",
        statement: `Statement ${id}.`,
        period: "FY2025",
        attribution: "Management",
        needIds: [],
        passageOrders,
        permittedUse: "context_only",
        needs: {},
        restrictions: [],
        conclusion,
        diagnostic: "The call defines scope differently.",
        restricted: false,
    });
    const document = sourcesReaderDocument(
        {
            source: row({ sourceId: "filing" }),
            capture: null,
            excerpts: "cited",
            sections: [
                {
                    id: "s1",
                    passages: [1, 2, 3].map((order) => ({
                        order,
                        quotation: `Passage ${order}.`,
                    })),
                },
            ],
            contributions: [
                contribution("first", "supported", [1, 2]),
                contribution("second", "documentary_conflict", [2]),
            ],
            observedLinks: [],
            historyStatus: "available",
        },
        overview,
    );
    expect(
        document.contributions.map(({ kind, contradicted }) => ({
            kind,
            contradicted,
        })),
    ).toEqual([
        { kind: "fact", contradicted: false },
        { kind: "fact", contradicted: true },
    ]);
    // The second passage is shared: its later, contradicted contribution decides the mark.
    expect(
        document.pages[0]?.passages.map((passage) => passage.highlight),
    ).toEqual(["cited", "contradicted", undefined]);
});

test("a seen link carries its address, and its label only when the page shows one", () => {
    const document = sourcesReaderDocument(
        {
            source: row({ sourceId: "filing" }),
            capture: null,
            excerpts: "none",
            sections: [],
            contributions: [],
            observedLinks: [
                {
                    index: 0,
                    url: "https://example.com/deck",
                    label: "Investor deck",
                    captured: true,
                },
                {
                    index: 1,
                    url: "https://example.com/notes",
                    captured: false,
                },
            ],
            historyStatus: "available",
        },
        undefined,
    );
    expect(document.observedLinks).toEqual([
        {
            id: "link-0",
            label: "Investor deck",
            url: "https://example.com/deck",
            captured: true,
            meta: "captured",
        },
        {
            id: "link-1",
            url: "https://example.com/notes",
            captured: false,
            meta: "link seen, not read",
        },
    ]);
});
