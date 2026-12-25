import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sha256Hex } from "@convex/domain/sourcePassages";
import type { AgentDefinition } from "@convex/execution/agentDefinition";
import { executionError } from "@convex/execution/errors";
import { LIVE_PREVIEW_HOLD_CHARACTERS } from "@convex/resourcePolicy";
import {
    AssistantEntry,
    type CommitObservation,
    type Conversation,
    type Harness,
} from "@earendil-works/pi-durable";
import { recoverPiPublication } from "./piInvocation";
import type { createPiModelRequest } from "./piModelRequest";
import type { PiSlice } from "./piSlice";
import type { openMissionPiStorage } from "./piStorage";

/** The text of the reply Pi is generating, as far as its live document holds it. */
function previewText(generation: unknown): string | undefined {
    if (
        !generation ||
        typeof generation !== "object" ||
        !("message" in generation)
    )
        return undefined;
    const message = generation.message;
    if (
        !message ||
        typeof message !== "object" ||
        !("content" in message) ||
        !Array.isArray(message.content)
    )
        return undefined;
    return message.content
        .flatMap((part: unknown) =>
            part &&
            typeof part === "object" &&
            "type" in part &&
            part.type === "text" &&
            "text" in part &&
            typeof part.text === "string"
                ? [part.text]
                : [],
        )
        .join("");
}

/** What the analyst sees of a conversation reply: its live preview, then the published text. */
export function createPiReplyPublication({
    ctx,
    args,
    definition,
    mission,
    storage,
    slice,
}: {
    ctx: ActionCtx;
    args: { missionId: Id<"agentMissions">; expectedGeneration: number };
    definition: AgentDefinition;
    mission: Pick<Doc<"agentMissions">, "_id" | "conversationTurnId">;
    storage: Awaited<ReturnType<typeof openMissionPiStorage>>;
    slice: PiSlice;
}) {
    const { context } = slice;
    let observation: CommitObservation | undefined;
    let write: Promise<unknown> = Promise.resolve();

    return {
        /** Publishes the reply being generated, one write at a time, until closed. */
        preview(
            harness: Harness,
            root: Conversation,
            generating: ReturnType<typeof createPiModelRequest>["generating"],
        ) {
            if (!definition.nativeConversation || !storage.lease) return;
            const lease = storage.lease;
            let lastProgress = "";
            observation = harness.observeCommits({
                advance({ seq: sequence, changes }) {
                    const current = generating();
                    if (!current || sequence <= current.afterSequence) return;
                    const live = changes.find(
                        (change) =>
                            change.type === "document" &&
                            change.kind === "change" &&
                            change.conversationId === root.id &&
                            change.record.kind === "pi.live",
                    );
                    if (live?.type !== "document" || live.kind !== "change")
                        return;
                    const text = previewText(live.value.generation);
                    const key = `${current.invocationId}:${text}`;
                    if (
                        !text ||
                        text.length <= LIVE_PREVIEW_HOLD_CHARACTERS ||
                        key === lastProgress
                    )
                        return;
                    lastProgress = key;
                    write = write
                        .then(() =>
                            ctx.runMutation(
                                internal.execution.piStore.publishPreview,
                                {
                                    ...lease,
                                    invocationId: current.invocationId,
                                    sequence,
                                    text,
                                },
                            ),
                        )
                        .catch(slice.stop);
                },
                end() {},
            });
        },
        /** Replaces Pi's native reply with the published text, when publication changed it. */
        async replaceNativeReply(root: Conversation) {
            if (!definition.nativeConversation || slice.hasStopped()) return;
            const publication = await ctx.runQuery(
                internal.execution.piControl.publicationState,
                args,
            );
            if (!publication.completed || !publication.publishedReply) return;
            const entries = await root.entries(
                { order: "descending" },
                32,
                undefined,
                context,
            );
            const original = entries.items.find(
                (entry) =>
                    AssistantEntry.is(entry) &&
                    entry.model?.some(
                        (message) =>
                            message.role === "assistant" &&
                            message.stopReason === "stop",
                    ),
            );
            const answer = original?.model?.find(
                (message) => message.role === "assistant",
            );
            if (!original || !answer || answer.role !== "assistant")
                throw executionError("publication_context_unavailable");
            const text = answer.content
                .flatMap((content) =>
                    content.type === "text" ? [content.text] : [],
                )
                .join("");
            const reply = publication.publishedReply;
            if (sha256Hex(text) === reply.contentHash) return;
            const publishedText = await recoverPiPublication(
                ctx,
                { ...args, ...reply },
                context.abortSignal,
            );
            if (publishedText === undefined)
                throw executionError("publication_context_unavailable");
            const edited = await root.submit(
                {
                    type: "write",
                    requestId: `publication:${mission.conversationTurnId}`,
                    entry: {
                        kind: "workbench.published-response",
                        data: { missionId: mission._id },
                        edits: [
                            {
                                target: original.id,
                                action: "replace",
                                messages: [
                                    {
                                        ...answer,
                                        content: [
                                            ...answer.content.filter(
                                                (content) =>
                                                    content.type === "thinking",
                                            ),
                                            {
                                                type: "text",
                                                text: publishedText,
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                },
                context,
            );
            await edited.wait(context);
        },
        /** Stops the preview and waits for its last write. */
        async close() {
            observation?.detach();
            await write;
        },
    };
}
