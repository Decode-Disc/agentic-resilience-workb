import { MAX_MODEL_OPERATION_OUTPUT_BYTES } from "@convex/execution/agentDefinition";
import type { AgentOperationDefinition } from "@convex/execution/executionProtocol";
import type {
    AssistantMessage,
    AssistantMessageEvent,
    TranscriptContext,
} from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { asSchema } from "ai";
import { agentOperationInputSchema, piInstructionSection } from "./modelInput";

/** Native execution and offline calibration use the same tool metadata. */
export async function piToolMetadata(
    name: string,
    operation: Pick<AgentOperationDefinition, "description" | "inputValidator">,
) {
    return {
        name,
        description: operation.description,
        replay: "safe" as const,
        executionMode: "sequential" as const,
        outputLimits: {
            maxBytes: MAX_MODEL_OPERATION_OUTPUT_BYTES,
        },
        parameters: await asSchema(agentOperationInputSchema(operation))
            .jsonSchema,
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

export type StreamedArrayBoundViolation = {
    callId: string;
    name: string;
    bound: NonNullable<AgentOperationDefinition["streamedArrayBound"]>;
    arguments: Record<string, unknown>;
    /** Blocks before the violating call in the partial at abort time; sequential streaming completes them first. */
    precedingContent: AssistantMessage["content"];
};

/**
 * Pi's partial already carries parsed tool arguments, so a declared array bound is
 * checked against that snapshot mid-stream — never against wire bytes or tokens.
 */
export function streamedArrayBoundViolation(
    operations: Readonly<
        Record<string, Pick<AgentOperationDefinition, "streamedArrayBound">>
    >,
    event: AssistantMessageEvent,
): StreamedArrayBoundViolation | undefined {
    if (
        event.type !== "toolcall_start" &&
        event.type !== "toolcall_delta" &&
        event.type !== "toolcall_end"
    )
        return undefined;
    const block =
        event.type === "toolcall_end"
            ? event.toolCall
            : event.partial.content[event.contentIndex];
    if (!block || block.type !== "toolCall" || !block.id || !block.name)
        return undefined;
    const bound = operations[block.name]?.streamedArrayBound;
    if (!bound) return undefined;
    const args: unknown = block.arguments;
    if (!args || typeof args !== "object" || Array.isArray(args))
        return undefined;
    const field: unknown = (args as Record<string, unknown>)[bound.field];
    if (!Array.isArray(field) || field.length <= bound.maxItems)
        return undefined;
    const partialContent = event.partial.content;
    const precedingContent = Array.isArray(partialContent)
        ? partialContent.slice(0, event.contentIndex)
        : [];
    const snapshot = JSON.parse(
        JSON.stringify({ arguments: args, precedingContent }),
    ) as {
        arguments: Record<string, unknown>;
        precedingContent: AssistantMessage["content"];
    };
    return {
        callId: block.id,
        name: block.name,
        bound,
        arguments: snapshot.arguments,
        precedingContent: snapshot.precedingContent,
    };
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
