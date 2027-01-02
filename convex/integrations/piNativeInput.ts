import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { executionError } from "@convex/execution/errors";
import { verifyRetainedText } from "@convex/execution/retainedText";
import { PERSISTENCE_PAGE_SIZE } from "@convex/resourcePolicy";
import type { Context } from "@earendil-works/chord/context";
import type {
    AssistantMessage,
    TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { Conversation, EntryId } from "@earendil-works/pi-durable";
import type { FunctionReturnType } from "convex/server";
import { modelToolSetKey, nativeAnalystInput } from "./modelInput";
import { applicationNotice } from "./piModelAdapter";
import type { PiConvexStorage } from "./piStorage";

type InputSnapshot = FunctionReturnType<
    typeof internal.execution.piStore.inputSnapshot
>;
type NativeInput = FunctionReturnType<
    typeof internal.execution.piControl.admittedInputs
>[number];
type ControlInput = FunctionReturnType<
    typeof internal.execution.piStore.pendingControlInputs
>["entries"][number];
/** A deferred steering input must enter the transcript before later records can be delivered. */
type DeliveryStatus = "done" | "queued" | "deferred";
type Delivery = { sequence: number; deliver(): Promise<DeliveryStatus> };
type DeliveryResult = { hadQueued: boolean };
type ObservationEvent = FunctionReturnType<
    typeof internal.execution.piStore.pendingObservations
>["entries"][number];
type Frontier = FunctionReturnType<
    typeof internal.execution.piStore.preparationFrontier
>;

/** Merges admitted messages and confirmed observations under the existing durable writer lease. */
export function createNativeInputDelivery(
    ctx: ActionCtx,
    args: { missionId: Id<"agentMissions">; expectedGeneration: number },
    storage: PiConvexStorage,
) {
    let syncingInputs: Promise<DeliveryResult> | undefined;
    let nativeInputs: NativeInput[] = [];
    /**
     * Retained texts already read and hash-verified. Callers take each message or
     * event identity and its hash from a lease-checked read of this mission, so a
     * hit cannot hand over a text that mission does not own.
     */
    const verifiedTexts = new Map<string, string>();
    const verified = (
        text: Parameters<typeof verifyRetainedText>[0],
        content: string,
    ) => {
        const value = verifyRetainedText(text, content);
        verifiedTexts.set(text.contentHash, value);
        return value;
    };
    const lease = () => {
        if (!storage.lease) throw executionError("pi_writer_fenced");
        return storage.lease;
    };
    async function inputBodyText(
        message: NativeInput["messages"][number],
        context: Context,
        controlMessageId?: Id<"agentMessageDeliveries">,
    ) {
        if ("text" in message) return message.text;
        const known = verifiedTexts.get(message.contentHash);
        if (known !== undefined) return known;
        const scope = { ...lease(), ...message };
        const read = (index: number) => {
            context.abortSignal?.throwIfAborted();
            return ctx.runQuery(
                internal.execution.piStore.nativeInputFragment,
                {
                    ...scope,
                    controlMessageId,
                    index,
                },
            );
        };
        const first = await read(0);
        const parts = [first.content];
        for (let index = 1; index < first.fragmentCount; index++)
            parts.push((await read(index)).content);
        return verified(
            { ...first, contentHash: message.contentHash },
            parts.join(""),
        );
    }
    async function controls({
        controls: first,
        controlsThroughCreationTime: throughCreationTime,
    }: InputSnapshot) {
        const result: ControlInput[] = first ? [...first.entries] : [];
        let cursor: string | null = first?.cursor ?? null;
        // Without a first page the query itself refuses a session that has no conversation.
        let more = !first || cursor !== null;
        while (more) {
            const page: FunctionReturnType<
                typeof internal.execution.piStore.pendingControlInputs
            > = await ctx.runQuery(
                internal.execution.piStore.pendingControlInputs,
                {
                    ...lease(),
                    paginationOpts: {
                        numItems: PERSISTENCE_PAGE_SIZE.nativeInputs,
                        cursor,
                    },
                    throughCreationTime,
                },
            );
            result.push(...page.entries);
            cursor = page.cursor;
            more = cursor !== null;
        }
        return result;
    }
    async function deliverControl(
        root: Conversation,
        context: Context,
        exchange: ControlInput,
    ) {
        const command = await inputBodyText(
            exchange.command,
            context,
            exchange.messageId,
        );
        if (
            exchange.expectedCommand
                ? command !== exchange.expectedCommand
                : !command.trim()
        )
            throw executionError("native_control_unavailable");
        const text = await inputBodyText(
            exchange.confirmation,
            context,
            exchange.messageId,
        );
        const confirmation: AssistantMessage = {
            role: "assistant",
            content: [{ type: "text", text }],
            api: "application-control",
            provider: "application",
            model: "deterministic-control",
            usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    total: 0,
                },
            },
            stopReason: "stop",
            timestamp: exchange.confirmedAt,
        };
        const submission = await root.submit(
            {
                type: "write",
                requestId: `control:${exchange.messageId}`,
                entry: {
                    kind: "workbench.control-command",
                    data: {
                        messageId: exchange.messageId,
                        confirmationMessageId: exchange.confirmationMessageId,
                    },
                    model: [
                        {
                            role: "user",
                            content: command,
                            timestamp: exchange.createdAt,
                        },
                        confirmation,
                    ],
                },
            },
            context,
        );
        const result = await submission.status(context);
        if (result.status === "queued") return "queued" as const;
        if (result.status !== "done")
            throw executionError("native_control_unavailable");
        await ctx.runMutation(internal.execution.piStore.recordControlInputs, {
            ...lease(),
            messageIds: [exchange.messageId],
        });
        return "done" as const;
    }
    async function synchronizeControls(root: Conversation, context: Context) {
        const snapshot = await ctx.runMutation(
            internal.execution.piStore.inputSnapshot,
            lease(),
        );
        for (const exchange of await controls(snapshot))
            await deliverControl(root, context, exchange);
    }
    async function writeObservation(
        root: Conversation,
        context: Context,
        input: {
            requestId: string;
            kind: string;
            sequence: number;
            json: string;
            timestamp: number;
        },
    ) {
        const submission = await root.submit(
            {
                type: "write",
                requestId: input.requestId,
                entry: {
                    kind: input.kind,
                    data: { sequence: input.sequence },
                    model: [
                        {
                            role: "user",
                            content: applicationNotice(`\n${input.json}`),
                            timestamp: input.timestamp,
                        },
                    ],
                },
            },
            context,
        );
        const result = await submission.status(context);
        if (result.status === "queued") return "queued" as const;
        if (result.status !== "done")
            throw executionError("native_observation_unavailable");
        const retained = await storage.submissionByRequest(
            root.id,
            input.requestId,
            context,
        );
        if (!retained?.entry)
            throw executionError("native_observation_unavailable");
        const record = await storage.entry(retained.entry, context);
        const data = record?.entry.data;
        if (
            !data ||
            typeof data !== "object" ||
            Array.isArray(data) ||
            typeof data.sequence !== "number"
        )
            throw executionError("native_observation_invalid");
        await ctx.runMutation(
            internal.execution.piStore.recordObservationInput,
            { ...lease(), sequence: data.sequence, entryId: retained.entry },
        );
        return "done" as const;
    }
    async function observationText(
        event: ObservationEvent,
        context: Context,
        firstFragment?: string,
    ) {
        const known = verifiedTexts.get(event.contentHash);
        if (known !== undefined) return known;
        const parts = firstFragment === undefined ? [] : [firstFragment];
        for (let index = parts.length; index < event.fragmentCount; index++) {
            context.abortSignal?.throwIfAborted();
            parts.push(
                await ctx.runQuery(
                    internal.execution.piStore.readObservationFragment,
                    {
                        ...lease(),
                        eventId: event.eventId,
                        expectedHash: event.contentHash,
                        index,
                    },
                ),
            );
        }
        return verified(event, parts.join(""));
    }
    async function* observations(
        root: Conversation,
        context: Context,
        snapshot: InputSnapshot,
    ): AsyncGenerator<Delivery> {
        if (snapshot.acknowledged === null) return;
        const through = snapshot.throughSequence;
        let after = snapshot.acknowledged;
        let first = snapshot.observation;
        while (after < through) {
            context.abortSignal?.throwIfAborted();
            const event =
                first ??
                (
                    await ctx.runQuery(
                        internal.execution.piStore.pendingObservations,
                        { ...lease(), after, through },
                    )
                ).entries[0];
            const firstFragment = first?.firstFragment;
            first = null;
            if (!event) throw executionError("native_observation_gap");
            yield {
                sequence: event.sequence,
                deliver: async () => {
                    const value: unknown = JSON.parse(
                        await observationText(event, context, firstFragment),
                    );
                    return writeObservation(root, context, {
                        requestId: `observation:${event.eventId}`,
                        kind: "application.observation",
                        sequence: event.sequence,
                        json: JSON.stringify({
                            version: 1,
                            topic: event.topic,
                            sequence: event.sequence,
                            historyReference: event.eventId,
                            actor: event.actor,
                            occurredAt: event.occurredAt,
                            value,
                        }),
                        timestamp: event.occurredAt,
                    });
                },
            };
            after = event.sequence;
        }
    }
    async function synchronizeObservations(
        root: Conversation,
        context: Context,
    ) {
        const snapshot = await ctx.runMutation(
            internal.execution.piStore.inputSnapshot,
            lease(),
        );
        for await (const observation of observations(root, context, snapshot))
            if ((await observation.deliver()) === "queued")
                return { hadQueued: true };
        return { hadQueued: false };
    }
    async function synchronize(root: Conversation, context: Context) {
        if (syncingInputs) return syncingInputs;
        syncingInputs = (async () => {
            const snapshot = await ctx.runMutation(
                internal.execution.piStore.inputSnapshot,
                lease(),
            );
            nativeInputs = snapshot.inputs;
            const deliveries: Delivery[] = nativeInputs.map((input) => ({
                sequence: input.nativeInputSequence,
                deliver: async () => {
                    const messages = [];
                    for (const message of input.messages)
                        messages.push({
                            text: await inputBodyText(message, context),
                        });
                    const submission = await root.submit(
                        {
                            type: "input",
                            requestId: input.requestId,
                            whenBusy: "steer",
                            content: nativeAnalystInput(messages),
                            entry: {
                                kind: "workbench.analyst-input",
                                data: {
                                    missionId: args.missionId,
                                    instructionVersion:
                                        input.instructionVersion,
                                    messageIds: input.messages.map(
                                        (m) => m.messageId,
                                    ),
                                },
                            },
                        },
                        context,
                    );
                    return (await submission.status(context)).status ===
                        "queued"
                        ? "deferred"
                        : "done";
                },
            }));
            for (const exchange of await controls(snapshot))
                deliveries.push({
                    sequence: exchange.nativeInputSequence,
                    deliver: () => deliverControl(root, context, exchange),
                });
            deliveries.sort((a, b) => a.sequence - b.sequence);
            let index = 0;
            let hadQueued = false;
            for await (const observation of observations(
                root,
                context,
                snapshot,
            )) {
                let next = deliveries[index];
                while (next && next.sequence < observation.sequence) {
                    context.abortSignal?.throwIfAborted();
                    const status = await next.deliver();
                    if (status === "deferred") return { hadQueued: true };
                    if (status === "queued") hadQueued = true;
                    next = deliveries[++index];
                }
                if ((await observation.deliver()) === "queued")
                    return { hadQueued: true };
            }
            for (const delivery of deliveries.slice(index)) {
                context.abortSignal?.throwIfAborted();
                const status = await delivery.deliver();
                if (status === "deferred") return { hadQueued: true };
                if (status === "queued") hadQueued = true;
            }
            return { hadQueued };
        })();
        try {
            return await syncingInputs;
        } finally {
            syncingInputs = undefined;
        }
    }
    async function hasPendingObservations() {
        const page = await ctx.runQuery(
            internal.execution.piStore.pendingObservations,
            lease(),
        );
        return (
            page.acknowledged === null ||
            page.acknowledged < page.throughSequence
        );
    }
    async function observationProof(
        root: Conversation,
        context: Context,
        cutoff: number,
        frontier: Frontier,
    ) {
        if (frontier.acknowledged === null) return -1;
        if (frontier.acknowledgedEntry === null) return frontier.acknowledged;
        if (frontier.acknowledgedEntry > cutoff) return -1;
        const retained = await storage.entry(
            frontier.acknowledgedEntry as EntryId,
            context,
        );
        const data = retained?.entry.data;
        if (
            retained?.entry.conversationId !== root.id ||
            retained.entry.kind !== "application.observation" ||
            !data ||
            typeof data !== "object" ||
            Array.isArray(data) ||
            data.sequence !== frontier.acknowledged
        )
            throw executionError("native_observation_invalid");
        return frontier.acknowledged;
    }
    async function controlProof(
        root: Conversation,
        context: Context,
        cutoff: number,
        frontier: Frontier["control"],
    ) {
        if (!frontier) return 0;
        const submission = await storage.submissionByRequest(
            root.id,
            `control:${frontier.messageId}`,
            context,
        );
        if (!submission?.entry || submission.entry > cutoff) return -1;
        const retained = await storage.entry(submission.entry, context);
        const data = retained?.entry.data;
        if (
            retained?.entry.kind !== "workbench.control-command" ||
            !data ||
            typeof data !== "object" ||
            Array.isArray(data) ||
            data.messageId !== frontier.messageId
        )
            throw executionError("native_control_unavailable");
        return frontier.sequence;
    }

    async function inputProof(
        root: Conversation,
        context: Context,
        transcript: TranscriptContext,
        cutoff: EntryId,
        control: Frontier["control"],
    ) {
        const messageIds: Id<"agentMessageDeliveries">[] = [];
        for (const input of nativeInputs) {
            const submission = await storage.submissionByRequest(
                root.id,
                input.requestId,
                context,
            );
            if (!submission?.entry || submission.entry > cutoff) continue;
            const retained = await storage.entry(submission.entry, context);
            const data = retained?.entry.data;
            if (
                retained?.entry.kind !== "workbench.analyst-input" ||
                !data ||
                typeof data !== "object" ||
                Array.isArray(data) ||
                data.missionId !== args.missionId ||
                typeof data.instructionVersion !== "number" ||
                !Array.isArray(data.messageIds) ||
                !data.messageIds.every((id) => typeof id === "string")
            )
                throw executionError("native_input_unavailable");
            messageIds.push(
                ...(data.messageIds as Id<"agentMessageDeliveries">[]),
            );
        }
        return {
            messageIds,
            toolSetKey: modelToolSetKey(getCurrentTools(transcript.messages)),
            controlSequence: await controlProof(root, context, cutoff, control),
        };
    }

    /**
     * Proves what a request's checkpoint contains, against one read of both
     * frontiers taken now. Analyst inputs and controls need the transcript.
     */
    async function proof(
        root: Conversation,
        context: Context,
        checkpoint: unknown,
        transcript?: TranscriptContext,
    ) {
        if (
            !checkpoint ||
            typeof checkpoint !== "object" ||
            !("cutoff" in checkpoint) ||
            typeof checkpoint.cutoff !== "number"
        )
            throw executionError("pi_request_task_unavailable");
        const cutoff = checkpoint.cutoff as EntryId;
        const frontier = await ctx.runQuery(
            internal.execution.piStore.preparationFrontier,
            lease(),
        );
        return {
            observationSequence: await observationProof(
                root,
                context,
                cutoff,
                frontier,
            ),
            nativeInput: transcript
                ? await inputProof(
                      root,
                      context,
                      transcript,
                      cutoff,
                      frontier.control,
                  )
                : undefined,
        };
    }

    return {
        synchronize,
        synchronizeControls,
        synchronizeObservations,
        proof,
        hasPendingObservations,
    };
}
