import {
    ArrowDown01Icon,
    Cancel01Icon,
    LinkSquare02Icon,
    Search01Icon,
} from "@hugeicons/core-free-icons";
import {
    type ReactNode,
    type Ref,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { AgentByline } from "@/components/chat/agent-identity";
import { SOURCES_AGENT } from "@/components/chat/conversation-agent";
import Icon from "@/components/icon";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Drawer, DrawerClose, DrawerContent } from "@/components/ui/drawer";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyTitle,
} from "@/components/ui/empty";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupInput,
} from "@/components/ui/input-group";
import {
    type DocumentaryNeed,
    DocumentaryNeeds,
    NeedMark,
    type NeedQuestion,
} from "@/components/workbench-ui/documentary-needs";
import {
    ClaimGlyph,
    ReadingBar,
    readingLabels,
    WorkbenchIcon,
} from "@/components/workbench-ui/glyphs";
import { WorkbenchUiRoot } from "@/components/workbench-ui/root";
import {
    SourceMatrix,
    type SourceMatrixProps,
    type SourceMatrixRow,
} from "@/components/workbench-ui/source-matrix";
import {
    DisclosedLimitation,
    PreparationRows,
    PreparationStageCard,
    PreparationStageRow,
} from "@/components/workbench-ui/source-preparation";
import {
    SourceReader,
    type SourceReaderProps,
} from "@/components/workbench-ui/source-reader";
import {
    SourceReaderList,
    type SourceReaderListItem,
} from "@/components/workbench-ui/source-reader-list";
import { usePagination } from "@/hooks/use-pagination";
import { useMediaQuery } from "@/hooks/use-responsive";
import { cn } from "@/lib/utils";
import styles from "./sources-screens.module.css";
import {
    type SourcesTrailStep,
    SourcesWorkspaceFrame,
} from "./sources-workspace-frame";

/** Slots shared by every Sources screen. */
export interface SourcesScreenFrame {
    navigation: ReactNode;
}

export type DiscoveryOutcome = "found" | "none" | "unavailable";

/** Presentation figures for one preparation; the consumer derives them from persisted work. */
export interface SourcesPreparationView {
    /** What was prepared, supplied by the consumer; never a verdict on the questions. */
    summary: string;
    /** The one explanation of why Sources stopped, shown in its own notice. */
    notice?: {
        title: string;
        reasons: readonly string[];
    };
    description?: string;
    coverage?: {
        label: string;
        description: string;
        searches: readonly { id: string; focus: string; status: string }[];
        assessments: readonly {
            needId: string;
            statement: string;
            sources: readonly { sourceId: string; label: string }[];
        }[];
    };
    collect: {
        searchResults: number;
        /** Omitted when the preparation does not record reuse. */
        reused?: number;
        families: readonly {
            id: string;
            label: string;
            outcome: DiscoveryOutcome;
        }[];
        note?: string;
        /** How search results were found, derived from the run; omitted when nothing is recorded. */
        description?: string;
    };
    reading: {
        captured: number;
        /** Omitted when located passages are not counted. */
        passages?: number;
        full: number;
        partial: number;
        unknown?: number;
        unavailable: number;
        /** Search results never captured: open search results, not judged irrelevant. */
        notCaptured?: number;
        /** `retained`: controls on the handed-off material; `checked`: everything controlled so far. */
        controlScope?: "retained" | "checked";
        /** Counts of controlled contributions, not documents. */
        controls: {
            supported: number;
            conflict: number;
            notEstablished: number;
            unperformed: number;
        };
        note?: string;
    };
    organize: {
        selected: number;
        context: number;
        uses: readonly {
            id: string;
            /** `conflict`: sources disagree; `notEvaluated`: captured but never judged; `unused`: captured but not retained; `notCaptured`: no available capture; `excluded`: removed by the analyst. */
            role:
                | "primary"
                | "opposing"
                | "conflict"
                | "notEvaluated"
                | "unused"
                | "notCaptured"
                | "excluded";
            text: string;
        }[];
        handoff?: string;
    };
    questions: readonly NeedQuestion[];
    needs: readonly DocumentaryNeed[];
    /** Documents discovery found but left unread at handoff; the date is absent when unknown. */
    unreadDocuments: readonly {
        sourceId: string;
        title: string;
        url: string;
        date?: string;
    }[];
    researchNotice?: string;
}

