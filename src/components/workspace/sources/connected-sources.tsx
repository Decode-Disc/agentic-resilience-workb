import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ReactNode, useState } from "react";
import { LoadErrorBoundary } from "@/components/load-error-boundary";
import { Skeleton } from "@/components/ui/skeleton";
import {
    SourcesMatrixScreen,
    SourcesPreparationResult,
    SourcesReaderScreen,
    type SourcesScreenFrame,
} from "@/components/workspace/sources/sources-screens";
import { publishedOn } from "@/lib/presentation/source-producer";
import {
    filterSourcesRows,
    type SourcesRow,
    sortSourcesRows,
    sourceFollowUpDraft,
    sourceKindSummaries,
    sourcesMatrixFilters,
    sourcesMatrixRow,
    sourcesPreparationView,
    sourcesReaderDocument,
    sourcesReaderGroups,
} from "@/lib/presentation/sources";
import type { SourcesLocation } from "@/lib/workspace/navigation";

type Run = NonNullable<FunctionReturnType<typeof api.researchRuns.getMine>>;
type SourcesSearch = SourcesLocation;

/**
 * Sources section for dossiers prepared through Source preparation. Dossiers on
 * the corpus-approval path render `fallback` unchanged.
 */
export function ConnectedSources({
    runId,
    run,
    search,
    onSearchChange,
    navigation,
    fallback,
    onFollowUp,
}: {
    runId: Id<"researchRuns">;
    run: Run;
    search: SourcesSearch;
    /** Applies a partial Sources location; `replace` keeps typing out of history. */
    onSearchChange: (patch: SourcesSearch, replace?: boolean) => void;
    navigation: ReactNode;
    fallback: ReactNode;
    /** Opens the Workbench composer with this draft; absent when Workbench cannot receive it. */
    onFollowUp?: (draft: string) => void;
}) {
    const frame: SourcesScreenFrame = { navigation };
    return (
        <LoadErrorBoundary
            title="Documents unavailable"
            description="Your documents and decisions are unchanged. Try loading them again."
            className="mt-4">
            <SourcesQuery
                runId={runId}
                run={run}
                search={search}
                onSearchChange={onSearchChange}
                frame={frame}
                fallback={fallback}
                onFollowUp={onFollowUp}
            />
        </LoadErrorBoundary>
    );
}

/**
 * The Source preparation result in the Progress stage panel once Source preparation has handed off:
 * the needs against the questions they serve and how preparation ran.
 */
export function ProgressSourcesResult({
    runId,
    run,
    onOpenSource,
    onOpenUnreadDocuments,
}: {
    runId: Id<"researchRuns">;
    run: Run;
    /** Opens a need's document in the Sources reader. */
    onOpenSource: (sourceId: string, needId: string) => void;
    /** Opens the document library on the documents found but not read. */
    onOpenUnreadDocuments?: () => void;
}) {
    return (
        <LoadErrorBoundary
            title="Source preparation result unavailable"
            description="Your documents and decisions are unchanged. Try loading them again.">
            <ProgressSourcesResultQuery
                runId={runId}
                run={run}
                onOpenSource={onOpenSource}
                onOpenUnreadDocuments={onOpenUnreadDocuments}
            />
        </LoadErrorBoundary>
    );
}

function ProgressSourcesResultQuery({
    runId,
    run,
    onOpenSource,
    onOpenUnreadDocuments,
}: {
    runId: Id<"researchRuns">;
    run: Run;
    onOpenSource: (sourceId: string, needId: string) => void;
    onOpenUnreadDocuments?: () => void;
}) {
    const overview = useQuery(api.sourcesWorkspace.overview, { runId });
    const rows = useQuery(
        api.sourcesWorkspace.listSources,
        overview ? { runId } : "skip",
    );
    // Older dossiers without the Sources workspace show their lanes instead.
    if (overview === null || rows === null) return null;
    if (overview === undefined || rows === undefined)
        return (
            <div
                role="status"
                aria-label="Loading the source preparation result"
                aria-busy="true"
                className="flex flex-col gap-3">
                <Skeleton className="h-7 w-48 rounded-lg" />
                {[0, 1, 2, 3].map((row) => (
                    <Skeleton key={row} className="h-12 w-full rounded-xl" />
                ))}
                <Skeleton className="h-12 w-full rounded-2xl" />
            </div>
        );
    return (
        <SourcesPreparationResult
            view={sourcesPreparationView(overview, run, rows)}
            onOpenSource={onOpenSource}
            onOpenUnreadDocuments={onOpenUnreadDocuments}
        />
    );
}

type ScreenProps = {
    runId: Id<"researchRuns">;
    run: Run;
    search: SourcesSearch;
    onSearchChange: (patch: SourcesSearch, replace?: boolean) => void;
    frame: SourcesScreenFrame;
    onFollowUp?: (draft: string) => void;
};

