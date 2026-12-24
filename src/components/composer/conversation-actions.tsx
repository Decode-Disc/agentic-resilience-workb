import {
    ComposerPrimitive,
    QueueItemPrimitive,
    useAui,
    useAuiState,
} from "@assistant-ui/react";
import {
    ArrowTurnForwardIcon,
    ArrowUp02Icon,
    Cancel01Icon,
    PlayIcon,
    Playlist02Icon,
    StopIcon,
} from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState } from "react";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import { ComposerToolItem } from "./tools-menu";

const STOP_CLICK_GUARD_MS = 500;

/** The runtime owns draft, queue and cancellation; this surface selects the corresponding primary action. */
export function ConversationComposerActions({
    actionLabel,
    onResumeQueue,
    onSendCommand,
    stopping = false,
    stopHint = "Stop this reply",
}: {
    actionLabel?: string;
    stopping?: boolean;
    stopHint?: string;
    onResumeQueue?: () => void;
    onSendCommand?: () => boolean;
}) {
    const aui = useAui();
    const running = useAuiState((s) => s.thread.isRunning);
    const cancel = useAuiState((s) => s.thread.capabilities.cancel);
    const queue = useAuiState((s) => s.thread.capabilities.queue);
    const text = useAuiState((s) => s.composer.text);
    const canSend = useAuiState((s) => s.composer.canSend);
    const [alternate, setAlternate] = useState(false);
    const stoppedAt = useRef(0);
    useEffect(() => {
        const modifiers = (event: KeyboardEvent) =>
            setAlternate(event.ctrlKey || event.metaKey);
        const reset = () => setAlternate(false);
        window.addEventListener("keydown", modifiers);
        window.addEventListener("keyup", modifiers);
        window.addEventListener("blur", reset);
        return () => {
            window.removeEventListener("keydown", modifiers);
            window.removeEventListener("keyup", modifiers);
            window.removeEventListener("blur", reset);
        };
    }, []);
    const stop = running && cancel && !text.trim() && !actionLabel;
    const resume = !running && !text.trim() && onResumeQueue;
    const dispatch = (steer: boolean) => {
        // Send takes Stop's place: the second click of a double click must not send the restored draft.
        if (Date.now() - stoppedAt.current < STOP_CLICK_GUARD_MS) return;
        if (onSendCommand?.()) return;
        aui.composer().send({ steer });
    };
    const label = stop
        ? stopping
            ? "Stopping…"
            : "Stop generation"
        : resume
          ? "Resume queue"
          : (actionLabel ??
            (running && queue
                ? alternate
                    ? "Steer message"
                    : "Queue message"
                : "Send refinement"));
    return (
        <div className="chat-primary-actions">
            <Tooltip>
                <TooltipTrigger
                    render={
                        <Button
                            type="button"
                            variant="round"
                            size={actionLabel ? "sm" : "icon"}
                            data-text-action={actionLabel ? true : undefined}
                            data-slot="prompt-composer-submit"
                            className={stop ? "chat-stop-control" : undefined}
                            aria-label={label}
                            aria-disabled={(stop && stopping) || undefined}
                            disabled={!stop && !resume && !canSend}
                            onClick={(event) => {
                                if (stop) {
                                    if (stopping) return;
                                    stoppedAt.current = Date.now();
                                    aui.thread().cancelRun();
                                } else if (resume) onResumeQueue?.();
                                else
                                    dispatch(
                                        !actionLabel &&
                                            (event.ctrlKey || event.metaKey),
                                    );
                            }}
                        />
                    }>
                    {stop ? (
                        <Icon
                            iconNode={StopIcon}
                            size={12}
                            className="chat-stop-glyph"
                        />
                    ) : resume ? (
                        <Icon iconNode={PlayIcon} size={16} />
                    ) : (
                        (actionLabel ?? (
                            <Icon
                                iconNode={
                                    running && queue
                                        ? alternate
                                            ? ArrowTurnForwardIcon
                                            : Playlist02Icon
                                        : ArrowUp02Icon
                                }
                                size={16}
                            />
                        ))
                    )}
                </TooltipTrigger>
                <TooltipContent>
                    {stop
                        ? stopping
                            ? "Stopping…"
                            : stopHint
                        : running && queue
                          ? "Queue message · Ctrl/Cmd-click or Ctrl/Cmd+Enter to steer"
                          : label}
                </TooltipContent>
            </Tooltip>
        </div>
    );
}

/** Available delivery controls share the plus-menu while the primary action retains its keyboard shortcuts. */
export function ConversationDeliveryOptions({
    onSendCommand,
}: {
    onSendCommand?: () => boolean;
}) {
    const aui = useAui();
    const available = useAuiState(
        (state) =>
            state.thread.isRunning &&
            !!state.thread.capabilities.queue &&
            !!state.composer.text.trim(),
    );
    const cancel = useAuiState((state) => state.thread.capabilities.cancel);
    if (!available) return null;
    const send = (steer: boolean) => {
        if (!onSendCommand?.()) aui.composer().send({ steer });
    };
    return (
        <>
            <ComposerToolItem
                label="Queue message"
                description="Send after the current response"
                icon={Playlist02Icon}
                onSelect={() => send(false)}
            />
            <ComposerToolItem
                label="Steer message"
                description="Guide the response in progress"
                icon={ArrowTurnForwardIcon}
                onSelect={() => send(true)}
            />
            {cancel && (
                <ComposerToolItem
                    label="Stop generation"
                    description="Keep partial output and queued messages"
                    icon={StopIcon}
                    onSelect={() => aui.thread().cancelRun()}
                />
            )}
        </>
    );
}

/** Displays the runtime's pending instructions above the field without adding duplicate transcript messages. */
export function ConversationQueue() {
    const count = useAuiState((s) => s.composer.queue.length);
    const running = useAuiState((s) => s.thread.isRunning);
    if (!count) return null;
    return (
        <section className="chat-message-queue" aria-label="Queued messages">
            <p>
                {count} {count === 1 ? "message" : "messages"} queued
            </p>
            <ScrollArea
                className="chat-queued-items"
                viewportClassName="chat-queued-viewport"
                viewportProps={{
                    role: "region",
                    "aria-label": "Pending messages",
                    tabIndex: 0,
                }}>
                <ComposerPrimitive.Queue>
                    {({ queueItem }) => (
                        <div className="chat-queued-message">
                            <span>
                                <QueueItemPrimitive.Text />
                            </span>
                            {running && (
                                <QueueItemPrimitive.Steer
                                    render={
                                        <Button
                                            variant="ghost"
                                            size="icon-xs"
                                        />
                                    }
                                    aria-label={`Steer: ${queueItem.prompt}`}
                                    title="Steer">
                                    <Icon
                                        iconNode={ArrowTurnForwardIcon}
                                        size={14}
                                    />
                                </QueueItemPrimitive.Steer>
                            )}
                            <QueueItemPrimitive.Remove
                                render={
                                    <Button variant="ghost" size="icon-xs" />
                                }
                                aria-label={`Remove queued message: ${queueItem.prompt}`}
                                title="Remove">
                                <Icon iconNode={Cancel01Icon} size={14} />
                            </QueueItemPrimitive.Remove>
                        </div>
                    )}
                </ComposerPrimitive.Queue>
            </ScrollArea>
        </section>
    );
}
