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
import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
} from "@/components/ui/input-group";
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

const isReadable = (source: DossierDocument) =>
    readingState(source.reading) !== "unavailable";

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

const origin = (source: DossierDocument) =>
    [hostOf(source.url), dateLabel(source.publishedAt)]
        .filter(Boolean)
        .join(" · ");

/** Above this many documents the list scrolls, and finding one by title is worth a field. */
const searchedFrom = 7;

export function ConnectedDossierDocuments({
    sources,
    runId,
    launched,
    libraryAvailable,
}: {
    sources: readonly DossierDocument[];
    runId: Id<"researchRuns">;
    launched: boolean;
    /** Whether Source preparation has a document library to open a document in. */
    libraryAvailable: boolean;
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
                          openDocument: libraryAvailable
                              ? (source) =>
                                    toDocuments({
                                        section: "sources",
                                        sourcesView: "reader",
                                        source,
                                    })
                              : undefined,
                          inspectDocuments: () =>
                              toDocuments({ section: "sources" }),
                      }
                    : undefined
            }
        />
    );
}

/**
 * The dossier's documents, to open one while discussing; the document matrix
 * owns their status. A saved text opens in the app: over the conversation
 * until Source preparation has a library, in Documents from then on. Any other opens at its source.
 */
export function DossierDocuments({
    sources,
    readDocument,
    afterLaunch,
}: {
    sources: readonly DossierDocument[];
    readDocument: ReadDocument;
    afterLaunch?: {
        openDocument?: (sourceId: Id<"sources">) => void;
        inspectDocuments: () => void;
    };
}) {
    const [query, setQuery] = useState("");
    const searchField = useRef<HTMLInputElement>(null);
    const needle = query.trim().toLocaleLowerCase();
    const matches = sources
        .filter((source) => source.title.toLocaleLowerCase().includes(needle))
        .sort((a, b) => Number(isReadable(b)) - Number(isReadable(a)));
    return (
        <div className={styles.documents}>
            {sources.length >= searchedFrom && (
                <InputGroup className={styles.documentSearch}>
                    <InputGroupAddon>
                        <Icon iconNode={Search01Icon} size={14} />
                    </InputGroupAddon>
                    <InputGroupInput
                        ref={searchField}
                        type="search"
                        aria-label="Find a document"
                        placeholder="Find a document"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key !== "Escape" || !query) return;
                            // Escape clears the search before it closes the context card.
                            event.preventDefault();
                            event.stopPropagation();
                            setQuery("");
                        }}
                    />
                    {query && (
                        <InputGroupAddon align="inline-end">
                            <InputGroupButton
                                size="icon-xs"
                                aria-label="Clear search"
                                onClick={() => {
                                    setQuery("");
                                    searchField.current?.focus();
                                }}>
                                <Icon iconNode={Cancel01Icon} size={14} />
                            </InputGroupButton>
                        </InputGroupAddon>
                    )}
                </InputGroup>
            )}
            {matches.length > 0 ? (
                <ul aria-label="Documents" className={styles.documentList}>
                    {matches.map((source) => (
                        <li key={source.id}>
                            <DocumentRow
                                source={source}
                                readDocument={readDocument}
                                openDocument={afterLaunch?.openDocument}
                            />
                        </li>
                    ))}
                </ul>
            ) : (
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

function DocumentRow({
    source,
    readDocument,
    openDocument,
}: {
    source: DossierDocument;
    readDocument: ReadDocument;
    openDocument?: (sourceId: Id<"sources">) => void;
}) {
    const readable = isReadable(source);
    const body = (
        <>
            <span className={styles.documentText}>
                <span className={styles.documentTitle}>{source.title}</span>
                <small>{origin(source)}</small>
            </span>
            <Icon
                iconNode={readable ? ArrowRight01Icon : LinkSquare02Icon}
                size={14}
            />
        </>
    );
    if (!readable)
        return (
            <a
                href={source.url}
                target="_blank"
                rel="noreferrer"
                title="Open original in a new tab"
                className={styles.document}>
                {body}
                <span className="sr-only">(opens in a new tab)</span>
            </a>
        );
    if (openDocument)
        return (
            <button
                type="button"
                className={styles.document}
                onClick={() => openDocument(source.id)}>
                {body}
            </button>
        );
    return (
        <Sheet>
            <SheetTrigger className={styles.document}>{body}</SheetTrigger>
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
                meta={[
                    origin(source),
                    source.analystSupplied ? addedByAnalystLabel : undefined,
                ]
                    .filter(Boolean)
                    .join(" · ")}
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
