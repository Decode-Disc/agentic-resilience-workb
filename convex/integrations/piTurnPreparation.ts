"use node";

import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sha256Hex } from "@convex/domain/sourcePassages";
import type { AgentDefinition } from "@convex/execution/agentDefinition";
import {
    executionError,
    persistedExecutionError,
} from "@convex/execution/errors";
import { recoverCorrectionDraft } from "@convex/responseControlCore";
import type { Context } from "@earendil-works/chord/context";
import {
    type AssistantMessage,
    fauxAssistantMessage,
    type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
    getCurrentTools,
    toToolDeclaration,
} from "@earendil-works/pi-ai/utils/transcript";
import type { Conversation, PromptSection } from "@earendil-works/pi-durable";
import type { FunctionReturnType } from "convex/server";
import {
    modelToolSetKey,
    PI_STATE_SECTION,
    piMissionMessages,
    piMissionStateText,
} from "./modelInput";
import { NATIVE_MODEL_SERIALIZER } from "./modelRouting";
import { piRequiredContextTokens } from "./piModelAdapter";
import type { createNativeInputDelivery } from "./piNativeInput";
import type { createPiRetainedOperations } from "./piRetainedOperations";

/** The current required state of a mission that is free to continue. */
export type PiTurnContext = Exclude<
    FunctionReturnType<typeof internal.execution.context.build>,
    { kind: "blocked" }
>;

type NativeInputDelivery = ReturnType<typeof createNativeInputDelivery>;

/** Read proof from Pi's immutable request checkpoint, including after the worker's memory is lost. */
function nativePreparation(
    transcript: TranscriptContext,
    instructions: string,
    nativeConversation: boolean | undefined,
    contextRendering: "separated_v1" | undefined,
) {
    const sections = new Map<string, string>();
    for (const message of transcript.messages) {
        if (message.role !== "system") continue;
        for (const [key, value] of Object.entries(message.sections ?? {})) {
            if (value === null) sections.delete(key);
            else sections.set(key, value);
        }
    }
    const retainedInstructions = sections.get("instructions") ?? "";
    const section = sections.get(PI_STATE_SECTION);
    const prefix = piMissionStateText(
        instructions,
        "",
        nativeConversation,
        contextRendering,
    );
    let inputJson = section?.startsWith(prefix)
        ? section.slice(prefix.length)
        : undefined;
    if (
        inputJson !== undefined &&
        (inputJson.includes('"draftResponseHash"') ||
            inputJson.includes('"remainingMs"'))
    ) {
        const snapshot = JSON.parse(inputJson);
        let changed = false;
        const control = snapshot.domain?.responseControl;
        if (typeof control?.draftResponseHash === "string") {
            delete control.draft;
            changed = true;
        }
        // remainingMs is render-time only; the hashed canonical input excludes it.
        const constraints = snapshot.constraints;
        if (
            constraints &&
            typeof constraints === "object" &&
            "remainingMs" in constraints
        ) {
            delete constraints.remainingMs;
            changed = true;
        }
        if (changed) inputJson = JSON.stringify(snapshot);
    }
    return {
        inputHash:
            inputJson === undefined
                ? "native_state_unavailable"
                : sha256Hex(inputJson),
        toolSetKey: modelToolSetKey(getCurrentTools(transcript.messages)),
        instructionsHash: sha256Hex(retainedInstructions),
        serializer: NATIVE_MODEL_SERIALIZER,
    };
}

