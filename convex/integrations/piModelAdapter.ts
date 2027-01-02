import { isDocumentaryControl } from "@convex/domain/documentaryControls";
import { MAX_MODEL_OPERATION_OUTPUT_BYTES } from "@convex/execution/agentDefinition";
import type { AgentOperationDefinition } from "@convex/execution/executionProtocol";
import type {
    Api,
    AssistantMessageEvent,
    Model,
    TranscriptContext,
} from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import { asSchema } from "ai";
import {
    agentOperationInputSchema,
    PI_STATE_SECTION,
    piInstructionSection,
} from "./modelInput";

/**
 * A round of tool calls runs in parallel only when every tool it calls is parallel: reads and documentary controls.
 * `effectKind` is required so that a caller cannot drop it unnoticed; only the completion tool has none.
 */
export function piExecutionMode(
    name: string,
    effectKind: AgentOperationDefinition["effectKind"] | undefined,
) {
    return effectKind === "read" || isDocumentaryControl(name)
        ? ("parallel" as const)
        : ("sequential" as const);
}

/** Native execution and offline calibration use the same tool metadata. */
export async function piToolMetadata(
    name: string,
    operation: Pick<
        AgentOperationDefinition,
        "description" | "inputValidator"
    > &
        Partial<Pick<AgentOperationDefinition, "effectKind">>,
) {
    return {
        name,
        description: operation.description,
        replay: "safe" as const,
        executionMode: piExecutionMode(name, operation.effectKind),
        outputLimits: {
            maxBytes: MAX_MODEL_OPERATION_OUTPUT_BYTES,
        },
        parameters: await asSchema(agentOperationInputSchema(operation))
            .jsonSchema,
    };
}

const APPLICATION_NOTICE =
    "Application observation (data, not an analyst message):";

/** A user message written by the application; the heading separates it from the analyst's words. */
export function applicationNotice(body: string) {
    return `${APPLICATION_NOTICE}${body}`;
}

function noticeText(message: TranscriptContext["messages"][number]) {
    return message.role === "user" &&
        typeof message.content === "string" &&
        message.content.startsWith(APPLICATION_NOTICE)
        ? message.content
        : undefined;
}

/** Pi's serializer leaves out interrupted turns and turns without text or tool calls. */
function isUnsentTurn(message: TranscriptContext["messages"][number]) {
    return (
        message.role === "assistant" &&
        (message.stopReason === "error" ||
            message.stopReason === "aborted" ||
            !message.content.some(
                (block) =>
                    block.type === "toolCall" ||
                    (block.type === "text" && block.text.trim()),
            ))
    );
}

/**
 * Pi marks the last message for the provider's cache, which changes its form until another message follows. Inside a
 * series of user messages, Claude then reads the series differently and bills the conversation again. One message per
 * series of notices avoids it, in the plain text that every provider accepts. Unsent turns are removed first, because
 * the notices around them follow each other once sent.
 */
function joinConsecutiveNotices(messages: TranscriptContext["messages"]) {
    const joined: TranscriptContext["messages"] = [];
    for (const message of messages) {
        if (isUnsentTurn(message)) continue;
        const previous = joined.at(-1);
        const before = previous && noticeText(previous);
        const text = noticeText(message);
        if (before !== undefined && text !== undefined)
            joined[joined.length - 1] = {
                role: "user",
                content: `${before}\n\n${text}`,
                timestamp: message.timestamp,
            };
        else joined.push(message);
    }
    return joined;
}

/**
 * The request as the model receives it: instructions and tools, the conversation, then the state of this call. Providers
 * reuse a request only up to its first change, and the state changes on every call. Pi's stored transcript, from which
 * the preparation is proved, keeps its own layout; runtime and offline calibration both dispatch through this one.
 */
export function outgoingRequest<M extends Model<Api>>(
    model: M,
    messages: TranscriptContext["messages"],
): { model: M; messages: TranscriptContext["messages"] } {
    const system = getCurrentSystemMessage(messages);
    const { [PI_STATE_SECTION]: state, ...sections } = system?.sections ?? {};
    if (!system || typeof state !== "string") return { model, messages };
    return {
        // Without this, Pi's serializer folds every system message back into the first one.
        model: {
            ...model,
            compat: { ...model.compat, supportsMidConvoSystemMessages: true },
        },
        messages: [
            { ...system, sections },
            ...joinConsecutiveNotices(
                messages.filter((message) => message.role !== "system"),
            ),
            {
                role: "system",
                content: "",
                sections: { [PI_STATE_SECTION]: state },
                timestamp: system.timestamp,
            },
        ],
    };
}

/** Uses Pi's estimator for the non-lossy section, actual declarations and an optional initial analyst lot. */
export function piRequiredContextTokens(
    instructions: string,
    state: string,
    tools: NonNullable<
        Extract<
            TranscriptContext["messages"][number],
            { role: "system" }
        >["toolsAdded"]
    >,
    initialInput?: string,
) {
    return estimateContextTokens([
        {
            role: "system",
            content: piInstructionSection(instructions),
            toolsAdded: tools,
            timestamp: 0,
        },
        { role: "system", content: state, timestamp: 0 },
        ...(initialInput
            ? [{ role: "user" as const, content: initialInput, timestamp: 0 }]
            : []),
    ]).tokens;
}

export function visiblePiProgress(event: AssistantMessageEvent) {
    if (
        event.type === "done" ||
        event.type === "error" ||
        event.type === "thinking_start" ||
        event.type === "thinking_delta" ||
        event.type === "thinking_end"
    )
        return;
    // Pi retains partials independently of the final message. Snapshot the visible block list
    // even at stream start because the provider mutates its array as new blocks arrive.
    const content = event.partial.content.filter(
        (block) => block.type !== "thinking",
    );
    const partial = { ...event.partial, content };
    if (event.type === "start") return { ...event, partial };
    const block = event.partial.content[event.contentIndex];
    if (!block || block.type === "thinking") return;
    const contentIndex = content.indexOf(block);
    if (contentIndex >= 0) return { ...event, contentIndex, partial };
}
