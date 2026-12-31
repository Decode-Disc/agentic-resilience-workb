import { File01Icon } from "@hugeicons/core-free-icons";
import { MotionConfig, motion } from "motion/react";
import {
    type ReactNode,
    type RefObject,
    useCallback,
    useId,
    useRef,
    useState,
} from "react";
import Icon from "@/components/icon";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import styles from "./documentary-needs.module.css";
import {
    ReadingGlyph,
    type ReadingState,
    readingLabels,
    WorkbenchIcon,
} from "./glyphs";
import { HelpTip } from "./help-tip";
import { listTransition, markerTransition } from "./motion";

/** Where documentary work on a need stands; never a judgment on the questions it serves. */
export type NeedOutcome =
    | "in_progress"
    | "on_hold"
    | "prepared"
    | "gap"
    | "unperformed";

/** Points noted one by one, or the single paragraph of an earlier preparation, which cannot be counted. */
export type StillMissingInformation =
    | { points: readonly { missing: string; detail: string | null }[] }
    | { statement: string };

export interface DocumentaryNeed {
    id: string;
    /** The information sought. */
    label: string;
    /** Ids of the questions this need serves; empty for common context. */
    questions: readonly string[];
    outcome: NeedOutcome;
    documents?: number;
    contributions?: number;
    /** Prepared material exists, but some work on the need was not carried out. */
    incomplete?: boolean;
    /** A restriction or control result attached to the prepared material. */
    flag?: ReactNode;
    /** The documentary gap in the agent's words: information still missing after it was sought. */
    stillMissing?: StillMissingInformation;
    /** Why the need ended this way, in the analyst's terms. */
    detail?: ReactNode;
    action?: ReactNode;
    /** Documents serving this need, listed from its outcome. */
    sources?: readonly NeedSource[];
}

export interface NeedSource {
    id: string;
    title: string;
    meta: string;
    reading: ReadingState;
}

export interface NeedQuestion {
    id: string;
    label: string;
    question: string;
}

/** `tone` styles the outcome badge and every mark, so they change together. `count` reads after a number in the question line when the label alone does not ("1 with nothing usable"). */
const outcomes: Record<
    NeedOutcome,
    { label: string; legend: string; tone: BadgeTone; count?: string }
> = {
    in_progress: {
        label: "In progress",
        legend: "Work under way",
        tone: "accent",
    },
    on_hold: {
        label: "On hold",
        legend: "Work stopped until research resumes",
        tone: "dashed",
    },
    prepared: {
        label: "Prepared",
        legend: "Prepared material",
        tone: "accent",
    },
    gap: {
        label: "Nothing usable",
        legend: "Searched, nothing usable",
        tone: "review",
        count: "with nothing usable",
    },
    unperformed: {
        label: "Unperformed",
        legend: "Work not carried out",
        tone: "dashed",
    },
};
const outcomeOrder: readonly NeedOutcome[] = [
    "in_progress",
    "on_hold",
    "prepared",
    "gap",
    "unperformed",
];

