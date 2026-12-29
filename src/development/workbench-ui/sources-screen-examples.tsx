import { LeftToRightListBulletIcon } from "@hugeicons/core-free-icons";
import { type ReactNode, useRef, useState } from "react";
import Icon from "@/components/icon";
import { WorkbenchShellSurface } from "@/components/workbench-shell/workbench-shell-surface";
import { WorkbenchUiRoot } from "@/components/workbench-ui";
import {
    SourcesMatrixScreen,
    SourcesReaderScreen,
    type SourcesScreenFrame,
} from "@/components/workspace/sources/sources-screens";
import {
    WorkspaceDock,
    workspaceDockActionClass,
} from "@/components/workspace/workspace-dock";
import { useMediaQuery } from "@/hooks/use-responsive";
import {
    filterSourcesRows,
    type SourcesFilterValues,
    sortSourcesRows,
    sourceKindSummaries,
    sourcesMatrixFilters,
    sourcesMatrixRow,
} from "@/lib/presentation/sources";
import { workspaceSections } from "@/lib/workspace/navigation";
import { IllustrativeInventorySheet } from "./inventory-sheet-fixture";
import { dossierOverview, dossierRows } from "./sources-dossier-fixture";
import {
    illustrativeSource,
    readerQuestionTexts,
    readerSourceGroups,
} from "./sources-fixture-data";

// The document matrix is the Documents landing; the preparation result lives in Progress.
export const sourcesScreenNames = ["matrix", "reader"] as const;
export type SourcesScreenName = (typeof sourcesScreenNames)[number];

function notify(message: string) {
    window.dispatchEvent(
        new CustomEvent("workbench-example-action", { detail: message }),
    );
}

/** Illustrative stand-in for the router-bound workspace navigation, using the same dock. */
function PreviewSectionNavigation({
    onOpenProgress,
    inventory,
}: {
    onOpenProgress: () => void;
    inventory: ReactNode;
}) {
    const narrow = useMediaQuery("(max-width: 48rem)");
    return (
        <WorkspaceDock
            compact={narrow}
            actions={inventory}
            sections={workspaceSections.map((section) => ({
                key: section.key,
                label: section.label,
                current: section.key === "sources",
                unavailable: section.unavailable,
                render: (
                    <button
                        type="button"
                        onClick={
                            section.key === "overview"
                                ? onOpenProgress
                                : undefined
                        }
                    />
                ),
            }))}
        />
    );
}

/** Documents workflow screens with illustrative data and local interactions only. */
export function SourcesScreenPreview({
    name,
    theme,
    onNavigate,
    onOpenProgress,
}: {
    name: SourcesScreenName;
    theme: "light" | "dark";
    onNavigate: (screen: SourcesScreenName) => void;
    onOpenProgress: () => void;
}) {
    const [focusConflict, setFocusConflict] = useState(false);
    const [selectedId, setSelectedId] = useState("10-k");
    const [query, setQuery] = useState("");
    // The table follows the workspace's own rules for order, filters and wording.
    const [chosen, setChosen] = useState<SourcesFilterValues>({});
    const [inventoryOpen, setInventoryOpen] = useState(false);
    const dockFocus = useRef<HTMLElement | null>(null);
    const source = illustrativeSource(selectedId);
    // Opening a chosen source starts it in the drawer on narrow screens, as in the workspace.
    const [openedSource, setOpenedSource] = useState(false);
    const openSource = (id: string) => {
        setSelectedId(id);
        setOpenedSource(true);
        onNavigate("reader");
    };
    const frame: SourcesScreenFrame = {
        // Mirrors the live section bar: inventory opens from its end, nothing floats over the content.
        navigation: (
            <PreviewSectionNavigation
                onOpenProgress={onOpenProgress}
                inventory={
                    <button
                        type="button"
                        aria-label="Open inventory"
                        className={workspaceDockActionClass}
                        onClick={(event) => {
                            dockFocus.current = event.currentTarget;
                            setInventoryOpen(true);
                        }}>
                        <Icon
                            iconNode={LeftToRightListBulletIcon}
                            className="size-4"
                        />
                        <span className="hidden sm:inline">Inventory</span>
                        <span className="rounded-full bg-background/18 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums">
                            126
                        </span>
                    </button>
                }
            />
        ),
    };
    const documentsStep = {
        id: "matrix",
        label: "Documents",
        onSelect: () => onNavigate("matrix"),
    };
    return (
        <WorkbenchUiRoot
            theme={theme}
            className="start-screen-preview"
            style={{ lineHeight: 1.5 }}
            data-sources-screen={name}>
            <WorkbenchShellSurface>
                {name === "matrix" ? (
                    <SourcesMatrixScreen
                        frame={frame}
                        kinds={sourceKindSummaries(dossierRows)}
                        rows={filterSourcesRows(
                            sortSourcesRows(dossierRows),
                            query,
                            chosen,
                            dossierOverview,
                        ).map((row) => sourcesMatrixRow(row, dossierOverview))}
                        total={dossierRows.length}
                        currentId={selectedId}
                        query={query}
                        onQueryChange={setQuery}
                        filters={sourcesMatrixFilters(
                            dossierOverview,
                            dossierRows,
                            chosen,
                        )}
                        onFilterChange={(filterId, optionId) =>
                            setChosen((current) => ({
                                ...current,
                                [filterId]: optionId,
                            }))
                        }
                        onClearFilters={() => {
                            setQuery("");
                            setChosen({});
                        }}
                        onOpenSource={openSource}
                    />
                ) : (
                    <SourcesReaderScreen
                        frame={frame}
                        trail={[
                            documentsStep,
                            { id: "source", label: source.title },
                        ]}
                        sources={readerSourceGroups}
                        selectedId={source.id}
                        openOnArrival={openedSource}
                        onCloseSource={() => setOpenedSource(false)}
                        onSelectSource={(id) => {
                            setSelectedId(id);
                            setFocusConflict(false);
                        }}
                        onOpenConflict={(id) => {
                            setSelectedId(id);
                            setFocusConflict(true);
                        }}
                        summary={`${dossierRows.filter(({ membership }) => membership === "retained").length} retained`}
                        matrixLabel={`All ${dossierRows.length} in the matrix`}
                        onOpenMatrix={() => onNavigate("matrix")}
                        document={{
                            title: source.title,
                            meta: source.document.meta,
                            pages: source.document.pages,
                            contributionLabel:
                                source.document.contributionLabel,
                            publication: source.document.publication,
                            producer: source.document.producer,
                            contributions: source.document.contributions,
                            questionTexts: readerQuestionTexts,
                            focusConflict,
                            observedLinks: source.document.observedLinks,
                            originalHref: source.document.originalHref,
                        }}
                        onRequestCheck={() =>
                            notify(
                                "Not connected in this preview · no check was requested",
                            )
                        }
                        onChallengeSelection={() =>
                            notify(
                                "Not connected in this preview · the selection is unchanged",
                            )
                        }
                    />
                )}
            </WorkbenchShellSurface>
            <IllustrativeInventorySheet
                open={inventoryOpen}
                onOpenChange={setInventoryOpen}
                finalFocus={dockFocus}
            />
        </WorkbenchUiRoot>
    );
}