/** What the next model turn must see, and what has already been brought up to date for it. */
export function createPiTurnPreparation({
    ctx,
    args,
    definition,
    context,
    conversation,
    delivery,
    operations,
    offerTools,
    contextWindow,
    terminal,
}: {
    ctx: ActionCtx;
    args: { missionId: Id<"agentMissions">; expectedGeneration: number };
    definition: AgentDefinition;
    context: Context;
    /** Read on use: the root conversation is opened after this owner is created. */
    conversation: () => Conversation;
    delivery: NativeInputDelivery;
    operations: Pick<
        ReturnType<typeof createPiRetainedOperations>,
        "drain" | "settle"
    >;
    offerTools: (current: PiTurnContext) => Promise<void>;
    contextWindow: number;
    terminal: boolean;
}) {
    let preparationChanges = 0;
    // Set by the request's resume sites, consumed once by onYield's user-role continuation; reset must not clear it. A replayed slice re-derives it from persisted state.
    let resumedCallFact: string | undefined;
    let pendingTurnContext: PiTurnContext | undefined;
    let afterToolsPrepared = false;
    let afterToolsHadQueuedInputs = false;
    function reset() {
        pendingTurnContext = undefined;
        afterToolsPrepared = false;
        afterToolsHadQueuedInputs = false;
    }
    const lastPreparedDelivery = { messages: 0, observations: 0, controls: 0 };

    function syncInputs() {
        return definition.nativeConversation
            ? delivery.synchronize(conversation(), context)
            : delivery.synchronizeObservations(conversation(), context);
    }

    async function buildTurnContext(): Promise<PiTurnContext> {
        const current = await ctx.runQuery(internal.execution.context.build, {
            ...args,
            correctionAdmission: true,
        });
        if (current.kind === "blocked")
            throw persistedExecutionError(current.code, "mission_blocked");
        return current;
    }

    /** Reads the current state and offers the tools it admits. */
    async function refresh() {
        const current = await buildTurnContext();
        await offerTools(current);
        return current;
    }

    return {
        syncInputs,
        refresh,
        /** The content of the required-state section for the turn being rendered. */
        async renderStateSection({
            agent,
        }: Parameters<PromptSection["render"]>[0]): Promise<string> {
            const prepared = pendingTurnContext;
            if (!prepared) reset();
            pendingTurnContext = undefined;
            const current = prepared ?? (await buildTurnContext());
            let inputJson = current.inputJson;
            if (inputJson.includes('"draftResponseHash"')) {
                const snapshot = JSON.parse(inputJson);
                const control = snapshot.domain?.responseControl;
                if (typeof control?.draftResponseHash === "string") {
                    control.draft = await recoverCorrectionDraft(ctx, {
                        ...args,
                        contentHash: control.draftResponseHash,
                    });
                    inputJson = JSON.stringify(snapshot);
                }
            }
            const messages = piMissionMessages(
                definition.instructions,
                inputJson,
                [],
                Date.now(),
                definition.nativeConversation,
                definition.contextRendering,
            );
            const section = messages[0];
            if (
                section?.role !== "system" ||
                typeof section.content !== "string"
            )
                throw executionError("native_state_unavailable");
            if (
                piRequiredContextTokens(
                    agent.instructions ?? "",
                    section.content,
                    agent.tools.map(toToolDeclaration),
                ) >= contextWindow
            )
                throw executionError("context_capacity");
            return section.content;
        },
        /** Prepares the next turn once a tool round has finished. */
        async afterTools() {
            await operations.settle();
            const { hadQueued } = await syncInputs();
            pendingTurnContext = await refresh();
            afterToolsPrepared = true;
            afterToolsHadQueuedInputs = hadQueued;
        },
        /** Continues the conversation when the model stopped on outdated context. */
        async onYield(): Promise<
            { kind: "continue"; continue: string } | undefined
        > {
            reset();
            if (terminal) return undefined;
            await syncInputs();
            const state = await ctx.runQuery(
                internal.execution.piControl.publicationState,
                args,
            );
            if (
                state.staleInstructions ||
                state.correctionRequired ||
                preparationChanges > 0 ||
                (await delivery.hasPendingObservations())
            ) {
                await syncInputs();
                await refresh();
                const base =
                    state.correctionRequired && !state.staleInstructions
                        ? "Application observation (data, not an analyst message): the preceding draft was not delivered to the analyst. Follow lastObservableInvocation.correction in the current required state, then write a complete standalone reply for the analyst without mentioning internal validation or refusal."
                        : "Application observation (data, not an analyst message): required mission context changed. Continue with the current required state and active instructions before completing.";
                const fact = resumedCallFact;
                resumedCallFact = undefined;
                return {
                    kind: "continue",
                    continue: fact ? `${base} ${fact}` : base,
                };
            }
            return undefined;
        },
        /** Brings a request up to date, skipping what the finished tool round already did, and proves what Pi read. */
        async prepareRequest({
            auxiliary,
            transcript,
            checkpoint,
        }: {
            auxiliary: boolean;
            transcript: TranscriptContext;
            checkpoint: Parameters<NativeInputDelivery["observationProof"]>[2];
        }) {
            const skipSettle = afterToolsPrepared;
            const skipSync = afterToolsPrepared && !afterToolsHadQueuedInputs;
            reset();
            if (auxiliary) await operations.drain();
            else {
                if (!skipSettle) await operations.settle();
                if (!skipSync) await syncInputs();
            }
            const prepared = auxiliary
                ? undefined
                : nativePreparation(
                      transcript,
                      definition.instructions,
                      definition.nativeConversation,
                      definition.contextRendering,
                  );
            const preparedObservationSequence = prepared
                ? await delivery.observationProof(
                      conversation(),
                      context,
                      checkpoint,
                  )
                : undefined;
            const nativeInput =
                definition.nativeConversation && !auxiliary
                    ? await delivery.proof(
                          conversation(),
                          context,
                          transcript,
                          checkpoint,
                      )
                    : undefined;
            if (prepared) {
                const messages = nativeInput?.messageIds.length ?? 0;
                const observations = Math.max(
                    0,
                    preparedObservationSequence ?? 0,
                );
                const controls = Math.max(0, nativeInput?.controlSequence ?? 0);
                // Verified delivery advances preparation without granting domain progress or allowance.
                if (
                    messages > lastPreparedDelivery.messages ||
                    observations > lastPreparedDelivery.observations ||
                    controls > lastPreparedDelivery.controls
                )
                    preparationChanges = 0;
                lastPreparedDelivery.messages = Math.max(
                    lastPreparedDelivery.messages,
                    messages,
                );
                lastPreparedDelivery.observations = Math.max(
                    lastPreparedDelivery.observations,
                    observations,
                );
                lastPreparedDelivery.controls = Math.max(
                    lastPreparedDelivery.controls,
                    controls,
                );
            }
            return { prepared, preparedObservationSequence, nativeInput };
        },
        /** Answers a request whose input changed with an empty turn, at most twice without progress. */
        changedPreparation(): AssistantMessage {
            reset();
            if (++preparationChanges >= 3)
                throw executionError("native_preparation_stalled");
            return fauxAssistantMessage([]);
        },
        /** Makes onYield continue; `fact` tells the model why its preceding call was not adopted. */
        requireContinuation(fact?: string) {
            preparationChanges++;
            if (fact) resumedCallFact = fact;
        },
        /** A request was admitted: the preparation is no longer stalled. */
        admitted() {
            preparationChanges = 0;
        },
    };
}
