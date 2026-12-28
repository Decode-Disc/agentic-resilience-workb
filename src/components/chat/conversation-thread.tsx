// Project composition around assistant-ui conversation behavior.
"use client";

import {
    type AssistantRuntime,
    AssistantRuntimeProvider,
    ThreadPrimitive,
    useAuiState,
} from "@assistant-ui/react";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { useReducedMotion } from "motion/react";
import {
    type ComponentProps,
    createContext,
    type ReactNode,
    type RefObject,
    useCallback,
    useContext,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const CONVERSATION_THREAD_VARIANTS = [
    "chat",
    "document",
    "compact",
] as const;
export type ConversationThreadVariant =
    (typeof CONVERSATION_THREAD_VARIANTS)[number];
export type ConversationThreadProps = ComponentProps<"section"> & {
    variant?: ConversationThreadVariant;
    /** Opt into an anchored dock and reserve its measured height in the log. */
    dockLayout?: "centered" | "inset";
    runtime: AssistantRuntime;
    header?: ReactNode;
    visible?: boolean;
};

/** A reply held at its start; `placed` once the thread has been moved there. */
type HeldReply = { messageId: string; placed: boolean };
type ThreadContext = {
    variant: ConversationThreadVariant;
    visible: boolean;
    /** The reply being read from its start, until the reader moves the thread. */
    readingFrom: RefObject<HeldReply | null>;
    /** Whether the last settled layout showed the end, so an arriving reply sees where the reader was before it. */
    atEnd: RefObject<boolean>;
};
const Context = createContext<ThreadContext | null>(null);
/** Portal content follows the visibility of a kept-mounted conversation. */
export function useConversationVisible() {
    return useContext(Context)?.visible ?? true;
}
const SCROLL_END_TOLERANCE_PX = 40;
const SCROLL_JUMP_REVEAL_DELAY_MS = 150;
/** Leaves the line that summarizes a reply's work visible above its first sentence. */
const REPLY_START_OFFSET_PX = 48;
const READER_GESTURES = [
    "wheel",
    "touchstart",
    "pointerdown",
    "keydown",
] as const;

function isAwayFromEnd(viewport: HTMLElement) {
    return (
        viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop >
        SCROLL_END_TOLERANCE_PX
    );
}

/** How far the reply being read sits below its reading position; negative once the thread is scrolled past it. */
function distanceToReadingPosition(
    viewport: HTMLElement,
    held: HeldReply | null,
) {
    const reply =
        held &&
        viewport.querySelector(
            `[data-message-id="${CSS.escape(held.messageId)}"]`,
        );
    return reply
        ? reply.getBoundingClientRect().top -
              viewport.getBoundingClientRect().top -
              REPLY_START_OFFSET_PX
        : null;
}

/** Moves to the start of the reply being read, or as near as its length allows; without one, to the end. */
function restoreReadingPosition(viewport: HTMLElement, held: HeldReply | null) {
    const distance = distanceToReadingPosition(viewport, held);
    if (held && distance !== null) held.placed = true;
    viewport.scrollTop =
        distance === null
            ? viewport.scrollHeight
            : viewport.scrollTop + distance;
}
function useThread(part: string) {
    const context = useContext(Context);
    if (!context)
        throw new Error(`${part} must be used within ConversationThread`);
    return context;
}

/** A conversation column with a scrollable log and a separately anchored composer. */
export function ConversationThread({
    variant = "chat",
    dockLayout,
    runtime,
    header,
    visible = true,
    children,
    className,
    ...props
}: ConversationThreadProps) {
    const readingFrom = useRef<HeldReply | null>(null);
    const atEnd = useRef(true);
    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <TooltipProvider>
                <Context.Provider
                    value={{ variant, visible, readingFrom, atEnd }}>
                    <section
                        aria-label="Conversation"
                        data-slot="conversation-thread"
                        data-variant={variant}
                        data-dock-layout={dockLayout}
                        className={cn(
                            "relative box-border @container flex min-h-0 flex-1 flex-col min-w-0 text-[13px]/[18px] text-foreground",
                            className,
                        )}
                        {...props}>
                        {header}
                        <div
                            data-slot="conversation-thread-body"
                            className={cn(
                                "flex min-h-0 flex-1 flex-col",
                                variant === "compact" ? "gap-3" : "gap-4",
                            )}>
                            {children}
                        </div>
                    </section>
                </Context.Provider>
            </TooltipProvider>
        </AssistantRuntimeProvider>
    );
}