/** Decides the path once: the corpus-approval fallback, or the Sources screens. */
function SourcesQuery({
    fallback,
    ...props
}: ScreenProps & { fallback: ReactNode }) {
    const overview = useQuery(api.sourcesWorkspace.overview, {
        runId: props.runId,
    });
    const rows = useQuery(
        api.sourcesWorkspace.listSources,
        overview ? { runId: props.runId } : "skip",
    );
    if (overview === null || rows === null) return fallback;
    return overview === undefined || rows === undefined ? (
        <SourcesSkeleton frame={props.frame} view={props.search.sourcesView} />
    ) : (
        <SourcesContent {...props} overview={overview} rows={rows} />
    );
}

function SourcesContent({
    runId,
    search,
    onSearchChange,
    frame,
    onFollowUp,
    overview,
    rows,
}: ScreenProps & {
    overview: NonNullable<
        FunctionReturnType<typeof api.sourcesWorkspace.overview>
    >;
    rows: readonly SourcesRow[];
}) {
    // The document list is the Sources landing; the reader returns to it.
    const documentsStep = {
        id: "matrix",
        label: "Documents",
        onSelect: () =>
            onSearchChange({
                sourcesView: undefined,
                source: search.source,
                need: undefined,
                focus: undefined,
            }),
    };
    // The reader shows one document; without one to show, the document list stands in.
    if (search.sourcesView === "reader") {
        const selected =
            rows.find((row) => row.sourceId === search.source) ??
            rows.find((row) => row.membership === "retained") ??
            rows[0];
        if (selected)
            return (
                <SourceReaderQuery
                    runId={runId}
                    frame={frame}
                    trail={[
                        documentsStep,
                        { id: "source", label: selected.title },
                    ]}
                    rows={rows}
                    selected={selected}
                    openOnArrival={Boolean(search.source)}
                    onCloseSource={() =>
                        onSearchChange(
                            {
                                source: undefined,
                                need: undefined,
                                focus: undefined,
                            },
                            true,
                        )
                    }
                    needId={search.need}
                    focusConflict={search.focus === "conflict"}
                    overview={overview}
                    onOpenConflict={(id) =>
                        onSearchChange({
                            sourcesView: "reader",
                            source: id,
                            need: undefined,
                            focus: "conflict",
                        })
                    }
                    onSelect={(id) =>
                        onSearchChange({
                            sourcesView: "reader",
                            source: id,
                            need: undefined,
                            focus: undefined,
                        })
                    }
                    onOpenMatrix={() =>
                        onSearchChange({
                            sourcesView: undefined,
                            source: selected.sourceId,
                        })
                    }
                    onFollowUp={onFollowUp}
                />
            );
    }
    const matrixFilters = sourcesMatrixFilters(overview, rows, search);
    return (
        <SourcesMatrixScreen
            frame={frame}
            kinds={sourceKindSummaries(rows)}
            rows={filterSourcesRows(
                sortSourcesRows(rows),
                search.q ?? "",
                search,
                overview,
            ).map((row) => sourcesMatrixRow(row, overview))}
            total={rows.length}
            currentId={search.source}
            query={search.q ?? ""}
            onQueryChange={(q) => onSearchChange({ q: q || undefined }, true)}
            filters={matrixFilters}
            onFilterChange={(filterId, optionId) => {
                const filter = matrixFilters.find(
                    (entry) => entry.id === filterId,
                );
                if (!filter) return;
                onSearchChange({
                    [filter.id]:
                        optionId === filter.options[0]?.id
                            ? undefined
                            : optionId,
                });
            }}
            onClearFilters={() =>
                onSearchChange({
                    q: undefined,
                    kind: undefined,
                    check: undefined,
                    question: undefined,
                    use: undefined,
                })
            }
            onOpenSource={(id) =>
                onSearchChange({
                    sourcesView: "reader",
                    source: id,
                    need: undefined,
                    focus: undefined,
                })
            }
        />
    );
}

