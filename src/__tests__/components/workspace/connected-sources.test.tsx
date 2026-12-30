import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import type { FunctionReturnType } from "convex/server";
import type { ComponentProps } from "react";
import { assert, beforeEach, expect, test, vi } from "vitest";
import { convexReactHarness } from "@/__tests__/helpers/convex-react-harness";
import {
    otherId,
    overview,
    run,
    runId,
    sourceId,
    tally,
} from "@/__tests__/setup/sources-workspace-fixtures";
import {
    ConnectedSources,
    ProgressSourcesResult,
} from "@/components/workspace/sources/connected-sources";

vi.mock(
    "convex/react",
    async () =>
        (await import("@/__tests__/helpers/convex-react-harness"))
            .convexReactHarness.module,
);

type Row = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.listSources>
>[number];
type Reading = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.getSource>
>;
const rows: Row[] = [
    {
        preparationId: overview.preparationId,
        capture: null,
        retainedSnapshot: null,
        qualification: { status: "not_recorded" },
        sourceId,
        title: "Form 10-K · FY2025",
        url: "https://www.sec.gov/annual",
        host: "sec.gov",
        origin: "sec",
        analystSupplied: false,
        secForm: "10-K",
        filingKind: "regulatory_annual",
        producer: { state: "official", owner: "regulator" },
        reading: "full",
        membership: "pending",
        contextOnly: false,
        contributions: tally,
        limitations: [],
    },
    {
        preparationId: overview.preparationId,
        capture: null,
        retainedSnapshot: null,
        qualification: { status: "not_recorded" },
        sourceId: otherId,
        title: "Industry blog post",
        url: "https://blog.example.com/post",
        host: "blog.example.com",
        origin: "exa",
        analystSupplied: false,
        producer: { state: "not_examined" },
        reading: "capturing",
        membership: "pending",
        contextOnly: false,
        contributions: null,
        limitations: [],
    },
];
const reading: Reading = {
    source: rows[0] as Row,
    capture: { captureId: "capture-1" as Id<"sourceCaptures"> },
    excerpts: "cited",
    sections: [
        {
            id: "excerpt-3",
            heading: "Business",
            passages: [
                { order: 3, quotation: "The platform connects insurers." },
            ],
        },
    ],
    contributions: [
        {
            id: "c1",
            version: 1,
            kind: "attributed_argument",
            statement: "Management argues the platform coordinates claims.",
            period: "FY2025",
            attribution: "Management",
            needIds: ["workflow"],
            passageOrders: [3],
            permittedUse: "blocked",
            needs: { workflow: "blocked" },
            restrictions: [],
            reportedUse: "attributed_argument_only",
            conclusion: "documentary_conflict",
            diagnostic: "The call defines scope differently.",
            restricted: false,
        },
    ],
    observedLinks: [
        {
            index: 0,
            url: "https://investors.example.com/deck.pdf",
            label: "Investor day deck",
            captured: false,
        },
        {
            index: 1,
            url: "https://investors.example.com/notes",
            captured: false,
        },
    ],
    historyStatus: "available",
};

const unreadSearchResults: (typeof overview)["unreadSearchResults"] = [
    {
        sourceId,
        title: "Form 10-K · FY2025",
        url: "https://www.sec.gov/annual",
        publishedAt: Date.UTC(2026, 8, 11),
    },
    {
        sourceId: otherId,
        title: "Industry blog post",
        url: "https://blog.example.com/post",
    },
    {
        // Same month as the 10-K, a different day: a month-and-year label could not tell them apart.
        sourceId: "source-third" as Id<"sources">,
        title: "Form 8-K · current report",
        url: "https://www.sec.gov/current",
        publishedAt: Date.UTC(2026, 8, 24),
    },
];

function renderPreparation(
    props: Partial<ComponentProps<typeof ProgressSourcesResult>> = {},
) {
    const onOpenSource = vi.fn();
    const onOpenUnreadDocuments = vi.fn();
    render(
        <ProgressSourcesResult
            runId={runId}
            run={{ ...run, sourcesPhase: "completed" }}
            onOpenSource={onOpenSource}
            onOpenUnreadDocuments={onOpenUnreadDocuments}
            {...props}
        />,
    );
    return { onOpenSource, onOpenUnreadDocuments };
}

function renderSources(
    props: Partial<ComponentProps<typeof ConnectedSources>> = {},
) {
    const onSearchChange = vi.fn();
    const onFollowUp = vi.fn();
    render(
        <ConnectedSources
            runId={runId}
            run={run}
            search={{}}
            onSearchChange={onSearchChange}
            navigation={<nav aria-label="Research workspace sections" />}
            fallback={<p>Corpus review</p>}
            onFollowUp={onFollowUp}
            {...props}
        />,
    );
    return { onSearchChange, onFollowUp };
}

const rawValues =
    /in_progress|asserted_fact|attributed_argument|context_only|documentary_conflict|not_retained|not_examined|discovering_sources/;

beforeEach(() => {
    convexReactHarness.reset();
    convexReactHarness.query(api.sourcesWorkspace.overview).returns(overview);
    convexReactHarness.query(api.sourcesWorkspace.listSources).returns(rows);
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(reading);
    convexReactHarness.mutation(api.execution.approvals.decide).uses(vi.fn());
    convexReactHarness
        .mutation(api.execution.approvals.revokeGrant)
        .uses(vi.fn());
});

test("dossiers on the corpus-approval path keep their existing review", () => {
    convexReactHarness.query(api.sourcesWorkspace.overview).returns(null);
    renderSources();
    expect(screen.getByText("Corpus review")).toBeTruthy();
});

