import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { useQuery } from "convex/react";
import {
    ConversationTurnWork,
    splitReplacedNote,
} from "@/components/chat/conversation-turn";
import { LoadErrorBoundary } from "@/components/load-error-boundary";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { workbenchTurn } from "@/lib/presentation/workbench";

/** Subscribes to retained notes and operations only while the analyst inspects this turn. */
export function WorkbenchTurnDetails(props: {
    runId: Id<"researchRuns">;
    turnId: Id<"agentConversationTurns">;
    open: boolean;
}) {
    return (
        <LoadErrorBoundary
            title="Recorded work unavailable"
            description="Try again to inspect this reply. Your conversation remains available."
            variant="inline">
            <TurnDetailsQuery {...props} />
        </LoadErrorBoundary>
    );
}
function TurnDetailsQuery({
    runId,
    turnId,
    open,
}: {
    runId: Id<"researchRuns">;
    turnId: Id<"agentConversationTurns">;
    open: boolean;
}) {
    const work = useQuery(
        api.workbench.turnWork,
        open ? { runId, turnId } : "skip",
    );
    if (!open) return null;
    if (work === undefined)
        return (
            <Skeleton
                className="h-16 w-full"
                aria-label="Loading recorded work"
            />
        );
    const turn = workbenchTurn(work);
    const entries = splitReplacedNote(turn.entries, turn.state).rest.filter(
        (entry) => entry.kind !== "message",
    );
    return (
        <>
            {entries.length === 0 ? (
                <Empty className="p-2">
                    <EmptyDescription>
                        No operations were recorded for this reply.
                    </EmptyDescription>
                </Empty>
            ) : (
                <ConversationTurnWork entries={entries} />
            )}
            {work.operationsLimited && (
                <p>Only the most recent operations are shown.</p>
            )}
        </>
    );
}
