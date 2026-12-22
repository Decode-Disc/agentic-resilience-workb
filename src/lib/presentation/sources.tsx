import type { api } from "@convex/_generated/api";
import { agentName, phaseName } from "@convex/domain/agentIdentities";
import { documentaryExplanation } from "@convex/domain/sourcesContracts";
import type { FunctionReturnType } from "convex/server";
import type { ConversationWorkItem } from "@/components/chat/conversation-activity";
import { Badge } from "@/components/ui/badge";
import type { DocumentaryNeed } from "@/components/workbench-ui/documentary-needs";
import {
    ClaimGlyph,
    type ClaimTone,
    readingLabels as captureReadingLabels,
    WorkbenchIcon,
} from "@/components/workbench-ui/glyphs";
import { HelpTip } from "@/components/workbench-ui/help-tip";
import type { SourceMatrixRow } from "@/components/workbench-ui/source-matrix";
import type {
    ReaderContribution,
    ReaderObservedLink,
    ReaderPage,
    ReaderPriorDecision,
} from "@/components/workbench-ui/source-reader";
import type { SourceReaderListItem } from "@/components/workbench-ui/source-reader-list";
import type {
    SourcesMatrixFilter,
    SourcesPreparationView,
} from "@/components/workspace/sources/sources-screens";
import {
    addedByAnalystLabel,
    coveragePresetOptions,
    sourceDocumentKindLabel,
} from "@/lib/presentation/research-copy";
import { sourcesPhaseState } from "@/lib/presentation/sources-phase-state";
import { workspaceSections } from "@/lib/workspace/navigation";

type Overview = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.overview>
>;
export type SourcesRow = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.listSources>
>[number];
type Reading = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.getSource>
>;
type ContributionKind = keyof NonNullable<SourcesRow["contributions"]>["kinds"];
type Run = NonNullable<FunctionReturnType<typeof api.researchRuns.getMine>>;
export type SourcesPhase = Run["sourcesPhase"];

const sourcesAgent = `The ${agentName("sources")}`;

export type {
    SourcesStateMark,
    SourcesStateTone,
} from "@/lib/presentation/sources-phase-state";

/** Analyst copy for the Source preparation phase Convex derives; every surface translates the same phase. */
const phaseCopy: Record<
    SourcesPhase,
    {
        workState: ConversationWorkItem["state"];
        label: string;
        outcome: string;
        title: string;
        detail: string;
    }
> = {
    collecting: {
        workState: "running",
        label: "Working",
        outcome: "In progress",
        title: "Collecting the documentary material",
        detail: `${sourcesAgent} is reading and checking documents. Outcomes settle when it hands off.`,
    },
    waiting: {
        workState: "waiting",
        label: "Waiting",
        outcome: "Waiting",
        title: "Source preparation is waiting",
        detail: `${sourcesAgent} is waiting before its next step. Captured material remains inspectable.`,
    },
    paused: {
        workState: "paused",
        label: "Paused",
        outcome: "Paused",
        title: "Source preparation paused",
        detail: "Research is paused. Captured material remains inspectable.",
    },
    time_limit: {
        workState: "paused",
        label: "Decision needed",
        outcome: "Decision needed",
        title: `${sourcesAgent} reached its time limit`,
        detail: `${sourcesAgent} used its time window before finishing.`,
    },
    completed: {
        workState: "completed",
        label: "Complete",
        outcome: "Prepared",
        title: "Documentary material ready",
        detail: "Inspect the retained material before continuing. Investigation is not available yet.",
    },
    completed_with_limits: {
        workState: "completed",
        label: "Complete with limits",
        outcome: "Prepared with limits",
        title: "Source preparation completed with limits",
        detail: `${sourcesAgent} handed off its material. Some needs have gaps or unperformed work. Investigation is not available yet.`,
    },
    ended_without_material: {
        workState: "blocked",
        label: "No material",
        outcome: "No material",
        title: "No usable material prepared",
        detail: `${sourcesAgent} handed off without retaining any document. You can inspect any available captures and search results in Documents. Investigation is not available yet.`,
    },
    interrupted: {
        workState: "interrupted",
        label: "Interrupted",
        outcome: "Interrupted",
        title: "Source preparation interrupted",
        detail: `${sourcesAgent} stopped before handing off its material. Captured documents remain visible.`,
    },
    failed: {
        workState: "interrupted",
        label: "Stopped",
        outcome: "Stopped",
        title: "Source preparation stopped",
        detail: "Preparation stopped before handing off its material. Captured documents remain available for inspection.",
    },
    insufficient_evidence: {
        workState: "blocked",
        label: "Limited material",
        outcome: "Limited material",
        title: "Public evidence is insufficient",
        detail: "Public evidence was not sufficient to prepare documentary material for this program.",
    },
};

/** A phase's copy with its shared tone and glyph, so working, waiting for the analyst and handed off read apart at a glance. */
export function sourcesPhasePresentation(phase: SourcesPhase) {
    return { ...phaseCopy[phase], ...sourcesPhaseState[phase] };
}

/** Phases in which Sources has handed its result back; later dossier activity never reopens them. */
const handedOffPhases: ReadonlySet<SourcesPhase> = new Set([
    "completed",
    "completed_with_limits",
    "ended_without_material",
    "insufficient_evidence",
]);

/** Whether Sources has handed off, so its result replaces collection progress. */
export function sourcesHandedOff(phase: SourcesPhase) {
    return handedOffPhases.has(phase);
}

export type DossierStage = {
    key: "framing" | "sources" | "investigation" | "synthesis";
    label: string;
    state: "done" | "current" | "upcoming" | "unavailable";
};

/**
 * The dossier's stages for a launched program. Investigation and Synthesis stay
 * unavailable until those capabilities exist; they never read as upcoming work.
 */