test("Sources opens on the document matrix without a preparation step", () => {
    renderSources();
    expect(
        screen.getByRole("heading", {
            name: "Documents, captures and contributions",
        }),
    ).toBeTruthy();
    expect(screen.getByText("Form 10-K · FY2025")).toBeTruthy();
    expect(
        screen.queryByRole("button", { name: /Inspect documents/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Preparation" })).toBeNull();
    expect(document.body.textContent).not.toMatch(rawValues);
});

test("the Progress Sources result accounts for every search result and names conflicts and search results for what they are", async () => {
    convexReactHarness.query(api.sourcesWorkspace.listSources).returns([
        ...rows.map((row) => ({
            ...row,
            analystSupplied: row.sourceId === sourceId,
        })),
        {
            ...(rows[0] as Row),
            sourceId: "source-unevaluated" as Id<"sources">,
            title: "Captured but never judged",
            membership: "not_retained",
            capture: {
                captureId: "capture-2" as Id<"sourceCaptures">,
                contentHash: "hash-2",
            },
            qualification: { status: "not_recorded" },
            contributions: null,
        },
        {
            ...(rows[0] as Row),
            sourceId: "source-unused" as Id<"sources">,
            title: "Judged and left out",
            membership: "not_retained",
            capture: {
                captureId: "capture-3" as Id<"sourceCaptures">,
                contentHash: "hash-3",
            },
            qualification: {
                status: "recorded",
                taskId: "task-3" as Id<"aiTaskResults">,
                version: 1,
                captureId: "capture-3" as Id<"sourceCaptures">,
                contentHash: "hash-3",
            },
            contributions: null,
        },
    ]);
    convexReactHarness.query(api.sourcesWorkspace.overview).returns({
        ...overview,
        materialOutcome: "partial",
        coverage: {
            policy: {
                version: "sources_coverage_v1",
                preset: "independent_scrutiny",
            },
            searches: [
                {
                    requestId:
                        "search-coverage" as Id<"agentOperationRequests">,
                    needIds: ["common-context"],
                    query: "workflow terms",
                    focus: "independent",
                    outcome: "unperformed",
                    reasonCode: "operation_outcome_unknown",
                },
            ],
            assessments: [
                {
                    needId: "common-context",
                    statement: "No usable independent material found",
                    author: {
                        type: "agent",
                        missionId: "sources" as Id<"agentMissions">,
                        invocationId:
                            "sources-invocation" as Id<"agentInvocations">,
                    },
                    readings: [
                        {
                            sourceId,
                            captureId: "capture" as Id<"sourceCaptures">,
                            passageOrder: 0,
                        },
                    ],
                },
            ],
        },
        collect: { ...overview.collect, searchResults: 9, acquisitions: 5 },
        reading: {
            captured: 5,
            full: 3,
            partial: 2,
            unknown: 0,
            unavailable: 2,
            capturing: 0,
            notCaptured: 4,
        },
        contributions: {
            ...tally,
            total: 38,
            supported: 36,
            conflict: 1,
            notEstablished: 1,
        },
        retainedContributions: {
            ...tally,
            total: 29,
            supported: 28,
            conflict: 1,
            notEstablished: 0,
        },
        organize: {
            retained: 4,
            contextOnly: 0,
            notRetained: 5,
            notRetainedWithoutAvailableCapture: 4,
            excluded: 0,
            restricted: 0,
        },
    });
    const onOpenSource = vi.fn();
    render(
        <ProgressSourcesResult
            runId={runId}
            run={{ ...run, sourcesPhase: "completed" }}
            onOpenSource={onOpenSource}
        />,
    );
    fireEvent.click(
        screen.getByRole("button", { name: "How preparation ran" }),
    );
    const runDialog = screen.getByRole("dialog", {
        name: "How preparation ran",
    });
    expect(
        within(runDialog).getByRole("heading", { name: "Collect documents" }),
    ).toBeTruthy();
    expect(screen.getByText("Independent scrutiny")).toBeTruthy();
    expect(screen.getByText("Added by analyst")).toBeTruthy();
    expect(screen.getByText("SEC filings")).toBeTruthy();
    expect(
        screen.getByText(
            "Source preparation assessment: No usable independent material found",
        ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(
        /sources_coverage_v1|operation_outcome_unknown/,
    );
    expect(
        screen.getByText(
            (_, element) =>
                element?.tagName === "SPAN" &&
                element.textContent === "4 not read",
        ),
    ).toBeTruthy();
    expect(
        screen.getByText("Controls on 29 retained contributions"),
    ).toBeTruthy();
    // The counters name each state as the document table does.
    for (const label of [
        "28 match the text",
        "1 contradicted",
        "0 not confirmed by the text",
        "0 not checked",
    ])
        expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(
        screen.getByText(
            (_, element) =>
                element?.tagName === "SPAN" &&
                element.textContent === "2 could not be read",
        ),
    ).toBeTruthy();
    expect(screen.getByText("1 captured, not evaluated")).toBeTruthy();
    expect(screen.getByText("1 captured, not retained")).toBeTruthy();
    expect(
        screen.getByText("4 search results without an available capture"),
    ).toBeTruthy();
    expect(screen.getByText("1 contribution contradicted")).toBeTruthy();
    expect(
        screen.getByText("1 targeted search · 5 documents acquired"),
    ).toBeTruthy();
    fireEvent.click(within(runDialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Documents open from the outcome; the narrow-layout copy is hidden by CSS jsdom does not apply.
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^1 document/,
        })[0] as HTMLElement,
    );
    fireEvent.click(
        within(
            screen.getByRole("list", { name: "Documents for this need" }),
        ).getByRole("button", { name: /Form 10-K · FY2025/ }),
    );
    expect(onOpenSource).toHaveBeenCalledWith(sourceId, "workflow");
    expect(screen.queryByText("Opposing")).toBeNull();
    expect(screen.queryByText("Excluded")).toBeNull();
    expect(screen.queryByText(/Planned discovery|full reading/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(rawValues);
});

test("the Progress Sources result lists the documents found but not read", () => {
    convexReactHarness.query(api.sourcesWorkspace.overview).returns({
        ...overview,
        materialOutcome: "partial",
        reading: { ...overview.reading, notCaptured: 9 },
        unreadSearchResults,
    });
    const { onOpenUnreadDocuments } = renderPreparation();
    const trigger = screen.getByRole("button", { name: /Found, not read.*3/ });
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    // A native button opens on Enter or Space; jsdom applies no key default, so the test dispatches
    // the key and then the activation a browser would produce for it.
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("list", {
        name: "Documents found but not read",
    });
    const annual = within(list).getByRole("link", {
        name: /Form 10-K · FY2025.*Sep 11, 2026.*opens in a new tab/,
    });
    expect(annual.getAttribute("href")).toBe("https://www.sec.gov/annual");
    expect(annual.getAttribute("target")).toBe("_blank");
    // Read as a UTC calendar date: a local formatter west of UTC would say Sep 23 here.
    expect(
        within(list).getByRole("link", {
            name: /Form 8-K · current report.*Sep 24, 2026.*opens in a new tab/,
        }),
    ).toBeTruthy();
    const blog = within(list).getByRole("link", {
        name: /Industry blog post.*opens in a new tab/,
    });
    // A missing date renders nothing rather than a placeholder.
    expect(blog.textContent?.replace("(opens in a new tab)", "").trim()).toBe(
        "Industry blog post",
    );
    expect(within(list).queryByText(/no date|unknown|n\/a/i)).toBeNull();
    fireEvent.click(
        screen.getByRole("button", { name: "Open documents not read" }),
    );
    expect(onOpenUnreadDocuments).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toMatch(
        /not_captured|unreadSearchResults/,
    );
});

test("supplied documents left unopened are listed apart from search results", () => {
    convexReactHarness.query(api.sourcesWorkspace.overview).returns({
        ...overview,
        unreadSearchResults: unreadSearchResults.slice(0, 1),
        unopenedSuppliedDocuments: [
            {
                sourceId: otherId,
                title: "Interoperability guide",
                url: "https://example.org/guide",
                reason: "not_opened",
            },
            {
                sourceId: "source-third" as Id<"sources">,
                title: "Partner terms",
                url: "https://example.org/terms",
                reason: "unreadable",
            },
            {
                sourceId: "source-fourth" as Id<"sources">,
                title: "example.org",
                url: "https://example.org/pricing?plan=team",
                reason: "not_opened",
            },
        ],
    });
    renderPreparation();
    fireEvent.click(
        screen.getByRole("button", { name: /Supplied by you, not opened.*3/ }),
    );
    const list = screen.getByRole("list", {
        name: "Documents you supplied that were not opened",
    });
    const guide = within(list).getByRole("link", {
        name: /Interoperability guide/,
    });
    expect(guide.getAttribute("href")).toBe("https://example.org/guide");
    expect(guide.textContent).not.toContain("Could not be read");
    expect(
        within(list).getByRole("link", {
            name: /Partner terms.*Could not be read/,
        }),
    ).toBeTruthy();
    expect(
        within(list).getByRole("link", {
            name: /example\.org\/pricing\?plan=team/,
        }),
    ).toBeTruthy();
    expect(
        screen.getByRole("button", { name: /Found, not read.*1/ }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(
        /not_opened|unreadable|unopenedSupplied/,
    );
});

test("the found-not-read line is absent when nothing was left unread", () => {
    renderPreparation();
    expect(
        screen.queryByRole("button", { name: /Found, not read/ }),
    ).toBeNull();
});

test("the found-not-read count follows the listed documents, not the not-captured reading total", () => {
    convexReactHarness.query(api.sourcesWorkspace.overview).returns({
        ...overview,
        reading: { ...overview.reading, notCaptured: 42 },
        unreadSearchResults: unreadSearchResults.slice(0, 1),
    });
    renderPreparation();
    expect(
        screen.getByRole("button", { name: /Found, not read.*1/ }),
    ).toBeTruthy();
    expect(
        screen.queryByRole("button", { name: /Found, not read.*42/ }),
    ).toBeNull();
});

test("the found-not-read action is omitted when the route supplies no library callback", () => {
    convexReactHarness.query(api.sourcesWorkspace.overview).returns({
        ...overview,
        unreadSearchResults,
    });
    renderPreparation({ onOpenUnreadDocuments: undefined });
    fireEvent.click(screen.getByRole("button", { name: /Found, not read.*3/ }));
    expect(
        screen.queryByRole("button", { name: "Open documents not read" }),
    ).toBeNull();
});

test("the matrix keeps the producer, documentary contributions, questions and selection separate", () => {
    const { onSearchChange } = renderSources({
        search: { sourcesView: "matrix" },
    });
    const table = screen.getByRole("table", { name: "Document matrix" });
    const annual = within(table)
        .getByRole("button", { name: "Form 10-K · FY2025" })
        .closest("tr");
    expect(annual).not.toBeNull();
    const row = within(annual as HTMLElement);
    expect(row.getByText("Annual report")).toBeTruthy();
    expect(row.getByText("2 contributions")).toBeTruthy();
    expect(row.getByText("1 contradicted")).toBeTruthy();
    expect(row.getByText("Not decided yet")).toBeTruthy();
    // A question is read from the matrix itself, without opening the document.
    fireEvent.click(row.getByRole("button", { name: /^Q1: / }));
    expect(onSearchChange).not.toHaveBeenCalled();
    expect(screen.getByText("Capture under way.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(rawValues);
    fireEvent.change(
        screen.getByRole("searchbox", { name: "Search documents" }),
        {
            target: { value: "blog" },
        },
    );
    expect(onSearchChange).toHaveBeenCalledWith({ q: "blog" }, true);
    fireEvent.click(row.getByRole("button", { name: "Form 10-K · FY2025" }));
    expect(onSearchChange).toHaveBeenCalledWith({
        sourcesView: "reader",
        source: sourceId,
    });
});

test.each([
    "matrix",
    "reader",
] as const)("the Sources %s labels an analyst-added SEC filing", (sourcesView) => {
    const source = { ...reading.source, analystSupplied: true };
    convexReactHarness
        .query(api.sourcesWorkspace.listSources)
        .returns([source]);
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns({ ...reading, source });

    renderSources({ search: { sourcesView, source: sourceId } });

    // The matrix row stays short; its Source filter and the reader say who added it.
    expect(screen.queryAllByText(/Added by analyst/)).toHaveLength(
        sourcesView === "reader" ? 1 : 0,
    );
    expect(screen.getAllByText(/Annual report/).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(
        /analyst_supplied|regulatory_annual/,
    );
});

test.each([
    ["capturing", "capturing"],
    ["unavailable", "could not be read"],
] as const)("the reader preserves %s acquisition metadata without a saved capture", (status, label) => {
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        source: { ...reading.source, reading: status, capture: null },
        capture: null,
        excerpts: "none",
        sections: [],
        contributions: [],
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    expect(
        screen.getAllByText(new RegExp(`sec.gov · ${label}`)).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/sec.gov · not read/)).toBeNull();
    expect(
        screen
            .getByRole("link", { name: "Read it at its source" })
            .getAttribute("href"),
    ).toBe(reading.source.url);
});

test("the reader shows effective use apart from the reported one and hands a follow-up to Workbench", () => {
    const { onFollowUp } = renderSources({
        search: { sourcesView: "reader", source: sourceId },
    });
    expect(
        screen.getAllByText("The platform connects insurers.").length,
    ).toBeGreaterThan(0);
    // Below the margin width, a citation's note opens from its note line.
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^Show note for citation 1/,
        })[0] as HTMLElement,
    );
    expect(
        screen.getAllByText(
            /Inspection only · Review reason: The call defines scope differently\. · Control reported attributed argument only; effective use is inspection only\./,
        ).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Attributed argument").length).toBeGreaterThan(
        0,
    );
    expect(document.body.textContent).not.toMatch(rawValues);
    fireEvent.click(
        screen.getAllByRole("button", { name: "Follow up" })[0] as HTMLElement,
    );
    fireEvent.click(
        screen.getByRole("menuitem", { name: "Request a targeted check" }),
    );
    expect(onFollowUp).toHaveBeenCalledWith(
        expect.stringContaining(
            'targeted documentary check on "Form 10-K · FY2025"',
        ),
    );
});

test("the citation note distinguishes a blocked question from an allowed contextual use", () => {
    const [original] = reading.contributions;
    assert(original);
    const restriction =
        "This passage does not establish who controls coordination.";
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        contributions: [
            {
                ...original,
                conclusion: "supported",
                diagnostic: "The report attributes this view to management.",
                needIds: ["context", "workflow"],
                permittedUse: "attributed_argument_only",
                needs: {
                    context: "attributed_argument_only",
                    workflow: "blocked",
                },
                restrictions: [
                    {
                        needIds: ["workflow"],
                        maximumUse: "blocked",
                        diagnosticPreview: restriction,
                        diagnosticComplete: true,
                    },
                ],
            },
        ],
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^Show note for citation 1/,
        })[0] as HTMLElement,
    );
    expect(document.body.textContent).toMatch(/Q1[^·]*inspection only/i);
    expect(document.body.textContent).toContain(restriction);
    expect(document.body.textContent).toMatch(/attributed argument only/i);
    expect(document.body.textContent).not.toMatch(rawValues);
});

test.each([
    {
        field: "statement",
        value: "See abcdef0123456789abcdef0123456789.",
    },
    {
        field: "diagnostic",
        value: "documentary_conflict: ECONNRESET during source_documentary_control.",
    },
    { field: "attribution", value: "SOURCE_QUALIFICATION_ENABLED" },
    {
        field: "attribution",
        value: "request id: 550e8400-e29b-41d4-a716-446655440000",
    },
    { field: "statement", value: "api key: sk.test.redacted" },
    { field: "period", value: "target-42" },
    { field: "statement", value: "   " },
] as const)("the reader withholds unusable model $field wording: $value", ({
    field,
    value,
}) => {
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        contributions: reading.contributions.map((contribution) => ({
            ...contribution,
            [field]: value,
        })),
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^Show note for citation 1/,
        })[0] as HTMLElement,
    );
    if (value.trim()) expect(document.body.textContent).not.toContain(value);
    expect(
        screen.getAllByText(
            field === "diagnostic"
                ? /Explanation unavailable\. Inspect the cited passage\./
                : /Some contribution wording is unavailable\. Inspect the cited passage\./,
        ).length,
    ).toBeGreaterThan(0);
    expect(
        screen.getAllByText("The platform connects insurers.").length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/Inspection only/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Contradicted").length).toBeGreaterThan(0);
});

test.each([
    ":g5566066:",
    ":x42:",
    "n/a",
    "null",
    "supported",
    "restriction",
    "issuer_product_claim_no_outcome",
    "",
    "   ",
    "S&P describes issuer_product_claim_no_outcome as a reporting label.",
])("shows the recorded finding or an actionable explanation for %j", (diagnostic) => {
    const fallback = "Explanation unavailable. Inspect the cited passage.";
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        contributions: reading.contributions.map((c) => ({
            ...c,
            diagnostic,
            conclusion: "supported",
            permittedUse: "attributed_argument_only",
        })),
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^Show note for citation 1/,
        })[0] as HTMLElement,
    );
    const note = document.body.textContent ?? "";
    expect(note).toContain(
        diagnostic.startsWith("S&P") ? diagnostic : fallback,
    );
    expect(note).not.toMatch(/:g5566066:|:x42:/);
    expect(note).toMatch(/Attributed argument only/i);
    expect(note).toContain("The platform connects insurers.");
});