const discoveryMeta: Record<DiscoveryOutcome, string> = {
    found: "found",
    none: "searched · none",
    unavailable: "search unavailable",
};
const roleBadges = {
    primary: <Badge tone="ink">Primary</Badge>,
    opposing: (
        <Badge tone="counter">
            <ClaimGlyph kind="counter" />
            Opposing
        </Badge>
    ),
    conflict: (
        <Badge tone="counter">
            <ClaimGlyph kind="counter" />
            Conflict
        </Badge>
    ),
    unused: <Badge tone="unknown">Not retained</Badge>,
    notEvaluated: <Badge tone="dashed">Not evaluated</Badge>,
    notCaptured: <Badge tone="dashed">Not captured</Badge>,
    excluded: <Badge tone="unknown">Excluded</Badge>,
};
const check = <WorkbenchIcon name="check" size={11} strokeWidth={2.4} />;

/** What Sources handed off: needs against the questions they serve, then how preparation ran on demand. */
export function SourcesPreparationResult({
    view,
    onOpenSource,
    onOpenUnreadDocuments,
    runOpen,
    onRunOpenChange,
    runTriggerRef,
}: {
    view: SourcesPreparationView;
    /** Opens one of a need's documents in the reader. */
    onOpenSource?: (sourceId: string, needId: string) => void;
    /** Opens the document library on the documents that were not captured. */
    onOpenUnreadDocuments?: () => void;
    runOpen?: boolean;
    onRunOpenChange?: (open: boolean) => void;
    runTriggerRef?: Ref<HTMLButtonElement>;
}) {
    const [localRunOpen, setLocalRunOpen] = useState(false);
    return (
        <>
            <div className={styles.stageSummary} role="status">
                <p>{view.summary}</p>
                {view.researchNotice && <p>{view.researchNotice}</p>}
                <AgentByline agent={SOURCES_AGENT} />
                {view.notice && (
                    <div className={styles.stopNotice}>
                        <DisclosedLimitation
                            unperformed
                            cause={
                                <>
                                    <NeedMark outcome="unperformed" />
                                    <span>{view.notice.title}</span>
                                </>
                            }>
                            {view.notice.reasons.join(" ")}
                        </DisclosedLimitation>
                    </div>
                )}
            </div>
            <DocumentaryNeeds
                questions={view.questions}
                needs={view.needs}
                onOpenSource={onOpenSource}
            />
            <FoundNotRead
                documents={view.unreadDocuments}
                onOpenLibrary={onOpenUnreadDocuments}
            />
            <PreparationRun
                view={view}
                open={runOpen ?? localRunOpen}
                onOpenChange={onRunOpenChange ?? setLocalRunOpen}
                triggerRef={runTriggerRef}
                onOpenSource={onOpenSource}
            />
            {view.description && (
                <p className={cn("wb-meta", styles.preparationNote)}>
                    {view.description}
                </p>
            )}
        </>
    );
}

/** One quiet disclosure line, shared by the preparation details and the documents left unread. */
function QuietDisclosure({
    open,
    onOpenChange,
    triggerRef,
    label,
    detail,
    children,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    triggerRef?: Ref<HTMLButtonElement>;
    label: string;
    detail?: ReactNode;
    children: ReactNode;
}) {
    return (
        <Collapsible
            open={open}
            onOpenChange={onOpenChange}
            className={styles.process}>
            <CollapsibleTrigger
                ref={triggerRef}
                render={
                    <Button variant="unstyled" className={styles.processLine} />
                }>
                <span className={styles.processChevron} aria-hidden="true">
                    <WorkbenchIcon name="chevron" size={12} strokeWidth={2} />
                </span>
                <span className={styles.processLabel}>{label}</span>
                {detail}
            </CollapsibleTrigger>
            <CollapsibleContent>{children}</CollapsibleContent>
        </Collapsible>
    );
}

