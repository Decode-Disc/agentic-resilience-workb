import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
    ArrowRight01Icon,
    Cancel01Icon,
    LinkSquare02Icon,
    Search01Icon,
} from "@hugeicons/core-free-icons";
import { useNavigate } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { useRef, useState } from "react";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
} from "@/components/ui/input-group";
import { dateLabel } from "@/lib/presentation/sources";
import styles from "./start-screens.module.css";

export type DossierDocument = Pick<
    FunctionReturnType<typeof api.workbench.snapshot>["sources"][number],
    "id" | "title" | "url" | "passagesAvailable" | "publishedAt"
>;

export function documentCountLabel(count: number) {
    return `${count} ${count === 1 ? "document" : "documents"}`;
}

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

const origin = (source: DossierDocument) =>
    [hostOf(source.url), dateLabel(source.publishedAt)]
        .filter(Boolean)
        .join(" · ");

/** A document with passages to show opens in the Documents reader; any other opens at its source. */
export function documentTarget(
    source: Pick<DossierDocument, "id" | "url" | "passagesAvailable">,
    openDocument?: (sourceId: Id<"sources">) => void,
) {
    return source.passagesAvailable && openDocument
        ? { onOpen: () => openDocument(source.id) }
        : { href: source.url };
}

/** Above this many documents the list scrolls, and finding one by title is worth a field. */
const searchedFrom = 7;

export function ConnectedDossierDocuments({
    sources,
    runId,
    launched,
}: {
    sources: readonly DossierDocument[];
    runId: Id<"researchRuns">;
    launched: boolean;
}) {
    const navigate = useNavigate();
    const toDocuments = (reader?: {
        sourcesView: "reader";
        source: Id<"sources">;
    }) =>
        void navigate({
            to: "/workspace/$runId",
            params: { runId },
            search: { section: "sources", ...reader },
        });
    return (
        <DossierDocuments
            sources={sources}
            afterLaunch={
                launched
                    ? {
                          openDocument: (source) =>
                              toDocuments({ sourcesView: "reader", source }),
                          inspectDocuments: () => toDocuments(),
                      }
                    : undefined
            }
        />
    );
}

/**
 * The dossier's documents, to open one while discussing; the document matrix
 * owns their status.
 */
export function DossierDocuments({
    sources,
    afterLaunch,
}: {
    sources: readonly DossierDocument[];
    afterLaunch?: {
        openDocument: (sourceId: Id<"sources">) => void;
        inspectDocuments: () => void;
    };
}) {
    const [query, setQuery] = useState("");
    const searchField = useRef<HTMLInputElement>(null);
    const needle = query.trim().toLocaleLowerCase();
    const matches = sources
        .filter((source) => source.title.toLocaleLowerCase().includes(needle))
        .sort(
            (a, b) => Number(b.passagesAvailable) - Number(a.passagesAvailable),
        );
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
    openDocument,
}: {
    source: DossierDocument;
    openDocument?: (sourceId: Id<"sources">) => void;
}) {
    const target = documentTarget(source, openDocument);
    const inApp = "onOpen" in target;
    const body = (
        <>
            <span className={styles.documentText}>
                <span className={styles.documentTitle}>{source.title}</span>
                <small>{origin(source)}</small>
            </span>
            <Icon
                iconNode={inApp ? ArrowRight01Icon : LinkSquare02Icon}
                size={14}
            />
        </>
    );
    return inApp ? (
        <button
            type="button"
            className={styles.document}
            onClick={target.onOpen}>
            {body}
        </button>
    ) : (
        <a
            href={target.href}
            target="_blank"
            rel="noreferrer"
            title="Open original in a new tab"
            className={styles.document}>
            {body}
            <span className="sr-only">(opens in a new tab)</span>
        </a>
    );
}
