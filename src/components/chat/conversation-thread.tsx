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

type ThreadContext = { variant: ConversationThreadVariant; visible: boolean };
const Context = createContext<ThreadContext | null>(null);
/** Portal content follows the visibility of a kept-mounted conversation. */
export function useConversationVisible() {
    return useContext(Context)?.visible ?? true;
}
const SCROLL_END_TOLERANCE_PX = 40;
const SCROLL_JUMP_REVEAL_DELAY_MS = 150;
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
    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <TooltipProvider>
                <Context.Provider value={{ variant, visible }}>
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
    useThread("ConversationThreadDock");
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
            const following =
                viewport &&
                viewport.scrollHeight -
                    viewport.clientHeight -
                    viewport.scrollTop <=
                    SCROLL_END_TOLERANCE_PX;
            host.style.setProperty(
                "--conversation-dock-height",
                `${dock.getBoundingClientRect().height}px`,
            );
            // Padding changes do not resize the observed transcript; preserve its end anchor here.
            if (following) viewport.scrollTop = viewport.scrollHeight;
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(dock);
        return () => {
            observer.disconnect();
            host.style.removeProperty("--conversation-dock-height");
        };
    }, []);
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
    ...props
}: Omit<ComponentProps<"div">, "ref"> &
    Pick<
        ComponentProps<typeof ThreadPrimitive.Viewport>,
        "scrollToBottomOnInitialize" | "autoScroll"
    > & {
        /** Display name of the agent answering in this thread; the end control says when it is still responding. */
        respondingAgent?: string;
    }) {
    const responding = useAuiState((s) => s.thread.isRunning);
    const activityId = useId();
    const { variant } = useThread("ConversationThreadLog");
    const reduceMotion = useReducedMotion();
    const viewportRef = useRef<HTMLDivElement>(null);
    const [showJump, setShowJump] = useState(false);
    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        const content = viewport?.firstElementChild;
        if (!viewport || !content) return;
        let revealTimeout: ReturnType<typeof setTimeout> | undefined;
        let revealed = false;
        const awayFromEnd = () =>
            viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop >
            SCROLL_END_TOLERANCE_PX;
        const measure = () => {
            if (!awayFromEnd()) {
                clearTimeout(revealTimeout);
                revealTimeout = undefined;
                revealed = false;
                setShowJump(false);
            } else if (!revealed && revealTimeout === undefined) {
                revealTimeout = setTimeout(() => {
                    revealTimeout = undefined;
                    if (!awayFromEnd()) return;
                    revealed = true;
                    setShowJump(true);
                }, SCROLL_JUMP_REVEAL_DELAY_MS);
            }
        };
        viewport.addEventListener("scroll", measure, { passive: true });
        const observer = new ResizeObserver(measure);
        observer.observe(viewport);
        observer.observe(content);
        measure();
        return () => {
            clearTimeout(revealTimeout);
            viewport.removeEventListener("scroll", measure);
            observer.disconnect();
        };
    }, []);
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
