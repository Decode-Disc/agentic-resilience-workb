import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
    ArrowRight01Icon,
    Cancel01Icon,
    LinkSquare02Icon,
    Search01Icon,
} from "@hugeicons/core-free-icons";
import { useNavigate } from "@tanstack/react-router";
import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import Icon from "@/components/icon";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadErrorAlert } from "@/components/ui/load-error-alert";
import {
    Sheet,
    SheetContent,
    SheetTitle,
    SheetTrigger,
} from "@/components/ui/sheet";
import { SourceReader } from "@/components/workbench-ui/source-reader";
import { addedByAnalystLabel } from "@/lib/presentation/research-copy";
import {
    dateLabel,
    readingLabels,
    readingState,
} from "@/lib/presentation/sources";
import { DocumentLoading } from "./framing-citations";
import styles from "./start-screens.module.css";

export type DossierDocument = Pick<
    FunctionReturnType<typeof api.workbench.snapshot>["sources"][number],
    "id" | "title" | "url" | "reading" | "analystSupplied" | "publishedAt"
>;
type SavedDocument = FunctionReturnType<
    typeof api.sourceRetrievalActions.readSavedDocument
>;
type ReadDocument = (sourceId: Id<"sources">) => Promise<SavedDocument>;

export function documentCountLabel(count: number) {
    return `${count} ${count === 1 ? "document" : "documents"}`;
}

/** A saved capture exists for these, whatever its completeness. */
const isSaved = (source: DossierDocument) =>
    readingState(source.reading) !== "unavailable";

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

const origin = (source: DossierDocument) => [
    hostOf(source.url),
    dateLabel(source.publishedAt),
    source.analystSupplied ? addedByAnalystLabel : undefined,
];

/** A complete or never-attempted capture has no limit worth stating in the list. */
const captureLimit = (source: DossierDocument) =>
    source.reading === "full" || source.reading === "not_captured"
        ? undefined
        : readingLabels[source.reading];

const joined = (parts: readonly (string | undefined)[]) =>
    parts.filter(Boolean).join(" · ");

export function ConnectedDossierDocuments({
    sources,
    runId,
    launched,
}: {
    sources: readonly DossierDocument[];
    runId: Id<"researchRuns">;
    launched: boolean;
}) {
    const read = useAction(api.sourceRetrievalActions.readSavedDocument);
    const readDocument = useCallback(
        (sourceId: Id<"sources">) => read({ runId, sourceId }),
        [read, runId],
    );
    const navigate = useNavigate();
    const toDocuments = (search: {
        section: "sources";
        sourcesView?: "reader";
        source?: Id<"sources">;
    }) =>
        void navigate({
            to: "/workspace/$runId",
            params: { runId },
            search,
        });
    return (
        <DossierDocuments
            sources={sources}
            readDocument={readDocument}
            afterLaunch={
                launched
                    ? {
                          openDocument: (source) =>
                              toDocuments({
                                  section: "sources",
                                  sourcesView: "reader",
                                  source,
                              }),
                          inspectDocuments: () =>
                              toDocuments({ section: "sources" }),
                      }
                    : undefined
            }
        />
    );
}

/**
 * The dossier's documents as a short reading list. Before launch a saved
 * document opens over the conversation; after launch it opens in Documents.
 */
