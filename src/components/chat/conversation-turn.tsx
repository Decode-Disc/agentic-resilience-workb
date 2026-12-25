import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import {
    Fragment,
    type ReactNode,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import {
    ConversationActivity,
    type ConversationWorkItem,
    ConversationWorkStatus,
} from "@/components/chat/conversation-activity";
import type { ConversationAgent } from "@/components/chat/conversation-agent";
import { ConversationWorkNote } from "@/components/chat/workbench-conversation";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
    ConversationActivityList,
    ConversationActivityVisibility,
} from "./conversation-activity-list";
import styles from "./conversation-turn.module.css";
import {
    conversationWorkDuration,
    useWorkClock,
} from "./conversation-work-duration";

export type ConversationTurnEntry =
    | { kind: "message"; id: string; phase: "commentary" | "answer" }
    /** The acknowledgement, or a replaced reply; retained outside the message history. */
    | {
          kind: "note";
          id: string;
          text: string;
          replacedReason?: string;
          acknowledgement?: boolean;
      }
    | { kind: "operation"; operation: ConversationWorkItem };
export type ConversationTurnSnapshot = {
    id: string;
    agentId?: string;
    state: ConversationWorkItem["state"];
    /** Replaces the derived live line, for a turn that is starting or stopping. */
    liveLabel?: string;
    workDetails?: (open: boolean) => ReactNode;
    startedAt?: string;
    finishedAt?: string;
    entries: readonly ConversationTurnEntry[];
};

const unfinished = (operation: ConversationWorkItem) =>
    operation.state === "running" || operation.state === "waiting";

const entryKey = (entry: ConversationTurnEntry) =>
    entry.kind === "operation" ? entry.operation.id : entry.id;

/** Names a finished run of steps by its first one, so the folded line stays readable. */
function stepsTitle([first, ...rest]: readonly ConversationWorkItem[]) {
    if (!first) return "";
    if (!rest.length) return first.title;
    return rest.every((step) => step.title === first.title)
        ? `${first.title} · ${rest.length + 1} times`
        : `${first.title} and ${rest.length} more`;
}

type ReplacedNote = Extract<ConversationTurnEntry, { kind: "note" }> & {
    replacedReason: string;
};

/** The reply shown on the revised-answer card, and the work without it. A reply that stopped before a new answer keeps it as an ordinary note. */
export function splitReplacedNote(
    entries: readonly ConversationTurnEntry[],
    state: ConversationWorkItem["state"],
) {
    const replaced =
        state === "interrupted" || state === "blocked"
            ? undefined
            : [...entries]
                  .reverse()
                  .find(
                      (entry): entry is ReplacedNote =>
                          entry.kind === "note" && !!entry.replacedReason,
                  );
    return {
        replaced,
        rest: replaced
            ? entries.filter((entry) => entry !== replaced)
            : entries,
    };
}

/** Says why a reply the analyst watched was rewritten; the earlier one stays closed until asked for. */
function RevisedAnswer({
    note,
    revising,
    agentName,
}: {
    note: ReplacedNote;
    revising: boolean;
    agentName?: string;
}) {
    return (
        <Collapsible
            className={styles.revised}
            data-slot="conversation-revised-answer">
            <div className={styles.revisedHead}>
                <p className={styles.revisedTitle}>
                    {revising ? "Revising the answer" : "Revised answer"}
                </p>
                <CollapsibleTrigger
                    render={
                        <Button
                            variant="unstyled"
                            size="unstyled"
                            className={styles.fold}
                        />
                    }>
                    <span>Previous answer</span>
                    <Icon iconNode={ArrowRight01Icon} size={12} />
                </CollapsibleTrigger>
            </div>
            <p className={styles.revisedReason}>{note.replacedReason}</p>
            <CollapsibleContent>
                <div className={styles.previous}>
                    <ConversationWorkNote
                        text={note.text}
                        agentName={agentName}
                    />
                </div>
            </CollapsibleContent>
        </Collapsible>
    );
}