/** Documents found by discovery but never read, each opening its original; secondary to the needs. */
function FoundNotRead({
    documents,
    onOpenLibrary,
}: {
    documents: SourcesPreparationView["unreadDocuments"];
    onOpenLibrary?: () => void;
}) {
    const [open, setOpen] = useState(false);
    if (documents.length === 0) return null;
    return (
        <QuietDisclosure
            open={open}
            onOpenChange={setOpen}
            label="Found, not read"
            detail={
                <span className={styles.unreadCount}>
                    <span aria-hidden="true">· </span>
                    {documents.length}
                </span>
            }>
            <ul
                className={styles.unreadList}
                aria-label="Documents found but not read">
                {documents.map((document) => (
                    <li key={document.sourceId} className={styles.unreadItem}>
                        <a
                            href={document.url}
                            target="_blank"
                            rel="noreferrer"
                            className={styles.unreadLink}>
                            <span className={styles.unreadTitle}>
                                {document.title}
                            </span>
                            {document.date && (
                                <span className={styles.unreadDate}>
                                    {document.date}
                                </span>
                            )}
                            <span
                                className={styles.unreadIcon}
                                aria-hidden="true">
                                <Icon iconNode={LinkSquare02Icon} size={14} />
                            </span>
                            <span className="sr-only">
                                (opens in a new tab)
                            </span>
                        </a>
                    </li>
                ))}
            </ul>
            {onOpenLibrary && (
                <Button
                    variant="link"
                    size="sm"
                    className={styles.unreadAction}
                    onClick={onOpenLibrary}>
                    Open documents not captured
                </Button>
            )}
        </QuietDisclosure>
    );
}

/** How Sources collected, read and organized the material; secondary to the needs, open on demand. */
function PreparationRun({
    view,
    open,
    onOpenChange,
    triggerRef,
    onOpenSource,
}: {
    view: SourcesPreparationView;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    triggerRef?: Ref<HTMLButtonElement>;
    onOpenSource?: (sourceId: string, needId: string) => void;
}) {
    const { collect, reading, organize } = view;
    return (
        <QuietDisclosure
            open={open}
            onOpenChange={onOpenChange}
            triggerRef={triggerRef}
            label="How preparation ran"
            detail={
                <span className={styles.flow}>
                    {collect.searchResults} collected → {reading.captured}{" "}
                    captured → {organize.selected} retained
                </span>
            }>
            {view.coverage && (
                <div className="space-y-2 py-3 text-sm">
                    <p>
                        <strong>{view.coverage.label}</strong> ·{" "}
                        {view.coverage.description}
                    </p>
                    {view.coverage.searches.length > 0 && (
                        <ul
                            aria-label="Coverage searches"
                            className="max-h-36 space-y-1 overflow-y-auto">
                            {view.coverage.searches.map((search) => (
                                <li key={search.id}>
                                    {search.focus} · {search.status}
                                </li>
                            ))}
                        </ul>
                    )}
                    {view.coverage.assessments.map((assessment) => (
                        <div key={assessment.needId}>
                            <p>{assessment.statement}</p>
                            {onOpenSource &&
                                assessment.sources.map((source) => (
                                    <Button
                                        key={source.sourceId}
                                        variant="link"
                                        onClick={() =>
                                            onOpenSource(
                                                source.sourceId,
                                                assessment.needId,
                                            )
                                        }>
                                        {source.label}
                                    </Button>
                                ))}
                        </div>
                    ))}
                </div>
            )}
            <PreparationStages view={view} />
        </QuietDisclosure>
    );
}