test("the reader preserves long ordinary model prose and exact quoted technical text", () => {
    const statement =
        "The 10-K discusses EBITDA, AWS and API key ownership; the economic evidence is inconclusive. "
            .repeat(16)
            .trim();
    const quotation = "The configuration uses SOURCE_QUALIFICATION_ENABLED.";
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        sections: [
            {
                id: "excerpt-3",
                heading: "Business",
                passages: [{ order: 3, quotation }],
            },
        ],
        contributions: reading.contributions.map((contribution) => ({
            ...contribution,
            statement,
            diagnostic: undefined,
        })),
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^Show note for citation 1/,
        })[0] as HTMLElement,
    );
    expect(screen.getAllByText(statement).length).toBeGreaterThan(0);
    expect(screen.getAllByText(quotation).length).toBeGreaterThan(0);
    expect(
        screen.queryByText(/Some contribution wording is unavailable/),
    ).toBeNull();
});

test("the reader keeps documentary commentary that names HTTP statuses and business identifiers", () => {
    const statement =
        "The documented API returns HTTP 429 when a customer's rate allowance is exhausted. " +
        "Customers map CUSTOMER_ID between the platform and their system of record. " +
        "Filing passage 12 sets the retention period.";
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        contributions: reading.contributions.map((contribution) => ({
            ...contribution,
            statement,
            diagnostic: undefined,
            attribution: undefined,
            period: undefined,
        })),
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^Show note for citation 1/,
        })[0] as HTMLElement,
    );
    expect(screen.getAllByText(statement).length).toBeGreaterThan(0);
    expect(
        screen.queryByText(/Some contribution wording is unavailable/),
    ).toBeNull();
});