/** A muted line that opens work already done. */
function FoldedWork({
    label,
    description,
    initialFocus = false,
    children,
}: {
    label: string;
    description: string;
    /** Takes over focus that was inside the live work this line replaces. */
    initialFocus?: boolean;
    children: (open: boolean) => ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const takesFocus = useRef(initialFocus);
    useLayoutEffect(() => {
        if (takesFocus.current) trigger.current?.focus();
    }, []);
    return (
        <Collapsible
            open={open}
            onOpenChange={setOpen}
            className={styles.folded}
            data-slot="conversation-folded-work">
            <CollapsibleTrigger
                ref={trigger}
                render={
                    <Button
                        variant="unstyled"
                        size="unstyled"
                        className={styles.fold}
                    />
                }
                aria-label={`${label}. ${description}`}>
                <span>{label}</span>
                <Icon iconNode={ArrowRight01Icon} size={12} />
            </CollapsibleTrigger>
            <CollapsibleContent keepMounted>
                <div className={styles.rail}>
                    <ConversationActivityVisibility value={open}>
                        {children(open)}
                    </ConversationActivityVisibility>
                </div>
            </CollapsibleContent>
        </Collapsible>
    );
}

/** Notes and steps in their entry order, for a turn whose work is over. */
export function ConversationTurnWork({
    entries,
    agentName,
    renderMessage = () => null,
}: {
    entries: readonly ConversationTurnEntry[];
    agentName?: string;
    renderMessage?: (id: string, presentation?: "work-note") => ReactNode;
}) {
    return (
        <ConversationActivityList>
            {entries.map((entry) =>
                entry.kind === "operation" ? (
                    <ConversationActivity
                        key={entry.operation.id}
                        {...entry.operation}
                        compact>
                        {entry.operation.details}
                    </ConversationActivity>
                ) : entry.kind === "note" ? (
                    <ConversationWorkNote
                        key={entry.id}
                        text={entry.text}
                        agentName={agentName}
                        acknowledgement={entry.acknowledgement}
                    />
                ) : (
                    <Fragment key={entry.id}>
                        {renderMessage(entry.id, "work-note")}
                    </Fragment>
                ),
            )}
        </ConversationActivityList>
    );
}

/** Work still under way: notes stay in place, and each finished run of steps folds into one line. */
function LiveWork({
    entries,
    agentName,
    renderMessage,
}: {
    entries: readonly ConversationTurnEntry[];
    agentName?: string;
    renderMessage: (id: string, presentation?: "work-note") => ReactNode;
}) {
    const blocks: (
        | Exclude<ConversationTurnEntry, { kind: "operation" }>
        | { kind: "steps"; id: string; steps: ConversationWorkItem[] }
    )[] = [];
    for (const entry of entries) {
        if (entry.kind !== "operation") {
            blocks.push(entry);
            continue;
        }
        if (unfinished(entry.operation)) continue;
        const last = blocks.at(-1);
        if (last?.kind === "steps") last.steps.push(entry.operation);
        else
            blocks.push({
                kind: "steps",
                id: `steps:${entry.operation.id}`,
                steps: [entry.operation],
            });
    }
    return blocks.map((block) =>
        block.kind === "steps" ? (
            <FoldedWork
                key={block.id}
                label={stepsTitle(block.steps)}
                description="Inspect these steps">
                {() => (
                    <ConversationTurnWork
                        entries={block.steps.map((operation) => ({
                            kind: "operation",
                            operation,
                        }))}
                    />
                )}
            </FoldedWork>
        ) : block.kind === "note" ? (
            <ConversationWorkNote
                key={block.id}
                text={block.text}
                agentName={agentName}
                acknowledgement={block.acknowledgement}
            />
        ) : (
            <Fragment key={block.id}>
                {renderMessage(block.id, "work-note")}
            </Fragment>
        ),
    );
}

/** The one moving line of a reply: what the agent is doing now and how long the reply has taken. */
function LiveLine({
    turn,
    agent,
}: {
    turn: ConversationTurnSnapshot;
    agent?: ConversationAgent;
}) {
    const now = useWorkClock(turn.state !== "paused" && !!turn.startedAt);
    const duration = conversationWorkDuration(turn.startedAt, now);
    const current = turn.entries
        .flatMap((entry) =>
            entry.kind === "operation" && unfinished(entry.operation)
                ? [entry.operation]
                : [],
        )
        .at(-1);
    const label =
        turn.liveLabel ??
        (turn.state === "paused"
            ? "Work paused"
            : current
              ? current.title
              : turn.state === "waiting"
                ? "Waiting for work to continue"
                : turn.entries.length
                  ? "Working"
                  : "Reading your question");
    return (
        <div className={styles.live} data-slot="conversation-live-work">
            <ConversationWorkStatus
                state={turn.state}
                stateLabel={label}
                label={`${agent ? `${agent.name} response` : "Response"} status`}
            />
            {duration && (
                <time
                    role="timer"
                    className={styles.elapsed}
                    dateTime={`PT${duration.seconds}S`}
                    aria-label="Time on this reply">
                    {duration.label}
                </time>
            )}
        </div>
    );
}

function settledTitle(turn: ConversationTurnSnapshot) {
    const duration = conversationWorkDuration(
        turn.startedAt,
        turn.finishedAt,
    )?.label;
    if (turn.state === "blocked") return "Work unavailable";
    if (turn.state === "interrupted")
        return duration ? `Stopped after ${duration}` : "Work stopped";
    return duration ? `Worked for ${duration}` : "Work completed";
}

/** One reply from its first second to its answer. The answer keeps its place while the work above it folds. */
export function ConversationTurn({
    turn,
    renderMessage,
    agent,
}: {
    turn: ConversationTurnSnapshot;
    renderMessage: (id: string, presentation?: "work-note") => ReactNode;
    agent?: ConversationAgent;
}) {
    const live =
        turn.state === "running" ||
        turn.state === "waiting" ||
        turn.state === "paused";
    const liveWorkHasFocus = useRef(false);
    const { replaced, rest } = splitReplacedNote(turn.entries, turn.state);
    const work = rest.filter(
        (e) => e.kind !== "message" || e.phase !== "answer",
    );
    const answers = turn.entries.flatMap((e) =>
        e.kind === "message" && e.phase === "answer" ? [e] : [],
    );
    // A lone message is the reply itself; only recorded steps make work worth inspecting.
    const hasWork =
        !!turn.workDetails || work.some((entry) => entry.kind !== "message");
    return (
        <section
            className={styles.turn}
            data-message-id={turn.id}
            data-slot="conversation-turn"
            data-state={turn.state}>
            {!hasWork ? (
                work.map((entry) => (
                    <Fragment key={entryKey(entry)}>
                        {entry.kind === "message" && renderMessage(entry.id)}
                    </Fragment>
                ))
            ) : live ? (
                <div
                    className={styles.liveWork}
                    onFocusCapture={() => {
                        liveWorkHasFocus.current = true;
                    }}
                    onBlurCapture={(event) => {
                        // Removing the focused element also blurs it; only a move elsewhere gives focus up.
                        if (event.relatedTarget)
                            liveWorkHasFocus.current =
                                event.currentTarget.contains(
                                    event.relatedTarget,
                                );
                    }}>
                    <LiveWork
                        entries={work}
                        agentName={agent?.name}
                        renderMessage={renderMessage}
                    />
                </div>
            ) : (
                <FoldedWork
                    label={settledTitle(turn)}
                    description="Inspect work for this reply"
                    initialFocus={liveWorkHasFocus.current}>
                    {(open) => (
                        <>
                            <ConversationTurnWork
                                entries={work}
                                agentName={agent?.name}
                                renderMessage={renderMessage}
                            />
                            {turn.workDetails?.(open)}
                        </>
                    )}
                </FoldedWork>
            )}
            {replaced && (
                <RevisedAnswer
                    key={replaced.id}
                    note={replaced}
                    revising={live}
                    agentName={agent?.name}
                />
            )}
            {answers.map((entry) => (
                <Fragment key={entry.id}>{renderMessage(entry.id)}</Fragment>
            ))}
            {live && <LiveLine turn={turn} agent={agent} />}
            {!answers.length &&
                !hasWork &&
                (turn.state === "interrupted" ? (
                    <p role="status" className={styles.outcome}>
                        Response interrupted before any work was recorded.
                    </p>
                ) : turn.state === "blocked" ? (
                    <p role="status" className={styles.outcome}>
                        Response unavailable. Recorded work remains available.
                    </p>
                ) : null)}
        </section>
    );
}
