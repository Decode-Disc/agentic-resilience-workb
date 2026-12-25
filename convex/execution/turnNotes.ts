import type { Doc } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import {
    TURN_NOTE_MAX_BYTES,
    WORKBENCH_OPERATION_PREVIEW_SIZE,
} from "@convex/resourcePolicy";
import { sessionForMission } from "./piSession";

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
 * Keeps what a conversation response said when it will not be published: the prose before the operations it requested, or, with `replacedFor`, a reply that code refused and is about to have rewritten. Display-only, never model input.
 */
export async function retainTurnNote(
    ctx: MutationCtx,
    mission: Doc<"agentMissions">,
    invocation: Doc<"agentInvocations">,
    replacedFor?: string,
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
    if (!text || (replacedFor && /^(```\w*\s*)?\{/.test(text))) return;
    await ctx.db.insert("agentTurnNotes", {
        runId: turn.runId,
        turnId: turn._id,
        invocationId: invocation._id,
        text: boundTurnText(text),
        ...(replacedFor ? { replacedFor } : {}),
        createdAt: Date.now(),
    });
    // The note replaces the live preview, so an interrupted turn never shows the same words twice.
    if (session?.publicPreview?.invocationId === invocation._id)
        await ctx.db.patch(session._id, { publicPreview: undefined });
}

/** The latest notes of a turn in the order they were written, bounded like its operations. */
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
        .map(({ _id, text, createdAt, replacedFor, provisional }) => ({
            id: _id,
            text,
            createdAt,
            ...(replacedFor ? { replacedFor } : {}),
            ...(provisional ? { provisional } : {}),
        }));
}