test("going to a conflict in another source starts on it once that document arrives", () => {
    const blog: Reading = {
        ...reading,
        source: rows[1] as Row,
        contributions: [
            {
                ...(reading
                    .contributions[0] as Reading["contributions"][number]),
                conclusion: "supported",
            },
        ],
    };
    let loaded = false;
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returnsFrom(({ args }) =>
            args !== "skip" && args.sourceId === otherId
                ? blog
                : loaded
                  ? reading
                  : undefined,
        );
    const props = {
        runId,
        run,
        onSearchChange: vi.fn(),
        navigation: <nav aria-label="Research workspace sections" />,
        fallback: <p>Corpus review</p>,
    };
    const { rerender } = render(
        <ConnectedSources
            {...props}
            search={{ sourcesView: "reader", source: otherId }}
        />,
    );
    // The previous document stays on screen while the conflicting one loads.
    rerender(
        <ConnectedSources
            {...props}
            search={{
                sourcesView: "reader",
                source: sourceId,
                focus: "conflict",
            }}
        />,
    );
    loaded = true;
    rerender(
        <ConnectedSources
            {...props}
            search={{
                sourcesView: "reader",
                source: sourceId,
                focus: "conflict",
            }}
        />,
    );
    expect(
        screen
            .getByRole("button", { name: /^Contradicted/ })
            .getAttribute("aria-pressed"),
    ).toBe("true");
});

test("on a phone, a source opened from preparation opens straight in its drawer, and closing it forgets the source", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = (query: string) => ({
        ...matchMedia(query),
        matches: query === "(max-width: 767px)",
    });
    try {
        const { onSearchChange } = renderSources({
            search: {
                sourcesView: "reader",
                source: sourceId,
                need: "workflow",
            },
        });
        const drawer = screen.getByRole("dialog", {
            name: "Form 10-K · FY2025",
        });
        fireEvent.click(
            within(drawer).getByRole("button", { name: "Close document" }),
        );
        // Reloading the address afterwards shows the list, not the drawer again.
        await waitFor(() =>
            expect(onSearchChange).toHaveBeenCalledWith(
                { source: undefined, need: undefined, focus: undefined },
                true,
            ),
        );
    } finally {
        window.matchMedia = matchMedia;
    }
});

test("without a Workbench conversation the reader offers no follow-up it cannot deliver", () => {
    renderSources({
        search: { sourcesView: "reader", source: sourceId },
        onFollowUp: undefined,
    });
    expect(screen.queryByRole("button", { name: "Follow up" })).toBeNull();
});

test("the reader shows each seen link's label with its address, or the address alone", () => {
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    fireEvent.click(
        screen.getByRole("button", {
            name: "Links seen in this document (2)",
        }),
    );
    /** What a link's row calls it: everything written before its reading state. */
    const nameOfRow = (address: string) => {
        const row = screen.getByText(address).closest("li");
        assert(row);
        const state = within(row).getByText("link seen, not read");
        assert(state.previousElementSibling instanceof HTMLElement);
        return state.previousElementSibling;
    };
    const labelled = nameOfRow("https://investors.example.com/deck.pdf");
    expect(within(labelled).getByText("Investor day deck")).toBeTruthy();
    expect(
        within(labelled).getByText("https://investors.example.com/deck.pdf"),
    ).toBeTruthy();
    expect(nameOfRow("https://investors.example.com/notes").textContent).toBe(
        "https://investors.example.com/notes",
    );
});

