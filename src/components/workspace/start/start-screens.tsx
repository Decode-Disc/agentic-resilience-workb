import type { AssistantRuntime } from "@assistant-ui/react";
import {
    AiChat02Icon,
    ArrowLeft01Icon,
    ArrowRight01Icon,
    Cancel01Icon,
    PencilEdit01Icon,
    PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { AnimatePresence, motion } from "motion/react";
import {
    createContext,
    type MouseEvent,
    type ReactNode,
    type Ref,
    type RefObject,
    use,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import type { GroupImperativeHandle, Layout } from "react-resizable-panels";
import { WORKBENCH_AGENT } from "@/components/chat/conversation-agent";
import {
    ConversationThread,
    ConversationThreadDock,
    ConversationThreadLog,
} from "@/components/chat/conversation-thread";
import {
    Message,
    MessageBody,
    MessageContent,
    MessageFooter,
} from "@/components/chat/message";
import {
    ConversationHeader,
    ConversationPendingPanel,
} from "@/components/chat/workbench-conversation";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import {
    Empty,
    EmptyDescription,
    EmptyHeader,
    EmptyTitle,
} from "@/components/ui/empty";
import {
    Dialog as LinearDialog,
    DialogClose as LinearDialogClose,
    DialogContainer as LinearDialogContainer,
    DialogContent as LinearDialogContent,
    DialogTitle as LinearDialogTitle,
    DialogTrigger as LinearDialogTrigger,
} from "@/components/ui/linear-modal";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
} from "@/components/ui/resizable";
import {
    Sheet,
    SheetClose,
    SheetContent,
    SheetDescription,
    SheetTitle,
    SheetTrigger,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { GlassPanel } from "@/components/workbench-ui/glass-panel";
import { WorkbenchIcon } from "@/components/workbench-ui/glyphs";
import { HelpTip } from "@/components/workbench-ui/help-tip";
import {
    listExitTransition,
    listTransition,
} from "@/components/workbench-ui/motion";
import { useMediaQuery } from "@/hooks/use-responsive";
import type {
    DossierStage,
    SourcesStateMark,
    SourcesStateTone,
} from "@/lib/presentation/sources";
import {
    PROGRAM_UPDATE_HELD_COPY,
    QUESTION_EDIT_OPEN_COPY,
    QUESTION_SAVE_PENDING_COPY,
} from "@/lib/presentation/workbench";
import { cn } from "@/lib/utils";
import {
    EventQuestions,
    type FramingUncertainty,
    UnresolvedEvent,
} from "./framing-citations";
import { programSlots } from "./program-slots";
import styles from "./start-screens.module.css";

export function StartRequestMessage({
    children,
    context,
    createdAt,
}: {
    children: ReactNode;
    context?: ReactNode;
    createdAt?: string;
}) {
    return (
        <div className={styles.messageGroup}>
            <Message from="user">
                <MessageBody>
                    <MessageContent>{children}</MessageContent>
                    <MessageFooter createdAt={createdAt} />
                </MessageBody>
            </Message>
            {context && <div className={styles.messageContext}>{context}</div>}
        </div>
    );
}
/** The pending action and composer stay anchored while only the message history scrolls. */
export function StartFramingScreen({
    identity,
    context,
    runtime,
    conversation,
    arrivingReplyId,
    action,
    actionLabel = "Pending action",
    dockWidth,
    refinement,
    suggestions,
}: {
    identity?: ReactNode;
    context?: ReactNode;
    runtime: AssistantRuntime;
    conversation: ReactNode;
    /** The reply that brought the program, read from its start. */
    arrivingReplyId?: string;
    action?: ReactNode;
    actionLabel?: string;
    /** A wide dock gives the pending action more horizontal room on desktop. */
    dockWidth?: "wide";
    refinement?: ReactNode;
    suggestions?: ReactNode;
}) {
    const container = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const dock = container.current?.querySelector<HTMLElement>(
            '[data-slot="conversation-thread-dock"]',
        );
        if (!dock) return;
        // Resizing an already focused field does not trigger native focus scrolling.
        const keepFocusVisible = () => {
            const active = document.activeElement;
            if (!(active instanceof HTMLElement) || !dock.contains(active))
                return;
            const field = active.getBoundingClientRect();
            const bounds = dock.getBoundingClientRect();
            if (field.bottom > bounds.bottom)
                dock.scrollTop += field.bottom - bounds.bottom;
            else if (field.top < bounds.top)
                dock.scrollTop += field.top - bounds.top;
        };
        const observer = new ResizeObserver(keepFocusVisible);
        observer.observe(dock);
        return () => observer.disconnect();
    }, []);
    return (
        <section
            ref={container}
            className={styles.framing}
            aria-label="Research framing">
            <ConversationThread
                runtime={runtime}
                dockLayout="centered"
                header={
                    (identity || context) && (
                        <ConversationHeader
                            identity={identity}
                            context={context}
                        />
                    )
                }
                aria-label="Framing conversation">
                <ConversationThreadLog
                    respondingAgent={WORKBENCH_AGENT.name}
                    arrivingReplyId={arrivingReplyId}>
                    {conversation}
                </ConversationThreadLog>
                <ConversationThreadDock
                    className={styles.framingDock}
                    data-width={dockWidth}>
                    {action && (
                        <section
                            aria-label={actionLabel}
                            className={styles.pendingAction}>
                            {action}
                        </section>
                    )}
                    {refinement}
                    {suggestions && (
                        <details className={styles.composerSuggestions}>
                            <summary>Suggestions</summary>
                            {suggestions}
                        </details>
                    )}
                </ConversationThreadDock>
            </ConversationThread>
        </section>
    );
}
function ResearchConversation({
    runtime,
    children,
    composer,
    header,
    visible,
    scrollPosition,
}: {
    runtime: AssistantRuntime;
    children: ReactNode;
    composer?: ReactNode;
    header: ReactNode;
    visible: boolean;
    scrollPosition: RefObject<number | null>;
}) {
    const container = useRef<HTMLElement>(null);
    const restoringScroll = useRef(false);
    const [followingEnabled, setFollowingEnabled] = useState(false);
    useLayoutEffect(() => {
        if (!visible) {
            scrollPosition.current = null;
            return;
        }
        const viewport = container.current?.querySelector<HTMLElement>(
            '[data-slot="conversation-thread-log"]',
        );
        if (!viewport) return;
        const offset = scrollPosition.current;
        restoringScroll.current = true;
        setFollowingEnabled(false);
        let frame: number | undefined;
        // A kept-mounted sheet has no scrolling geometry until it becomes visible.
        const restore = () => {
            if (viewport.clientHeight === 0) return;
            observer.disconnect();
            frame = requestAnimationFrame(() => {
                viewport.scrollTop = offset ?? viewport.scrollHeight;
                // Synchronize native following before enabling growth on the remounted viewport.
                viewport.dispatchEvent(new Event("scroll"));
                restoringScroll.current = false;
                setFollowingEnabled(true);
            });
        };
        const observer = new ResizeObserver(restore);
        observer.observe(viewport);
        restore();
        return () => {
            observer.disconnect();
            if (frame !== undefined) cancelAnimationFrame(frame);
            restoringScroll.current = false;
        };
    }, [visible, scrollPosition]);
    return (
        <aside
            ref={container}
            className={styles.conversation}
            aria-label="Conversation"
            onScrollCapture={(event) => {
                const target = event.target;
                if (
                    visible &&
                    !restoringScroll.current &&
                    target instanceof HTMLElement &&
                    target.dataset.slot === "conversation-thread-log" &&
                    target.clientHeight > 0
                )
                    scrollPosition.current = target.scrollTop;
            }}>
            <ConversationThread
                runtime={runtime}
                variant="compact"
                dockLayout="inset"
                visible={visible}
                header={header}
                aria-label="Research conversation">
                <ConversationThreadLog
                    respondingAgent={WORKBENCH_AGENT.name}
                    scrollToBottomOnInitialize={false}
                    autoScroll={followingEnabled}>
                    {children}
                </ConversationThreadLog>
                {composer && (
                    <ConversationThreadDock
                        className={styles.conversationComposer}>
                        {composer}
                    </ConversationThreadDock>
                )}
            </ConversationThread>
        </aside>
    );
}