export function dossierStages(phase: SourcesPhase): DossierStage[] {
    const unavailable = new Map(
        workspaceSections.map((section) => [section.key, section.unavailable]),
    );
    const later = (key: "investigation" | "synthesis", label: string) =>
        ({
            key,
            label,
            state: unavailable.get(key) ? "unavailable" : "upcoming",
        }) satisfies DossierStage;
    return [
        { key: "framing", label: phaseName("framing"), state: "done" },
        {
            key: "sources",
            label: phaseName("sourcePreparation"),
            state: sourcesHandedOff(phase) ? "done" : "current",
        },
        later("investigation", phaseName("investigation")),
        later("synthesis", phaseName("synthesis")),
    ];
}

/** Documentary contributions borrow claim tones for colour only; their labels never imply an inventory class. */
export const documentaryKinds: Record<
    ContributionKind,
    { tone: ClaimTone; label: string; counted: [string, string] }
> = {
    asserted_fact: {
        tone: "fact",
        label: "Asserted fact",
        counted: ["asserted fact", "asserted facts"],
    },
    attributed_argument: {
        tone: "inference",
        label: "Attributed argument",
        counted: ["attributed argument", "attributed arguments"],
    },
    forecast: {
        tone: "hypothesis",
        label: "Forecast",
        counted: ["forecast", "forecasts"],
    },
    context: {
        tone: "unknown",
        label: "Context",
        counted: ["context statement", "context statements"],
    },
};
const kindOrder: readonly ContributionKind[] = [
    "asserted_fact",
    "attributed_argument",
    "forecast",
    "context",
];

export const documentaryContributionTerms = {
    help: "What this document contributes, by documentary kind: asserted facts, attributed arguments, forecasts and context. Every bar uses the same scale, so rows compare.",
    legend: "contributions by documentary kind",
};

const familyLabels: Record<SourcesRow["family"], string> = {
    regulatory: "SEC filings",
    investor_relations: "Investor relations",
    official_product: "Product pages",
    official_commercial: "Commercial terms",
    counter_evidence: "Counter-evidence",
    official_security: "Security pages",
    independent_analysis: "Independent analysis",
    analyst_supplied: addedByAnalystLabel,
    unrecognized: "Other web sources",
};
const relationshipLabels: Record<SourcesRow["authorityTier"], string> = {
    regulator_primary: "Regulatory filing",
    company_primary: "Company-authored",
    company_hosted_ir: "Company-authored",
    institutional_independent: "Independent",
    qualified_partner: "Partner",
    unverified: "Unverified origin",
    analyst_supplied: addedByAnalystLabel,
};

const docTags: Partial<Record<SourcesRow["documentKind"], string>> = {
    regulatory_annual: "10-K",
    regulatory_interim: "10-Q",
    regulatory_material: "8-K",
    regulatory_proxy: "PROXY",
    earnings_release: "PR",
    investor_presentation: "DECK",
    earnings_transcript: "CALL",
    official_product_documentation: "DOCS",
    official_integration_documentation: "DOCS",
    official_pricing: "PRICE",
    official_commercial_terms: "TERMS",
    official_security_documentation: "SEC",
    independent_analysis: "IND",
    news_reporting: "NEWS",
    partner_evidence: "PART",
    community_content: "POST",
    search_or_index: "INDEX",
};
/** Capture completeness, not agent reading; mirrors the library's reading labels. */
const readingLabels: Record<SourcesRow["reading"], string> = {
    ...captureReadingLabels,
    capturing: "Capturing",
    not_captured: "Not captured",
};

function plural(count: number, [one, many]: readonly [string, string]) {
    return `${count} ${count === 1 ? one : many}`;
}

function docTag(row: SourcesRow) {
    return row.secForm?.toUpperCase() ?? docTags[row.documentKind] ?? "DOC";
}

function dateLabel(value?: number) {
    return value === undefined
        ? undefined
        : new Intl.DateTimeFormat("en", {
              month: "short",
              year: "numeric",
          }).format(value);
}

/** A full date for one search result; the stored timestamp is a UTC calendar date, so it is read in UTC. */
function unreadDateLabel(value?: number) {
    return value === undefined
        ? undefined
        : new Intl.DateTimeFormat("en", {
              day: "numeric",
              month: "short",
              year: "numeric",
              timeZone: "UTC",
          }).format(value);
}

function rowMeta(row: SourcesRow) {
    return [
        row.host,
        sourceDocumentKindLabel(row.documentKind),
        dateLabel(row.publishedAt),
    ]
        .filter(Boolean)
        .join(" · ");
}

function relationshipLabel(row: SourcesRow) {
    return relationshipLabels[
        row.analystSupplied ? "analyst_supplied" : row.authorityTier
    ];
}

function readingState(reading: SourcesRow["reading"]) {
    return reading === "full" || reading === "partial" || reading === "unknown"
        ? reading
        : ("unavailable" as const);
}

/** How one source's selection reads; Context is a retained source whose usable contributions are context only. */
type SourceSelectionState = SourcesRow["membership"] | "not_evaluated";

/**
 * How one source's selection reads. A saved capture with no recorded
 * evaluation was never judged, so it is not shown as a rejected document.
 */
function sourceSelectionState(
    row: Pick<SourcesRow, "membership" | "capture" | "qualification">,
): SourceSelectionState {
    return row.membership === "not_retained" &&
        row.capture !== null &&
        row.qualification.status === "not_recorded"
        ? "not_evaluated"
        : row.membership;
}

const selectionLabels: Record<SourceSelectionState, string> = {
    retained: "Retained",
    excluded: "Excluded",
    not_retained: "Not retained",
    pending: "Pending",
    not_evaluated: "Not evaluated",
};

function membershipBadge(row: SourcesRow) {
    const state = sourceSelectionState(row);
    if (state === "retained" && row.contextOnly)
        return <Badge tone="ink">Context</Badge>;
    const tone =
        state === "retained"
            ? "accent"
            : state === "pending" || state === "not_evaluated"
              ? "dashed"
              : "unknown";
    return <Badge tone={tone}>{selectionLabels[state]}</Badge>;
}