test("captured-only row does not imply qualification", () => {
    const captured = rows[0];
    assert(captured);
    convexReactHarness.query(api.sourcesWorkspace.listSources).returns([
        {
            ...captured,
            capture: {
                captureId: "capture-1" as Id<"sourceCaptures">,
                contentHash: "hash",
            },
            membership: "not_retained",
            contributions: null,
            qualification: { status: "not_recorded" },
        },
    ]);
    renderSources({ search: { sourcesView: "matrix" } });
    expect(
        screen.getByText("Text saved, not evaluated. No contribution yet."),
    ).toBeTruthy();
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Not evaluated")).toBeTruthy();
    expect(table.queryByText("Not retained")).toBeNull();
    expect(screen.queryByText("No qualification recorded")).toBeNull();
    expect(table.queryByText(/nothing usable|0 contributions/)).toBeNull();
});

test("a captured document without a recorded evaluation reads Not evaluated and filters apart from Not retained", () => {
    const captured = rows[0];
    assert(captured);
    convexReactHarness.query(api.sourcesWorkspace.listSources).returns([
        {
            ...captured,
            membership: "not_retained",
            capture: {
                captureId: "capture-1" as Id<"sourceCaptures">,
                contentHash: "hash",
            },
            qualification: { status: "not_recorded" },
            contributions: null,
        },
    ]);
    renderSources({ search: { sourcesView: "matrix", use: "not_evaluated" } });
    const table = screen.getByRole("table", { name: "Document matrix" });
    expect(within(table).getByText("Not evaluated")).toBeTruthy();
    expect(within(table).queryByText("Not retained")).toBeNull();
    expect(within(table).queryByText("No qualification recorded")).toBeNull();
    fireEvent.click(
        screen.getByRole("button", { name: /^Selection.*Not evaluated$/ }),
    );
    expect(
        screen.getByRole("menuitemradio", { name: /^Not evaluated/ }),
    ).toBeTruthy();
    cleanup();
    renderSources({ search: { sourcesView: "matrix", use: "not_retained" } });
    const filtered = screen.getByRole("table", { name: "Document matrix" });
    expect(within(filtered).queryByText("Not evaluated")).toBeNull();
    expect(
        within(filtered).queryByRole("button", { name: "Form 10-K · FY2025" }),
    ).toBeNull();
});

test("supported attribution-only use stays visible without an additional restriction record", () => {
    const captured = rows[0];
    assert(captured);
    convexReactHarness.query(api.sourcesWorkspace.listSources).returns([
        {
            ...captured,
            contributions: {
                ...tally,
                total: 1,
                supported: 1,
                conflict: 0,
                kinds: {
                    asserted_fact: 1,
                    attributed_argument: 0,
                    forecast: 0,
                    context: 0,
                },
                inspectionOnly: 0,
                restricted: 0,
                effectiveUses: {
                    documentary: 0,
                    attributed_argument_only: 1,
                    context_only: 0,
                    blocked: 0,
                },
            },
        },
    ]);
    renderSources({ search: { sourcesView: "matrix" } });
    expect(screen.getByText("Some limited in use")).toBeTruthy();
});

test("a contradiction and the retained capture distinction stay visible together", () => {
    const captured = rows[0];
    assert(captured);
    convexReactHarness.query(api.sourcesWorkspace.listSources).returns([
        {
            ...captured,
            membership: "retained",
            capture: {
                captureId: "capture-new" as Id<"sourceCaptures">,
                contentHash: "new-hash",
            },
            retainedSnapshot: {
                needListRevision: 1,
                captureId: "capture-retained" as Id<"sourceCaptures">,
                contentHash: "retained-hash",
                qualificationTaskId:
                    "qualification-retained" as Id<"aiTaskResults">,
                qualificationVersion: 1,
            },
            contributions: {
                ...tally,
                total: 3,
                supported: 2,
                kinds: {
                    asserted_fact: 1,
                    attributed_argument: 1,
                    forecast: 0,
                    context: 1,
                },
                effectiveUses: {
                    documentary: 0,
                    attributed_argument_only: 1,
                    context_only: 1,
                    blocked: 1,
                },
            },
        },
    ]);
    renderSources({ search: { sourcesView: "matrix" } });
    expect(screen.getByText("1 contradicted")).toBeTruthy();
    expect(screen.getByText("Retained from another capture")).toBeTruthy();
});

test("the Progress Sources result states the stop in its own notice, not in the summary", () => {
    const settlementNote =
        "The Source researcher stopped here because you chose to use what was prepared.";
    convexReactHarness.query(api.sourcesWorkspace.overview).returns({
        ...overview,
        materialOutcome: "partial",
        research: { ...overview.research, status: "paused" },
        researchSummary:
            "Research is paused. Recorded stop: The Source researcher stopped because its model response could not be used.",
        stopReasons: [
            "Its model response could not be used.",
            "You chose to use what was prepared.",
        ],
        settlementNotes: [settlementNote],
        needs: overview.needs.map((need) => ({
            ...need,
            outcome: "prepared",
            unperformed: [settlementNote],
        })),
    });
    render(
        <ProgressSourcesResult
            runId={runId}
            run={{ ...run, sourcesPhase: "partly_prepared" }}
            onOpenSource={vi.fn()}
        />,
    );
    const notice = screen.getByText(
        "The Source researcher stopped before finishing",
    );
    // Assistive technology hears the stop, as it hears the summary.
    expect(notice.closest('[role="status"]')).toBeTruthy();
    expect(
        screen.getByText(
            "Its model response could not be used. You chose to use what was prepared.",
        ),
    ).toBeTruthy();
    const summary = screen.getByText(/documents retained across/);
    expect(summary.textContent).not.toMatch(
        /model response|use what was prepared/,
    );
    // A system settlement note is stated by the notice, never again under a need.
    expect(screen.queryByText(settlementNote)).toBeNull();
    expect(screen.queryByText("Incomplete")).toBeNull();
    // The dossier pause is not restated by the Sources stage.
    expect(screen.queryByText(/Dossier status:/)).toBeNull();
    expect(screen.queryByText(/Investigation is not available yet/)).toBeNull();
    expect(screen.queryByText(/Start a new analysis/)).toBeNull();
});

test.each([
    "running",
    "paused",
    "failed",
    "cancelled",
] as const)("later dossier activity keeps Sources completion and global status separate (%s)", (status) => {
    convexReactHarness.query(api.sourcesWorkspace.overview).returns({
        ...overview,
        materialOutcome: "partial",
        research: {
            ...overview.research,
            phase: "extracting_evidence",
            status,
        },
        researchSummary: "The dossier needs attention.",
    });
    render(
        <ProgressSourcesResult
            runId={runId}
            run={{
                ...run,
                sourcesPhase: "partly_prepared",
                executionStatus: status,
                lifecycleState: "extracting_evidence",
            }}
            onOpenSource={vi.fn()}
        />,
    );
    expect(
        screen.getByRole("table", { name: "Documentary needs" }),
    ).toBeTruthy();
    if (status === "failed" || status === "cancelled")
        expect(
            screen.getByText("Dossier status: The dossier needs attention."),
        ).toBeTruthy();
    else expect(screen.queryByText(/Dossier status:/)).toBeNull();
});