/** Measures the composer and its pending artifact so the transcript can leave room for both. Positioning belongs to the consumer. */
export function ConversationThreadDock({
    className,
    ...props
}: ComponentProps<"div">) {
    const { readingFrom, atEnd } = useThread("ConversationThreadDock");
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const dock = ref.current;
        const host = dock?.closest<HTMLElement>(
            '[data-slot="conversation-thread"]',
        );
        if (!dock || !host) return;
        const measure = () => {
            const viewport = host.querySelector<HTMLElement>(
                '[data-slot="conversation-thread-log"]',
            );
            const following = viewport && !isAwayFromEnd(viewport);
            host.style.setProperty(
                "--conversation-dock-height",
                `${dock.getBoundingClientRect().height}px`,
            );
            // Padding changes do not resize the observed transcript; preserve its anchor here.
            if (following)
                restoreReadingPosition(viewport, readingFrom.current);
            if (viewport) atEnd.current = !isAwayFromEnd(viewport);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(dock);
        return () => {
            observer.disconnect();
            host.style.removeProperty("--conversation-dock-height");
        };
    }, [readingFrom, atEnd]);
    return (
        <div
            {...props}
            ref={ref}
            className={className}
            data-slot="conversation-thread-dock"
        />
    );
}

/** Follows growing replies until the reader scrolls away; an explicit control returns to the latest reply. */
export function ConversationThreadLog({
    className,
    children,
    scrollToBottomOnInitialize = true,
    respondingAgent,
    arrivingReplyId,
    autoScroll,
    ...props
}: Omit<ComponentProps<"div">, "ref"> &
    Pick<
        ComponentProps<typeof ThreadPrimitive.Viewport>,
        "scrollToBottomOnInitialize" | "autoScroll"
    > & {
        /** Display name of the agent answering in this thread; the end control says when it is still responding. */
        respondingAgent?: string;
        /**
         * A reply to read from its start rather than followed to its end. It applies when the id is set, only if the
         * reader was at the end, and lasts until they move the thread or start another reply.
         */
        arrivingReplyId?: string;
    }) {
    const responding = useAuiState((s) => s.thread.isRunning);
    const activityId = useId();
    const { variant, readingFrom, atEnd } = useThread("ConversationThreadLog");
    const reduceMotion = useReducedMotion();
    const viewportRef = useRef<HTMLDivElement>(null);
    const [showJump, setShowJump] = useState(false);
    const [reading, setReading] = useState(false);
    const readFrom = useCallback(
        (messageId: string | null) => {
            readingFrom.current = messageId
                ? { messageId, placed: false }
                : null;
            setReading(messageId !== null);
        },
        [readingFrom],
    );
    useLayoutEffect(() => {
        if (arrivingReplyId) readFrom(atEnd.current ? arrivingReplyId : null);
    }, [arrivingReplyId, readFrom, atEnd]);
    useLayoutEffect(() => {
        if (!responding || !readingFrom.current || !viewportRef.current) return;
        // The reader answered from here: show their message and the reply that starts.
        readFrom(null);
        restoreReadingPosition(viewportRef.current, null);
    }, [responding, readingFrom, readFrom]);
    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        const content = viewport?.firstElementChild;
        if (!viewport || !content) return;
        let revealTimeout: ReturnType<typeof setTimeout> | undefined;
        let revealed = false;
        const measure = () => {
            atEnd.current = !isAwayFromEnd(viewport);
            if (atEnd.current) {
                clearTimeout(revealTimeout);
                revealTimeout = undefined;
                revealed = false;
                setShowJump(false);
            } else if (!revealed && revealTimeout === undefined) {
                revealTimeout = setTimeout(() => {
                    revealTimeout = undefined;
                    if (!isAwayFromEnd(viewport)) return;
                    revealed = true;
                    setShowJump(true);
                }, SCROLL_JUMP_REVEAL_DELAY_MS);
            }
        };
        const release = () => readFrom(null);
        const onScroll = () => {
            const held = readingFrom.current;
            // Restoring never goes past the reading position, so something else moved the thread, with or without a gesture.
            if (
                held?.placed &&
                (distanceToReadingPosition(viewport, held) ?? 0) < -1
            )
                release();
            measure();
        };
        viewport.addEventListener("scroll", onScroll, { passive: true });
        for (const gesture of READER_GESTURES)
            viewport.addEventListener(gesture, release, { passive: true });
        const observer = new ResizeObserver(() => {
            if (readingFrom.current)
                restoreReadingPosition(viewport, readingFrom.current);
            measure();
        });
        observer.observe(viewport);
        observer.observe(content);
        measure();
        return () => {
            clearTimeout(revealTimeout);
            viewport.removeEventListener("scroll", onScroll);
            for (const gesture of READER_GESTURES)
                viewport.removeEventListener(gesture, release);
            observer.disconnect();
        };
    }, [readingFrom, readFrom, atEnd]);
    return (
        <ThreadPrimitive.ViewportProvider>
            <div
                data-slot="conversation-scroll"
                className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                <ThreadPrimitive.Viewport
                    {...props}
                    ref={viewportRef}
                    render={<section />}
                    aria-label="Conversation scroll area"
                    tabIndex={0}
                    data-slot="conversation-thread-log"
                    // Following the end would pull the reader away from the start of the reply.
                    autoScroll={reading ? false : autoScroll}
                    scrollToBottomOnRunStart={false}
                    scrollToBottomOnInitialize={scrollToBottomOnInitialize}
                    className={cn(
                        "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain",
                        className,
                    )}>
                    <div data-slot="conversation-scroll-content">
                        <div
                            role="log"
                            aria-live="polite"
                            aria-relevant="additions"
                            aria-label="Conversation"
                            data-slot="conversation-thread-content"
                            className={cn(
                                "flex min-w-0 flex-col",
                                variant === "compact"
                                    ? "gap-3 px-0.5 py-1"
                                    : "gap-5 px-1 pt-1 pb-2",
                            )}>
                            {children}
                        </div>
                    </div>
                </ThreadPrimitive.Viewport>
                {showJump && (
                    <ThreadPrimitive.ScrollToBottom
                        render={<Button variant="ghost" size="xs" />}
                        data-slot="conversation-jump-to-latest"
                        aria-label="Scroll to end"
                        aria-describedby={
                            responding && respondingAgent
                                ? activityId
                                : undefined
                        }
                        onClick={() => readFrom(null)}
                        behavior={reduceMotion ? "instant" : "smooth"}
                        className="absolute left-1/2 -translate-x-1/2 rounded-full disabled:hidden border! border-primary"
                        style={{
                            bottom: "calc(var(--conversation-dock-height, 0px) + var(--conversation-dock-bottom, 0px) + var(--conversation-jump-gap, 25px))",
                        }}>
                        {responding && respondingAgent ? (
                            <>
                                <span
                                    aria-hidden
                                    data-slot="conversation-jump-activity"
                                />
                                <span id={activityId}>
                                    {respondingAgent} is responding
                                </span>
                                <Icon iconNode={ArrowDown01Icon} size={12} />
                            </>
                        ) : (
                            <>
                                <Icon iconNode={ArrowDown01Icon} size={12} />
                                <span>Scroll to end</span>
                            </>
                        )}
                    </ThreadPrimitive.ScrollToBottom>
                )}
            </div>
        </ThreadPrimitive.ViewportProvider>
    );
}