function controlBadge(tally: NonNullable<SourcesRow["contributions"]>) {
    if (tally.conflict)
        return (
            <Badge tone="counter">
                <ClaimGlyph kind="counter" />
                Conflict {tally.conflict}
            </Badge>
        );
    if (tally.notEstablished)
        return <Badge tone="unknown">Not established</Badge>;
    if (tally.unchecked) return <Badge tone="dashed">Unchecked</Badge>;
    return tally.total ? (
        <Badge tone="ink">
            <WorkbenchIcon name="check" size={11} strokeWidth={2.4} />
            Supported
        </Badge>
    ) : undefined;
}

function restrictionText(row: SourcesRow) {
    const tally = row.contributions;
    if (!tally) return undefined;
    return (
        [
            tally.effectiveUses.blocked
                ? `${tally.effectiveUses.blocked} for inspection only`
                : null,
            tally.effectiveUses.attributed_argument_only
                ? `${tally.effectiveUses.attributed_argument_only} attribution only`
                : null,
            tally.effectiveUses.context_only
                ? `${tally.effectiveUses.context_only} context only`
                : null,
            tally.restricted ? `${tally.restricted} with narrowed use` : null,
        ]
            .filter(Boolean)
            .join(" · ") || undefined
    );
}

/** A counted documentary kind, using claim tones only for visual presentation. */
export function documentaryContributionSegment(
    kind: ContributionKind,
    count: number,
) {
    return {
        kind: documentaryKinds[kind].tone,
        count,
        label: plural(count, documentaryKinds[kind].counted),
    };
}

/** Each need a document serves, with the question labels or common context that introduce it. */
function servedNeeds(
    overview: Overview | null | undefined,
    sourceId: SourcesRow["sourceId"],
) {
    const labels = questionLabels(overview);
    return (overview?.needs ?? [])
        .filter((need) => need.sourceIds.includes(sourceId))
        .map((need) => ({
            id: need.id,
            information: need.information,
            labels: need.questionIds.length
                ? need.questionIds.map(
                      (questionId) => labels.get(questionId) ?? questionId,
                  )
                : ["Common context"],
        }));
}

/** Words an empty contributions cell; only a captured document still being prepared says so. */
function emptyContributionsLabel(row: SourcesRow) {
    if (row.qualification.status === "recorded") return undefined;
    return row.capture !== null && sourceSelectionState(row) === "pending"
        ? "Not evaluated yet"
        : undefined;
}