function PreparationStages({ view }: { view: SourcesPreparationView }) {
    const { collect, reading, organize } = view;
    return (
        <div className={styles.stages}>
            <PreparationStageCard
                step="01"
                title="Collect documents"
                description={collect.description}
                metrics={[
                    {
                        id: "searchResults",
                        value: collect.searchResults,
                        label: "search results",
                    },
                    ...(collect.reused === undefined
                        ? []
                        : [
                              {
                                  id: "reused",
                                  value: collect.reused,
                                  label: "reused",
                                  quiet: true,
                              },
                          ]),
                ]}
                footnote={collect.note}>
                <PreparationRows>
                    {collect.families.map((family) => (
                        <PreparationStageRow
                            key={family.id}
                            muted={family.outcome !== "found"}
                            leading={
                                <WorkbenchIcon
                                    name={
                                        family.outcome === "found"
                                            ? "check"
                                            : family.outcome === "none"
                                              ? "unestablished"
                                              : "unperformed-check"
                                    }
                                    size={14}
                                    strokeWidth={
                                        family.outcome === "found" ? 2.2 : 1.8
                                    }
                                />
                            }
                            meta={discoveryMeta[family.outcome]}>
                            {family.label}
                        </PreparationStageRow>
                    ))}
                </PreparationRows>
            </PreparationStageCard>
            <StageArrow />
            <PreparationStageCard
                step="02"
                title="Read and check"
                description="Captures and documentary controls"
                metrics={[
                    {
                        id: "captured",
                        value: reading.captured,
                        label: "captured",
                    },
                    ...(reading.passages === undefined
                        ? []
                        : [
                              {
                                  id: "passages",
                                  value: reading.passages,
                                  label: "passages located",
                                  quiet: true,
                              },
                          ]),
                ]}
                footnote={reading.note}>
                <span className={styles.readingSummary}>
                    <ReadingBar
                        counts={{
                            full: reading.full,
                            partial: reading.partial,
                            unknown: reading.unknown,
                            unavailable: reading.unavailable,
                            notCaptured: reading.notCaptured,
                        }}
                    />
                    <span className={styles.readingLegend}>
                        <span>
                            <b>{reading.full}</b>{" "}
                            {readingLabels.full.toLowerCase()}
                        </span>
                        <span>
                            <b>{reading.partial}</b>{" "}
                            {readingLabels.partial.toLowerCase()}
                        </span>
                        {(reading.unknown ?? 0) > 0 && (
                            <span>
                                <b>{reading.unknown}</b>{" "}
                                {readingLabels.unknown.toLowerCase()}
                            </span>
                        )}
                        {reading.unavailable > 0 && (
                            <span>
                                <b>{reading.unavailable}</b>{" "}
                                {readingLabels.unavailable.toLowerCase()}
                            </span>
                        )}
                        {(reading.notCaptured ?? 0) > 0 && (
                            <span>
                                <b>{reading.notCaptured}</b> not captured
                            </span>
                        )}
                    </span>
                </span>
                <span className={styles.controls}>
                    <span className="wb-label">
                        Controls on {controlTotal(reading.controls)}
                        {reading.controlScope === "retained" ? " retained" : ""}{" "}
                        contributions
                    </span>
                    <span className={styles.badges}>
                        <Badge tone="ink">
                            {check}
                            {reading.controls.supported} supported
                        </Badge>
                        <Badge tone="counter">
                            <ClaimGlyph kind="counter" />
                            {reading.controls.conflict} in conflict
                        </Badge>
                        <Badge tone="unknown">
                            {reading.controls.notEstablished} not established
                        </Badge>
                        <Badge tone="dashed">
                            {reading.controls.unperformed} unchecked
                        </Badge>
                    </span>
                </span>
            </PreparationStageCard>
            <StageArrow />
            <PreparationStageCard
                step="03"
                emphasis="focal"
                title="Organize usable material"
                description="Selection under the dossier's rules"
                metrics={[
                    {
                        id: "selected",
                        value: organize.selected,
                        label: "selected",
                    },
                    {
                        id: "context",
                        value: organize.context,
                        label: "kept as context",
                        quiet: true,
                    },
                ]}>
                <PreparationRows>
                    {organize.uses.map((use) => (
                        <PreparationStageRow
                            key={use.id}
                            leading={roleBadges[use.role]}>
                            {use.text}
                        </PreparationStageRow>
                    ))}
                </PreparationRows>
                {organize.handoff && (
                    <span className={styles.handoff}>
                        <WorkbenchIcon
                            name="defer"
                            size={16}
                            strokeWidth={1.6}
                        />
                        {organize.handoff}
                    </span>
                )}
            </PreparationStageCard>
        </div>
    );
}

function controlTotal(controls: SourcesPreparationView["reading"]["controls"]) {
    return (
        controls.supported +
        controls.conflict +
        controls.notEstablished +
        controls.unperformed
    );
}

function StageArrow() {
    return (
        <span className={styles.stageArrow} aria-hidden="true">
            <WorkbenchIcon name="chevron" size={16} strokeWidth={1.6} />
        </span>
    );
}

/** A single-choice filter; the first option means no filtering. */
export interface SourcesMatrixFilter {
    id: string;
    label: string;
    options: readonly { id: string; label: string }[];
    value: string;
}

