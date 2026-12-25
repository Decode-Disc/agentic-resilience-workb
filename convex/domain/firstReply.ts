import type { Id } from "@convex/_generated/dataModel";
import { sha256Hex, stableStringify } from "./sourcePassages";

export const FIRST_REPLY_OPERATION = "first_reply";
export const FIRST_REPLY_SCHEMA_NAME = "first_reply";

export const FIRST_REPLY_INSTRUCTIONS = `You write the first reply of a research partner to an equity analyst who studies how resilient a listed company's activities are. The analyst has just sent the message below. The research runs separately and has not read anything yet.
Write exactly three sentences, one per field, about 80 words in total. "answer": a provisional answer to the question itself. "uncertainty": what makes that answer uncertain. "firstCheck": what the research should check first.
If the event they mention is not identified, answer for the activity itself. If the message only names a company or a topic, the answer proposes one concrete activity to examine, with its participants, and why losing control of it would matter to the company. If the message is not about a company, an activity or an event, leave all three fields empty.
State no event, date or figure that is not in the message. Present the answer as a belief, not as an established fact. Address the analyst as "you". Write plain prose about the company and the activity, never about how you work.`;

/** Field order is the order of the three sentences. */
export const FIRST_REPLY_FIELDS = {
    answer: "Your provisional answer to the question itself, in one sentence.",
    uncertainty: "What could make this answer wrong, in one sentence.",
    firstCheck:
        "What the research should check first to confirm or overturn it, in one sentence.",
} as const;

export type FirstReplyFields = Record<keyof typeof FIRST_REPLY_FIELDS, string>;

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

/** The provisional answer as one paragraph, or nothing when any sentence is missing. */
export function composeFirstReply(fields: FirstReplyFields) {
    const sentences = [
        fields.answer,
        fields.uncertainty,
        fields.firstCheck,
    ].map((sentence) => sentence.trim());
    return sentences.every(Boolean) ? sentences.join(" ") : undefined;
}
