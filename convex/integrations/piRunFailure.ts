import type { Context } from "@earendil-works/chord/context";
import {
    type ConversationId,
    type Harness,
    LiveDoc,
    type Storage,
} from "@earendil-works/pi-durable";

/**
 * How Pi settled this mission's run in a native conversation, which has no submission of its own to
 * wait on. Pi keeps the newest run's failure until another run starts and the conversation serves
 * every turn, so a failure counts only when one of the failed inputs was delivered for this mission.
 */
export async function nativeRunSettlement(
    {
        harness,
        storage,
        conversationId,
        missionId,
    }: {
        harness: Pick<Harness, "snapshot">;
        storage: Pick<Storage, "submission" | "entry">;
        conversationId: ConversationId;
        missionId: string;
    },
    context: Context,
) {
    const live = await harness.snapshot(LiveDoc, conversationId, context);
    const failure = live?.run ? undefined : live?.runFailure;
    for (const id of failure?.inputs ?? []) {
        const submission = await storage.submission(id, context);
        if (!submission?.entry) continue;
        const data = (await storage.entry(submission.entry, context))?.entry
            .data;
        if (
            data &&
            typeof data === "object" &&
            !Array.isArray(data) &&
            data.missionId === missionId
        )
            return {
                status: "unanswered" as const,
                reason: failure?.reason,
            };
    }
    return { status: "done" as const };
}