function SourceReaderQuery({
    runId,
    frame,
    trail,
    rows,
    selected,
    openOnArrival,
    onCloseSource,
    needId,
    focusConflict,
    onOpenConflict,
    overview,
    onSelect,
    onOpenMatrix,
    onFollowUp,
}: {
    /** The reader was opened on a chosen source. */
    openOnArrival: boolean;
    onCloseSource: () => void;
    /** The documentary need the reader was opened for. */
    needId?: string;
    /** Opens on the first conflicting citation. */
    focusConflict?: boolean;
    onOpenConflict: (id: string) => void;
    runId: Id<"researchRuns">;
    frame: SourcesScreenFrame;
    trail: Parameters<typeof SourcesReaderScreen>[0]["trail"];
    rows: readonly SourcesRow[];
    selected: SourcesRow;
    overview: Parameters<typeof sourcesReaderDocument>[1];
    onSelect: (id: string) => void;
    onOpenMatrix: () => void;
    onFollowUp?: (draft: string) => void;
}) {
    const current = useQuery(api.sourcesWorkspace.getSource, {
        runId,
        sourceId: selected.sourceId,
    });
    // The previous document stays in place until the next one arrives, so the list never collapses.
    const [shown, setShown] = useState(
        current === undefined
            ? undefined
            : { sourceId: selected.sourceId, reading: current },
    );
    if (
        current !== undefined &&
        (current !== shown?.reading || selected.sourceId !== shown.sourceId)
    )
        setShown({ sourceId: selected.sourceId, reading: current });
    const displayed =
        current === undefined
            ? shown
            : { sourceId: selected.sourceId, reading: current };
    if (displayed === undefined)
        return <SourcesSkeleton frame={frame} view="reader" />;
    const reading = displayed.reading;
    // Where to start applies to the requested source only, once its own document is shown.
    const arrived = displayed.sourceId === selected.sourceId;
    const document = reading
        ? sourcesReaderDocument(reading, overview)
        : {
              title: selected.title,
              meta: publishedOn(selected),
              pages: [],
              contributionLabel: selected.title,
              contributions: [],
              observedLinks: [],
              originalHref: selected.url,
          };
    const retained = rows.filter((row) => row.membership === "retained");
    return (
        <SourcesReaderScreen
            frame={frame}
            trail={trail}
            sources={sourcesReaderGroups(rows)}
            selectedId={selected.sourceId}
            onSelectSource={onSelect}
            openOnArrival={openOnArrival}
            onCloseSource={onCloseSource}
            summary={
                retained.length
                    ? `${retained.length} retained`
                    : `${rows.length} found`
            }
            matrixLabel={`All ${rows.length} in the matrix`}
            onOpenMatrix={onOpenMatrix}
            document={{
                ...document,
                sourceId: displayed.sourceId,
                focusNeedId: arrived ? needId : undefined,
                focusConflict: arrived && focusConflict,
            }}
            onOpenConflict={onOpenConflict}
            onRequestCheck={
                onFollowUp
                    ? () => onFollowUp(sourceFollowUpDraft("check", selected))
                    : undefined
            }
            onChallengeSelection={
                onFollowUp
                    ? () =>
                          onFollowUp(sourceFollowUpDraft("challenge", selected))
                    : undefined
            }
        />
    );
}

/** Keeps each screen's regions while the dossier's sources load. */
function SourcesSkeleton({
    frame,
    view,
}: {
    frame: SourcesScreenFrame;
    view?: SourcesSearch["sourcesView"];
}) {
    return (
        <div
            role="status"
            aria-label="Loading documents"
            aria-busy="true"
            className="flex flex-col gap-5 pt-2 pb-28">
            {frame.navigation}
            {view === "reader" ? (
                <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)_320px]">
                    <div className="hidden flex-col gap-2 lg:flex">
                        <Skeleton className="h-5 w-24" />
                        {Array.from({ length: 6 }, (_, index) => (
                            <Skeleton
                                // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
                                key={index}
                                className="h-14 rounded-xl"
                            />
                        ))}
                    </div>
                    <div className="flex flex-col gap-3">
                        <Skeleton className="h-10 w-3/4" />
                        <Skeleton className="h-96 rounded-2xl" />
                    </div>
                    <div className="hidden flex-col gap-3 xl:flex">
                        <Skeleton className="h-6 w-40" />
                        <Skeleton className="h-28 rounded-xl" />
                        <Skeleton className="h-28 rounded-xl" />
                    </div>
                </div>
            ) : (
                <>
                    <div className="flex flex-wrap items-end justify-between gap-4">
                        <div className="flex flex-col gap-2">
                            <Skeleton className="h-4 w-28" />
                            <Skeleton className="h-9 w-80 max-w-full" />
                        </div>
                        <Skeleton className="h-10 w-80 max-w-full rounded-xl" />
                    </div>
                    <Skeleton className="h-11 rounded-xl md:hidden" />
                    <div className="hidden grid-cols-3 gap-2.5 md:grid">
                        <Skeleton className="h-[105px] rounded-2xl" />
                        <Skeleton className="h-[105px] rounded-2xl" />
                        <Skeleton className="h-[105px] rounded-2xl" />
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Skeleton className="h-8 w-24 rounded-lg" />
                        <Skeleton className="h-8 w-22 rounded-lg" />
                        <Skeleton className="h-8 w-26 rounded-lg" />
                        <Skeleton className="h-8 w-32 rounded-lg" />
                    </div>
                    <div className="flex flex-col gap-2 rounded-2xl p-4">
                        {Array.from({ length: 8 }, (_, index) => (
                            <Skeleton
                                // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
                                key={index}
                                className="h-18"
                            />
                        ))}
                    </div>
                </>
            )}
        </div>
    );
}
