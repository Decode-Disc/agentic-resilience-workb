import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
    createContext,
    type ReactNode,
    use,
    useEffect,
    useId,
    useState,
} from "react";
import Icon from "@/components/icon";
import { LoadErrorBoundary } from "@/components/load-error-boundary";
import { Button } from "@/components/ui/button";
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
    if (reading === undefined)
        return (
            <div
                aria-label="Loading source"
                role="status"
                className="grid gap-4 p-5">
                <Skeleton className="h-7 w-2/3" />
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-24 w-full" />
            </div>
        );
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
                                                        Read source
                                                    </SheetTrigger>
                                                    <SheetContent
                                                        className={
                                                            styles.citationSheet
                                                        }
                                                        showCloseButton={false}>
                                                        <SheetTitle className="sr-only">
                                                            Cited source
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
                                                            title="Source unavailable"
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

export function EventQuestions({
    uncertainty,
    chosen,
    onChoose,
    onTell,
    disabled,
}: {
    uncertainty: FramingUncertainty;
    chosen?: string;
    onChoose?: (id: string) => void;
    onTell?: () => void;
    disabled?: boolean;
}) {
    const [expanded, setExpanded] = useState(false);
    const [focused, setFocused] = useState<string>();
    const groupId = useId();
    useEffect(() => {
        if (expanded)
            document
                .getElementById(groupId)
                ?.scrollIntoView?.({ block: "nearest" });
    }, [expanded, groupId]);
    const renderReader = use(FramingCitationReader);
    const candidates = uncertainty.candidates;
    const selected = candidates.find((c) => c.id === chosen);
    const count = Math.max(
        0,
        ...candidates.map((c) => c.questions?.length ?? 0),
    );
    const phrase = `“${uncertainty.eventPhrase}”`;
    const prompt = `Which one did you mean by ${phrase}?`;
    const number = candidates.length === 2 ? "two" : String(candidates.length);
    return (
        <section
            className={styles.eventQuestions}
            data-chosen={selected ? true : undefined}>
            {selected && !expanded && (
                <span>You chose {selected.label} · </span>
            )}
            <button
                type="button"
                aria-expanded={expanded}
                aria-controls={groupId}
                onClick={() => setExpanded(!expanded)}>
                <span>
                    {expanded ? (
                        candidates.length ? (
                            prompt
                        ) : (
                            `Workbench could not identify ${phrase}.`
                        )
                    ) : selected ? (
                        "Change"
                    ) : !candidates.length ? (
                        `Event unidentified: ${phrase}`
                    ) : (
                        <>
                            {count > 0 &&
                                `+${count} question${count === 1 ? "" : "s"} on `}
                            <span className={styles.eventPhrase}>{phrase}</span>
                            {candidates.length === 1
                                ? " · one possible event"
                                : `, which can mean ${number} events`}
                        </>
                    )}
                </span>
                {(!selected || expanded) && (
                    <Icon
                        iconNode={ArrowRight01Icon}
                        size={15}
                        aria-hidden="true"
                    />
                )}
            </button>
            {expanded && (
                <div id={groupId}>
                    {!selected && candidates.length > 0 && (
                        <small>
                            {candidates.length === 2
                                ? "Both versions stay in the program until you choose."
                                : "The program keeps every reading until you choose."}
                        </small>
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
                                            if (c.id) onChoose?.(c.id);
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
                                                if (c.id) onChoose?.(c.id);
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
                                                p.readerReference ?? p.excerpt
                                            }>
                                            {p.readerReference &&
                                            renderReader ? (
                                                <Sheet>
                                                    <SheetTrigger
                                                        render={
                                                            <Button
                                                                variant="link"
                                                                size="sm"
                                                            />
                                                        }>
                                                        Source
                                                    </SheetTrigger>
                                                    <SheetContent
                                                        className={
                                                            styles.citationSheet
                                                        }>
                                                        <SheetTitle className="sr-only">
                                                            Cited source
                                                        </SheetTitle>
                                                        <LoadErrorBoundary
                                                            title="Source unavailable"
                                                            description="Try opening the passage again.">
                                                            {renderReader(
                                                                p.readerReference,
                                                                p,
                                                                c.label,
                                                            )}
                                                        </LoadErrorBoundary>
                                                    </SheetContent>
                                                </Sheet>
                                            ) : p.originalUrl ? (
                                                <a
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    href={p.originalUrl}>
                                                    Open original
                                                </a>
                                            ) : (
                                                <details>
                                                    <summary>Passage</summary>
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
                                    </p>
                                ))}
                            </div>
                        ))}
                    </div>
                    <button type="button" onClick={onTell}>
                        Something else? <u>Tell Workbench</u>
                    </button>
                </div>
            )}
        </section>
    );
}