// Phase 2 — documentary decision history in the citation note.
type Earlier = NonNullable<Reading["contributions"][number]["earlierDecision"]>;

const normalPrior = (overrides: Partial<Earlier> = {}): Earlier => ({
    id: "c1",
    version: 1,
    statement:
        "Users have access to our network of insurers, which can accelerate estimate reviews.",
    needIds: ["workflow"],
    evidence: [
        { captureId: "capture-1" as Id<"sourceCaptures">, passageOrder: 3 },
    ],
    contentHash: "hash-1",
    qualificationTaskId: "qualification-1" as Id<"aiTaskResults">,
    controlTaskId: "control-1" as Id<"aiTaskResults">,
    reference: "reference-1" as Id<"agentExecutionEvents">,
    sequence: 10,
    permittedUse: "context_only",
    needs: { workflow: "context_only" },
    useBasis: "effective",
    reason: "The passage records a claim from CCC and gives no independent customer measurements.",
    restrictions: [],
    comparison: "changed_from",
    ...overrides,
});

const readingWithPrior = (
    prior: Earlier,
    checkReason?: string | null,
    currentUse?: Reading["contributions"][number]["permittedUse"],
    options: {
        checkNeedId?: string | null;
        currentDecisionId?: string;
        historyStatus?: Reading["historyStatus"];
    } = {},
): Reading => {
    const [base] = reading.contributions;
    assert(base);
    return {
        ...reading,
        ...(options.historyStatus
            ? { historyStatus: options.historyStatus }
            : {}),
        contributions: [
            {
                ...base,
                ...(checkReason !== undefined
                    ? {
                          checkReasons: [
                              {
                                  reason: checkReason,
                                  needId: options.checkNeedId ?? null,
                              },
                          ],
                      }
                    : {}),
                ...(options.currentDecisionId
                    ? { currentDecisionId: options.currentDecisionId }
                    : {}),
                ...(currentUse ? { permittedUse: currentUse } : {}),
                earlierDecision: prior,
            },
        ],
    };
};

const readerProps = {
    runId,
    run,
    onSearchChange: vi.fn(),
    navigation: <nav aria-label="Research workspace sections" />,
    fallback: <p>Corpus review</p>,
};

const openCitationNote = () => {
    fireEvent.click(
        screen.getAllByRole("button", {
            name: /^Show note for citation 1/,
        })[0] as HTMLElement,
    );
};

const priorDisclosure = () =>
    screen.queryByRole("button", {
        name: /Why the use changed|Why the statement changed|Earlier decision/,
    });

test("the citation note attributes the current reason and keeps the earlier decision collapsed", () => {
    const earlierReason = normalPrior().reason;
    assert(earlierReason);
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(normalPrior()));
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    expect(document.body.textContent).toContain(
        "Review reason: The call defines scope differently.",
    );
    expect(document.body.textContent).toContain("Inspection only");
    const disclosure = priorDisclosure();
    assert(disclosure);
    expect(disclosure.textContent).toContain("Why the use changed");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.textContent).not.toContain(earlierReason);
    expect(document.body.textContent).not.toMatch(rawValues);
});

test("the collapsed prior decision opens with its effective use and attributed reason", () => {
    const prior = normalPrior();
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior));
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    expect(priorDisclosure()?.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toContain("Earlier use · Context only");
    expect(document.body.textContent).toContain(
        `Earlier review reason: ${prior.reason}`,
    );
    expect(document.body.textContent).not.toMatch(rawValues);
});

test("an amended statement shows its earlier wording, scoped restriction and revision together", () => {
    const prior = normalPrior({
        comparison: "amended_from",
        statement: "CCC makes final claim decisions independently of insurers.",
        reason: null,
        permittedUse: "context_only",
        restrictions: [
            {
                needIds: ["workflow"],
                maximumUse: "context_only",
                diagnostic:
                    "The reviewed passages cannot establish absence across the filing.",
            },
        ],
    });
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior));
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    const copy = document.body.textContent ?? "";
    expect(copy).toContain("Why the statement changed");
    expect(copy).toContain(prior.statement);
    expect(copy).toContain(
        "Q1 — Where the platform sits in the claims workflow: The reviewed passages cannot establish absence across the filing.",
    );
    expect(copy).toContain(
        "Revised wording · Management argues the platform coordinates claims.",
    );
    expect(copy).not.toMatch(rawValues);
});

test("a reported earlier use is named as reported rather than an established change", () => {
    const prior = normalPrior({
        useBasis: "reported",
        reportedUse: "context_only",
        permittedUse: "attributed_argument_only",
        reason: null,
        comparison: undefined,
    });
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior));
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    const copy = document.body.textContent ?? "";
    expect(copy).toContain("Earlier decision");
    expect(copy).toContain("Reported earlier use · Context only");
    expect(copy).not.toContain("changed from");
    expect(copy).not.toMatch(rawValues);
});

test("an unavailable earlier effective use says so without inventing a comparison", () => {
    const prior = normalPrior({
        useBasis: "unavailable",
        reason: null,
        comparison: undefined,
    });
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior));
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    const copy = document.body.textContent ?? "";
    expect(copy).toContain("Earlier use unavailable");
    expect(copy).not.toContain("changed from");
    expect(copy).not.toContain("amended from");
});

test("the first qualification has no disclosure and switching source shows that source's own decision", () => {
    const props = {
        ...readerProps,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    expect(priorDisclosure()).toBeNull();
    const other: Reading = {
        ...readingWithPrior(normalPrior()),
        source: rows[1] as Row,
    };
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returnsFrom(({ args }) =>
            args !== "skip" && args.sourceId === otherId ? other : reading,
        );
    rerender(
        <ConnectedSources
            {...props}
            search={{ sourcesView: "reader", source: otherId }}
        />,
    );
    openCitationNote();
    const disclosure = priorDisclosure();
    assert(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosure);
    expect(document.body.textContent).toContain(
        "Earlier review reason: The passage records a claim from CCC and gives no independent customer measurements.",
    );
});

test("a requalification resets only the disclosure and keeps the note, passage and follow-up", () => {
    const first = normalPrior();
    const second = normalPrior({
        reference: "reference-2" as Id<"agentExecutionEvents">,
        sequence: 11,
        reason: "A fresh examination recorded a different explanation.",
    });
    const firstReason = first.reason;
    const secondReason = second.reason;
    assert(firstReason && secondReason);
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(first));
    const onFollowUp = vi.fn();
    const props = {
        ...readerProps,
        onFollowUp,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    expect(document.body.textContent).toContain(firstReason);
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(second));
    rerender(<ConnectedSources {...props} />);
    expect(priorDisclosure()?.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.textContent).not.toContain(secondReason);
    expect(document.body.textContent).toContain(
        "The platform connects insurers.",
    );
    expect(
        screen.queryByRole("button", { name: /^Show note for citation 1/ }),
    ).toBeNull();
    fireEvent.click(priorDisclosure() as HTMLElement);
    expect(document.body.textContent).toContain(secondReason);
    fireEvent.click(
        screen.getAllByRole("button", { name: "Follow up" })[0] as HTMLElement,
    );
    fireEvent.click(
        screen.getByRole("menuitem", { name: "Request a targeted check" }),
    );
    expect(onFollowUp).toHaveBeenCalled();
});

