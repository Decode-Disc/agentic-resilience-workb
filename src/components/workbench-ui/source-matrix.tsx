// biome-ignore-all lint/a11y/noRedundantRoles: cards on narrow screens change these elements' display, which drops native table semantics.
import {
    type CSSProperties,
    type MouseEvent,
    type ReactNode,
    useCallback,
    useRef,
    useState,
} from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ClaimGlyph, WorkbenchIcon } from "./glyphs";
import { QuestionTag } from "./question-tag";
import styles from "./source-matrix.module.css";

export interface SourceMatrixAlert {
    id: string;
    tone: "counter" | "unknown" | "dashed";
    label: string;
}

export interface SourceMatrixRow {
    id: string;
    /** Short document tag such as 10-K or NEWS. */
    docType: string;
    title: string;
    /** Host, document type, date, who added it, and an incomplete capture when there is one. */
    meta: string;
    /** The kind of document, its source and whether its origin was confirmed; absent while unknown. */
    origin?: string;
    /** Absent when the document was not evaluated. */
    contributions?: {
        count: number;
        /** Counted documentary kinds, such as "6 asserted facts · 4 attributed arguments"; shown only without alerts. */
        kinds?: string;
        /** Conflict, not established, unchecked or limited use; empty when there is none. */
        alerts: readonly SourceMatrixAlert[];
        /** One contribution in the agent's wording: never a quotation, never shown with quotation marks. */
        statement?: string;
    };
    /** Why there is no contribution, such as "Text saved, not evaluated." */
    emptyContributionsLabel?: string;
    /** The framed questions this document helps answer. */
    questions: readonly { id: string; label: string; text: string }[];
    /** Serves needs shared by every question, so no question tag can say it. */
    commonContext?: boolean;
    selection: ReactNode;
    /** Mutes a source that is outside the usable set. */
    quiet?: boolean;
    /** A capture that never succeeded keeps a dashed document tag. */
    missing?: boolean;
}

export interface SourceMatrixProps {
    caption: string;
    rows: readonly SourceMatrixRow[];
    currentId?: string;
    onOpen: (id: string) => void;
    empty?: ReactNode;
    /** Closes the panel, typically with pagination; stays inside the frame so it is not lost under its shadow. */
    footer?: ReactNode;
}

const columns = [
    ["document", "Document", "38%"],
    ["contributions", "Contributions", undefined],
    ["questions", "Helps answer", 120],
    ["selection", "Selection", 140],
] as const;
const dash = "—";

