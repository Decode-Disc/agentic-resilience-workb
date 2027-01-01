import type { api } from "@convex/_generated/api";
import { agentName, phaseName } from "@convex/domain/agentIdentities";
import { readableGap } from "@convex/domain/documentaryGap";
import { documentaryExplanation } from "@convex/domain/sourcesContracts";
import type { FunctionReturnType } from "convex/server";
import type { ConversationWorkItem } from "@/components/chat/conversation-activity";
import { Badge } from "@/components/ui/badge";
import type { FilterMenuOption } from "@/components/ui/filter-menu";
import type { DocumentaryNeed } from "@/components/workbench-ui/documentary-needs";
import {
    ClaimGlyph,
    type ClaimTone,
    readingLabels as captureReadingLabels,
    controlLabels,
    WorkbenchIcon,
} from "@/components/workbench-ui/glyphs";
import type { SourceKindSummary } from "@/components/workbench-ui/source-kind-cards";
import type {
    SourceMatrixAlert,
    SourceMatrixRow,
} from "@/components/workbench-ui/source-matrix";
import type {
    ReaderContribution,
    ReaderObservedLink,
    ReaderPage,
    ReaderPassage,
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
} from "@/lib/presentation/research-copy";
import {
    matchesSource,
    openingName,
    producerGroupsFound,
    producerLabel,
    producerName,
    producerTag,
    proseProducerName,
    publishedOn,
    readerProducer,
    sourceChoices,
    sourceKinds,
    sourceTypeLabel,
} from "@/lib/presentation/source-producer";
import { sourcesPhaseState } from "@/lib/presentation/sources-phase-state";
import { workspaceSections } from "@/lib/workspace/navigation";

type Overview = NonNullable<
    FunctionReturnType<typeof api.sourcesWorkspace.overview>
>;
/** What the document table reads of the overview. */
type MatrixOverview = Pick<Overview, "questions" | "needs">;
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
        title: string;
        detail: string;
        /** `detail` for a surface that already names the agent beside it. */
        ownDetail?: string;
    }
> = {
    collecting: {
        workState: "running",
        title: "Collecting the documentary material",
        detail: `${sourcesAgent} is reading and checking documents. Outcomes settle when it hands off.`,
    },
    waiting: {
        workState: "waiting",
        title: "Source preparation is waiting",
        detail: `${sourcesAgent} is waiting before its next step. Captured material remains inspectable.`,
        ownDetail:
            "Waiting before its next step. Captured material remains inspectable.",
    },
    paused: {
        workState: "paused",
        title: "Source preparation paused",
        detail: "Research is paused. Captured material remains inspectable.",
    },
    time_limit: {
        workState: "paused",
        title: `${sourcesAgent} reached its time limit`,
        detail: `${sourcesAgent} used its time window before finishing.`,
        ownDetail: "Used its time window before finishing.",
    },
    completed: {
        workState: "completed",
        title: "Documentary material ready",
        detail: "Inspect the retained material before continuing. Investigation is not available yet.",
    },
    completed_with_gaps: {
        workState: "completed",
        title: "Documentary material ready, with gaps",
        detail: `${sourcesAgent} handed off its material. Some information is still missing after it was sought. Investigation is not available yet.`,
    },
    partly_prepared: {
        workState: "completed",
        title: "Documentary material partly prepared",
        detail: `${sourcesAgent} handed off its material, but some documentary work was not carried out. That does not show the evidence is insufficient. Investigation is not available yet.`,
    },
    ended_without_material: {
        workState: "blocked",
        title: "No usable material prepared",
        detail: `${sourcesAgent} handed off without retaining any document. You can inspect any available captures and search results in Documents. Investigation is not available yet.`,
    },
    interrupted: {
        workState: "interrupted",
        title: "Source preparation interrupted",
        detail: `${sourcesAgent} stopped before handing off its material. Captured documents remain visible.`,
        ownDetail:
            "Stopped before handing off its material. Captured documents remain visible.",
    },
    failed: {
        workState: "interrupted",
        title: "Source preparation stopped",
        detail: "Preparation stopped before handing off its material. Captured documents remain available for inspection.",
    },
    insufficient_evidence: {
        workState: "blocked",
        title: "Public evidence is insufficient",
        detail: "Public evidence was not sufficient to prepare documentary material for this program.",
    },
};