/** One matrix row; inclusion, reading, contribution and control remain separate columns. */
export function sourcesMatrixRow(
    row: SourcesRow,
    overview?: Overview | null,
): SourceMatrixRow {
    const tally = row.contributions;
    const selection = sourceSelectionState(row);
    const served = servedNeeds(overview, row.sourceId);
    const serves = served.length
        ? plural(served.length, ["need", "needs"])
        : "";
    return {
        id: row.sourceId,
        docType: docTag(row),
        title: row.title,
        meta: rowMeta(row),
        relationship: relationshipLabel(row),
        reading: readingState(row.reading),
        readingLabel: readingLabels[row.reading],
        missing: readingState(row.reading) === "unavailable",
        quiet: selection === "not_retained" || selection === "excluded",
        contributions: tally
            ? {
                  count: tally.total,
                  segments: kindOrder
                      .filter((kind) => tally.kinds[kind] > 0)
                      .map((kind) =>
                          documentaryContributionSegment(
                              kind,
                              tally.kinds[kind],
                          ),
                      ),
              }
            : undefined,
        emptyContributionsLabel: emptyContributionsLabel(row),
        restriction: restrictionText(row),
        control: tally ? controlBadge(tally) : undefined,
        selection: (
            <>
                {membershipBadge(row)}
                {row.retainedSnapshot &&
                row.capture?.captureId !== row.retainedSnapshot.captureId ? (
                    <span>Retained from another capture</span>
                ) : null}
                {served.length ? (
                    <HelpTip
                        trigger={
                            <button
                                type="button"
                                className="mt-[3px] block w-fit cursor-help text-left text-[12px] leading-[16px] text-muted-foreground underline decoration-dotted underline-offset-[3px] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                aria-label={`Serves ${serves}: ${[
                                    ...new Set(
                                        served.flatMap((need) => need.labels),
                                    ),
                                ].join(", ")}`}
                                onClick={(event) => event.stopPropagation()}>
                                Serves {serves}
                            </button>
                        }>
                        <span className="flex flex-col gap-[10px]">
                            {served.map((need) => (
                                <span
                                    key={need.id}
                                    className="flex flex-col gap-[2px]">
                                    <b>{need.labels.join(", ")}</b>
                                    <span className="line-clamp-2">
                                        {need.information}
                                    </span>
                                </span>
                            ))}
                        </span>
                    </HelpTip>
                ) : null}
            </>
        ),
    };
}

export const sourcesMatrixFilters = [
    {
        id: "kind",
        label: "Source kind",
        options: [
            { id: "all", label: "All kinds" },
            { id: "regulatory", label: "SEC filings" },
            { id: "investor_relations", label: "Investor relations" },
            { id: "company", label: "Company pages" },
            { id: "independent", label: "Independent" },
            { id: "analyst_supplied", label: addedByAnalystLabel },
            { id: "unrecognized", label: "Other web sources" },
        ],
    },
    {
        id: "reading",
        label: "Capture",
        options: [
            { id: "any", label: "Any capture" },
            { id: "full", label: "Complete" },
            { id: "partial", label: captureReadingLabels.partial },
            { id: "unknown", label: captureReadingLabels.unknown },
            { id: "unread", label: "Not captured" },
        ],
    },
    {
        id: "use",
        label: "Selection",
        options: [
            { id: "any", label: "Any selection" },
            { id: "retained", label: "Retained" },
            { id: "context", label: "Context" },
            { id: "not_evaluated", label: "Not evaluated" },
            { id: "not_retained", label: "Not retained" },
            { id: "excluded", label: "Excluded" },
            { id: "pending", label: "Pending" },
        ],
    },
] as const satisfies readonly Omit<SourcesMatrixFilter, "value">[];

export type SourcesFilterId = (typeof sourcesMatrixFilters)[number]["id"];
export type SourcesFilterValues = Record<SourcesFilterId, string>;
const defaultSourcesFilters: SourcesFilterValues = {
    kind: "all",
    reading: "any",
    use: "any",
};

/** Restores only known filter options; anything else falls back to no filtering. */
export function sourcesFilterValues(
    values: Partial<Record<SourcesFilterId, string>>,
): SourcesFilterValues {
    const result = { ...defaultSourcesFilters };
    for (const filter of sourcesMatrixFilters) {
        const value = values[filter.id];
        if (filter.options.some((option) => option.id === value))
            result[filter.id] = value as string;
    }
    return result;
}

const companyFamilies = new Set<SourcesRow["family"]>([
    "official_product",
    "official_commercial",
    "official_security",
]);
const independentFamilies = new Set<SourcesRow["family"]>([
    "independent_analysis",
    "counter_evidence",
]);

/** Filters the bounded dossier collection; the query and filters never change saved state. */
export function filterSourcesRows(
    rows: readonly SourcesRow[],
    query: string,
    filters: SourcesFilterValues,
) {
    const text = query.trim().toLocaleLowerCase("en");
    return rows.filter((row) => {
        if (
            text &&
            !`${row.title} ${row.url} ${sourceDocumentKindLabel(row.documentKind)}`
                .toLocaleLowerCase("en")
                .includes(text)
        )
            return false;
        const kind = filters.kind;
        if (
            kind !== "all" &&
            !(kind === "company"
                ? companyFamilies.has(row.family)
                : kind === "independent"
                  ? independentFamilies.has(row.family)
                  : kind === "analyst_supplied"
                    ? row.analystSupplied
                    : row.family === kind)
        )
            return false;
        const reading = filters.reading;
        if (
            reading !== "any" &&
            (reading === "unread"
                ? readingState(row.reading) !== "unavailable"
                : row.reading !== reading)
        )
            return false;
        const use = filters.use;
        if (use === "any") return true;
        const selection = sourceSelectionState(row);
        if (use === "context")
            return selection === "retained" && row.contextOnly;
        if (use === "retained")
            return selection === "retained" && !row.contextOnly;
        return selection === use;
    });
}

/** Retained material first, then work still under way, then sources outside the prepared set. */
const selectionRank: Record<SourceSelectionState, number> = {
    retained: 0,
    pending: 1,
    not_evaluated: 2,
    not_retained: 3,
    excluded: 4,
};

/** Contribution count first, then retained before pending, not evaluated, not retained and excluded, then title. */
export function sortSourcesRows(rows: readonly SourcesRow[]) {
    return [...rows].sort(
        (a, b) =>
            (b.contributions?.total ?? 0) - (a.contributions?.total ?? 0) ||
            selectionRank[sourceSelectionState(a)] -
                selectionRank[sourceSelectionState(b)] ||
            a.title.localeCompare(b.title),
    );
}

export function sourcesReaderGroups(rows: readonly SourcesRow[]) {
    const item = (row: SourcesRow): SourceReaderListItem => ({
        id: row.sourceId,
        docType: docTag(row),
        title: row.title,
        meta: row.contributions?.conflict
            ? `${plural(row.contributions.conflict, ["conflict", "conflicts"])} · ${row.host}`
            : row.contributions
              ? `${plural(row.contributions.total, ["contribution", "contributions"])} · ${row.host}`
              : `${readingLabels[row.reading]} · ${row.host}`,
        ...(row.contributions?.conflict
            ? {
                  metaTone: "counter" as const,
                  conflicts: row.contributions.conflict,
              }
            : {}),
        reading: readingState(row.reading),
    });
    return (
        [
            ["retained", "Retained"],
            ["pending", "Being prepared"],
            ["not_evaluated", "Not evaluated"],
            ["not_retained", "Not retained"],
            ["excluded", "Excluded"],
        ] as const
    )
        .map(([selection, label]) => ({
            id: selection,
            label,
            items: rows
                .filter((row) => sourceSelectionState(row) === selection)
                .map(item),
        }))
        .filter((group) => group.items.length > 0);
}

function questionLabels(overview: Overview | null | undefined) {
    return new Map(
        overview?.questions.map((question, index) => [
            question.id,
            `Q${index + 1}`,
        ]) ?? [],
    );
}

const familyOrder = Object.keys(familyLabels) as SourcesRow["family"][];

/** Prepared material can still state what it does not establish; that is a limit, never a stop. */
function hasStatedGap(need: Overview["needs"][number]) {
    return need.outcome === "prepared" && Boolean(need.gap?.trim());
}

/** A prepared need with unperformed notes left some work unperformed, even though material exists. */
function hasIncompleteWork(need: Overview["needs"][number]) {
    return (
        need.outcome === "prepared" &&
        need.unperformed.some((note) => Boolean(note.trim()))
    );
}

/** Unperformed notes recorded for one need; a stated gap is not a reason the work stopped. */
function unperformedReason(need: Overview["needs"][number]) {
    return need.unperformed.filter(Boolean).join(" ") || undefined;
}

/** One need's own notes: its stated gap always, and unperformed notes not already stated by the stop notice. */
function needDetail(
    need: Overview["needs"][number],
    settlementNotes: ReadonlySet<string>,
) {
    const gap = need.gap?.trim() || undefined;
    const unperformed = unperformedReason(need);
    const own =
        unperformed && !settlementNotes.has(unperformed)
            ? unperformed
            : undefined;
    return [gap, own].filter(Boolean).join(" ") || undefined;
}

function controlCounts(tally: Overview["contributions"]) {
    return {
        supported: tally.supported,
        conflict: tally.conflict,
        notEstablished: tally.notEstablished,
        unperformed: tally.unchecked,
    };
}

export function sourcesPreparationView(
    overview: Overview,
    run: Run,
    rows: readonly SourcesRow[],
): SourcesPreparationView {
    const phase = overview.research.sources?.phase ?? run.sourcesPhase;
    const presentation = sourcesPhasePresentation(phase);
    const state = presentation.workState;
    const labels = questionLabels(overview);
    const settled = state === "completed" || phase === "ended_without_material";
    const count = (outcome: DocumentaryNeed["outcome"]) =>
        overview.needs.filter((need) => need.outcome === outcome).length;
    const needs = plural(overview.needs.length, [
        "documentary need",
        "documentary needs",
    ]);
    const gaps = count("gap");
    const statedGaps = overview.needs.filter(hasStatedGap).length;
    const withoutMaterial = count("unperformed");
    const summary =
        settled && overview.materialOutcome
            ? [
                  `${plural(overview.organize.retained, ["document", "documents"])} retained across ${needs}.`,
                  gaps
                      ? `${plural(gaps, ["need", "needs"])} found no usable public document.`
                      : undefined,
                  statedGaps
                      ? `${plural(statedGaps, ["prepared need", "prepared needs"])} ${statedGaps === 1 ? "records" : "record"} a gap.`
                      : undefined,
                  withoutMaterial
                      ? `${plural(withoutMaterial, ["need", "needs"])} ${withoutMaterial === 1 ? "has" : "have"} no material: ${withoutMaterial === 1 ? "its" : "their"} work was not carried out.`
                      : undefined,
              ]
                  .filter(Boolean)
                  .join(" ")
            : presentation.detail;
    const rowsById = new Map(rows.map((row) => [row.sourceId as string, row]));
    const coverage = overview.coverage;
    const coveragePreset =
        coverage &&
        coveragePresetOptions.find(
            ({ value }) => value === coverage.policy.preset,
        );
    const focusLabels = {
        mixed: "Official and independent",
        official: "Official",
        independent: "Independent challenge",
    };
    const families = new Set<SourcesRow["family"]>();
    for (const row of rows) {
        families.add(row.family);
        if (row.analystSupplied) families.add("analyst_supplied");
    }
    const selectionCount = (selection: SourceSelectionState) =>
        rows.filter((row) => sourceSelectionState(row) === selection).length;
    const notEvaluated = selectionCount("not_evaluated");
    const capturedNotRetained = rows.filter(
        (row) =>
            sourceSelectionState(row) === "not_retained" &&
            row.capture !== null,
    ).length;
    const stopReasons = overview.stopReasons;
    const settlementNotes = new Set(overview.settlementNotes);
    // A complete handoff can retain a stop; its title would then claim work was unfinished.
    const notice =
        stopReasons.length && overview.materialOutcome !== "complete"
            ? {
                  title: `${sourcesAgent} stopped before finishing`,
                  reasons: [
                      ...stopReasons,
                      ...(notEvaluated
                          ? [
                                `${plural(notEvaluated, ["captured document", "captured documents"])} ${notEvaluated === 1 ? "was" : "were"} not evaluated.`,
                            ]
                          : []),
                  ],
              }
            : undefined;
    return {
        summary,
        ...(notice ? { notice } : {}),
        ...(coverage && coveragePreset
            ? {
                  coverage: {
                      label: coveragePreset.label,
                      description: coveragePreset.description,
                      searches: coverage.searches.map((search) => ({
                          id: search.requestId,
                          focus: search.focus
                              ? focusLabels[search.focus]
                              : "Documentary context",
                          status:
                              search.outcome === "performed"
                                  ? "Completed"
                                  : "Unperformed",
                      })),
                      assessments: coverage.assessments.map((assessment) => ({
                          needId: assessment.needId,
                          statement: `Source preparation assessment: ${assessment.statement}`,
                          sources: [
                              ...new Set(
                                  assessment.readings.map(
                                      ({ sourceId }) => sourceId,
                                  ),
                              ),
                          ].map((sourceId) => ({
                              sourceId,
                              label:
                                  rowsById.get(sourceId)?.title ??
                                  "Read document",
                          })),
                      })),
                  },
              }
            : {}),
        collect: {
            searchResults: overview.collect.searchResults,
            families: familyOrder
                .filter((family) => families.has(family))
                .map((family) => ({
                    id: family,
                    label: familyLabels[family],
                    outcome: "found" as const,
                })),
            description:
                [
                    overview.collect.searches
                        ? plural(overview.collect.searches, [
                              "targeted search",
                              "targeted searches",
                          ])
                        : undefined,
                    overview.collect.acquisitions
                        ? plural(overview.collect.acquisitions, [
                              "document acquired",
                              "documents acquired",
                          ])
                        : undefined,
                ]
                    .filter(Boolean)
                    .join(" · ") || undefined,
        },
        reading: {
            captured: overview.reading.captured,
            full: overview.reading.full,
            partial: overview.reading.partial,
            unknown: overview.reading.unknown,
            unavailable: overview.reading.unavailable,
            notCaptured: overview.reading.notCaptured,
            // After handoff, controls describe the retained material; before it, everything checked so far.
            controlScope: overview.materialOutcome ? "retained" : "checked",
            controls: controlCounts(
                overview.materialOutcome
                    ? overview.retainedContributions
                    : overview.contributions,
            ),
            note: overview.reading.capturing
                ? `${plural(overview.reading.capturing, ["capture", "captures"])} under way`
                : undefined,
        },
        organize: {
            selected: overview.organize.retained,
            context: overview.organize.contextOnly,
            uses: [
                {
                    id: "primary",
                    role: "primary" as const,
                    text: overview.materialOutcome
                        ? `${plural(overview.organize.retained - overview.organize.contextOnly, ["document", "documents"])} with usable contributions`
                        : "Retention settles at handoff",
                },
                ...(overview.retainedContributions.conflict
                    ? [
                          {
                              id: "conflict",
                              role: "conflict" as const,
                              text: `${plural(overview.retainedContributions.conflict, ["contribution", "contributions"])} in documentary conflict`,
                          },
                      ]
                    : []),
                ...(notEvaluated
                    ? [
                          {
                              id: "notEvaluated",
                              role: "notEvaluated" as const,
                              text: `${notEvaluated} captured, not evaluated`,
                          },
                      ]
                    : []),
                ...(capturedNotRetained
                    ? [
                          {
                              id: "unused",
                              role: "unused" as const,
                              text: `${capturedNotRetained} captured, not retained`,
                          },
                      ]
                    : []),
                ...(overview.organize.notRetainedWithoutAvailableCapture
                    ? [
                          {
                              id: "notCaptured",
                              role: "notCaptured" as const,
                              text: `${plural(overview.organize.notRetainedWithoutAvailableCapture, ["search result", "search results"])} without an available capture`,
                          },
                      ]
                    : []),
                ...(overview.organize.excluded
                    ? [
                          {
                              id: "excluded",
                              role: "excluded" as const,
                              text: `${overview.organize.excluded} excluded by you`,
                          },
                      ]
                    : []),
            ],
            handoff: overview.materialOutcome
                ? [
                      overview.organize.restricted
                          ? `${plural(overview.organize.restricted, ["contribution", "contributions"])} restricted`
                          : undefined,
                  ]
                      .filter(Boolean)
                      .join(" · ") || undefined
                : undefined,
        },
        questions: overview.questions.map((question, index) => {
            const label = labels.get(question.id) ?? `Q${index + 1}`;
            const repeatedInNeed = overview.needs.some(
                (need) =>
                    need.questionIds.includes(question.id) &&
                    need.information.trim() === question.text.trim(),
            );
            const short = question.shortLabel.trim();
            return {
                id: question.id,
                label,
                question:
                    repeatedInNeed && short && short !== label
                        ? short
                        : question.text,
            };
        }),
        // Later dossier failures stay visible; a pause or the Source preparation stop is already stated by the stage.
        researchNotice: ["failed", "cancelled"].includes(
            overview.research.status,
        )
            ? `Dossier status: ${overview.researchSummary}`
            : undefined,
        unreadDocuments: overview.unreadSearchResults.map((result) => ({
            sourceId: result.sourceId,
            title: result.title,
            url: result.url,
            ...(result.publishedAt !== undefined
                ? { date: unreadDateLabel(result.publishedAt) }
                : {}),
        })),
        needs: overview.needs.map((need): DocumentaryNeed => {
            const detail = needDetail(need, settlementNotes);
            return {
                id: need.id,
                label: need.information,
                questions: need.questionIds,
                outcome: need.outcome,
                documents: need.documents,
                contributions: need.contributions,
                ...(hasStatedGap(need) ? { statedGap: true } : {}),
                ...(hasIncompleteWork(need) ? { incomplete: true } : {}),
                ...(need.conflicts
                    ? {
                          flag: (
                              <Badge tone="counter">
                                  <ClaimGlyph kind="counter" />
                                  {plural(need.conflicts, [
                                      "conflict",
                                      "conflicts",
                                  ])}
                              </Badge>
                          ),
                      }
                    : {}),
                ...(detail ? { detail } : {}),
                sources: need.sourceIds.flatMap((sourceId) => {
                    const row = rowsById.get(sourceId);
                    return row
                        ? [
                              {
                                  id: row.sourceId,
                                  title: row.title,
                                  meta: row.contributions
                                      ? plural(row.contributions.total, [
                                            "contribution",
                                            "contributions",
                                        ])
                                      : readingLabels[row.reading],
                                  reading: readingState(row.reading),
                              },
                          ]
                        : [];
                }),
            };
        }),
    };
}

const useLabels: Record<
    Reading["contributions"][number]["permittedUse"],
    string
> = {
    documentary: "Documentary use",
    attributed_argument_only: "Attributed argument only",
    context_only: "Context only",
    blocked: "Inspection only",
};
const conclusionBadges = {
    supported: (
        <Badge tone="ink">
            <WorkbenchIcon name="check" size={11} strokeWidth={2.4} />
            Supported
        </Badge>
    ),
    documentary_conflict: (
        <Badge tone="counter">
            <ClaimGlyph kind="counter" />
            Conflict
        </Badge>
    ),
    not_established: <Badge tone="unknown">Not established</Badge>,
};

/** Model-authored commentary is not a source quotation: withhold internal diagnostics without rewriting retained evidence. */
function documentaryCommentary(
    text: string | null | undefined,
): string | undefined {
    const normalized = text?.replace(/\s+/g, " ").trim();
    if (!normalized) return undefined;
    const internalDetails =
        /\b(?:possible_conflict|no_conflict_observed|source_documentary_control|documentary_conflict|not_established|asserted_fact|attributed_argument|attributed_argument_only|context_only|provider_unavailable|invalid_output|not_run|paid_work_disabled|source_preparation|execution_interrupted|attempt_outcome_unknown|operation_outcome_unknown|aiTaskResults|sourceCaptures)\b/i.test(
            normalized,
        ) ||
        // Our own deployment configuration, never a documentary fact.
        /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,}\b/.test(normalized) ||
        /\bapi[_-]key\b|\brequest[_-]id\b/i.test(normalized) ||
        // Labelled diagnostics and credential shapes stay internal even when separated by a space.
        /\b(?:api[ _-]?key|request[ _-]?id)\s*[:=#]/i.test(normalized) ||
        /\bsk\.[a-z0-9._-]+/i.test(normalized) ||
        /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(
            normalized,
        ) ||
        /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|AbortError|TimeoutError)\b/.test(
            normalized,
        ) ||
        // Internal record references keep their machine separator; "passage 12" in prose stays readable.
        /\b(?:target|primary|passage|finding)[-_]\d+\b/i.test(normalized) ||
        // Opaque identifiers are unseparated and digit-bearing; plain long words are not ids.
        /\b(?=[a-z0-9]*\d)[a-z0-9]{24,}\b/i.test(normalized);
    return internalDetails ? undefined : normalized;
}

/** Reader document: cited excerpts with their neighbours, never invented pages, and contributions in documentary terms. */
export function sourcesReaderDocument(
    reading: Reading,
    overview: Overview | null | undefined,
) {
    const labels = questionLabels(overview);
    const needs = new Map(overview?.needs.map((need) => [need.id, need]));
    const citing = new Map<number, Reading["contributions"][number]>();
    for (const contribution of reading.contributions)
        for (const order of contribution.passageOrders)
            if (!citing.has(order)) citing.set(order, contribution);
    const pages: ReaderPage[] = reading.sections.map((section, index) => ({
        id: section.id,
        label: `Excerpt ${index + 1}`,
        section: section.heading ?? "Document",
        passages: section.passages.map((passage) => {
            const contribution = citing.get(passage.order);
            const kind = contribution
                ? contribution.conclusion === "documentary_conflict"
                    ? ("counter" as const)
                    : documentaryKinds[contribution.kind].tone
                : undefined;
            return {
                id: `p${passage.order}`,
                text: passage.quotation,
                ...(contribution && kind
                    ? {
                          kind,
                          label: documentaryKinds[contribution.kind].label,
                          highlight:
                              kind === "counter"
                                  ? ("conflict" as const)
                                  : ("selected" as const),
                      }
                    : reading.excerpts === "cited"
                      ? { quiet: true }
                      : {}),
            };
        }),
    }));
    const pageOf = new Map(
        pages.flatMap((page) =>
            page.passages.map((passage) => [passage.id, page.id] as const),
        ),
    );
    const needScope = (id: string | null) => {
        if (!id) return "the passage";
        const need = needs.get(id);
        const linked =
            need?.questionIds.flatMap((q) => labels.get(q) ?? []) ?? [];
        return (
            [...linked, documentaryCommentary(need?.information)]
                .filter(Boolean)
                .join(" — ") || "Linked research need"
        );
    };
    const checkReasonCopy = (
        checks: Reading["contributions"][number]["checkReasons"],
        label: "Check reason" | "Earlier check reason",
    ) => {
        const lines = (checks ?? []).map(({ needId, reason }) => {
            const scope = needId ? ` (${needScope(needId)})` : "";
            const copy = documentaryCommentary(documentaryExplanation(reason));
            return `${label}${scope}: ${copy ?? "No readable explanation was recorded for this check."}`;
        });
        return [...new Set(lines)];
    };
    const wording = (text: string | null | undefined) =>
        documentaryCommentary(documentaryExplanation(text));
    const priorCopy = (
        prior: NonNullable<Reading["contributions"][number]["earlierDecision"]>,
        current: Reading["contributions"][number],
    ): ReaderPriorDecision => {
        const reason = documentaryCommentary(
            documentaryExplanation(prior.reason),
        );
        const use =
            prior.useBasis === "unavailable"
                ? "Earlier use unavailable"
                : prior.useBasis === "reported"
                  ? prior.reportedUse
                      ? `Reported earlier use · ${useLabels[prior.reportedUse]}`
                      : "Reported earlier use unavailable"
                  : `Earlier use · ${useLabels[prior.permittedUse]}`;
        const reasons =
            prior.useBasis === "effective"
                ? Object.entries(prior.needs).flatMap(([id, earlier]) => {
                      const now = current.needs[id];
                      return now && now !== earlier
                          ? [
                                `${needScope(id)} · Earlier use: ${useLabels[earlier]} · Current use: ${useLabels[now]}`,
                            ]
                          : [];
                  })
                : [];
        if (prior.useBasis !== "unavailable") {
            reasons.push(
                reason
                    ? `Earlier review reason: ${reason}`
                    : "No readable explanation was recorded for this earlier decision.",
            );
            reasons.push(
                ...checkReasonCopy(prior.checkReasons, "Earlier check reason"),
            );
        }
        const restriction = prior.restrictions.find((item) =>
            wording(item.diagnostic),
        );
        const restrictionText = restriction
            ? wording(restriction.diagnostic)
            : undefined;
        const restrictionNeed = restriction?.needIds.find((id) => id !== null);
        const statement = wording(prior.statement);
        const revised = wording(current.statement);
        // A citation link needs the passage's own capture and a current, visible
        // citation: a same-numbered passage from another capture is not that evidence.
        const citedEvidence = prior.evidence.find(
            (item) =>
                item.captureId === reading.capture?.captureId &&
                citing.has(item.passageOrder) &&
                pageOf.has(`p${item.passageOrder}`),
        );
        const passageId = citedEvidence
            ? `p${citedEvidence.passageOrder}`
            : undefined;
        const pageId = passageId ? pageOf.get(passageId) : undefined;
        const cited =
            pageId && passageId
                ? {
                      label: "cited passage",
                      target: { pageId, passageId },
                  }
                : undefined;
        return {
            key: [
                prior.reference,
                prior.sequence,
                prior.version,
                prior.comparison ?? "none",
                prior.useBasis,
                prior.permittedUse,
                JSON.stringify(prior.checkReasons ?? []),
                prior.statement,
                current.currentDecisionId ?? "none",
                current.permittedUse,
                JSON.stringify(current.checkReasons ?? []),
            ].join(":"),
            summary:
                prior.comparison === "amended_from"
                    ? "Why the statement changed"
                    : prior.comparison === "changed_from"
                      ? "Why the use changed"
                      : "Earlier decision",
            use,
            reasons,
            ...(prior.comparison === "amended_from"
                ? {
                      earlierWording:
                          statement ?? "Earlier wording unavailable.",
                      earlierRestriction: restrictionText
                          ? `${restrictionNeed ? needScope(restrictionNeed) : "the passage"}: ${restrictionText}`
                          : "Restriction details unavailable.",
                      revisedWording: revised ?? "Revised wording unavailable.",
                  }
                : {}),
            ...(cited ? { citedPassage: cited } : {}),
        };
    };
    const contributions: ReaderContribution[] = reading.contributions.map(
        (contribution) => {
            const statement = wording(contribution.statement);
            const commentary = documentaryCommentary(
                documentaryExplanation(contribution.diagnostic),
            );
            const diagnostic =
                contribution.conclusion && !commentary
                    ? "Explanation unavailable. Inspect the cited passage."
                    : commentary;
            const period = documentaryCommentary(contribution.period);
            const attribution = documentaryCommentary(contribution.attribution);
            const unavailableWording =
                !statement ||
                [
                    [contribution.period, period],
                    [contribution.attribution, attribution],
                ].some(([raw, displayed]) => raw?.trim() && !displayed);
            const passageId = `p${contribution.passageOrders[0]}`;
            const pageId = pageOf.get(passageId);
            const questions = [
                ...new Set(
                    contribution.needIds.flatMap((needId) =>
                        (needs.get(needId)?.questionIds ?? []).flatMap((id) => {
                            const label = labels.get(id);
                            return label ? [label] : [];
                        }),
                    ),
                ),
            ].sort();
            const restrictionText = (
                restriction: (typeof contribution.restrictions)[number],
            ) => {
                const preview = documentaryCommentary(
                    documentaryExplanation(restriction.diagnosticPreview),
                );
                if (!preview) return "Restriction details unavailable.";
                return restriction.diagnosticComplete ? preview : `${preview}…`;
            };
            const scopedNotes = contribution.needIds.flatMap((id) => {
                const use = contribution.needs[id];
                const restrictions = contribution.restrictions.filter(
                    (o) => o.needIds.includes(id) && !o.needIds.includes(null),
                );
                if (
                    !use ||
                    (use === contribution.permittedUse && !restrictions.length)
                )
                    return [];
                const scope = needScope(id);
                return [
                    [
                        `${scope}: ${useLabels[use]}`,
                        ...restrictions.map(restrictionText),
                    ].join(". "),
                ];
            });
            const narrowed =
                contribution.reportedUse &&
                contribution.reportedUse !== contribution.permittedUse
                    ? `Control reported ${useLabels[contribution.reportedUse].toLowerCase()}; effective use is ${useLabels[contribution.permittedUse].toLowerCase()}.`
                    : undefined;
            return {
                id: contribution.id,
                kind:
                    contribution.conclusion === "documentary_conflict"
                        ? "counter"
                        : documentaryKinds[contribution.kind].tone,
                label: documentaryKinds[contribution.kind].label,
                meta: [period, attribution].filter(Boolean).join(" · "),
                status: (
                    <>
                        {contribution.conclusion ? (
                            conclusionBadges[contribution.conclusion]
                        ) : (
                            <Badge tone="dashed">Unchecked</Badge>
                        )}
                    </>
                ),
                text: statement ?? "Contribution wording unavailable.",
                note: [
                    useLabels[contribution.permittedUse],
                    diagnostic ? `Review reason: ${diagnostic}` : undefined,
                    ...checkReasonCopy(
                        contribution.checkReasons,
                        "Check reason",
                    ),
                    unavailableWording
                        ? "Some contribution wording is unavailable. Inspect the cited passage."
                        : undefined,
                    narrowed,
                    ...contribution.restrictions
                        .filter((o) => o.needIds.includes(null))
                        .map(restrictionText),
                    ...scopedNotes,
                    contribution.restricted
                        ? "A later control narrowed this use."
                        : undefined,
                ]
                    .filter(Boolean)
                    .join(" · "),
                ...(contribution.earlierDecision
                    ? {
                          priorDecision: priorCopy(
                              contribution.earlierDecision,
                              contribution,
                          ),
                      }
                    : {}),
                ...(pageId ? { target: { pageId, passageId } } : {}),
                needIds: contribution.needIds,
                ...(questions.length ? { questions } : {}),
            };
        },
    );
    const observedLinks: ReaderObservedLink[] = reading.observedLinks.map(
        (link) => ({
            id: `link-${link.index}`,
            label: link.originText.trim() || link.url,
            captured: link.captured,
            meta: link.captured ? "captured" : "link seen, not read",
        }),
    );
    const row = reading.source;
    return {
        title: row.title,
        meta: [
            row.host,
            readingLabels[row.reading].toLowerCase(),
            reading.excerpts === "cited"
                ? "cited excerpts"
                : reading.excerpts === "opening"
                  ? "opening excerpt"
                  : undefined,
        ]
            .filter(Boolean)
            .join(" · "),
        pages,
        contributionLabel: [
            relationshipLabel(row),
            sourceDocumentKindLabel(row.documentKind),
            dateLabel(row.publishedAt),
        ]
            .filter(Boolean)
            .join(" · "),
        contributions,
        observedLinks,
        ...(reading.historyStatus === "unavailable"
            ? { historyNotice: "Earlier decisions unavailable." }
            : {}),
        originalHref: row.url,
        questionTexts: Object.fromEntries(
            (overview?.questions ?? []).flatMap((question) => {
                const label = labels.get(question.id);
                return label ? [[label, question.text]] : [];
            }),
        ),
    };
}

/** Composer draft for a follow-up about one source; the analyst edits and sends it. */
export function sourceFollowUpDraft(
    kind: "check" | "challenge",
    row: Pick<
        SourcesRow,
        "title" | "url" | "membership" | "capture" | "qualification"
    >,
) {
    return kind === "check"
        ? `Please run a targeted documentary check on "${row.title}" (${row.url}). What I want verified: `
        : `I want to challenge the selection of "${row.title}" (${row.url}), currently ${selectionLabels[sourceSelectionState(row)].toLowerCase()}. My reason: `;
}
