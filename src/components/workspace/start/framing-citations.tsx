import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { ArrowRight01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
    type CSSProperties,
    createContext,
    type ReactNode,
    use,
    useId,
    useRef,
    useState,
} from "react";
import Icon from "@/components/icon";
import { LoadErrorBoundary } from "@/components/load-error-boundary";
import { Button } from "@/components/ui/button";
import {
    Popover,
    PopoverContent,
    PopoverDescription,
    PopoverTitle,
    PopoverTrigger,
} from "@/components/ui/popover";
import {
    Sheet,
    SheetClose,
    SheetContent,
    SheetDescription,
    SheetTitle,
    SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { readingLabels } from "@/components/workbench-ui/glyphs";
import { SourceReader } from "@/components/workbench-ui/source-reader";
import styles from "./start-screens.module.css";

export type FramingUncertainty = NonNullable<
    FunctionReturnType<typeof api.workbench.snapshot>["framingUncertainty"]
>;
type Passage = FramingUncertainty["candidates"][number]["passages"][number];
type CitationScope = {
    runId: Id<"researchRuns">;
    revisionId: Id<"framingRevisions">;
};
export const FramingCitationReader = createContext<
    | ((reference: string, passage: Passage, candidate: string) => ReactNode)
    | null
>(null);

/** The reader's silhouette while a document's text is on its way. */
export function DocumentLoading() {
    return (
        <div
            aria-label="Loading document"
            role="status"
            className="grid gap-4 p-5">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-24 w-full" />
        </div>
    );
}

export function CitedSource({
    scope,
    reference,
    passage,
    candidate,
}: {
    scope: CitationScope;
    reference: string;
    passage: Passage;
    candidate: string;
}) {
    const reading = useQuery(api.workbench.framingSource, {
        ...scope,
        reference,
    });
    if (reading === undefined) return <DocumentLoading />;
    if (!reading)
        return (
            <p className="p-5">
                This citation is no longer available. Return to the comparison
                to review the current passages.
            </p>
        );
    return (
        <>
            {reading.documentsAvailable && (
                <Link
                    className="self-end px-5 py-2 underline"
                    to="/workspace/$runId"
                    params={{ runId: scope.runId }}
                    search={{ section: "sources" }}
                    target="_blank"
                    rel="noopener">
                    Documents{" "}
                    <span className="sr-only">(opens in a new tab)</span>
                </Link>
            )}
            <FramingSourceDocument
                reading={reading}
                passage={passage}
                candidate={candidate}
            />
        </>
    );
}

export function FramingSourceDocument({
    reading,
    passage,
    candidate,
}: {
    reading: NonNullable<
        FunctionReturnType<typeof api.workbench.framingSource>
    >;
    passage: Passage;
    candidate: string;
}) {
    return (
        <div className="min-h-0 flex-1 [&_[data-passage-id]]:whitespace-pre-line">
            <SourceReader
                initialFullText
                title={reading.title}
                meta={passage.publisher}
                originalHref={passage.originalUrl}
                contributionLabel={
                    readingLabels[
                        reading.completeness === "complete"
                            ? "full"
                            : reading.completeness
                    ]
                }
                noteMode="inline"
                pages={[
                    {
                        id: "context",
                        label: "",
                        section: "Cited passage",
                        passages: [
                            ...(reading.before
                                ? [{ id: "before", text: reading.before }]
                                : []),
                            { id: "citation", text: reading.excerpt },
                            ...(reading.after
                                ? [{ id: "after", text: reading.after }]
                                : []),
                        ],
                    },
                ]}
                contributions={[
                    {
                        id: "event",
                        kind: "hypothesis",
                        label: "Possible event",
                        meta: "Framing",
                        status: "Cited",
                        text: candidate,
                        target: { pageId: "context", passageId: "citation" },
                    },
                ]}
            />
        </div>
    );
}

export function UnresolvedEvent({
    uncertainty,
}: {
    uncertainty: FramingUncertainty;
}) {
    const renderReader = use(FramingCitationReader);
    const count = uncertainty.candidates.length;
    return (
        <section aria-label="Unresolved event" className={styles.eventContext}>
            {count === 0 ? (
                <span>Announcement unresolved</span>
            ) : (
                <Sheet>
                    <SheetTrigger className={styles.eventTrigger}>
                        <span>Announcement unresolved</span>
                        <span>
                            {count} possible {count === 1 ? "event" : "events"}{" "}
                            <Icon iconNode={ArrowRight01Icon} size={14} />
                        </span>
                    </SheetTrigger>
                    <SheetContent className={styles.citationSheet}>
                        <header>
                            <SheetTitle>Which announcement?</SheetTitle>
                            <SheetDescription>
                                {uncertainty.sentence}
                            </SheetDescription>
                        </header>
                        <ul className={styles.candidateList}>
                            {uncertainty.candidates.map((candidate) => (
                                <li key={candidate.label}>
                                    <h3>{candidate.label}</h3>
                                    {candidate.passages.length === 0 && (
                                        <p>Cited passage unavailable.</p>
                                    )}
                                    {candidate.passages.map((p) => (
                                        <div
                                            className={styles.citation}
                                            key={
                                                p.readerReference ??
                                                JSON.stringify(p)
                                            }>
                                            <small>
                                                {p.publisher} ·{" "}
                                                {p.publishedAt === null
                                                    ? "Publication date unknown"
                                                    : new Date(
                                                          p.publishedAt,
                                                      ).toLocaleDateString(
                                                          "en-US",
                                                          {
                                                              dateStyle:
                                                                  "medium",
                                                              timeZone: "UTC",
                                                          },
                                                      )}
                                            </small>
                                            <blockquote
                                                data-preview={
                                                    renderReader &&
                                                    p.readerReference
                                                        ? true
                                                        : undefined
                                                }>
                                                {p.excerpt}
                                            </blockquote>
                                            {renderReader &&
                                            p.readerReference ? (
                                                <Sheet>
                                                    <SheetTrigger
                                                        render={
                                                            <Button
                                                                variant="link"
                                                                size="sm"
                                                            />
                                                        }>
                                                        Read document
                                                    </SheetTrigger>
                                                    <SheetContent
                                                        className={
                                                            styles.citationSheet
                                                        }
                                                        showCloseButton={false}>
                                                        <SheetTitle className="sr-only">
                                                            Cited document
                                                        </SheetTitle>
                                                        <SheetClose
                                                            render={
                                                                <Button
                                                                    variant="ghost"
                                                                    className="m-2 self-start"
                                                                />
                                                            }>
                                                            ‹ Back to comparison
                                                        </SheetClose>
                                                        <LoadErrorBoundary
                                                            title="Document unavailable"
                                                            description="Try loading the cited document again.">
                                                            {renderReader(
                                                                p.readerReference,
                                                                p,
                                                                candidate.label,
                                                            )}
                                                        </LoadErrorBoundary>
                                                    </SheetContent>
                                                </Sheet>
                                            ) : p.originalUrl ? (
                                                <a
                                                    href={p.originalUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer">
                                                    Open original ↗
                                                </a>
                                            ) : null}
                                        </div>
                                    ))}
                                </li>
                            ))}
                        </ul>
                    </SheetContent>
                </Sheet>
            )}
        </section>
    );
}

/**
 * The visible program card: the panel's question area and its footer, without the composer.
 * The readings layer is positioned over this region only.
 */
function programCard(row: HTMLElement | null) {
    const panel = row?.closest<HTMLElement>(
        '[data-slot="conversation-pending-panel"]',
    );
    const parts = panel
        ? [
              panel.querySelector<HTMLElement>(
                  ':scope > [data-slot="conversation-pending-details"]',
              ),
              panel.querySelector<HTMLElement>(
                  ':scope > [data-slot="conversation-pending-footer"]',
              ),
          ].filter((part): part is HTMLElement => Boolean(part))
        : [];
    if (!row || !parts.length) return row;
    return {
        contextElement: parts[0],
        getBoundingClientRect: () => {
            const rects = parts.map((part) => part.getBoundingClientRect());
            const top = Math.min(...rects.map((r) => r.top));
            const bottom = Math.max(...rects.map((r) => r.bottom));
            const left = Math.min(...rects.map((r) => r.left));
            const right = Math.max(...rects.map((r) => r.right));
            return DOMRect.fromRect({
                x: left,
                y: top,
                width: right - left,
                height: bottom - top,
            });
        },
    };
}

export function EventQuestions({
    count,
    uncertainty,
    chosen,
    onChoose,
    onTell,
    disabled,
}: {
    uncertainty: FramingUncertainty;
    count: number;
    chosen?: string;
    onChoose?: (id: string) => void;
    onTell?: () => void;
    disabled?: boolean;
}) {
    const [expanded, setExpanded] = useState(false);
    const [focused, setFocused] = useState<string>();
    const groupId = useId();
    const rowRef = useRef<HTMLElement>(null);
    // A choice or a reply moves focus elsewhere; only a plain dismissal returns it to the row.
    const leaving = useRef(false);
    // The panel heading stays visible behind the readings; they fill the card below it.
    const [headingHeight, setHeadingHeight] = useState(0);
    // The reader replaces the readings while open; closing it brings them back at the source used.
    const [reading, setReading] = useState<{
        passage: FramingUncertainty["candidates"][number]["passages"][number];
        label: string;
        returnId: string;
    }>();
    const returnId = useRef<string>(undefined);
    const choose = (id: string) => {
        leaving.current = true;
        setExpanded(false);
        onChoose?.(id);
    };
    const renderReader = use(FramingCitationReader);
    const candidates = uncertainty.candidates;
    const selected = candidates.find((c) => c.id === chosen);
    const phrase = `“${uncertainty.eventPhrase}”`;
    const prompt = `Which one did you mean by ${phrase}?`;
    const number = candidates.length === 2 ? "two" : String(candidates.length);
    return (
        <section
            ref={rowRef}
            className={styles.eventQuestions}
            data-chosen={selected ? true : undefined}>
            {selected && <span>You chose {selected.label} · </span>}
            <Popover
                modal
                open={expanded && !reading}
                onOpenChange={(open) => {
                    if (open) {
                        leaving.current = false;
                        setHeadingHeight(
                            rowRef.current
                                ?.closest(
                                    '[data-slot="conversation-pending-panel"]',
                                )
                                ?.querySelector("summary")?.offsetHeight ?? 0,
                        );
                    }
                    setExpanded(open);
                }}>
                <PopoverTrigger render={<button type="button" />}>
                    <span>
                        {selected ? (
                            "Change"
                        ) : !candidates.length ? (
                            `Event unidentified: ${phrase}`
                        ) : (
                            <>
                                {count > 0 &&
                                    `+${count} question${count === 1 ? "" : "s"} on `}
                                <span className={styles.eventPhrase}>
                                    {phrase}
                                </span>
                                {candidates.length === 1
                                    ? " · one possible event"
                                    : `, which can mean ${number} events`}
                            </>
                        )}
                    </span>
                    {!selected && (
                        <Icon
                            iconNode={ArrowRight01Icon}
                            size={15}
                            aria-hidden="true"
                        />
                    )}
                </PopoverTrigger>
                <PopoverContent
                    side="top"
                    align="start"
                    // The layer covers the program card exactly; the readings rest on its lower edge.
                    sideOffset={({ anchor }) => -anchor.height}
                    anchor={() => programCard(rowRef.current)}
                    initialFocus={() => {
                        const target =
                            returnId.current &&
                            document.getElementById(returnId.current);
                        returnId.current = undefined;
                        // Otherwise focus starts on the current or first reading.
                        const index = Math.max(
                            0,
                            candidates.findIndex((c) => c.id === chosen),
                        );
                        return (
                            target ||
                            document.getElementById(
                                `${groupId}-option-${index}`,
                            ) ||
                            true
                        );
                    }}
                    finalFocus={() => !leaving.current && !reading}
                    className={styles.eventLayer}
                    style={
                        {
                            "--event-heading": `${headingHeight}px`,
                        } as CSSProperties
                    }
                    onClick={(event) => {
                        // The dimmed program behind the readings dismisses them, like a backdrop.
                        if (event.target === event.currentTarget)
                            setExpanded(false);
                    }}>
                    <div className={styles.eventChoice}>
                        <header>
                            <PopoverTitle>
                                {candidates.length
                                    ? prompt
                                    : `The Research partner could not identify ${phrase}.`}
                            </PopoverTitle>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Close"
                                onClick={() => setExpanded(false)}>
                                <Icon iconNode={Cancel01Icon} size={15} />
                            </Button>
                        </header>
                        {!selected && candidates.length > 0 && (
                            <PopoverDescription>
                                {candidates.length === 2
                                    ? "Both versions stay in the program until you choose."
                                    : "The program keeps every reading until you choose."}
                            </PopoverDescription>
                        )}
                        <div role="radiogroup" aria-label={prompt}>
                            {candidates.map((c, i) => (
                                <div
                                    className={styles.eventReading}
                                    key={c.id ?? c.label}>
                                    <label className={styles.eventOption}>
                                        <input
                                            type="radio"
                                            name={groupId}
                                            className={styles.choiceDot}
                                            id={`${groupId}-option-${i}`}
                                            aria-label={c.label}
                                            disabled={disabled || !onChoose}
                                            checked={c === selected}
                                            readOnly
                                            tabIndex={
                                                (focused ??
                                                    chosen ??
                                                    candidates[0]?.id) === c.id
                                                    ? 0
                                                    : -1
                                            }
                                            onFocus={() => setFocused(c.id)}
                                            onClick={() => {
                                                if (c.id) choose(c.id);
                                            }}
                                            onKeyDown={(e) => {
                                                const direction = [
                                                    "ArrowDown",
                                                    "ArrowRight",
                                                ].includes(e.key)
                                                    ? 1
                                                    : [
                                                            "ArrowUp",
                                                            "ArrowLeft",
                                                        ].includes(e.key)
                                                      ? -1
                                                      : 0;
                                                if (direction) {
                                                    e.preventDefault();
                                                    e.currentTarget
                                                        .closest(
                                                            "[role=radiogroup]",
                                                        )
                                                        ?.querySelectorAll<HTMLInputElement>(
                                                            "input[type=radio]",
                                                        )
                                                        [
                                                            (i +
                                                                direction +
                                                                candidates.length) %
                                                                candidates.length
                                                        ]?.focus();
                                                }
                                                if (
                                                    e.key === " " ||
                                                    e.key === "Enter"
                                                ) {
                                                    e.preventDefault();
                                                    if (c.id) choose(c.id);
                                                }
                                            }}
                                        />
                                        {c.label}
                                    </label>
                                    <span>
                                        {!c.passages.length && (
                                            <small>No passage found</small>
                                        )}
                                        {c.passages.map((p) => (
                                            <span
                                                key={
                                                    p.readerReference ??
                                                    p.excerpt
                                                }>
                                                {p.readerReference &&
                                                renderReader ? (
                                                    <Button
                                                        variant="link"
                                                        size="sm"
                                                        id={`${groupId}-source-${i}-${c.passages.indexOf(p)}`}
                                                        onClick={(event) =>
                                                            setReading({
                                                                passage: p,
                                                                label: c.label,
                                                                returnId:
                                                                    event
                                                                        .currentTarget
                                                                        .id,
                                                            })
                                                        }>
                                                        Document
                                                    </Button>
                                                ) : p.originalUrl ? (
                                                    <a
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        href={p.originalUrl}>
                                                        Open original
                                                    </a>
                                                ) : (
                                                    <details>
                                                        <summary>
                                                            Passage
                                                        </summary>
                                                        <blockquote>
                                                            {p.excerpt}
                                                        </blockquote>
                                                    </details>
                                                )}
                                            </span>
                                        ))}
                                    </span>
                                    {c.questions?.map((q) => (
                                        <p key={q.id}>
                                            <label
                                                htmlFor={`${groupId}-option-${i}`}>
                                                {q.text}
                                            </label>
                                            {q.scopeLabel && (
                                                <small className="mt-1 block text-muted-foreground">
                                                    {q.scopeLabel}
                                                </small>
                                            )}
                                        </p>
                                    ))}
                                </div>
                            ))}
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                leaving.current = true;
                                setExpanded(false);
                                onTell?.();
                            }}>
                            Something else? <u>Tell the Research partner</u>
                        </button>
                    </div>
                </PopoverContent>
            </Popover>
            {renderReader && (
                <Sheet
                    open={Boolean(reading)}
                    onOpenChange={(open) => {
                        if (open || !reading) return;
                        returnId.current = reading.returnId;
                        setReading(undefined);
                    }}>
                    <SheetContent
                        className={styles.citationSheet}
                        finalFocus={false}>
                        <SheetTitle className="sr-only">
                            Cited document
                        </SheetTitle>
                        {reading?.passage.readerReference && (
                            <LoadErrorBoundary
                                title="Document unavailable"
                                description="Try opening the passage again.">
                                {renderReader(
                                    reading.passage.readerReference,
                                    reading.passage,
                                    reading.label,
                                )}
                            </LoadErrorBoundary>
                        )}
                    </SheetContent>
                </Sheet>
            )}
        </section>
    );
}
