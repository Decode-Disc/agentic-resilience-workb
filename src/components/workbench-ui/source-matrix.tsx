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
import { ClaimGlyph, ReadingGlyph, WorkbenchIcon } from "./glyphs";
import { HelpTip } from "./help-tip";
import { QuestionTag } from "./question-tag";
import styles from "./source-matrix.module.css";

export interface SourceMatrixAlert {
    id: string;
    tone: "counter" | "unknown" | "dashed";
    label: string;
}

export type SourceMatrixBadge = Pick<SourceMatrixAlert, "tone" | "label">;

export interface SourceMatrixRow {
    id: string;
    /** Short document tag such as 10-K or NEWS. */
    docType: string;
    /** Full stored title, kept as the button's accessible name and tooltip. */
    title: string;
    /** Visible title, without a redundant trailing source or site name. */
    displayTitle: string;
    /** One quiet line: who, date, where and, while under way, Capturing. */
    line: string;
    /** Badge for a missing source, before the line. */
    leadingBadge?: SourceMatrixBadge;
    /** Badges for known problems, on the same line. */
    badges: readonly SourceMatrixBadge[];
    /** Explanation for the small mark at the end of the line when something remains to check. */
    toCheck?: {
        text: string;
        /** Half-filled for an excerpt, open for anything else left to check. */
        reading: "partial" | "unknown";
    };
    /** Absent when the document was not evaluated. */
    contributions?: {
        /** The lead statement in the foreground, or the count when it is withheld or absent. */
        statement?: string;
        countLabel?: string;
        /** Small muted remainder under the lead statement. */
        more?: string;
        /** Conflict, not established, unchecked or limited use; empty when there is none. */
        alerts: readonly SourceMatrixAlert[];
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
                                                title={row.title}
                                                aria-label={row.title}
                                                aria-current={
                                                    row.id === currentId
                                                        ? "true"
                                                        : undefined
                                                }
                                                onClick={() => onOpen(row.id)}>
                                                {row.displayTitle}
                                            </button>
                                            <span className={styles.line}>
                                                {row.leadingBadge && (
                                                    <Badge
                                                        tone={
                                                            row.leadingBadge
                                                                .tone
                                                        }>
                                                        {row.leadingBadge.label}
                                                    </Badge>
                                                )}
                                                <span
                                                    title={row.line}
                                                    className={styles.lineText}>
                                                    {row.line}
                                                </span>
                                                {row.badges.map((badge) => (
                                                    <Badge
                                                        key={badge.label}
                                                        tone={badge.tone}>
                                                        {badge.label}
                                                    </Badge>
                                                ))}
                                                {row.toCheck && (
                                                    <HelpTip
                                                        trigger={
                                                            <button
                                                                type="button"
                                                                className={
                                                                    styles.check
                                                                }
                                                                aria-label={
                                                                    row.toCheck
                                                                        .text
                                                                }>
                                                                <ReadingGlyph
                                                                    state={
                                                                        row
                                                                            .toCheck
                                                                            .reading
                                                                    }
                                                                    size={12}
                                                                />
                                                            </button>
                                                        }>
                                                        {row.toCheck.text}
                                                    </HelpTip>
                                                )}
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
            {value.statement ? (
                <span className={styles.statement}>{value.statement}</span>
            ) : value.countLabel ? (
                <span className={styles.small}>{value.countLabel}</span>
            ) : null}
            {(value.more || value.alerts.length > 0) && (
                <span className={styles.detail}>
                    {value.more && (
                        <span className={styles.small}>{value.more}</span>
                    )}
                    {value.alerts.map((alert) => (
                        <Badge key={alert.id} tone={alert.tone}>
                            {alert.tone === "counter" && (
                                <ClaimGlyph kind="counter" />
                            )}
                            {alert.label}
                        </Badge>
                    ))}
                </span>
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