/** A phase's copy with its shared label, tone and glyph, so working, waiting for the analyst and handed off read apart at a glance. */
export function sourcesPhasePresentation(phase: SourcesPhase) {
    return { ...phaseCopy[phase], ...sourcesPhaseState[phase] };
}

/** Why preparation stands where it does: the recorded interruption, else its phase. `agentNamed` when the agent's name already stands beside it. */
export function preparationDetail(
    {
        sourcesPhase,
        sourcesWork,
    }: Pick<
        FunctionReturnType<typeof api.workbench.snapshot>,
        "sourcesPhase" | "sourcesWork"
    >,
    { agentNamed = false } = {},
) {
    const { detail, ownDetail } = phaseCopy[sourcesPhase];
    return (
        sourcesWork?.interruptionDetail ??
        (agentNamed ? (ownDetail ?? detail) : detail)
    );
}

/** Phases in which Sources has handed its result back; later dossier activity never reopens them. */
const handedOffPhases: ReadonlySet<SourcesPhase> = new Set([
    "completed",
    "completed_with_gaps",
    "partly_prepared",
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
    { tone: ClaimTone; label: string }
> = {
    asserted_fact: {
        tone: "fact",
        label: "Asserted fact",
    },
    attributed_argument: {
        tone: "inference",
        label: "Attributed argument",
    },
    forecast: {
        tone: "hypothesis",
        label: "Forecast",
    },
    context: {
        tone: "unknown",
        label: "Context",
    },
};
/** Capture completeness, not agent reading; mirrors the library's reading labels. */
const readingLabels: Record<SourcesRow["reading"], string> = {
    ...captureReadingLabels,
    capturing: "Capturing",
    not_captured: "Not read",
};

function plural(count: number, [one, many]: readonly [string, string]) {
    return `${count} ${count === 1 ? one : many}`;
}

export function dateLabel(value?: number) {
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

/** A filing's date says it was filed; a publication date keeps its plain date. */
function documentDateLabel(
    date: Pick<SourcesRow, "publishedAt" | "dateKind">,
    format: (value: number) => string | undefined,
) {
    const label =
        date.publishedAt === undefined ? undefined : format(date.publishedAt);
    return label && date.dateKind === "filing" ? `Filed ${label}` : label;
}

/** A page never read is named only by its host; its address tells several links to one site apart. */
function suppliedDocumentTitle({ title, url }: { title: string; url: string }) {
    const { host, hostname } = new URL(url);
    return title === hostname || title === host
        ? url.replace(/^https?:\/\//, "").replace(/\/$/, "")
        : title;
}

function readingState(reading: SourcesRow["reading"]) {
    return reading === "full" || reading === "partial" || reading === "unknown"
        ? reading
        : ("unavailable" as const);
}

/** How one source's selection reads; Context is a retained source whose usable contributions are context only. */
type SourceSelectionState =
    | SourcesRow["membership"]
    | "not_evaluated"
    | "not_read"
    | "unreadable";

/**
 * How one source's selection reads. A document left out without a capture was
 * never read, one whose capture failed could not be, and a saved capture with no
 * recorded evaluation was never judged, so none is shown as a rejected document.
 */
function sourceSelectionState(
    row: Pick<
        SourcesRow,
        "membership" | "capture" | "qualification" | "reading"
    >,
): SourceSelectionState {
    if (row.membership !== "not_retained") return row.membership;
    if (row.capture === null)
        return row.reading === "unavailable" ? "unreadable" : "not_read";
    return row.qualification.status === "not_recorded"
        ? "not_evaluated"
        : row.membership;
}

const selectionLabels: Record<SourceSelectionState, string> = {
    retained: "Retained",
    excluded: "Excluded",
    not_retained: "Not retained",
    pending: "Not decided yet",
    not_evaluated: "Not evaluated",
    not_read: "Not read",
    unreadable: "Could not be read",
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

/** The framed questions in order, each with the label every Sources surface gives it. */
function framedQuestions(overview: MatrixOverview | null | undefined) {
    return (overview?.questions ?? []).map(({ id, text }, index) => ({
        id,
        label: `Q${index + 1}`,
        text,
    }));
}

/** The questions a document helps answer, through the needs it serves. */
function servedQuestions(
    overview: MatrixOverview | null | undefined,
    sourceId: SourcesRow["sourceId"],
) {
    const served = (overview?.needs ?? []).filter((need) =>
        need.sourceIds.includes(sourceId),
    );
    const ids = new Set(served.flatMap((need) => need.questionIds));
    return {
        questions: framedQuestions(overview).filter(({ id }) => ids.has(id)),
        commonContext: served.some((need) => !need.questionIds.length),
    };
}

/** The one statement a row shows, withheld when it carries internal detail. */
function displayedStatement(row: SourcesRow) {
    return documentaryCommentary(documentaryExplanation(row.leadStatement));
}

/** What an analyst must notice in a document's contributions, most serious first. */
function contributionAlerts(
    tally: NonNullable<SourcesRow["contributions"]>,
): SourceMatrixAlert[] {
    const { attributed_argument_only: attributed, context_only: context } =
        tally.effectiveUses;
    // Arguments and context already say their own use; only a narrower use is a limit.
    const limited =
        tally.restricted > 0 ||
        attributed > tally.kinds.attributed_argument ||
        context > tally.kinds.context;
    const alerts = [
        [
            "conflict",
            "counter",
            tally.conflict,
            `${tally.conflict} ${controlLabels.conflict.toLowerCase()}`,
        ],
        [
            "not_established",
            "unknown",
            tally.notEstablished,
            `${tally.notEstablished} ${controlLabels.notEstablished.toLowerCase()}`,
        ],
        [
            "unchecked",
            "dashed",
            tally.unchecked,
            `${tally.unchecked} ${controlLabels.unperformed.toLowerCase()}`,
        ],
        ["limited_use", "dashed", Number(limited), "Some limited in use"],
    ] as const;
    return alerts.flatMap(([id, tone, count, label]) =>
        count > 0 ? [{ id, tone, label }] : [],
    );
}

function matrixContributions(
    row: SourcesRow,
): SourceMatrixRow["contributions"] {
    const tally = row.contributions;
    if (!tally) return undefined;
    const statement = displayedStatement(row);
    return {
        ...(statement
            ? {
                  statement,
                  ...(tally.total > 1
                      ? { more: `and ${tally.total - 1} more` }
                      : {}),
              }
            : {
                  countLabel:
                      tally.total === 0
                          ? "No contribution"
                          : plural(tally.total, [
                                "contribution",
                                "contributions",
                            ]),
              }),
        alerts: contributionAlerts(tally),
    };
}

/** Why a document has no contribution. */
function emptyContributionsLabel(row: SourcesRow) {
    if (row.contributions) return undefined;
    if (row.reading === "unavailable")
        return "The capture failed. Only the title and link are known.";
    if (row.reading === "capturing") return "Capture under way.";
    return row.capture === null
        ? "Never read. Only the title and link are known."
        : "Text saved, not evaluated. No contribution yet.";
}

const titleSeparators = [" | ", " - ", " – ", " — ", " · "];

/** A trailing separator and the source or site name is redundant in the table; the reader keeps the stored title. */
function displayTitle(row: SourcesRow) {
    const names = [
        row.producer.state === "stated" ||
        row.producer.state === "declared_by_site"
            ? row.producer.name
            : undefined,
        row.siteName,
    ]
        .filter((name): name is string => Boolean(name?.trim()))
        .map((name) => name.trim())
        .sort((a, b) => b.length - a.length);
    const lower = row.title.toLowerCase();
    for (const name of names)
        for (const separator of titleSeparators) {
            const end = `${separator}${name.toLowerCase()}`;
            if (!lower.endsWith(end)) continue;
            const head = row.title.slice(0, row.title.length - end.length);
            if (head.trim()) return head;
        }
    return row.title;
}

function matrixWho(row: SourcesRow) {
    if (matchesSource(row, "regulatory"))
        return sourceTypeLabel(row) ?? "SEC filing";
    const { producer } = row;
    if (producer.state === "official") return "Company statement";
    if (producer.state === "stated" || producer.state === "declared_by_site")
        return openingName(proseProducerName(producer.name, true));
    return undefined;
}

function matrixWhere(row: SourcesRow, host: string) {
    if (matchesSource(row, "regulatory")) return undefined;
    const { producer, siteName } = row;
    if (producer.state === "official") return undefined;
    if (
        (producer.state === "stated" ||
            producer.state === "declared_by_site") &&
        siteName?.toLowerCase() === producer.name.toLowerCase()
    )
        return undefined;
    if (
        producer.state === "stated" &&
        producer.check.state === "confirmed" &&
        producer.check.check === "address"
    )
        return undefined;
    return host;
}

/** One quiet line: who, date, where and, while a capture is under way, Capturing. */
function matrixLine(row: SourcesRow) {
    const who = matrixWho(row);
    const date = documentDateLabel(row, dateLabel);
    const dated = date?.replace(/^Filed/, who ? "filed" : "Filed");
    const where = matrixWhere(row, row.host.replace(/^www\./, ""));
    const located = where ? (who || dated ? `on ${where}` : where) : undefined;
    return [
        who,
        dated,
        located,
        row.reading === "capturing" ? "Capturing" : undefined,
    ]
        .filter(Boolean)
        .join(" · ");
}

function matrixBadges(row: SourcesRow): {
    leading?: { tone: "unknown"; label: string };
    after: readonly { tone: "unknown" | "dashed"; label: string }[];
} {
    const { producer } = row;
    return {
        leading:
            (producer.state === "not_established" ||
                producer.state === "not_stated") &&
            !matchesSource(row, "regulatory")
                ? { tone: "unknown", label: "Source not established" }
                : undefined,
        after: [
            producer.state === "stated" &&
            producer.check.state === "not_confirmed"
                ? { tone: "unknown" as const, label: "Origin not confirmed" }
                : undefined,
            row.reading === "partial"
                ? { tone: "dashed" as const, label: readingLabels.partial }
                : undefined,
        ].filter(
            (badge): badge is { tone: "unknown" | "dashed"; label: string } =>
                Boolean(badge),
        ),
    };
}

function matrixToCheck(row: SourcesRow): SourceMatrixRow["toCheck"] {
    const { producer, reading } = row;
    const sentences = [
        producer.state === "stated" && producer.check.state === "pending"
            ? "The origin has not been checked yet."
            : undefined,
        producer.state === "declared_by_site"
            ? "The source's name comes from the site itself."
            : undefined,
        reading === "unknown" ? "The saved text may be incomplete." : undefined,
        reading === "partial"
            ? "Only an excerpt of the document was saved."
            : undefined,
    ].filter(Boolean);
    return sentences.length
        ? {
              text: sentences.join(" "),
              reading: reading === "partial" ? "partial" : "unknown",
          }
        : undefined;
}

export function sourcesMatrixRow(
    row: SourcesRow,
    overview: MatrixOverview,
): SourceMatrixRow {
    const selection = sourceSelectionState(row);
    const { questions, commonContext } = servedQuestions(
        overview,
        row.sourceId,
    );
    const badges = matrixBadges(row);
    return {
        id: row.sourceId,
        docType: producerTag(row),
        title: row.title,
        displayTitle: displayTitle(row),
        line: matrixLine(row),
        leadingBadge: badges.leading,
        badges: badges.after,
        toCheck: matrixToCheck(row),
        contributions: matrixContributions(row),
        emptyContributionsLabel: emptyContributionsLabel(row),
        questions,
        ...(commonContext ? { commonContext } : {}),
        missing: readingState(row.reading) === "unavailable",
        quiet: [
            "not_evaluated",
            "not_read",
            "unreadable",
            "not_retained",
            "excluded",
        ].includes(selection),
        selection: (
            <>
                {membershipBadge(row)}
                {row.retainedSnapshot &&
                row.capture?.captureId !== row.retainedSnapshot.captureId ? (
                    <span>Retained from another capture</span>
                ) : null}
            </>
        ),
    };
}

/** How each kind of source was consulted: every document found is either retained or counted in `left`. */
export function sourceKindSummaries(
    rows: readonly SourcesRow[],
): SourceKindSummary[] {
    return sourceKinds.map(({ id, label }) => {
        const found = rows.filter((row) => matchesSource(row, id));
        const inState = (state: SourceSelectionState) =>
            found.filter((row) => sourceSelectionState(row) === state);
        const retained = inState("retained");
        const undecided =
            inState("pending").length + inState("not_evaluated").length;
        const left = (
            [
                "pending",
                "not_evaluated",
                "not_read",
                "unreadable",
                "not_retained",
                "excluded",
            ] as const
        ).flatMap((state) => {
            const count = inState(state).length;
            return count
                ? [`${count} ${selectionLabels[state].toLowerCase()}`]
                : [];
        });
        return {
            id,
            label,
            found: found.length,
            retained: retained.length,
            contributions: retained.reduce(
                (sum, row) => sum + (row.contributions?.total ?? 0),
                0,
            ),
            ...(found.length && !retained.length && !undecided
                ? { noneRetained: true }
                : {}),
            ...(left.length ? { left: left.join(" · ") } : {}),
        };
    });
}

type FilterChoice = Pick<
    FilterMenuOption,
    "id" | "label" | "short" | "nested"
> & {
    matches: (row: SourcesRow) => boolean;
};
export type SourcesFilterId = "check" | "kind" | "use" | "question";
export type SourcesFilterValues = Partial<Record<SourcesFilterId, string>>;

const anyOption = "any";

/** What an analyst should verify before relying on a document. */
const checkChoices: readonly FilterChoice[] = [
    ...(
        [
            ["conflict", controlLabels.conflict],
            ["not_established", controlLabels.notEstablished],
            ["unchecked", controlLabels.unperformed],
            ["limited_use", "Limited in use"],
        ] as const
    ).map(([id, label]) => ({
        id,
        label,
        matches: ({ contributions }: SourcesRow) =>
            contributions !== null &&
            contributionAlerts(contributions).some((alert) => alert.id === id),
    })),
    {
        id: "origin",
        label: "Origin not confirmed",
        matches: ({ producer }) =>
            producer.state === "stated" &&
            producer.check.state === "not_confirmed",
    },
    {
        id: "partial",
        label: readingLabels.partial,
        matches: ({ reading }) => reading === "partial",
    },
];

const useChoices: readonly FilterChoice[] = (
    [
        "retained",
        "context",
        "pending",
        "not_evaluated",
        "not_read",
        "unreadable",
        "not_retained",
        "excluded",
    ] as const
).map((id) => ({
    id,
    label: id === "context" ? "Context" : selectionLabels[id],
    matches: (row) => {
        const state = sourceSelectionState(row);
        return state === "retained" && row.contextOnly
            ? id === "context"
            : id === state;
    },
}));

const kindChoices: readonly FilterChoice[] = sourceChoices.map((choice) => ({
    ...choice,
    matches: (row) => matchesSource(row, choice.id),
}));

/** Each matrix filter with every choice it knows, in the order an analyst needs them: trust, sources, use, questions. */
function filterDefinitions(overview: MatrixOverview): readonly {
    id: SourcesFilterId;
    label: string;
    any: string;
    choices: readonly FilterChoice[];
}[] {
    return [
        {
            id: "check",
            label: "To check",
            any: "Any document",
            choices: checkChoices,
        },
        {
            id: "kind",
            label: "Source",
            any: "Any source",
            choices: kindChoices,
        },
        {
            id: "use",
            label: "Selection",
            any: "Any selection",
            choices: useChoices,
        },
        {
            id: "question",
            label: "Helps answer",
            any: "Any question",
            choices: [
                ...framedQuestions(overview).map(({ id, label, text }) => ({
                    id,
                    label: `${label} · ${text}`,
                    short: label,
                    matches: (row: SourcesRow) =>
                        servedQuestions(overview, row.sourceId).questions.some(
                            (question) => question.id === id,
                        ),
                })),
                {
                    id: "common_context",
                    label: "Common context",
                    matches: (row: SourcesRow) =>
                        servedQuestions(overview, row.sourceId).commonContext,
                },
            ],
        },
    ];
}

/**
 * The matrix filters worth showing: a choice appears with its count when it
 * keeps some documents, and a filter when a choice narrows the table. An
 * applied choice always stays. Each filter's first option clears it.
 */
export function sourcesMatrixFilters(
    overview: MatrixOverview,
    rows: readonly SourcesRow[],
    values: SourcesFilterValues,
): SourcesMatrixFilter[] {
    return filterDefinitions(overview).flatMap(
        ({ id, label, any, choices }) => {
            let groupCount = 0;
            const options = choices.flatMap(({ matches, ...choice }) => {
                const count = rows.filter(matches).length;
                if (!choice.nested) groupCount = count;
                const repeatsGroup = choice.nested && count === groupCount;
                return choice.id === values[id] || (count && !repeatsGroup)
                    ? [{ ...choice, count }]
                    : [];
            });
            const applied = options.some((option) => option.id === values[id]);
            return applied || options.some(({ count }) => count < rows.length)
                ? [
                      {
                          id,
                          label,
                          options: [{ id: anyOption, label: any }, ...options],
                          value: applied
                              ? (values[id] ?? anyOption)
                              : anyOption,
                      },
                  ]
                : [];
        },
    );
}

/** Filters the bounded dossier collection, ignoring unknown choices; the query and filters never change saved state. */
export function filterSourcesRows(
    rows: readonly SourcesRow[],
    query: string,
    values: SourcesFilterValues,
    overview: MatrixOverview,
) {
    const text = query.trim().toLocaleLowerCase("en");
    const applied = filterDefinitions(overview).flatMap(
        ({ id, choices }) =>
            choices.find((choice) => choice.id === values[id]) ?? [],
    );
    return rows.filter(
        (row) =>
            (!text ||
                `${row.title} ${row.url} ${sourceTypeLabel(row) ?? ""} ${producerName(row)} ${row.siteName ?? ""} ${displayedStatement(row) ?? ""}`
                    .toLocaleLowerCase("en")
                    .includes(text)) &&
            applied.every((choice) => choice.matches(row)),
    );
}

/** Retained material first, then work still under way, then sources outside the prepared set. */
const selectionRank: Record<SourceSelectionState, number> = {
    retained: 0,
    pending: 1,
    not_evaluated: 2,
    not_read: 3,
    unreadable: 4,
    not_retained: 5,
    excluded: 6,
};

/** Contribution count first, then retained before pending, not evaluated, not read, unreadable, not retained and excluded, then title. */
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
        docType: producerTag(row),
        title: row.title,
        meta: row.contributions?.conflict
            ? `${row.contributions.conflict} ${controlLabels.conflict.toLowerCase()} · ${row.host}`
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
            "retained",
            "pending",
            "not_evaluated",
            "not_read",
            "unreadable",
            "not_retained",
            "excluded",
        ] as const
    )
        .map((selection) => ({
            id: selection,
            label: selectionLabels[selection],
            items: rows
                .filter((row) => sourceSelectionState(row) === selection)
                .map(item),
        }))
        .filter((group) => group.items.length > 0);
}

function questionLabels(overview: Overview | null | undefined) {
    return new Map(
        framedQuestions(overview).map(({ id, label }) => [id, label]),
    );
}

/** Prepared material can still state what it does not establish; that is a limit, never a stop. */
function hasStatedGap(need: Overview["needs"][number]) {
    return need.outcome === "prepared" && Boolean(readableGap(need.gap));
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

/** One need's unperformed notes, unless the stop notice already states them. */
function needDetail(
    need: Overview["needs"][number],
    settlementNotes: ReadonlySet<string>,
) {
    const unperformed = unperformedReason(need);
    return unperformed && !settlementNotes.has(unperformed)
        ? unperformed
        : undefined;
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
    const selectionCount = (selection: SourceSelectionState) =>
        rows.filter((row) => sourceSelectionState(row) === selection).length;
    const notEvaluated = selectionCount("not_evaluated");
    const capturedNotRetained = selectionCount("not_retained");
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
            families: producerGroupsFound(rows).map((group) => ({
                ...group,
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
                              text: `${plural(overview.retainedContributions.conflict, ["contribution", "contributions"])} ${controlLabels.conflict.toLowerCase()}`,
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
        unopenedSupplied: overview.unopenedSuppliedDocuments.map(
            (document) => ({
                sourceId: document.sourceId,
                title: suppliedDocumentTitle(document),
                url: document.url,
                ...(document.reason === "unreadable"
                    ? { detail: "Could not be read" }
                    : {}),
            }),
        ),
        unreadDocuments: overview.unreadSearchResults.map((result) => {
            const detail = documentDateLabel(result, unreadDateLabel);
            return {
                sourceId: result.sourceId,
                title: result.title,
                url: result.url,
                ...(detail !== undefined ? { detail } : {}),
            };
        }),
        needs: overview.needs.map((need): DocumentaryNeed => {
            const detail = needDetail(need, settlementNotes);
            const stillMissing = readableGap(need.gap);
            return {
                id: need.id,
                label: need.information,
                questions: need.questionIds,
                outcome: need.outcome,
                documents: need.documents,
                contributions: need.contributions,
                ...(hasIncompleteWork(need) ? { incomplete: true } : {}),
                ...(need.conflicts
                    ? {
                          flag: (
                              <Badge tone="counter">
                                  <ClaimGlyph kind="counter" />
                                  {`${need.conflicts} ${controlLabels.conflict.toLowerCase()}`}
                              </Badge>
                          ),
                      }
                    : {}),
                ...(stillMissing ? { stillMissing } : {}),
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
            {controlLabels.supported}
        </Badge>
    ),
    documentary_conflict: (
        <Badge tone="counter">
            <ClaimGlyph kind="counter" />
            {controlLabels.conflict}
        </Badge>
    ),
    not_established: (
        <Badge tone="unknown">{controlLabels.notEstablished}</Badge>
    ),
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

function isContradicted({
    conclusion,
}: Pick<Reading["contributions"][number], "conclusion">) {
    return conclusion === "documentary_conflict";
}

/** Reader document: cited excerpts with their neighbours, never invented pages, and contributions in documentary terms. */
export function sourcesReaderDocument(
    reading: Reading,
    overview: Overview | null | undefined,
) {
    const labels = questionLabels(overview);
    const needs = new Map(overview?.needs.map((need) => [need.id, need]));
    const highlights = new Map<number, ReaderPassage["highlight"]>();
    // One contradiction marks the passage, whatever its other contributions conclude.
    for (const contribution of reading.contributions)
        for (const order of contribution.passageOrders)
            if (isContradicted(contribution))
                highlights.set(order, "contradicted");
            else if (!highlights.has(order)) highlights.set(order, "cited");
    const pages: ReaderPage[] = reading.sections.map((section, index) => ({
        id: section.id,
        label: `Excerpt ${index + 1}`,
        section: section.heading ?? "Document",
        passages: section.passages.map((passage) => {
            const highlight = highlights.get(passage.order);
            return {
                id: `p${passage.order}`,
                text: passage.quotation,
                ...(highlight
                    ? { highlight }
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
                highlights.has(item.passageOrder) &&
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
                kind: documentaryKinds[contribution.kind].tone,
                contradicted: isContradicted(contribution),
                label: documentaryKinds[contribution.kind].label,
                meta: [period, attribution].filter(Boolean).join(" · "),
                status: (
                    <>
                        {contribution.conclusion ? (
                            conclusionBadges[contribution.conclusion]
                        ) : (
                            <Badge tone="dashed">
                                {controlLabels.unperformed}
                            </Badge>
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
            ...(link.label ? { label: link.label } : {}),
            url: link.url,
            captured: link.captured,
            meta: link.captured ? "captured" : "link seen, not read",
        }),
    );
    const row = reading.source;
    return {
        title: row.title,
        publication: publishedOn(row),
        meta: [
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
            producerLabel(row),
            sourceTypeLabel(row),
            documentDateLabel(row, dateLabel),
            row.analystSupplied ? addedByAnalystLabel : undefined,
        ]
            .filter(Boolean)
            .join(" · "),
        producer: readerProducer(row.producer, reading.producerPassage),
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
        "title" | "url" | "membership" | "capture" | "qualification" | "reading"
    >,
) {
    return kind === "check"
        ? `Please run a targeted documentary check on "${row.title}" (${row.url}). What I want verified: `
        : `I want to challenge the selection of "${row.title}" (${row.url}), currently ${selectionLabels[sourceSelectionState(row)].toLowerCase()}. My reason: `;
}
