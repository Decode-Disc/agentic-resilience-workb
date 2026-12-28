import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import { type Infer, v } from "convex/values";
import { hasFramingProgram } from "./framingContracts";
import { INITIAL_FRAMING_MESSAGE_KEY } from "./workbenchContracts";

/**
 * `preparing`: the opening message must still produce a program. `ready`: that first program is saved and waits for the
 * reply that presents it. `updating`: the shown program has a newer version waiting the same way.
 */
export const programUpdateValidator = v.union(
    v.literal("preparing"),
    v.literal("ready"),
    v.literal("updating"),
    v.null(),
);

/** Keeps the program the analyst was reading on screen until this reply appears; a further save keeps the same one. */
export async function holdProgramForReply(
    ctx: MutationCtx,
    missionId: Id<"agentMissions">,
    shownRevisionId: Id<"framingRevisions"> | undefined,
) {
    const mission = await ctx.db.get(missionId);
    const turn = mission?.conversationTurnId
        ? await ctx.db.get(mission.conversationTurnId)
        : null;
    if (turn?.status === "active" && !turn.heldFramingBaseId)
        await ctx.db.patch(turn._id, { heldFramingBaseId: shownRevisionId });
}

/**
 * The program version the analyst sees. Every analyst-facing framing field derives from it, so a held version shows
 * nowhere early. Only a reply that can still arrive holds one: an ended or blocked reply needs no release.
 */
export async function presentedFraming(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    conversation: Doc<"agentConversations"> | null,
    turn: Doc<"agentConversationTurns"> | null,
): Promise<{
    framing: Doc<"framingRevisions"> | null;
    programUpdate: Infer<typeof programUpdateValidator>;
}> {
    const mission = turn?.missionId ? await ctx.db.get(turn.missionId) : null;
    const replying = turn?.status === "active" && mission?.status !== "blocked";
    const base =
        replying && turn.heldFramingBaseId
            ? await ctx.db.get(turn.heldFramingBaseId)
            : null;
    if (base)
        return {
            framing: base,
            programUpdate: hasFramingProgram(base.content)
                ? "updating"
                : "ready",
        };
    const framing = run.currentFramingRevisionId
        ? await ctx.db.get(run.currentFramingRevisionId)
        : null;
    if (hasFramingProgram(framing?.content))
        return { framing, programUpdate: null };
    const opening = await ctx.db
        .query("agentMessageDeliveries")
        .withIndex("by_run_and_key", (q) =>
            q
                .eq("runId", run._id)
                .eq("requestKey", INITIAL_FRAMING_MESSAGE_KEY),
        )
        .unique();
    const answering = turn
        ? replying && opening?.turnId === turn._id
        : opening?.status === "queued" && !conversation?.queuePaused;
    return { framing, programUpdate: answering ? "preparing" : null };
}
