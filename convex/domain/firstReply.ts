import type { Id } from "@convex/_generated/dataModel";
import { sha256Hex, stableStringify } from "./sourcePassages";

export const FIRST_REPLY_OPERATION = "first_reply";
export const FIRST_REPLY_SCHEMA_NAME = "first_reply";

export const FIRST_REPLY_INSTRUCTIONS = `You acknowledge a message that an equity analyst has just sent to their research partner. In one or two short sentences addressed to the analyst as "you", say in plain words what they asked to look at, and that you are starting on it.
Do not answer the question, give an opinion, or propose an activity, scope or question. State no fact about the company that is not in the message. Do not mention tools, steps or how you work.`;

export const FIRST_REPLY_FIELDS = {
    text: "The acknowledgement, in one or two short sentences.",
} as const;

export function firstReplyOperationKey(turnId: Id<"agentConversationTurns">) {
    return `first-reply:${turnId}`;
}

/** Identifies the exact request, so admission can refuse any other one. */
export function firstReplyInputHash(
    route: { model: string; provider?: string; reasoningEffort?: string },
    prompt: string,
) {
    return sha256Hex(
        stableStringify({
            model: route.model,
            ...(route.provider ? { provider: route.provider } : {}),
            ...(route.reasoningEffort
                ? { reasoningEffort: route.reasoningEffort }
                : {}),
            instructions: FIRST_REPLY_INSTRUCTIONS,
            prompt,
            schema: {
                name: FIRST_REPLY_SCHEMA_NAME,
                fields: FIRST_REPLY_FIELDS,
            },
        }),
    );
}