export function DossierDocuments({
    sources,
    readDocument,
    afterLaunch,
}: {
    sources: readonly DossierDocument[];
    readDocument: ReadDocument;
    afterLaunch?: {
        openDocument: (sourceId: Id<"sources">) => void;
        inspectDocuments: () => void;
    };
}) {
    const [query, setQuery] = useState<string>();
    const [scrolls, setScrolls] = useState(false);
    const listRef = useRef<HTMLDivElement>(null);
    const fieldRef = useRef<HTMLInputElement>(null);
    const findRef = useRef<HTMLButtonElement>(null);
    const headingId = useId();
    const searching = query !== undefined;
    const needle = query?.trim().toLocaleLowerCase() ?? "";
    const matches = sources.filter((source) =>
        source.title.toLocaleLowerCase().includes(needle),
    );
    // The full list decides whether search is offered; a filtered one must not withdraw it.
    const measure = useCallback(() => {
        const list = listRef.current;
        if (list && !searching)
            setScrolls(list.scrollHeight > list.clientHeight);
    }, [searching]);
    useLayoutEffect(measure);
    useEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const observer = new ResizeObserver(measure);
        observer.observe(list);
        return () => observer.disconnect();
    }, [measure]);
    const wasSearching = useRef(false);
    useEffect(() => {
        if (searching) fieldRef.current?.focus();
        else if (wasSearching.current) findRef.current?.focus();
        wasSearching.current = searching;
    }, [searching]);
    const groups = [
        { key: "saved", label: "Ready to read", saved: true },
        { key: "found", label: "Found, not read", saved: false },
    ].map((group) => ({
        ...group,
        entries: matches.filter((source) => isSaved(source) === group.saved),
    }));
    return (
        <div className={styles.documents}>
            {searching ? (
                <div className={styles.documentSearch}>
                    <Input
                        ref={fieldRef}
                        type="search"
                        aria-label="Find a document"
                        placeholder="Find a document"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key !== "Escape") return;
                            // Escape closes the search only, not the context card around it.
                            event.preventDefault();
                            event.stopPropagation();
                            setQuery(undefined);
                        }}
                    />
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Close search"
                        onClick={() => setQuery(undefined)}>
                        <Icon iconNode={Cancel01Icon} size={14} />
                    </Button>
                </div>
            ) : (
                scrolls && (
                    <Button
                        ref={findRef}
                        variant="ghost"
                        size="icon-xs"
                        className={styles.documentFind}
                        aria-label="Find a document"
                        title="Find a document"
                        onClick={() => setQuery("")}>
                        <Icon iconNode={Search01Icon} size={14} />
                    </Button>
                )
            )}
            <div ref={listRef} className={styles.documentList}>
                {groups.map(
                    (group) =>
                        group.entries.length > 0 && (
                            <div key={group.key}>
                                <h3 id={`${headingId}-${group.key}`}>
                                    {group.label} · {group.entries.length}
                                </h3>
                                <ul
                                    aria-labelledby={`${headingId}-${group.key}`}>
                                    {group.entries.map((source) => (
                                        <li
                                            key={source.id}
                                            className={styles.document}>
                                            <DocumentEntry
                                                source={source}
                                                saved={group.saved}
                                                readDocument={readDocument}
                                                openDocument={
                                                    afterLaunch?.openDocument
                                                }
                                            />
                                            <a
                                                href={source.url}
                                                target="_blank"
                                                rel="noreferrer"
                                                aria-label={`Open original: ${source.title}`}
                                                title="Open original"
                                                className={buttonVariants({
                                                    variant: "ghost",
                                                    size: "icon-xs",
                                                    className:
                                                        styles.documentOriginal,
                                                })}>
                                                <Icon
                                                    iconNode={LinkSquare02Icon}
                                                    size={14}
                                                />
                                            </a>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ),
                )}
            </div>
            {!matches.length && (
                <p className="chat-context-empty">
                    {sources.length
                        ? "No matching document. Try another title."
                        : "No references supplied."}
                </p>
            )}
            {afterLaunch && (
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={afterLaunch.inspectDocuments}>
                    Inspect documents
                    <Icon iconNode={ArrowRight01Icon} size={14} />
                </Button>
            )}
        </div>
    );
}

function DocumentEntry({
    source,
    saved,
    readDocument,
    openDocument,
}: {
    source: DossierDocument;
    saved: boolean;
    readDocument: ReadDocument;
    openDocument?: (sourceId: Id<"sources">) => void;
}) {
    const body = (
        <>
            <span className={styles.documentTitle}>{source.title}</span>
            <small>{joined([...origin(source), captureLimit(source)])}</small>
        </>
    );
    if (!saved) return <div className={styles.documentBody}>{body}</div>;
    if (openDocument)
        return (
            <button
                type="button"
                className={styles.documentBody}
                onClick={() => openDocument(source.id)}>
                {body}
            </button>
        );
    return (
        <Sheet>
            <SheetTrigger className={styles.documentBody}>{body}</SheetTrigger>
            <SheetContent className={styles.citationSheet}>
                <SheetTitle className="sr-only">{source.title}</SheetTitle>
                <SavedDocumentReader
                    source={source}
                    readDocument={readDocument}
                />
            </SheetContent>
        </Sheet>
    );
}

/** Reads the stored text when the sheet opens; a result arriving after it closed is dropped. */
function SavedDocumentReader({
    source,
    readDocument,
}: {
    source: DossierDocument;
    readDocument: ReadDocument;
}) {
    const [attempt, setAttempt] = useState(0);
    const [reading, setReading] = useState<
        { document: SavedDocument } | "failed"
    >();
    // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt reads again.
    useEffect(() => {
        let current = true;
        setReading(undefined);
        readDocument(source.id).then(
            (document) => current && setReading({ document }),
            () => current && setReading("failed"),
        );
        return () => {
            current = false;
        };
    }, [readDocument, source.id, attempt]);
    if (!reading) return <DocumentLoading />;
    if (reading === "failed")
        return (
            <LoadErrorAlert
                variant="inline"
                className="m-5 mt-16"
                title="Document unavailable"
                description="The saved text could not be loaded."
                onRetry={() => setAttempt(attempt + 1)}
            />
        );
    if (
        reading.document?.status !== "ready" ||
        !reading.document.sections.length
    )
        return (
            <div className="grid gap-3 p-5 pr-14">
                <p>The saved text cannot be shown here.</p>
                <a
                    href={source.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline">
                    Open original document
                </a>
            </div>
        );
    return (
        <div className="min-h-0 flex-1 [&_[data-passage-id]]:whitespace-pre-line">
            <SourceReader
                initialFullText
                title={source.title}
                meta={joined(origin(source))}
                originalHref={source.url}
                contributionLabel={
                    source.reading === "not_captured"
                        ? undefined
                        : readingLabels[source.reading]
                }
                noteMode="inline"
                pages={reading.document.sections.map((section) => ({
                    id: section.id,
                    label: "",
                    section: section.heading ?? "Document",
                    passages: section.passages.map((passage) => ({
                        id: `p${passage.order}`,
                        text: passage.quotation,
                    })),
                }))}
                contributions={[]}
            />
        </div>
    );
}