test("a restriction-only update resets the disclosure and keeps the current check reason", () => {
    const prior = normalPrior();
    const onFollowUp = vi.fn();
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(
            readingWithPrior(prior, "The first targeted check narrowed use."),
        );
    const props = {
        ...readerProps,
        onFollowUp,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    expect(document.body.textContent).toContain(
        "Check reason: The first targeted check narrowed use.",
    );
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(
            readingWithPrior(prior, "The second targeted check narrowed use."),
        );
    rerender(<ConnectedSources {...props} />);
    expect(priorDisclosure()?.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.textContent).not.toContain(
        "Check reason: The first targeted check narrowed use.",
    );
    expect(document.body.textContent).toContain(
        "Check reason: The second targeted check narrowed use.",
    );
    expect(document.body.textContent).toContain(
        "The platform connects insurers.",
    );
    expect(
        screen.queryByRole("button", { name: /^Show note for citation 1/ }),
    ).toBeNull();
    fireEvent.click(
        screen.getAllByRole("button", { name: "Follow up" })[0] as HTMLElement,
    );
    fireEvent.click(
        screen.getByRole("menuitem", { name: "Request a targeted check" }),
    );
    expect(onFollowUp).toHaveBeenCalled();
});

test("the disclosure withholds raw identifiers and placeholder explanations", () => {
    const prior = normalPrior({
        comparison: "amended_from",
        statement: "target-42",
        reason: "source_documentary_control: ECONNRESET",
        restrictions: [
            {
                needIds: ["workflow"],
                maximumUse: "context_only",
                diagnostic: "request id: 550e8400-e29b-41d4-a716-446655440000",
            },
        ],
        checkReasons: [
            { reason: "SOURCES_QUALIFICATION_ENABLED", needId: "workflow" },
        ],
    });
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior));
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    const copy = document.body.textContent ?? "";
    for (const raw of [
        "target-42",
        "source_documentary_control",
        "ECONNRESET",
        "550e8400-e29b-41d4-a716-446655440000",
        "SOURCES_QUALIFICATION_ENABLED",
    ])
        expect(copy).not.toContain(raw);
    expect(copy).toContain("Earlier wording unavailable.");
    expect(copy).toContain(
        "No readable explanation was recorded for this earlier decision.",
    );
    expect(copy).toContain("Restriction details unavailable.");
});

const twoPassageReading = (prior: Earlier): Reading => {
    const [first] = reading.contributions;
    assert(first);
    return {
        ...readingWithPrior(prior),
        sections: [
            {
                id: "excerpt-3",
                heading: "Business",
                passages: [
                    { order: 3, quotation: "The platform connects insurers." },
                ],
            },
            {
                id: "excerpt-4",
                heading: "Operations",
                passages: [
                    {
                        order: 5,
                        quotation: "The platform lists insurer requirements.",
                    },
                    {
                        order: 7,
                        quotation: "The platform records claim notes.",
                    },
                ],
            },
        ],
        contributions: [
            { ...first, earlierDecision: prior },
            {
                ...first,
                id: "c2",
                statement: "The platform lists insurer requirements.",
                passageOrders: [5],
            },
        ],
    };
};

test("an earlier citation opens its visible passage only from the same capture", () => {
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(
        twoPassageReading(
            normalPrior({
                evidence: [
                    {
                        captureId: "capture-1" as Id<"sourceCaptures">,
                        passageOrder: 5,
                    },
                ],
            }),
        ),
    );
    const props = {
        ...readerProps,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    const lines = document.querySelectorAll("[data-citation]");
    expect(lines).toHaveLength(2);
    expect(lines[0]?.hasAttribute("data-active")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "View cited passage" }));
    const after = document.querySelectorAll("[data-citation]");
    expect(after[1]?.hasAttribute("data-active")).toBe(true);
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(
        twoPassageReading(
            normalPrior({
                evidence: [
                    {
                        captureId: "other-capture" as Id<"sourceCaptures">,
                        passageOrder: 5,
                    },
                ],
            }),
        ),
    );
    rerender(<ConnectedSources {...props} />);
    // Following the link moves to the second citation, so reopen the first note to inspect its disclosure.
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    expect(
        screen.queryByRole("button", { name: "View cited passage" }),
    ).toBeNull();
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(
        twoPassageReading(
            normalPrior({
                evidence: [
                    {
                        captureId: "capture-1" as Id<"sourceCaptures">,
                        passageOrder: 7,
                    },
                ],
            }),
        ),
    );
    rerender(<ConnectedSources {...props} />);
    // A visible but uncited passage cannot be opened from the disclosure.
    expect(
        screen.queryByRole("button", { name: "View cited passage" }),
    ).toBeNull();
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(
        twoPassageReading(
            normalPrior({
                evidence: [
                    {
                        captureId: "capture-1" as Id<"sourceCaptures">,
                        passageOrder: 99,
                    },
                ],
            }),
        ),
    );
    rerender(<ConnectedSources {...props} />);
    expect(
        screen.queryByRole("button", { name: "View cited passage" }),
    ).toBeNull();
});

test("an unavailable history says so instead of looking like no change", () => {
    const [base] = reading.contributions;
    assert(base);
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        historyStatus: "unavailable",
        contributions: [{ ...base }],
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    expect(document.body.textContent).toContain(
        "Earlier decisions unavailable.",
    );
    expect(priorDisclosure()).toBeNull();
});

test("a note distinguishes no targeted check from a check with no readable reason", () => {
    const [base] = reading.contributions;
    assert(base);
    const props = {
        ...readerProps,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        contributions: [{ ...base }],
    });
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    expect(document.body.textContent).not.toContain("Check reason:");
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        contributions: [
            { ...base, checkReasons: [{ reason: null, needId: "workflow" }] },
        ],
    });
    rerender(<ConnectedSources {...props} />);
    expect(document.body.textContent).toMatch(
        /Check reason \(.+\): No readable explanation was recorded for this check\./,
    );
});

test("a same-numbered passage from another capture cannot be opened from the disclosure", () => {
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(
        twoPassageReading(
            normalPrior({
                evidence: [
                    {
                        captureId: "other-capture" as Id<"sourceCaptures">,
                        passageOrder: 3,
                    },
                    {
                        captureId: "capture-1" as Id<"sourceCaptures">,
                        passageOrder: 5,
                    },
                ],
            }),
        ),
    );
    const props = {
        ...readerProps,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    render(<ConnectedSources {...props} />);
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "View cited passage" }));
    const after = document.querySelectorAll("[data-citation]");
    expect(after[0]?.hasAttribute("data-active")).toBe(false);
    expect(after[1]?.hasAttribute("data-active")).toBe(true);
});