/** Every supplied source with who produced it, what it contributes and which questions it helps answer. */
export function SourceMatrix({
    caption,
    rows,
    currentId,
    onOpen,
    empty,
    footer,
}: SourceMatrixProps) {
    const { hiddenColumns, scrolled, scrollRef, onScroll } =
        useHorizontalScroll();
    // Rows that replace the first set (a page turn or a filter) arrive; the first set appears at once.
    const rowsKey = rows.map((row) => row.id).join("|");
    const firstRowsKey = useRef(rowsKey);
    // Controls inside a row, and the popups they portal outside it, keep their own action.
    const openRow = (event: MouseEvent<HTMLTableRowElement>, id: string) => {
        const target = event.target as Element;
        if (
            event.currentTarget.contains(target) &&
            !target.closest("button, a")
        )
            onOpen(id);
    };
    return (
        <div className={cn("wb-glass wb-focal", styles.panel)}>
            <div
                className={styles.scroll}
                ref={scrollRef}
                onScroll={onScroll}
                data-more={hiddenColumns || undefined}
                data-scrolled={scrolled || undefined}>
                <table className={styles.table} role="table">
                    <caption className="sr-only">{caption}</caption>
                    <colgroup>
                        {columns.map(([key, , width]) => (
                            <col key={key} style={{ width }} />
                        ))}
                    </colgroup>
                    <thead className={styles.head} role="rowgroup">
                        <tr className={styles.columns} role="row">
                            {columns.map(([key, label]) => (
                                <th
                                    key={key}
                                    scope="col"
                                    role="columnheader"
                                    data-column={key}>
                                    {label}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody
                        key={rowsKey}
                        role="rowgroup"
                        data-arriving={
                            rowsKey !== firstRowsKey.current || undefined
                        }>
                        {rows.map((row, position) => (
                            <tr
                                key={row.id}
                                role="row"
                                className={styles.row}
                                style={{ "--row": position } as CSSProperties}
                                data-current={row.id === currentId || undefined}
                                data-quiet={
                                    row.quiet || row.missing || undefined
                                }
                                onClick={(event) => openRow(event, row.id)}>
                                <td role="cell" data-column="document">
                                    <span className={styles.source}>
                                        <span
                                            className={cn(
                                                "wb-doc wb-doc-lg",
                                                row.missing && "wb-doc-missing",
                                                styles.doc,
                                            )}
                                            data-missing={
                                                row.missing || undefined
                                            }
                                            aria-hidden="true">
                                            {row.docType}
                                        </span>
                                        <span className={styles.sourceText}>
                                            <button
                                                type="button"
                                                className={styles.title}
                                                aria-current={
                                                    row.id === currentId
                                                        ? "true"
                                                        : undefined
                                                }
                                                onClick={() => onOpen(row.id)}>
                                                {row.title}
                                            </button>
                                            {row.origin && (
                                                <span className={styles.origin}>
                                                    {row.origin}
                                                </span>
                                            )}
                                            <span
                                                className={cn(
                                                    "wb-meta",
                                                    styles.meta,
                                                )}>
                                                {row.meta}
                                            </span>
                                        </span>
                                    </span>
                                </td>
                                <td role="cell" data-column="contributions">
                                    <Contributions
                                        value={row.contributions}
                                        emptyLabel={row.emptyContributionsLabel}
                                    />
                                </td>
                                <td
                                    role="cell"
                                    data-column="questions"
                                    data-empty={
                                        (!row.questions.length &&
                                            !row.commonContext) ||
                                        undefined
                                    }>
                                    <Questions row={row} />
                                </td>
                                <td role="cell" data-column="selection">
                                    {row.selection}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {hiddenColumns && rows.length > 0 && (
                <p className={styles.scrollHint} aria-hidden="true">
                    Scroll sideways for every column
                    <WorkbenchIcon name="chevron" size={12} strokeWidth={2} />
                </p>
            )}
            {rows.length === 0 && empty && (
                <div className={styles.empty}>{empty}</div>
            )}
            {footer && <div className={styles.footer}>{footer}</div>}
        </div>
    );
}

function Contributions({
    value,
    emptyLabel,
}: {
    value: SourceMatrixRow["contributions"];
    emptyLabel?: string;
}) {
    if (!value)
        return <span className={styles.small}>{emptyLabel ?? dash}</span>;
    return (
        <span className={styles.contributions}>
            <span className={styles.summary}>
                <span
                    className={styles.count}
                    data-empty={!value.count || undefined}>
                    {value.count
                        ? `${value.count} ${value.count === 1 ? "contribution" : "contributions"}`
                        : "No contribution"}
                </span>
                {value.alerts.map((alert) => (
                    <Badge key={alert.id} tone={alert.tone}>
                        {alert.tone === "counter" && (
                            <ClaimGlyph kind="counter" />
                        )}
                        {alert.label}
                    </Badge>
                ))}
                {!value.alerts.length && value.kinds && (
                    <span className={styles.kinds}>
                        <WorkbenchIcon name="check" size={11} strokeWidth={2} />
                        {value.kinds}
                    </span>
                )}
            </span>
            {value.statement && (
                <span className={styles.statement}>{value.statement}</span>
            )}
        </span>
    );
}

function Questions({ row }: { row: SourceMatrixRow }) {
    if (!row.questions.length && !row.commonContext)
        return <span className={styles.small}>{dash}</span>;
    return (
        <span className={styles.questions}>
            {row.questions.map((question) => (
                <QuestionTag
                    key={question.id}
                    label={question.label}
                    question={question.text}
                />
            ))}
            {row.commonContext && (
                <span className={styles.small}>Common context</span>
            )}
        </span>
    );
}

/** Tracks whether the table has scrolled and whether columns remain beyond its right edge. */
function useHorizontalScroll() {
    const [hiddenColumns, setHiddenColumns] = useState(false);
    const [scrolled, setScrolled] = useState(false);
    const measure = useCallback((element: HTMLElement) => {
        setHiddenColumns(
            element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
        );
        setScrolled(element.scrollLeft > 0);
    }, []);
    const scrollRef = useCallback(
        (element: HTMLDivElement | null) => {
            if (!element) return;
            const observer = new ResizeObserver(() => measure(element));
            observer.observe(element);
            return () => observer.disconnect();
        },
        [measure],
    );
    return {
        hiddenColumns,
        scrolled,
        scrollRef,
        onScroll: (event: { currentTarget: HTMLElement }) =>
            measure(event.currentTarget),
    };
}