/** Every source with its reading, contribution and use; filtering is controlled by the consumer. */
export function SourcesMatrixScreen({
    frame,
    trail,
    rows,
    total,
    currentId,
    query,
    onQueryChange,
    filters,
    onFilterChange,
    onClearFilters,
    onOpenSource,
    pageSize = 10,
    headingActions,
    notices,
    contributionTerms,
}: {
    frame: SourcesScreenFrame;
    trail?: readonly SourcesTrailStep[];
    rows: readonly SourceMatrixRow[];
    total: number;
    currentId?: string;
    query: string;
    onQueryChange: (query: string) => void;
    filters: readonly SourcesMatrixFilter[];
    onFilterChange: (filterId: string, optionId: string) => void;
    onClearFilters: () => void;
    onOpenSource: (id: string) => void;
    pageSize?: number;
    /** Placed beside the search, such as adding a source link. */
    headingActions?: ReactNode;
    notices?: ReactNode;
    contributionTerms?: SourceMatrixProps["contributionTerms"];
}) {
    const { page, pageCount, pageItems, setPage } = usePagination({
        items: rows,
        pageSize,
        resetKey: [query, ...filters.map((filter) => filter.value)].join("|"),
    });
    const revealedCurrent = useRef(false);
    useEffect(() => {
        if (revealedCurrent.current) return;
        revealedCurrent.current = true;
        const index = rows.findIndex((row) => row.id === currentId);
        if (index >= 0) setPage(Math.floor(index / pageSize) + 1);
    }, [rows, currentId, pageSize, setPage]);
    const firstShown = rows.length ? (page - 1) * pageSize + 1 : 0;
    const lastShown = (page - 1) * pageSize + pageItems.length;
    const activeFilters = filters.flatMap((filter) => {
        const option = filter.options.find((item) => item.id === filter.value);
        return option && option.id !== filter.options[0]?.id
            ? [{ filter, option }]
            : [];
    });
    return (
        <SourcesWorkspaceFrame
            {...frame}
            trail={trail}
            eyebrow="Document matrix"
            title="Documents, captures and contributions"
            headingAside={
                <span className={styles.matrixActions}>
                    {headingActions}
                    <InputGroup className={styles.search}>
                        <InputGroupAddon>
                            <Icon iconNode={Search01Icon} size={15} />
                        </InputGroupAddon>
                        <InputGroupInput
                            type="search"
                            aria-label="Search documents"
                            placeholder="Search documents or passages"
                            value={query}
                            onChange={(event) =>
                                onQueryChange(event.target.value)
                            }
                        />
                    </InputGroup>
                </span>
            }>
            {notices}
            <div className={styles.filters}>
                {filters.map((filter) => {
                    const [unfiltered] = filter.options;
                    const active = filter.options.find(
                        (option) =>
                            option.id === filter.value &&
                            option.id !== unfiltered?.id,
                    );
                    return (
                        <DropdownMenu key={filter.id}>
                            <DropdownMenuTrigger
                                render={
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        className={styles.filterTrigger}
                                        data-active={active ? "" : undefined}
                                        aria-label={filter.label}
                                    />
                                }>
                                {filter.label}
                                {active && (
                                    <span className={styles.filterValue}>
                                        {active.label}
                                    </span>
                                )}
                                <Icon iconNode={ArrowDown01Icon} size={14} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                                align="start"
                                sideOffset={6}
                                className={styles.filterMenu}>
                                <DropdownMenuRadioGroup
                                    value={filter.value}
                                    onValueChange={(option) =>
                                        onFilterChange(filter.id, option)
                                    }>
                                    {filter.options.map((option) => (
                                        <DropdownMenuRadioItem
                                            key={option.id}
                                            value={option.id}
                                            closeOnClick>
                                            {option.label}
                                        </DropdownMenuRadioItem>
                                    ))}
                                </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    );
                })}
                <span className={cn("wb-meta", styles.count)} role="status">
                    {rows.length} of {total} documents
                </span>
            </div>
            {activeFilters.length > 0 && (
                <div className={styles.activeFilters}>
                    {activeFilters.map(({ filter, option }) => (
                        <button
                            key={filter.id}
                            type="button"
                            className={styles.activeFilter}
                            aria-label={`Remove filter ${filter.label}: ${option.label}`}
                            onClick={() =>
                                onFilterChange(
                                    filter.id,
                                    filter.options[0]?.id ?? filter.value,
                                )
                            }>
                            <span className={styles.activeFilterName}>
                                {filter.label}
                            </span>
                            {option.label}
                            <Icon iconNode={Cancel01Icon} size={12} />
                        </button>
                    ))}
                    <Button
                        variant="link"
                        size="sm"
                        className={styles.clearFilters}
                        onClick={onClearFilters}>
                        Clear filters
                    </Button>
                </div>
            )}
            <SourceMatrix
                caption="Document matrix"
                rows={pageItems}
                currentId={currentId}
                onOpen={onOpenSource}
                availabilityHelp="Whether a document was captured, and whether the stored copy is complete. Reading and qualification are tracked separately."
                contributionTerms={contributionTerms}
                contributionScale={18}
                note="Included, read, contributing and usable are four separate facts."
                empty={
                    <Empty>
                        <EmptyHeader>
                            <EmptyTitle>No document matches</EmptyTitle>
                            <EmptyDescription>
                                Change the search or filters to see more
                                documents.
                            </EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                            <Button variant="outline" onClick={onClearFilters}>
                                Show all documents
                            </Button>
                        </EmptyContent>
                    </Empty>
                }
                footer={
                    rows.length > pageSize && (
                        <>
                            <span className="wb-meta">
                                {firstShown}–{lastShown} of {rows.length}
                            </span>
                            <PaginationControls
                                page={page}
                                pageCount={pageCount}
                                onPageChange={setPage}
                                ariaLabel="Document matrix pages"
                                className={styles.pageControls}
                            />
                        </>
                    )
                }
            />
        </SourcesWorkspaceFrame>
    );
}