test("the disclosure shows the before and after uses when only a research need changes", () => {
    const prior = normalPrior({
        needIds: ["workflow", "context"],
        needs: { workflow: "blocked", context: "blocked" },
    });
    const result = readingWithPrior(prior, undefined, "context_only");
    const [current] = result.contributions;
    assert(current);
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...result,
        contributions: [
            {
                ...current,
                needIds: ["workflow", "context"],
                needs: { workflow: "context_only", context: "blocked" },
                checkReasons: [
                    {
                        needId: "workflow",
                        reason: "The change is limited to the claims process.",
                    },
                    {
                        needId: "context",
                        reason: "The source does not establish company-wide results.",
                    },
                ],
            },
        ],
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    const disclosure = priorDisclosure();
    assert(disclosure);
    fireEvent.click(disclosure);
    expect(
        screen.getByText(
            /Where the platform sits in the claims workflow.*Earlier use.*Inspection only.*Current use.*Context only/,
        ),
    ).toBeDefined();
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toMatch(
        /Check reason \([^)]*claims workflow[^)]*\): The change is limited to the claims process/,
    );
    expect(document.body.textContent).toMatch(
        /Check reason \(Company context: segments and periods\): The source does not establish company-wide results/,
    );
});

test("a new decision with unchanged copy still resets the disclosure", () => {
    const prior = normalPrior();
    const props = {
        ...readerProps,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(
        readingWithPrior(prior, undefined, undefined, {
            currentDecisionId: "decision-1",
        }),
    );
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    expect(priorDisclosure()?.getAttribute("aria-expanded")).toBe("true");
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns(
        readingWithPrior(prior, undefined, undefined, {
            currentDecisionId: "decision-2",
        }),
    );
    rerender(<ConnectedSources {...props} />);
    expect(priorDisclosure()?.getAttribute("aria-expanded")).toBe("false");
});

test("an unchecked contribution does not print an undefined qualification reason", () => {
    const [base] = reading.contributions;
    assert(base);
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        contributions: [
            { ...base, conclusion: undefined, diagnostic: undefined },
        ],
    });
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    const copy = document.body.textContent ?? "";
    expect(copy).not.toContain("undefined");
    expect(document.body.textContent).toContain("Not checked");
});

test("a reported earlier use without a recorded use says it is unavailable", () => {
    const prior = normalPrior({
        useBasis: "reported",
        reportedUse: undefined,
        permittedUse: "attributed_argument_only",
        reason: null,
        comparison: undefined,
    });
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior));
    renderSources({ search: { sourcesView: "reader", source: sourceId } });
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    expect(document.body.textContent).toContain(
        "Reported earlier use unavailable",
    );
    expect(document.body.textContent).not.toContain("changed from");
});

test("a current use change resets the disclosure without moving the reader", () => {
    const prior = normalPrior();
    const onFollowUp = vi.fn();
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(
            readingWithPrior(prior, undefined, "attributed_argument_only"),
        );
    const props = {
        ...readerProps,
        onFollowUp,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior, undefined, "blocked"));
    rerender(<ConnectedSources {...props} />);
    expect(priorDisclosure()?.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.textContent).toContain(
        "The platform connects insurers.",
    );
    expect(
        screen.queryByRole("button", { name: /^Show note for citation 1/ }),
    ).toBeNull();
    expect(screen.getAllByText("Attributed argument").length).toBeGreaterThan(
        0,
    );
    fireEvent.click(
        screen.getAllByRole("button", { name: "Follow up" })[0] as HTMLElement,
    );
    fireEvent.click(
        screen.getByRole("menuitem", { name: "Request a targeted check" }),
    );
    expect(onFollowUp).toHaveBeenCalled();
});

test("an adopted check with no readable reason still resets the disclosure", () => {
    const prior = normalPrior();
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior));
    const props = {
        ...readerProps,
        search: { sourcesView: "reader" as const, source: sourceId },
    };
    const { rerender } = render(<ConnectedSources {...props} />);
    openCitationNote();
    fireEvent.click(priorDisclosure() as HTMLElement);
    convexReactHarness
        .query(api.sourcesWorkspace.getSource)
        .returns(readingWithPrior(prior, null));
    rerender(<ConnectedSources {...props} />);
    expect(priorDisclosure()?.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.textContent).toContain(
        "Check reason: No readable explanation was recorded for this check.",
    );
});

test("the reader links the page found and keeps the naming passage behind a button", async () => {
    const quotation =
        "EXAMPLE CITY (Harbor Ledger) - a tool was described. Shares rose.";
    const source: Row = {
        ...(rows[1] as Row),
        producer: {
            state: "stated",
            name: "Harbor Ledger",
            nature: "news_organization",
            check: {
                state: "confirmed",
                check: "title_search",
                address: "https://www.harbor-ledger.example/original",
            },
        },
    };
    convexReactHarness
        .query(api.sourcesWorkspace.listSources)
        .returns([source]);
    convexReactHarness.query(api.sourcesWorkspace.getSource).returns({
        ...reading,
        source,
        producerPassage: quotation,
    });
    renderSources({ search: { sourcesView: "reader", source: otherId } });

    const link = screen.getByRole("link", {
        name: "Also published on harbor-ledger.example",
    });
    expect(link.getAttribute("href")).toBe(
        "https://www.harbor-ledger.example/original",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    expect(screen.queryByText(/a tool was described/)).toBeNull();

    const open = screen.getByRole("button", {
        name: "Where Harbor Ledger is named",
    });
    open.focus();
    fireEvent.click(open);
    const marked = await screen.findByText("Harbor Ledger", {
        selector: "mark",
    });
    expect(marked.closest("blockquote")?.textContent).toBe(
        "EXAMPLE CITY (Harbor Ledger) - a tool was described. …",
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() =>
        expect(screen.queryByText(/a tool was described/)).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(open));
});

test("the question filter in the URL narrows the matrix to the documents that help answer it", () => {
    const [question] = overview.questions;
    assert(question);
    renderSources({ search: { question: question.id } });
    expect(
        screen.getByRole("button", { name: "Form 10-K · FY2025" }),
    ).toBeTruthy();
    expect(screen.queryByText("Industry blog post")).toBeNull();
});

test("the source cards inform while the source filter in the URL narrows the matrix", () => {
    renderSources({ search: { kind: "regulatory" } });
    const cards = screen.getByRole("list", {
        name: "Documents by kind of source",
    });
    expect(within(cards).getAllByRole("listitem")).toHaveLength(3);
    expect(within(cards).queryByRole("button")).toBeNull();
    expect(screen.queryByText("Industry blog post")).toBeNull();
});

test("clearing the filters restores every document", () => {
    const { onSearchChange } = renderSources({
        search: { q: "annual", check: "conflict" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onSearchChange).toHaveBeenCalledWith({
        q: undefined,
        kind: undefined,
        check: undefined,
        question: undefined,
        use: undefined,
    });
});
