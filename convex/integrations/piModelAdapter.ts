import { isDocumentaryControl } from "@convex/domain/documentaryControls";
import { MAX_MODEL_OPERATION_OUTPUT_BYTES } from "@convex/execution/agentDefinition";
import type { AgentOperationDefinition } from "@convex/execution/executionProtocol";
import type {
    AssistantMessageEvent,
    TranscriptContext,
} from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { asSchema } from "ai";
import { agentOperationInputSchema, piInstructionSection } from "./modelInput";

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