/** From this width notes sit in the document's margin; below it they open under their passage. */
const marginNotesQuery = "(min-width: 1280px)";
/** Below this width the list takes the screen and each source opens in a drawer. */
const compactReaderQuery = "(max-width: 767px)";

/** One source in its reader, with the selected-source list and follow-up actions. */
export function SourcesReaderScreen({
    frame,
    trail,
    sources,
    selectedId,
    onSelectSource,
    onOpenConflict,
    openOnArrival = false,
    onCloseSource,
    summary,
    matrixLabel,
    onOpenMatrix,
    document,
    onRequestCheck,
    onChallengeSelection,
    decision,
    notices,
}: {
    frame: SourcesScreenFrame;
    trail: readonly SourcesTrailStep[];
    sources: readonly {
        id: string;
        label: string;
        items: readonly SourceReaderListItem[];
    }[];
    selectedId: string;
    onSelectSource: (id: string) => void;
    /** Opens a source on its first conflicting citation. */
    onOpenConflict?: (id: string) => void;
    /** The screen was opened on a chosen source; on narrow screens it starts in its drawer. */
    openOnArrival?: boolean;
    /** The drawer finished closing; the open source is no longer chosen. */
    onCloseSource?: () => void;
    summary: ReactNode;
    matrixLabel: string;
    onOpenMatrix: () => void;
    document: Omit<
        SourceReaderProps,
        | "followUps"
        | "decision"
        | "noteMode"
        | "notesShown"
        | "onNotesShownChange"
        | "dismiss"
        | "arriving"
    >;
    onRequestCheck?: () => void;
    onChallengeSelection?: () => void;
    /** Consumer-owned decision controls for the open source, such as include or remove. */
    decision?: ReactNode;
    /** Shown above the reader, such as a preview-only or unavailable-reading notice. */
    notices?: ReactNode;
}) {
    const marginNotes = useMediaQuery(marginNotesQuery);
    const compact = useMediaQuery(compactReaderQuery);
    const noteMode = marginNotes && !compact ? "margin" : "inline";
    // The analyst's show/hide choice holds while they move between sources.
    const [notesPreference, setNotesPreference] = useState<boolean>();
    const notes = {
        noteMode,
        notesShown: notesPreference ?? noteMode === "margin",
        onNotesShownChange: setNotesPreference,
    } as const;
    const [drawerOpen, setDrawerOpen] = useState(openOnArrival);
    /** The source the screen opened on appears at once; later selections arrive. */
    const [arriving, setArriving] = useState(false);
    const opener = useRef<HTMLElement | null>(null);
    // Selecting a source, or its conflict, opens it; on narrow screens in the drawer.
    const open = (id: string, select: (id: string) => void) => {
        if (id !== selectedId) setArriving(true);
        select(id);
        if (!compact) return;
        opener.current =
            globalThis.document.activeElement instanceof HTMLElement
                ? globalThis.document.activeElement
                : null;
        setDrawerOpen(true);
    };
    const list = (
        <SourceReaderList
            groups={sources}
            // In the drawer layout a source is chosen only while its drawer is open.
            selectedId={!compact || drawerOpen ? selectedId : undefined}
            onSelect={(id) => open(id, onSelectSource)}
            onOpenConflict={
                onOpenConflict ? (id) => open(id, onOpenConflict) : undefined
            }
            summary={summary}
            footer={
                <Button
                    variant="link"
                    className={styles.matrixLink}
                    onClick={onOpenMatrix}>
                    {matrixLabel}
                </Button>
            }
        />
    );
    const followUps = [
        ...(onRequestCheck
            ? [
                  {
                      id: "check",
                      label: "Request a targeted check",
                      onSelect: onRequestCheck,
                  },
              ]
            : []),
        ...(onChallengeSelection
            ? [
                  {
                      id: "challenge",
                      label: "Challenge this selection",
                      onSelect: onChallengeSelection,
                  },
              ]
            : []),
    ];
    // The workspace ends at the viewport's bottom edge, measured from where it actually starts.
    const workspace = useRef<HTMLDivElement>(null);
    const [workspaceTop, setWorkspaceTop] = useState<number>();
    // biome-ignore lint/correctness/useExhaustiveDependencies: the measured element changes when the layout switches between list and workspace.
    useLayoutEffect(() => {
        const element = workspace.current;
        if (!element) return;
        const measure = () =>
            setWorkspaceTop(
                element.getBoundingClientRect().top + window.scrollY,
            );
        measure();
        const observer = new ResizeObserver(measure);
        // Wrapping navigation, notices and loaded fonts can move the reader without a window resize.
        for (
            let ancestor = element.parentElement;
            ancestor;
            ancestor = ancestor.parentElement
        ) {
            observer.observe(ancestor);
        }
        window.addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [compact]);
    // Both layouts end at the viewport's bottom edge, so long lists scroll inside their card.
    const viewportHeight =
        workspaceTop === undefined
            ? undefined
            : {
                  height: `max(${compact ? 360 : 520}px, calc(100dvh - ${Math.round(workspaceTop)}px - ${compact ? 16 : 24}px))`,
              };
    return (
        <SourcesWorkspaceFrame
            {...frame}
            trail={trail}
            titleHidden
            title={document.title}>
            {notices}
            {compact ? (
                <>
                    <div
                        ref={workspace}
                        className={styles.compactList}
                        style={viewportHeight}>
                        {list}
                    </div>
                    <Drawer
                        open={drawerOpen}
                        onOpenChange={setDrawerOpen}
                        onOpenChangeComplete={(next) => {
                            if (!next) onCloseSource?.();
                        }}
                        showSwipeHandle>
                        <DrawerContent
                            aria-label={document.title}
                            finalFocus={opener}
                            className={styles.drawer}>
                            <WorkbenchUiRoot className={styles.drawerBody}>
                                <SourceReader
                                    {...document}
                                    sourceId={document.sourceId ?? selectedId}
                                    {...notes}
                                    followUps={followUps}
                                    decision={decision}
                                    dismiss={
                                        <DrawerClose
                                            render={
                                                <Button
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    className={
                                                        styles.drawerClose
                                                    }
                                                    aria-label="Close document"
                                                />
                                            }>
                                            <Icon
                                                iconNode={Cancel01Icon}
                                                size={16}
                                            />
                                        </DrawerClose>
                                    }
                                />
                            </WorkbenchUiRoot>
                        </DrawerContent>
                    </Drawer>
                </>
            ) : (
                <div
                    ref={workspace}
                    className={styles.readerWorkspace}
                    style={viewportHeight}>
                    {list}
                    <div className={cn("wb-glass", styles.readerDocument)}>
                        <SourceReader
                            {...document}
                            sourceId={document.sourceId ?? selectedId}
                            {...notes}
                            arriving={arriving}
                            followUps={followUps}
                            decision={decision}
                        />
                    </div>
                </div>
            )}
        </SourcesWorkspaceFrame>
    );
}