function countLabel(count: number, noun: string) {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function needCount(relied: readonly DocumentaryNeed[]) {
    return [
        `${relied.length} documentary ${relied.length === 1 ? "need" : "needs"}`,
        ...outcomeOrder.flatMap((outcome) => {
            const count = relied.filter(
                (need) => need.outcome === outcome,
            ).length;
            return count
                ? [
                      `${count} ${outcomes[outcome].count ?? outcomes[outcome].label.toLowerCase()}`,
                  ]
                : [];
        }),
    ].join(" · ");
}

/** The mark a need leaves in each question it serves: a small, wordless version of its outcome badge. */
export function NeedMark({ outcome }: { outcome: NeedOutcome }) {
    return (
        <Badge
            tone={outcomes[outcome].tone}
            className={styles.mark}
            data-outcome={outcome}
            aria-hidden="true"
        />
    );
}

/** Explains one mark: the need, the question it serves and where the work ended. Opens on hover or tap. */
function MarkTip({
    need,
    question,
}: {
    need: DocumentaryNeed;
    question: NeedQuestion;
}) {
    const counts = [
        need.documents !== undefined && countLabel(need.documents, "document"),
        need.contributions !== undefined &&
            countLabel(need.contributions, "contribution"),
    ].filter(Boolean);
    const outcome = [
        outcomes[need.outcome].legend,
        need.outcome === "prepared" && need.stillMissing
            ? "gap stated"
            : undefined,
        need.incomplete ? "research not finished" : undefined,
        ...counts,
    ]
        .filter(Boolean)
        .join(" · ");
    return (
        <HelpTip
            trigger={
                // Out of the tab order: the row header and outcome column already carry this for keyboard users.
                <button
                    type="button"
                    tabIndex={-1}
                    className={styles.markButton}
                    aria-label={`Serves ${question.label}: ${outcome}`}>
                    <NeedMark outcome={need.outcome} />
                </button>
            }>
            <span className={styles.tip}>
                <span>
                    Serves <b>{question.label}</b> · {question.question}
                </span>
                <span className={styles.tipOutcome}>
                    <NeedMark outcome={need.outcome} />
                    {outcome}
                </span>
            </span>
        </HelpTip>
    );
}

/** What the search did not find, in a small window under the need so the table keeps its place. */
function StillMissing({ need }: { need: DocumentaryNeed }) {
    const missing = need.stillMissing;
    if (!missing) return null;
    const label =
        "points" in missing
            ? `${countLabel(missing.points.length, "point")} still missing`
            : "Still missing";
    const name = `${label}: ${need.label}`;
    return (
        <Popover>
            <PopoverTrigger className={styles.stillMissing} aria-label={name}>
                <Badge tone="unknown">
                    {label}
                    <WorkbenchIcon name="chevron" size={11} strokeWidth={2} />
                </Badge>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                sideOffset={6}
                className={styles.stillMissingWindow}
                aria-label={name}>
                {"points" in missing ? (
                    <ul className={styles.missingPoints}>
                        {missing.points.map(({ missing: what, detail }) => (
                            <li key={`${what} ${detail}`}>
                                <strong>{what}</strong>
                                {detail && ` ${detail}`}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p>{missing.statement}</p>
                )}
                <p className={styles.missingNote}>
                    Noted during preparation. Other gaps may remain.
                </p>
            </PopoverContent>
        </Popover>
    );
}

/** The need clamps to two lines; an explicit control shows the rest when it is cut. */
function NeedLabel({ need }: { need: DocumentaryNeed }) {
    const [full, setFull] = useState(false);
    const [clipped, setClipped] = useState(false);
    const labelRef = useCallback(
        (element: HTMLSpanElement | null) => {
            if (!element) return;
            const measure = () =>
                setClipped(element.scrollHeight > element.clientHeight);
            if (!full) measure();
            const observer = new ResizeObserver(() => {
                if (!full) measure();
            });
            observer.observe(element);
            return () => observer.disconnect();
        },
        [full],
    );
    return (
        <>
            <span
                ref={labelRef}
                className={styles.needLabel}
                data-clamp={!full || undefined}>
                {need.label}
            </span>
            {clipped && (
                <button
                    type="button"
                    className={styles.moreToggle}
                    aria-expanded={full}
                    onClick={() => setFull(!full)}>
                    {full ? "Show less" : "Show full need"}
                </button>
            )}
            <StillMissing need={need} />
            {need.detail && (
                <span className={styles.detail}>{need.detail}</span>
            )}
        </>
    );
}

/** The need's documents in a small window under its outcome, so the table keeps its place. */
function NeedDocuments({
    need,
    sources,
    label,
    anchor,
    onOpenSource,
}: {
    need: DocumentaryNeed;
    sources: readonly NeedSource[];
    label: string;
    /** The whole outcome, so the window never covers a flag under the count. */
    anchor: RefObject<HTMLElement | null>;
    onOpenSource?: (sourceId: string, needId: string) => void;
}) {
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger className={styles.documentsToggle}>
                {label}
                <WorkbenchIcon name="chevron" size={11} strokeWidth={2} />
            </PopoverTrigger>
            <PopoverContent
                align="end"
                sideOffset={6}
                anchor={anchor}
                className={styles.documents}
                aria-label={need.label}>
                <ul
                    className={styles.needSources}
                    aria-label="Documents for this need">
                    {sources.map((source) => (
                        <li key={source.id}>
                            <button
                                type="button"
                                className={styles.needSource}
                                disabled={!onOpenSource}
                                onClick={() => {
                                    setOpen(false);
                                    onOpenSource?.(source.id, need.id);
                                }}>
                                <span className={styles.needSourceIcon}>
                                    <Icon iconNode={File01Icon} size={14} />
                                </span>
                                <span className={styles.needSourceTitle}>
                                    {source.title}
                                </span>
                                <span className={styles.needSourceMeta}>
                                    {source.meta}
                                    {source.reading !== "full" && (
                                        <span className={styles.reading}>
                                            <ReadingGlyph
                                                state={source.reading}
                                                size={11}
                                            />
                                            {readingLabels[source.reading]}
                                        </span>
                                    )}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            </PopoverContent>
        </Popover>
    );
}

/** Where the need ended, with its documents behind an explicit control. */
function NeedOutcomeSummary({
    need,
    onOpenSource,
}: {
    need: DocumentaryNeed;
    onOpenSource?: (sourceId: string, needId: string) => void;
}) {
    const anchor = useRef<HTMLSpanElement>(null);
    const { label, tone } = outcomes[need.outcome];
    const badge =
        need.outcome !== "prepared" ? <Badge tone={tone}>{label}</Badge> : null;
    if (need.outcome === "gap") return badge;
    // Contributions stay in each mark's explanation and the document list; the cell keeps one count.
    const count =
        need.documents !== undefined &&
        (!badge || need.documents > 0 || Boolean(need.contributions))
            ? countLabel(need.documents, "document")
            : undefined;
    if (!count && !need.flag && badge) return badge;
    return (
        <span ref={anchor} className={styles.prepared}>
            {need.sources?.length ? (
                <>
                    {badge}
                    <NeedDocuments
                        need={need}
                        sources={need.sources}
                        label={
                            count ?? countLabel(need.sources.length, "document")
                        }
                        anchor={anchor}
                        onOpenSource={onOpenSource}
                    />
                    {need.flag}
                </>
            ) : (
                <>
                    {count && <span className="wb-meta">{count}</span>}
                    {need.flag}
                    {badge}
                </>
            )}
        </span>
    );
}

/**
 * Documentary needs against the questions they serve. Selecting a question
 * brings the needs it relies on forward; Sources' outcomes stay per need and
 * never become a verdict on the question.
 */
export function DocumentaryNeeds({
    title = "Documentary needs",
    questions,
    needs,
    onOpenSource,
}: {
    title?: string;
    questions: readonly NeedQuestion[];
    needs: readonly DocumentaryNeed[];
    /** Opens one of a need's documents. */
    onOpenSource?: (sourceId: string, needId: string) => void;
}) {
    const headingId = useId();
    const markerId = useId();
    const [lens, setLens] = useState<string>();
    const [preview, setPreview] = useState<string>();
    const focus = preview ?? lens;
    // Only a selection changes the line above the table: a preview there would move the button from under the pointer.
    const selected = questions.find((question) => question.id === lens);
    const serves = (need: DocumentaryNeed, id = focus) =>
        id !== undefined && need.questions.includes(id);
    const reliedOn = (id: string) => needs.filter((need) => serves(need, id));
    const relied = selected ? reliedOn(selected.id) : [];
    const repeatsNeed =
        selected !== undefined &&
        relied.some((need) => need.label.trim() === selected.question.trim());
    // A pinned question brings its needs forward; a hover or focus preview only highlights.
    const ordered = lens
        ? [
              ...needs.filter((need) => serves(need, lens)),
              ...needs.filter((need) => !serves(need, lens)),
          ]
        : needs;

    return (
        <MotionConfig reducedMotion="user">
            <section
                className={styles.panel}
                aria-labelledby={headingId}
                onKeyDown={(event) => {
                    if (event.key === "Escape" && lens) setLens(undefined);
                }}>
                <div className={styles.head}>
                    <h2 id={headingId}>{title}</h2>
                    <div className={styles.legend}>
                        {outcomeOrder
                            .filter(
                                (outcome) =>
                                    (outcome !== "in_progress" &&
                                        outcome !== "on_hold") ||
                                    needs.some(
                                        (need) => need.outcome === outcome,
                                    ),
                            )
                            .map((outcome) => (
                                <span
                                    key={outcome}
                                    className={styles.legendItem}>
                                    <NeedMark outcome={outcome} />
                                    {outcomes[outcome].legend}
                                </span>
                            ))}
                    </div>
                </div>
                <p
                    role="status"
                    className={styles.lens}
                    hidden={questions.length === 0}>
                    {!selected ? (
                        <span className={styles.lensLine} data-active>
                            <span className={styles.hint}>
                                Select a question to see the needs it relies on.
                            </span>
                        </span>
                    ) : (
                        <span className={styles.lensLine} data-active>
                            <b>{selected.label}</b>
                            {!repeatsNeed && <span>{selected.question}</span>}
                            <span className="wb-meta">{needCount(relied)}</span>
                        </span>
                    )}
                </p>
                <table className={styles.table} aria-labelledby={headingId}>
                    <colgroup>
                        <col className={styles.needCol} />
                        {questions.map((question) => (
                            <col
                                key={question.id}
                                className={styles.questionCol}
                            />
                        ))}
                        <col className={styles.outcomeCol} />
                    </colgroup>
                    <thead>
                        <tr>
                            <th scope="col" className={styles.needHead}>
                                <span className="wb-label">Need</span>
                            </th>
                            {questions.map((question, column) => (
                                <th
                                    key={question.id}
                                    scope="col"
                                    className={styles.questionHead}
                                    data-edge={
                                        column === questions.length - 1 ||
                                        undefined
                                    }
                                    data-lens={
                                        focus === question.id || undefined
                                    }
                                    onPointerEnter={(event) => {
                                        if (event.pointerType === "mouse")
                                            setPreview(question.id);
                                    }}
                                    onPointerLeave={() =>
                                        setPreview(undefined)
                                    }>
                                    <Tooltip disabled={lens === question.id}>
                                        <TooltipTrigger
                                            delay={150}
                                            className={styles.question}
                                            aria-label={`${question.label}: ${question.question}`}
                                            aria-pressed={lens === question.id}
                                            onFocus={(event) => {
                                                if (
                                                    event.currentTarget.matches(
                                                        ":focus-visible",
                                                    )
                                                )
                                                    setPreview(question.id);
                                            }}
                                            onBlur={() => setPreview(undefined)}
                                            onClick={() =>
                                                setLens((current) =>
                                                    current === question.id
                                                        ? undefined
                                                        : question.id,
                                                )
                                            }>
                                            {lens === question.id && (
                                                <motion.span
                                                    layoutId={markerId}
                                                    className={
                                                        styles.questionMarker
                                                    }
                                                    transition={
                                                        markerTransition
                                                    }
                                                />
                                            )}
                                            {question.label}
                                        </TooltipTrigger>
                                        <TooltipContent className="flex-col items-start gap-0.5">
                                            <span>{question.question}</span>
                                            <span className="opacity-70">
                                                {needCount(
                                                    reliedOn(question.id),
                                                )}
                                            </span>
                                        </TooltipContent>
                                    </Tooltip>
                                </th>
                            ))}
                            <th scope="col" className={styles.outcomeHead}>
                                <span className="wb-label">Outcome</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {ordered.map((need) => (
                            <motion.tr
                                key={need.id}
                                layout="position"
                                transition={listTransition}
                                className={styles.row}
                                data-dim={
                                    (focus !== undefined && !serves(need)) ||
                                    undefined
                                }>
                                <th scope="row" className={styles.need}>
                                    <NeedLabel need={need} />
                                    <span className={styles.inlineOutcome}>
                                        <NeedOutcomeSummary
                                            need={need}
                                            onOpenSource={onOpenSource}
                                        />
                                    </span>
                                    {need.action && (
                                        <span className={styles.action}>
                                            {need.action}
                                        </span>
                                    )}
                                </th>
                                {questions.length === 0 ? null : need.questions
                                      .length === 0 ? (
                                    <td
                                        colSpan={questions.length}
                                        className={styles.context}>
                                        <span className="wb-meta">
                                            Common context
                                        </span>
                                    </td>
                                ) : (
                                    questions.map((question, column) => (
                                        <td
                                            key={question.id}
                                            className={styles.cell}
                                            data-edge={
                                                column ===
                                                    questions.length - 1 ||
                                                undefined
                                            }
                                            data-lens={
                                                focus === question.id ||
                                                undefined
                                            }>
                                            {serves(need, question.id) && (
                                                <MarkTip
                                                    need={need}
                                                    question={question}
                                                />
                                            )}
                                        </td>
                                    ))
                                )}
                                <td className={styles.outcome}>
                                    <NeedOutcomeSummary
                                        need={need}
                                        onOpenSource={onOpenSource}
                                    />
                                </td>
                            </motion.tr>
                        ))}
                    </tbody>
                </table>
            </section>
        </MotionConfig>
    );
}