/** Conversation and documentary progress remain supplied independently of workflow state. */
const RevealInConversationContext = createContext<
    ((elementId: string) => void) | null
>(null);

let attentionTimer: number | undefined;

/** Replays the brief attention outline on a revealed element; each reveal restarts it. */
function drawAttention(elementId: string) {
    const element = document.getElementById(elementId);
    if (!element) return;
    window.clearTimeout(attentionTimer);
    element.removeAttribute("data-attention");
    // Reading layout restarts the CSS animation when the attribute returns.
    void element.offsetWidth;
    element.setAttribute("data-attention", "");
    attentionTimer = window.setTimeout(
        () => element.removeAttribute("data-attention"),
        2200,
    );
}

/** The control to focus when revealing an element: its first enabled button, or the element itself. */
function revealTarget(elementId: string): HTMLElement | null {
    const element = document.getElementById(elementId);
    return (
        element?.querySelector<HTMLElement>("button:not(:disabled)") ?? element
    );
}

function prefersReducedMotion() {
    return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Brings an element of the research conversation into view and focus, opening the compact conversation first. */
export function useRevealInConversation() {
    return use(RevealInConversationContext);
}

export function StartResearchScreen({
    context,
    runtime,
    conversation,
    conversationComposer,
    overview,
    heading,
    notice,
    summary,
    stages,
    lanes,
    result,
    history,
    limitations,
    handoff,
    resting = false,
}: {
    context?: ReactNode;
    runtime: AssistantRuntime;
    conversation: ReactNode;
    conversationComposer?: ReactNode;
    /** The dossier's question and stages, above the current stage's detail. */
    overview?: ReactNode;
    heading: ReactNode;
    notice?: ReactNode;
    summary?: ReactNode;
    stages?: ReactNode;
    lanes: ReactNode;
    /** The current stage's handed-off result; it takes the place of the collection lanes. */
    result?: ReactNode;
    /** The dossier's recorded steps, after the current stage. */
    history?: ReactNode;
    limitations?: ReactNode;
    handoff?: ReactNode;
    /** Quiets the lanes while preparation is not working (paused, waiting or awaiting a decision). */
    resting?: boolean;
}) {
    const [conversationOpen, setConversationOpen] = useState(false);
    const compact = useMediaQuery("(width < 52rem)");
    const pendingReveal = useRef<string | null>(null);
    const reveal = useCallback(
        (elementId: string) => {
            if (compact) {
                // The sheet keeps focus on its trigger; the open effect delivers this reveal.
                pendingReveal.current = elementId;
                setConversationOpen(true);
                return;
            }
            const target = revealTarget(elementId);
            target?.scrollIntoView?.({
                block: "center",
                behavior: prefersReducedMotion() ? "auto" : "smooth",
            });
            target?.focus({ preventScroll: true });
            drawAttention(elementId);
        },
        [compact],
    );
    // The kept-mounted sheet keeps focus on its trigger, so the pending reveal is delivered once the conversation is open.
    useEffect(() => {
        // A reveal belongs to the compact sheet: leaving that layout drops it, as does closing.
        if (!compact || !conversationOpen) {
            pendingReveal.current = null;
            return;
        }
        const elementId = pendingReveal.current;
        if (!elementId) return;
        let frame = 0;
        let attempts = 0;
        let abandoned = false;
        const abandon = () => {
            abandoned = true;
            pendingReveal.current = null;
            cancelAnimationFrame(frame);
        };
        const deliver = () => {
            if (abandoned) return;
            const target = revealTarget(elementId);
            if (target && document.activeElement !== target)
                target.focus({ preventScroll: true });
            if (target && document.activeElement === target) {
                pendingReveal.current = null;
                target.scrollIntoView?.({ block: "center" });
                drawAttention(elementId);
                return;
            }
            if (attempts++ < 30) {
                frame = requestAnimationFrame(deliver);
                return;
            }
            // Never leave a stale reveal to replay on a later, unrelated opening.
            pendingReveal.current = null;
        };
        frame = requestAnimationFrame(deliver);
        // A deliberate pointer or key action outranks a still-pending reveal.
        document.addEventListener("pointerdown", abandon, true);
        document.addEventListener("keydown", abandon, true);
        return () => {
            cancelAnimationFrame(frame);
            document.removeEventListener("pointerdown", abandon, true);
            document.removeEventListener("keydown", abandon, true);
        };
    }, [compact, conversationOpen]);
    const conversationScroll = useRef<number | null>(null);
    const askAiRef = useRef<HTMLButtonElement>(null);
    const group = useRef<GroupImperativeHandle | null>(null);
    const id = useId();
    const conversationId = `${id}-conversation`;
    const progressId = `${id}-progress`;
    const desktopLayout = useRef<Layout>({
        [conversationId]: 40,
        [progressId]: 60,
    });
    useLayoutEffect(() => {
        group.current?.setLayout(
            compact
                ? { [conversationId]: 0, [progressId]: 100 }
                : desktopLayout.current,
        );
    }, [compact, conversationId, progressId]);
    const conversationPane = (
        <ResearchConversation
            runtime={runtime}
            composer={conversationComposer}
            scrollPosition={conversationScroll}
            visible={!compact || conversationOpen}
            header={
                <ConversationHeader
                    context={context}
                    leading={
                        compact ? (
                            <SheetClose
                                render={
                                    <Button variant="ghost" size="icon-lg" />
                                }
                                aria-label="Back to progress">
                                <Icon iconNode={ArrowLeft01Icon} size={18} />
                            </SheetClose>
                        ) : undefined
                    }
                />
            }>
            {conversation}
        </ResearchConversation>
    );
    return (
        <RevealInConversationContext value={reveal}>
            <section
                data-compact={compact}
                data-mobile-view={
                    conversationOpen ? "conversation" : "progress"
                }
                className={styles.research}
                aria-label="Research preparation">
                <Sheet
                    open={compact && conversationOpen}
                    onOpenChange={setConversationOpen}>
                    <ResizablePanelGroup
                        groupRef={group}
                        orientation="horizontal"
                        disabled={compact}
                        defaultLayout={desktopLayout.current}
                        onLayoutChanged={(layout, { isUserInteraction }) => {
                            if (!compact && isUserInteraction)
                                desktopLayout.current = layout;
                        }}
                        className={styles.researchPanels}>
                        <ResizablePanel
                            id={conversationId}
                            minSize={compact ? 0 : "22rem"}
                            maxSize={compact ? 0 : "100%"}
                            className={styles.researchPane}
                            style={{
                                display: compact ? "none" : undefined,
                                overflow: "hidden",
                            }}>
                            {!compact && conversationPane}
                        </ResizablePanel>
                        <ResizableHandle
                            withHandle
                            disabled={compact}
                            className={
                                compact ? styles.compactHandle : undefined
                            }
                            aria-label="Resize conversation and progress"
                        />
                        <ResizablePanel
                            id={progressId}
                            minSize={compact ? 0 : "26rem"}
                            className={styles.researchPane}
                            style={{ overflow: "hidden" }}>
                            <section
                                className={styles.progress}
                                aria-label="Documentary progress">
                                {overview}
                                <header
                                    className={
                                        handoff ? styles.muted : undefined
                                    }>
                                    {heading}
                                </header>
                                {notice}
                                {!result && (
                                    <GlassPanel className={styles.summaryPanel}>
                                        <div
                                            className={
                                                handoff
                                                    ? `${styles.summaryOverview} ${styles.muted}`
                                                    : styles.summaryOverview
                                            }>
                                            {summary}
                                            {stages && (
                                                <div className={styles.stages}>
                                                    {stages}
                                                </div>
                                            )}
                                        </div>
                                        {limitations}
                                    </GlassPanel>
                                )}
                                {result ? (
                                    <div className={styles.stageResult}>
                                        {result}
                                    </div>
                                ) : (
                                    <div
                                        className={
                                            handoff
                                                ? styles.completed
                                                : cn(
                                                      styles.lanes,
                                                      resting && styles.resting,
                                                  )
                                        }>
                                        {lanes}
                                    </div>
                                )}
                                {handoff && (
                                    <div className={styles.handoff}>
                                        {handoff}
                                    </div>
                                )}
                                {history}
                            </section>
                        </ResizablePanel>
                    </ResizablePanelGroup>
                    {compact && (
                        <>
                            <SheetTrigger
                                render={
                                    <Button ref={askAiRef} variant="default" />
                                }
                                className={styles.askAi}>
                                <Icon iconNode={AiChat02Icon} size={19} />
                                Ask AI
                            </SheetTrigger>
                            <SheetContent
                                side="right"
                                keepMounted
                                showCloseButton={false}
                                finalFocus={askAiRef}
                                initialFocus={() => {
                                    const elementId = pendingReveal.current;
                                    return elementId
                                        ? (revealTarget(elementId) ?? true)
                                        : true;
                                }}
                                className={styles.mobileConversation}>
                                <SheetTitle className="sr-only">
                                    Conversation
                                </SheetTitle>
                                <SheetDescription className="sr-only">
                                    Ask about the research and return to its
                                    progress.
                                </SheetDescription>
                                {conversationPane}
                            </SheetContent>
                        </>
                    )}
                </Sheet>
            </section>
        </RevealInConversationContext>
    );
}
export interface StartFramingQuestion {
    shortLabel?: string;
    id: string;
    label: string;
    text: string;
    rationale?: string;
}
export interface StartFramingContextQuestion {
    id: string;
    prompt: string;
    reason: string;
    choices: readonly { value: string; label: string; description?: string }[];
    proposedValue: string;
}
/**
 * Asks which activity bounds the research as one question over light rows: only the chosen row explains
 * itself, and number keys choose a row. The conversation composer carries the answer, either the chosen
 * activity or a scope written in the analyst's own words, so this list holds no submit control.
 */
export function FramingClarification({
    question,
    value,
    onChange,
    onContinue,
    pending = false,
}: {
    question: StartFramingContextQuestion;
    /** The chosen activity; empty while the analyst writes another scope in the composer. */
    value: string;
    onChange: (value: string) => void;
    /** Enter on a row continues with it, as the composer's `Continue` would. */
    onContinue: () => void;
    pending?: boolean;
}) {
    const id = useId();
    return (
        <section
            aria-label="Clarify research context"
            className={styles.scopeChoices}>
            <div id={`${id}-prompt`} className={styles.scopePrompt}>
                {question.prompt}
            </div>
            <div id={`${id}-reason`} className={styles.scopeReason}>
                {question.reason}
            </div>
            <RadioGroup
                aria-labelledby={`${id}-prompt`}
                aria-describedby={`${id}-reason`}
                value={value}
                disabled={pending}
                onValueChange={(next) => onChange(String(next))}
                onKeyDown={(event) => {
                    if (pending) return;
                    if (event.key === "Enter" && value) {
                        event.preventDefault();
                        onContinue();
                        return;
                    }
                    const choice = question.choices[Number(event.key) - 1];
                    if (!choice) return;
                    event.preventDefault();
                    onChange(choice.value);
                }}
                className={styles.scopeOptions}>
                {question.choices.map((choice, index) => (
                    // biome-ignore lint/a11y/noLabelWithoutControl: the radio item renders the control inside the label.
                    <label className={styles.scopeOption} key={choice.value}>
                        <RadioGroupItem
                            value={choice.value}
                            aria-labelledby={`${id}-choice-${index}`}
                            aria-describedby={
                                choice.description
                                    ? `${id}-detail-${index}`
                                    : undefined
                            }
                        />
                        <span className={styles.scopeOptionLabel}>
                            <span id={`${id}-choice-${index}`}>
                                {choice.label}
                            </span>
                            {choice.value === question.proposedValue && (
                                <span className={styles.scopeSuggested}>
                                    Suggested
                                </span>
                            )}
                        </span>
                        <span aria-hidden="true" className={styles.scopeKey}>
                            {index + 1}
                        </span>
                        {choice.description && (
                            <span
                                id={`${id}-detail-${index}`}
                                className={styles.scopeOptionDetail}>
                                {choice.description}
                            </span>
                        )}
                    </label>
                ))}
            </RadioGroup>
        </section>
    );
}
/** Wording longer than this can exceed the two lines a phone shows before Read more. */
const CLAMPED_QUESTION_CHARACTERS = 70;
/** Beyond about two lines of the program column, a clarification folds behind Show all. */
const CLAMPED_CLARIFICATION_CHARACTERS = 160;
/** Question count against the documentary limit; the meter repeats the count visually. */
function ProgramCount({ count, limit }: { count: number; limit?: number }) {
    if (!limit)
        return (
            <span>{`${count} ${count === 1 ? "question" : "questions"}`}</span>
        );
    return (
        <>
            <span className={styles.programMeter} aria-hidden="true">
                {Array.from({ length: limit }, (_, index) => (
                    <span
                        // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and never reorder.
                        key={index}
                        data-filled={index < count || undefined}
                    />
                ))}
            </span>
            <span className={styles.programCountFull}>
                {`${count} of ${limit} questions`}
            </span>
            <span className={styles.programCountShort} aria-hidden="true">
                {`${count}/${limit}`}
            </span>
        </>
    );
}

/** Separates the proposed research program from optional analyst context and corrections. */
export function FramingProposal({
    questionTitles = false,
    preparation,
    updateHeld = false,
    collapsible = false,
    title,
    introduction,
    scope,
    composer,
    questions,
    clarification,
    uncertainty,
    suppliedContext,
    chosenEvent,
    onChooseEvent,
    onTellWorkbench,
    clarifiedQuestionId,
    onAdjustScope,
    onEditRequest,
    editing,
    onEditChange,
    onEditCancel,
    onEditSave,
    onAddRequest,
    onSuggestQuestions,
    actionActive = false,
    selectedQuestionId,
    revealedQuestion,
    onStart,
    pending = false,
    startDisabled = false,
    questionLimit,
    addUnavailableReason,
    startUnavailableReason,
    error,
}: {
    questionTitles?: boolean;
    /** The first program is still to come: its place shows this work instead. */
    preparation?: ReactNode;
    /** A newer version waits for its reply; this one stays readable but can no longer be changed or started. */
    updateHeld?: boolean;
    collapsible?: boolean;
    startDisabled?: boolean;
    /** Most questions the program can hold; shown beside the count. */
    questionLimit?: number;
    /** Disables adding a question and explains why. */
    addUnavailableReason?: string;
    /** Disables Start before any attempt and states the next step. */
    startUnavailableReason?: string;
    title?: string;
    introduction?: ReactNode;
    scope?: string;
    composer?: ReactNode;
    questions: readonly StartFramingQuestion[];
    clarification?: ReactNode;
    chosenEvent?: string;
    onChooseEvent?: (id: string) => void;
    onTellWorkbench?: () => void;
    clarifiedQuestionId?: string;
    uncertainty?: FramingUncertainty;
    suppliedContext?: { question?: string; answer: string };
    onAdjustScope?: () => void;
    /** Opens the question's inline editor; the caller then supplies `editing`. */
    onEditRequest?: (question: StartFramingQuestion) => void;
    /** The question edited in place. The caller owns the draft so it survives recoverable failures. */
    editing?: {
        questionId: string;
        text: string;
        pending?: boolean;
        error?: string;
    };
    onEditChange?: (text: string) => void;
    onEditCancel?: () => void;
    onEditSave?: () => void;
    onAddRequest?: () => void;
    onSuggestQuestions?: () => void;
    actionActive?: boolean;
    /** Opens this question's details, such as after the caller saved it. */
    selectedQuestionId?: string;
    /** Opens the folded program on this question and moves focus to it; a new object repeats the request. */
    revealedQuestion?: { id: string };
    onStart?: () => void;
    pending?: boolean;
    error?: string;
}) {
    const summaryRef = useRef<HTMLElement>(null);
    const [reviewing, setReviewing] = useState(true);
    const editingQuestion = editing
        ? questions.find((q) => q.id === editing.questionId)
        : undefined;
    // An editing id outside the program is a question being added at the end of the list.
    const adding = editing && !editingQuestion ? editing : undefined;
    const needsInput =
        Boolean(clarification) || actionActive || Boolean(editing);
    useEffect(() => {
        if (needsInput) setReviewing(true);
    }, [needsInput]);
    // Folding the steps says nothing about the questions, so the first program always arrives open.
    const preparing = Boolean(preparation);
    const wasPreparing = useRef(preparing);
    useEffect(() => {
        if (wasPreparing.current && !preparing) setReviewing(true);
        wasPreparing.current = preparing;
    }, [preparing]);
    const limitNoteId = useId();
    const addButtonId = useId();
    const questionListId = useId();
    const previousClarification = useRef(Boolean(clarification));
    useEffect(() => {
        // Focus the open question's summary, or the first question row while every question is folded.
        if (previousClarification.current && !clarification)
            (
                summaryRef.current ??
                document.querySelector<HTMLElement>(
                    `[id^="${questionListId}-row-"]`,
                )
            )?.focus();
        previousClarification.current = Boolean(clarification);
    }, [clarification, questionListId]);
    const [selected, setSelected] = useState<string | null>(null);
    const [disclosures, setDisclosures] = useState<Record<string, boolean>>({});
    const modern = questionTitles || !!uncertainty;
    const current = editingQuestion ?? questions.find((q) => q.id === selected);
    const group = suppliedContext ? undefined : uncertainty;
    const dependent = new Set(
        group?.candidates.flatMap((c) => c.questions?.map((q) => q.id) ?? []),
    );
    const common = questions.filter((q) => !dependent.has(q.id));
    const shown = group
        ? [
              ...common,
              ...(chosenEvent
                  ? questions.filter((q) => dependent.has(q.id))
                  : []),
          ]
        : questions;
    const clarificationTarget =
        shown.find((q) => q.id === clarifiedQuestionId)?.id ??
        (shown.length === 1 ? shown[0]?.id : undefined);
    const [clarificationShown, setClarificationShown] = useState(false);
    const longClarification =
        (suppliedContext?.answer.length ?? 0) >
        CLAMPED_CLARIFICATION_CHARACTERS;
    const analystQuote = suppliedContext && (
        <section
            aria-label="Your clarification"
            className={styles.analystClarification}
            data-clamped={
                longClarification && !clarificationShown ? true : undefined
            }>
            <p>
                <span>You clarified:</span> <q>{suppliedContext.answer}</q>
            </p>
            {longClarification && (
                <Button
                    variant="link"
                    size="xs"
                    aria-expanded={clarificationShown}
                    onClick={() => setClarificationShown(!clarificationShown)}>
                    {clarificationShown ? "Show less" : "Show all"}
                </Button>
            )}
        </section>
    );
    const program = programSlots(
        questions,
        group && !chosenEvent ? group : undefined,
    );
    const logicalCount = program.count;
    const focusChoice = useRef(false);
    useEffect(() => {
        if (chosenEvent && focusChoice.current) {
            const id = group?.candidates.find((c) => c.id === chosenEvent)
                ?.questions?.[0]?.id;
            document
                .getElementById(
                    id
                        ? `${questionListId}-row-${id}`
                        : `${questionListId}-event`,
                )
                ?.focus();
            focusChoice.current = false;
        }
    }, [chosenEvent, group, questionListId]);
    const hasQuestions = questions.length > 0;
    const busy = pending || actionActive;
    const [fullQuestionId, setFullQuestionId] = useState<string>();
    const editorRef = useRef<HTMLTextAreaElement>(null);
    const editButtonRef = useRef<HTMLButtonElement>(null);
    const editorErrorId = useId();
    const editingId = editing?.questionId;
    const previousEditingId = useRef(editingId);
    // Entering an edit moves focus into the field; leaving it returns focus to the Edit command.
    useEffect(() => {
        const editor = editorRef.current;
        if (editingId && editor) {
            editor.focus();
            editor.setSelectionRange(editor.value.length, editor.value.length);
        } else if (previousEditingId.current) {
            // Titled questions remount their Edit command after an in-place edit; an empty program remounts Add.
            const trigger = editButtonRef.current;
            const remounted = document.getElementById(
                `${questionListId}-edit-${previousEditingId.current}`,
            );
            if (trigger?.isConnected) trigger.focus();
            else if (remounted) remounted.focus();
            else document.getElementById(addButtonId)?.focus();
        }
        previousEditingId.current = editingId;
    }, [editingId, addButtonId, questionListId]);
    const emptyProgram =
        collapsible &&
        Boolean(composer) &&
        !hasQuestions &&
        !clarification &&
        !actionActive &&
        !editing &&
        !error &&
        !preparation;
    const body = (
        <div className={styles.framingProposal}>
            {introduction && <p>{introduction}</p>}
            {clarification ?? (
                <>
                    {scope && !modern && (
                        <section
                            className={styles.framingScope}
                            aria-label="Proposed research scope">
                            <p>{scope}</p>
                            {onAdjustScope && (
                                <Button
                                    variant="ghost"
                                    onClick={onAdjustScope}
                                    disabled={busy}>
                                    Adjust scope
                                </Button>
                            )}
                        </section>
                    )}
                    {(hasQuestions || adding) && !actionActive ? (
                        <ol
                            className="chat-question-list"
                            aria-label="Framed questions">
                            {shown.map((q, index) => {
                                const open = modern
                                    ? editingQuestion?.id === q.id ||
                                      Boolean(disclosures[q.id])
                                    : q.id === current?.id;
                                const detailId = `${questionListId}-${q.id}`;
                                // A titled question is rewritten where its title stood, so the wording appears once.
                                if (
                                    modern &&
                                    editing &&
                                    editingQuestion?.id === q.id
                                )
                                    return (
                                        <li key={q.id} data-open>
                                            <div className={styles.newQuestion}>
                                                <span
                                                    className="chat-question-number"
                                                    aria-hidden>
                                                    {`Q${index + 1}`}
                                                </span>
                                                <div
                                                    className={
                                                        styles.questionEditing
                                                    }>
                                                    <QuestionEditor
                                                        ref={editorRef}
                                                        editing={editing}
                                                        original={q.text}
                                                        errorId={editorErrorId}
                                                        onChange={onEditChange}
                                                        onCancel={onEditCancel}
                                                        onSave={onEditSave}
                                                    />
                                                    {q.rationale && (
                                                        <p className="chat-question-rationale">
                                                            {q.rationale}
                                                        </p>
                                                    )}
                                                </div>
                                            </div>
                                            {q.id === clarificationTarget &&
                                                analystQuote}
                                        </li>
                                    );
                                return (
                                    <li
                                        key={q.id}
                                        data-chosen={
                                            chosenEvent && dependent.has(q.id)
                                                ? true
                                                : undefined
                                        }
                                        data-open={open || undefined}>
                                        <button
                                            type="button"
                                            id={`${questionListId}-row-${q.id}`}
                                            className="chat-question-row"
                                            aria-expanded={open}
                                            aria-controls={
                                                open ? detailId : undefined
                                            }
                                            disabled={busy || Boolean(editing)}
                                            onClick={() =>
                                                modern
                                                    ? setDisclosures(
                                                          (prev) => ({
                                                              ...prev,
                                                              [q.id]: !open,
                                                          }),
                                                      )
                                                    : setSelected(
                                                          open ? null : q.id,
                                                      )
                                            }>
                                            <span className="chat-question-number">
                                                {modern
                                                    ? `Q${index + 1}`
                                                    : index + 1}
                                            </span>{" "}
                                            <span
                                                className={
                                                    modern
                                                        ? styles.questionTitle
                                                        : "chat-question-label"
                                                }>
                                                {modern
                                                    ? q.text
                                                    : (q.shortLabel ?? q.label)}
                                            </span>
                                            <Icon
                                                iconNode={ArrowRight01Icon}
                                                size={14}
                                            />
                                        </button>
                                        {open && (
                                            <section
                                                id={detailId}
                                                ref={summaryRef}
                                                tabIndex={-1}
                                                className="chat-focused-question"
                                                data-full={
                                                    modern ||
                                                    fullQuestionId === q.id ||
                                                    undefined
                                                }
                                                aria-label="Framing summary">
                                                {editing &&
                                                editingQuestion?.id === q.id ? (
                                                    <QuestionEditor
                                                        ref={editorRef}
                                                        editing={editing}
                                                        original={q.text}
                                                        errorId={editorErrorId}
                                                        onChange={onEditChange}
                                                        onCancel={onEditCancel}
                                                        onSave={onEditSave}
                                                    />
                                                ) : (
                                                    <>
                                                        {!modern && (
                                                            <h3>{q.text}</h3>
                                                        )}
                                                        {q.rationale && (
                                                            <p className="chat-question-rationale">
                                                                {q.rationale}
                                                            </p>
                                                        )}
                                                    </>
                                                )}
                                                <div className="chat-question-detail-actions">
                                                    {/* Narrow screens clamp the wording; this restores it with the rationale. */}
                                                    {!modern &&
                                                        (q.rationale ||
                                                            q.text.length >
                                                                CLAMPED_QUESTION_CHARACTERS) && (
                                                            <Button
                                                                variant="ghost"
                                                                size="sm"
                                                                className="chat-question-more"
                                                                hidden={
                                                                    editingQuestion?.id ===
                                                                    q.id
                                                                }
                                                                aria-expanded={
                                                                    fullQuestionId ===
                                                                    q.id
                                                                }
                                                                onClick={() =>
                                                                    setFullQuestionId(
                                                                        fullQuestionId ===
                                                                            q.id
                                                                            ? undefined
                                                                            : q.id,
                                                                    )
                                                                }>
                                                                {fullQuestionId ===
                                                                q.id
                                                                    ? "Show less"
                                                                    : "Read more"}
                                                            </Button>
                                                        )}
                                                    {onEditRequest && (
                                                        <Button
                                                            variant="outline"
                                                            size="sm"
                                                            id={`${questionListId}-edit-${q.id}`}
                                                            className="chat-question-edit"
                                                            hidden={
                                                                editingQuestion?.id ===
                                                                q.id
                                                            }
                                                            disabled={
                                                                busy ||
                                                                updateHeld
                                                            }
                                                            onClick={(
                                                                event,
                                                            ) => {
                                                                editButtonRef.current =
                                                                    event.currentTarget;
                                                                onEditRequest(
                                                                    q,
                                                                );
                                                            }}>
                                                            <Icon
                                                                iconNode={
                                                                    PencilEdit01Icon
                                                                }
                                                                size={15}
                                                            />
                                                            Edit question
                                                        </Button>
                                                    )}
                                                </div>
                                            </section>
                                        )}
                                        {chosenEvent && dependent.has(q.id) && (
                                            <span className="sr-only">
                                                Changed
                                            </span>
                                        )}
                                        {q.id === clarificationTarget &&
                                            analystQuote}
                                    </li>
                                );
                            })}
                        </ol>
                    ) : !hasQuestions && !actionActive && !adding ? (
                        <Empty className="flex-none items-start gap-0 rounded-none px-3.5 py-3 text-left">
                            <EmptyHeader className="max-w-none items-start gap-1">
                                <EmptyTitle className="text-[13px]/[18px]">
                                    No framed questions yet
                                </EmptyTitle>
                                <EmptyDescription className="text-xs/relaxed">
                                    {composer && onAddRequest
                                        ? "Refine the framing below, or add a question."
                                        : onAddRequest
                                          ? "Add a question to complete the research program."
                                          : "This program has no framed questions."}
                                </EmptyDescription>
                            </EmptyHeader>
                        </Empty>
                    ) : null}
                    {!clarificationTarget && analystQuote}
                    {group && !actionActive && (
                        <div tabIndex={-1} id={`${questionListId}-event`}>
                            <EventQuestions
                                key={JSON.stringify([
                                    chosenEvent,
                                    group.eventPhrase,
                                    group.candidates.map((c) => c.id),
                                ])}
                                uncertainty={group}
                                count={program.slots.length}
                                chosen={chosenEvent}
                                disabled={busy || updateHeld}
                                onTell={onTellWorkbench}
                                onChoose={
                                    onChooseEvent &&
                                    ((id) => {
                                        focusChoice.current = true;
                                        onChooseEvent(id);
                                    })
                                }
                            />
                        </div>
                    )}
                    {adding && !actionActive && (
                        <ol
                            className="chat-question-list"
                            aria-label="New framed question"
                            start={logicalCount + 1}>
                            <li className={styles.newQuestion}>
                                <span
                                    className="chat-question-number"
                                    aria-hidden>
                                    {modern
                                        ? `Q${logicalCount + 1}`
                                        : logicalCount + 1}
                                </span>
                                <QuestionEditor
                                    ref={editorRef}
                                    editing={adding}
                                    errorId={editorErrorId}
                                    onChange={onEditChange}
                                    onCancel={onEditCancel}
                                    onSave={onEditSave}
                                />
                            </li>
                        </ol>
                    )}
                    {error && <p role="alert">{error}</p>}
                </>
            )}
        </div>
    );
    // Adding and suggesting share one reason; the command stays reachable so the reason can be read.
    const addBlockedReason =
        (updateHeld ? PROGRAM_UPDATE_HELD_COPY : undefined) ??
        addUnavailableReason ??
        (editing
            ? QUESTION_EDIT_OPEN_COPY
            : busy
              ? QUESTION_SAVE_PENDING_COPY
              : undefined);
    const suggestQuestions = onSuggestQuestions &&
        (questionLimit === undefined || logicalCount < questionLimit) && (
            <ProgramCommand
                label="Suggest framed questions"
                unavailable={addBlockedReason}
                onClick={onSuggestQuestions}>
                <Icon iconNode={AiChat02Icon} size={16} />
                <span className={hasQuestions ? "hidden sm:inline" : undefined}>
                    Suggest questions
                </span>
            </ProgramCommand>
        );
    const footer = !emptyProgram &&
        !preparation &&
        !clarification &&
        (onStart || onAddRequest) && (
            <div
                hidden={actionActive}
                className={styles.framingLaunch}
                data-empty-program={!hasQuestions || undefined}>
                <div
                    hidden={
                        actionActive ||
                        (collapsible && !reviewing && hasQuestions)
                    }
                    className="chat-question-actions"
                    data-labeled-actions={!hasQuestions || undefined}>
                    {onAddRequest && (
                        <ProgramCommand
                            id={addButtonId}
                            label="Add framed question"
                            unavailable={addBlockedReason}
                            onClick={(event) => {
                                editButtonRef.current = event.currentTarget;
                                onAddRequest();
                            }}>
                            <Icon iconNode={PlusSignIcon} size={16} />
                            <span
                                className={
                                    hasQuestions
                                        ? "hidden sm:inline"
                                        : undefined
                                }>
                                Add question
                            </span>
                        </ProgramCommand>
                    )}
                    {suggestQuestions}
                </div>
                {startUnavailableReason ? (
                    <p
                        id={limitNoteId}
                        className={styles.framingLimitNote}
                        data-pending-footer-note>
                        {startUnavailableReason}
                    </p>
                ) : (
                    // The header already says the program is updating; only a screen reader needs it again here.
                    <p id={limitNoteId} className="sr-only">
                        {updateHeld
                            ? PROGRAM_UPDATE_HELD_COPY
                            : "Research starts only when you choose."}
                    </p>
                )}
                {onStart && (
                    <Button
                        variant="launch"
                        aria-describedby={
                            startUnavailableReason || updateHeld
                                ? limitNoteId
                                : undefined
                        }
                        disabled={
                            busy ||
                            startDisabled ||
                            Boolean(editing) ||
                            updateHeld ||
                            Boolean(startUnavailableReason)
                        }
                        onClick={onStart}>
                        Start research
                        <Icon iconNode={ArrowRight01Icon} size={17} />
                    </Button>
                )}
            </div>
        );
    useEffect(() => {
        if (selectedQuestionId) {
            setSelected(selectedQuestionId);
            setDisclosures((prev) => ({ ...prev, [selectedQuestionId]: true }));
        }
    }, [selectedQuestionId]);
    useEffect(() => {
        if (!revealedQuestion) return;
        const { id } = revealedQuestion;
        setReviewing(true);
        setSelected(id);
        setDisclosures((prev) => ({ ...prev, [id]: true }));
        const frame = requestAnimationFrame(() => {
            const row = document.getElementById(`${questionListId}-row-${id}`);
            row?.scrollIntoView?.({ block: "nearest" });
            row?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
    }, [revealedQuestion, questionListId]);
    return (
        <section aria-label={title ?? "Proposed framing"}>
            {collapsible ? (
                <ConversationPendingPanel
                    open={reviewing}
                    onOpenChange={setReviewing}
                    title={
                        clarification
                            ? "Clarify the scope"
                            : preparation
                              ? "Research program"
                              : (title ?? "Proposed research program")
                    }
                    summary={
                        clarification ? (
                            "Research boundary"
                        ) : preparation ? (
                            // Open, the steps say it themselves.
                            reviewing ? null : (
                                "In preparation"
                            )
                        ) : emptyProgram ? (
                            "No questions yet"
                        ) : (
                            <>
                                <ProgramCount
                                    count={logicalCount}
                                    limit={questionLimit}
                                />
                                {updateHeld && (
                                    <span className={styles.programUpdating}>
                                        <span> · </span>
                                        Updating
                                    </span>
                                )}
                            </>
                        )
                    }
                    toggleLabels={
                        clarification
                            ? undefined
                            : preparation
                              ? { open: "Hide steps", closed: "Show steps" }
                              : {
                                    open: "Hide questions",
                                    closed: "Show questions",
                                }
                    }
                    headerAction={
                        emptyProgram && onAddRequest ? (
                            <div className="ml-auto flex flex-wrap items-center justify-end max-sm:col-span-2 max-sm:row-start-3 max-sm:ml-0 max-sm:justify-start">
                                <ProgramCommand
                                    id={addButtonId}
                                    label="Add framed question"
                                    unavailable={addBlockedReason}
                                    onClick={(event) => {
                                        editButtonRef.current =
                                            event.currentTarget;
                                        onAddRequest();
                                    }}>
                                    <Icon iconNode={PlusSignIcon} size={16} />
                                    <span className="hidden sm:inline">
                                        Add question
                                    </span>
                                    <span className="sm:hidden">Add</span>
                                </ProgramCommand>
                                {suggestQuestions}
                            </div>
                        ) : undefined
                    }
                    footer={footer}
                    composer={composer}
                    composerInset={Boolean(clarification)}>
                    {preparation && !clarification
                        ? preparation
                        : emptyProgram
                          ? null
                          : body}
                </ConversationPendingPanel>
            ) : (
                <>
                    {body}
                    {footer}
                    {composer}
                </>
            )}
        </section>
    );
}
/**
 * Edits one framed question in its row. Without `original`, the row is a new
 * question added to the program; the caller owns the draft and its save.
 */
/**
 * A program command that stays focusable while unavailable, so pointer, keyboard and touch users can read why:
 * hovering or tapping it opens the reason, and assistive technology reads it as the description.
 */
function ProgramCommand({
    id,
    label,
    unavailable,
    onClick,
    children,
}: {
    id?: string;
    label: string;
    /** Why the command cannot run now; leave undefined when it is available. */
    unavailable?: string;
    onClick: (event: MouseEvent<HTMLButtonElement>) => void;
    children: ReactNode;
}) {
    const noteId = useId();
    const command = (
        <Button
            variant="ghost"
            size="sm"
            id={id}
            aria-label={label}
            aria-disabled={unavailable ? true : undefined}
            aria-describedby={unavailable ? noteId : undefined}
            className="aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
            onClick={unavailable ? undefined : onClick}>
            {children}
        </Button>
    );
    if (!unavailable) return command;
    return (
        <>
            <HelpTip trigger={command}>{unavailable}</HelpTip>
            <span id={noteId} className="sr-only">
                {unavailable}
            </span>
        </>
    );
}

function QuestionEditor({
    ref,
    editing,
    original,
    errorId,
    onChange,
    onCancel,
    onSave,
}: {
    ref: Ref<HTMLTextAreaElement>;
    editing: { text: string; pending?: boolean; error?: string };
    original?: string;
    errorId: string;
    onChange?: (text: string) => void;
    onCancel?: () => void;
    onSave?: () => void;
}) {
    const text = editing.text.trim();
    const submitLabel =
        original === undefined ? "Add question" : "Save question";
    return (
        <form
            className="chat-question-editor"
            onSubmit={(event) => {
                event.preventDefault();
                onSave?.();
            }}>
            <Textarea
                ref={ref}
                rows={1}
                aria-label={
                    original === undefined
                        ? "New framed question"
                        : "Edit framed question"
                }
                placeholder={
                    original === undefined
                        ? "What would you like to investigate?"
                        : undefined
                }
                value={editing.text}
                disabled={editing.pending}
                aria-invalid={editing.error ? true : undefined}
                aria-describedby={editing.error ? errorId : undefined}
                onChange={(event) => onChange?.(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        event.preventDefault();
                        onCancel?.();
                    } else if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                    ) {
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                    }
                }}
            />
            {editing.error && (
                <p id={errorId} role="alert">
                    {editing.error}
                </p>
            )}
            <div className="chat-question-editor-actions">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    title="Cancel (Esc)"
                    onClick={onCancel}>
                    Cancel
                </Button>
                <Button
                    type="submit"
                    variant="default"
                    size="sm"
                    title={`${submitLabel} (Enter)`}
                    disabled={editing.pending || !text || text === original}>
                    {submitLabel}
                </Button>
            </div>
        </form>
    );
}
/** Source progress labels and numbers are supplied by the execution owner. */
export function StartSourceCounts({
    counts,
}: {
    counts: readonly { value: number; label: string; highlight?: boolean }[];
}) {
    return (
        <div className={styles.counts}>
            {counts.map((count) => (
                <div key={count.label}>
                    {/* A changed count rolls to its new value; the first render appears without motion. */}
                    <div className={styles.countValue}>
                        <AnimatePresence initial={false} mode="popLayout">
                            <motion.b
                                key={count.value}
                                className={
                                    count.highlight
                                        ? styles.highlight
                                        : undefined
                                }
                                initial={{ opacity: 0, y: "60%" }}
                                animate={{
                                    opacity: 1,
                                    y: 0,
                                    transition: listTransition,
                                }}
                                exit={{
                                    opacity: 0,
                                    y: "-60%",
                                    transition: listExitTransition,
                                }}>
                                {count.value}
                            </motion.b>
                        </AnimatePresence>
                    </div>
                    <span>{count.label}</span>
                </div>
            ))}
        </div>
    );
}
export function StartSourceStages({
    completedPercent,
    activePercent = 0,
    running = false,
}: {
    completedPercent: number;
    activePercent?: number;
    running?: boolean;
}) {
    return (
        <div className={styles.stageProgress}>
            <div className={styles.stageTrack} aria-hidden="true">
                <span style={{ width: `${completedPercent}%` }} />
                <span
                    className={
                        running ? `wb-sweep ${styles.stageSweep}` : undefined
                    }
                    style={{ width: `${activePercent}%` }}
                />
            </div>
            <div className={styles.stageLabels}>
                <span>Collect</span>
                <span>Read and check</span>
                <span>Organize</span>
            </div>
        </div>
    );
}
function SourcesStateGlyph({ mark }: { mark: SourcesStateMark }) {
    if (mark === "live")
        return <span className={cn("wb-live", styles.liveDot)} />;
    return <WorkbenchIcon name={mark} size={14} strokeWidth={2} />;
}

/**
 * The dossier's framed scope and where it stands. The scope clamps to two lines;
 * Read framing opens the full scope and its questions in a dialog that morphs
 * from the control, so the stage stays where it was. The stepper keeps every
 * stage readable and scrolls the current one into view on narrow panels.
 */
export function StageOverview({
    question,
    scope,
    questions = [],
    uncertainty,
    stages,
}: {
    question: string;
    scope: string;
    questions?: readonly StartFramingQuestion[];
    uncertainty?: FramingUncertainty;
    stages: readonly DossierStage[];
}) {
    const stepperRef = useRef<HTMLOListElement>(null);
    const program = programSlots(questions, uncertainty);
    const current = stages.find((stage) => stage.state === "current")?.key;
    useEffect(() => {
        const list = stepperRef.current;
        const step = current
            ? list?.querySelector<HTMLElement>(`[data-stage="${current}"]`)
            : null;
        if (!list || !step || list.scrollWidth <= list.clientWidth) return;
        list.scrollLeft =
            step.offsetLeft - (list.clientWidth - step.offsetWidth) / 2;
    }, [current]);
    return (
        <section className={styles.stageOverview} aria-label="Dossier stage">
            <h1 className={styles.stageQuestion}>{question}</h1>
            <div className={styles.stageMeta}>
                <span className={styles.stageLinks}>
                    {program.count > 0 && (
                        <span>{`${program.count} ${program.count === 1 ? "question" : "questions"}`}</span>
                    )}
                    <FramingDialog
                        scope={scope}
                        questions={questions}
                        uncertainty={uncertainty}
                    />
                </span>
                <ol
                    ref={stepperRef}
                    className={styles.stepper}
                    aria-label="Dossier stages">
                    {stages.map((stage) => (
                        <li
                            key={stage.key}
                            data-stage={stage.key}
                            data-state={stage.state}
                            aria-current={
                                stage.state === "current" ? "step" : undefined
                            }>
                            <span
                                className={styles.stepMark}
                                aria-hidden="true">
                                {stage.state === "done" && (
                                    <WorkbenchIcon
                                        name="check"
                                        size={10}
                                        strokeWidth={2.4}
                                    />
                                )}
                            </span>
                            <span>{stage.label}</span>
                            {stage.state === "unavailable" && (
                                <span className="sr-only">
                                    , not available yet
                                </span>
                            )}
                        </li>
                    ))}
                </ol>
            </div>
        </section>
    );
}

/** The accepted framing in full, read without leaving the stage panel. */
function FramingDialog({
    uncertainty,
    scope,
    questions,
}: {
    scope: string;
    uncertainty?: FramingUncertainty;
    questions: readonly StartFramingQuestion[];
}) {
    const program = programSlots(questions, uncertainty);
    return (
        <LinearDialog>
            <LinearDialogTrigger className={styles.framingTrigger}>
                Read framing
            </LinearDialogTrigger>
            <LinearDialogContainer className={styles.framingPosition}>
                <LinearDialogContent className={styles.framingDialog}>
                    <div className={styles.framingTop}>
                        <LinearDialogTitle className={styles.framingTitle}>
                            Research framing
                        </LinearDialogTitle>
                        <LinearDialogClose
                            className={styles.framingClose}
                            aria-label="Close framing">
                            <Icon iconNode={Cancel01Icon} size={16} />
                        </LinearDialogClose>
                    </div>
                    <div className={styles.framingBody}>
                        <section aria-label="Scope">
                            <h3 className="wb-label">Scope</h3>
                            <p>{scope}</p>
                        </section>
                        {uncertainty && (
                            <UnresolvedEvent uncertainty={uncertainty} />
                        )}
                        {program.count > 0 && (
                            <section aria-label="Framed questions">
                                <h3 className="wb-label">
                                    {`${program.count} ${program.count === 1 ? "question" : "questions"}`}
                                </h3>
                                <ol className={styles.framingQuestions}>
                                    {program.common.map((item, index) => (
                                        <li key={item.id}>
                                            <span
                                                className={
                                                    styles.framingQuestionLabel
                                                }>
                                                {`Q${index + 1}`}
                                            </span>
                                            <span>
                                                {item.shortLabel && (
                                                    <b>{item.shortLabel}</b>
                                                )}
                                                <span>{item.text}</span>
                                            </span>
                                        </li>
                                    ))}
                                    {program.slots.map((slot, index) => (
                                        <li key={slot.versions[0]?.question.id}>
                                            <span
                                                className={
                                                    styles.framingQuestionLabel
                                                }>
                                                {`Q${program.common.length + index + 1}`}
                                            </span>
                                            <span>
                                                <span>{`Depends on “${slot.eventPhrase}”`}</span>
                                                <ul
                                                    className={
                                                        styles.framingVersions
                                                    }>
                                                    {slot.versions.map(
                                                        ({
                                                            event,
                                                            question,
                                                        }) => (
                                                            <li
                                                                key={
                                                                    question.id
                                                                }>
                                                                <b>{event}</b>
                                                                <span>
                                                                    {
                                                                        question.text
                                                                    }
                                                                </span>
                                                            </li>
                                                        ),
                                                    )}
                                                </ul>
                                            </span>
                                        </li>
                                    ))}
                                </ol>
                            </section>
                        )}
                    </div>
                </LinearDialogContent>
            </LinearDialogContainer>
        </LinearDialog>
    );
}

export function StartSourcesHeader({
    label,
    title,
    description,
    attribution,
    actions,
    detail,
    mark = "live",
    tone = "accent",
}: {
    /** The stage state, shown as one pill beside the stage title. */
    label?: string;
    /** The stage name. */
    title: string;
    /** Status summary or explanation shown directly under the title. */
    description?: ReactNode;
    /** Who produced the stage's work, after its explanation. */
    attribution?: ReactNode;
    /** Stage controls such as pause, resume, a pending decision or settlement. */
    actions?: ReactNode;
    detail?: string;
    mark?: SourcesStateMark;
    tone?: SourcesStateTone;
}) {
    return (
        <div className={styles.sourceHeading}>
            {/* A persisted state change hands over its label, glyph and copy together; the first render appears without motion. */}
            <AnimatePresence initial={false} mode="wait">
                <motion.div
                    key={`${mark}:${title}`}
                    className={styles.sourceTitles}
                    data-tone={tone}
                    initial={{ opacity: 0, y: 6, filter: "blur(2px)" }}
                    animate={{
                        opacity: 1,
                        y: 0,
                        filter: "blur(0px)",
                        transition: listTransition,
                    }}
                    exit={{
                        opacity: 0,
                        y: -4,
                        filter: "blur(2px)",
                        transition: listExitTransition,
                    }}>
                    <div className={styles.sourceTitleRow}>
                        <h2>{title}</h2>
                        {label && (
                            <span className={styles.stateLabel}>
                                <SourcesStateGlyph mark={mark} />
                                <span>{label}</span>
                            </span>
                        )}
                    </div>
                    {description && (
                        <p className={styles.sourceDescription} role="status">
                            {description}
                        </p>
                    )}
                    {attribution}
                </motion.div>
            </AnimatePresence>
            {(actions || detail) && (
                <div className={styles.openProgress}>
                    {actions && (
                        <div className={styles.sourceActions}>{actions}</div>
                    )}
                    {detail && <span>{detail}</span>}
                </div>
            )}
        </div>
    );
}

export {
    CompanyMandatePanel,
    StartAngleSuggestions,
    StartEntryScreen,
    StartShowcaseCard,
} from "./start-entry-screens";
