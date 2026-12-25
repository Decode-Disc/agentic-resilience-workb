import type { Doc } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import {
    TURN_NOTE_MAX_BYTES,
    WORKBENCH_OPERATION_PREVIEW_SIZE,
} from "@convex/resourcePolicy";
import { clearReplyPreview, sessionForMission } from "./piSession";

/** Model text shown to the analyst as part of a turn stays a small reactive read. */
export function boundTurnText(text: string) {
    const bytes = new TextEncoder().encode(text);
    return bytes.length > TURN_NOTE_MAX_BYTES
        ? `${new TextDecoder().decode(bytes.subarray(0, TURN_NOTE_MAX_BYTES), { stream: true })}…`
        : text;
}

/** The visible prose of a response; a response retained in fragments falls back to its live preview. */
function visibleProse(
    invocation: Doc<"agentInvocations">,
    preview: Doc<"piSessions">["publicPreview"],
) {
    if (invocation.rawOutputJson !== undefined) {
        const raw: unknown = JSON.parse(invocation.rawOutputJson);
        return raw &&
            typeof raw === "object" &&
            "assistantOutput" in raw &&
            typeof raw.assistantOutput === "string"
            ? raw.assistantOutput
            : "";
    }
    return preview?.invocationId === invocation._id ? preview.text : "";
}

/**
 * Keeps a conversation reply that code refused and is about to have rewritten, with the reason. Display-only, never model input.
 */
export async function retainTurnNote(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
    invocation: Doc<"agentInvocations">,
    replacedFor: string,
) {
    const turn = mission.conversationTurnId
        ? await ctx.db.get(mission.conversationTurnId)
        : null;
    if (
        turn?.status !== "active" ||
        invocation.purpose ||
        invocation.instructionVersion !== turn.instructionVersion
    )
        return;
    const session = await sessionForMission(ctx, mission);
    const text = visibleProse(invocation, session?.publicPreview).trim();
    // A refused structured completion is not prose the analyst can reread.
    if (!text || /^(```\w*\s*)?\{/.test(text)) return;
    await ctx.db.insert("agentTurnNotes", {
        runId: turn.runId,
        turnId: turn._id,
        invocationId: invocation._id,
        text: boundTurnText(text),
        replacedFor,
        createdAt: Date.now(),
    });
    // The note replaces the live preview, so an interrupted turn never shows the same words twice.
    await clearReplyPreview(ctx, mission, invocation._id);
}

/** The latest replaced replies and provisional first answer of a turn, in the order they were written, bounded like its operations. */
export async function readTurnNotes(
    ctx: QueryCtx,
    turnId: Doc<"agentConversationTurns">["_id"],
) {
    const notes = await ctx.db
        .query("agentTurnNotes")
        .withIndex("by_turn", (q) => q.eq("turnId", turnId))
        .order("desc")
        .take(WORKBENCH_OPERATION_PREVIEW_SIZE);
    return notes
        .reverse()
        .filter((note) => note.replacedFor || note.provisional)
        .map(({ _id, text, createdAt, replacedFor, provisional }) => ({
            id: _id,
            text,
            createdAt,
            ...(replacedFor ? { replacedFor } : {}),
            ...(provisional ? { provisional } : {}),
        }));
}

/** The turn's provisional first answer, a prior statement to the analyst rather than saved material. */
export async function readProvisionalAnswer(
    ctx: QueryCtx,
    turnId: Doc<"agentConversationTurns">["_id"],
) {
    const note = await ctx.db
        .query("agentTurnNotes")
        .withIndex("by_turn", (q) => q.eq("turnId", turnId))
        .filter((q) => q.eq(q.field("provisional"), true))
        .first();
    return note?.text;
}

/** Stores a turn's one provisional first answer, written by a call of its own. */
export async function retainProvisionalAnswer(
    ctx: MutationCtx,
    turn: Doc<"agentConversationTurns">,
    text: string,
) {
    if ((await readProvisionalAnswer(ctx, turn._id)) !== undefined) return;
    await ctx.db.insert("agentTurnNotes", {
        runId: turn.runId,
        turnId: turn._id,
        provisional: true,
        text: boundTurnText(text),
        createdAt: Date.now(),
    });
}
