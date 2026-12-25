"use node";

import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { executionError } from "@convex/execution/errors";
import { revisionRoute } from "@convex/execution/modelConfigurationCore";
import {
    MODEL_TRANSIENT_RETRY_POLICY,
    PI_LEASE_RENEW_INTERVAL_MS,
} from "@convex/resourcePolicy";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import {
    AgentDoc,
    type Conversation,
    createRegistry,
    GenerationTask,
    Harness,
    hook,
    SessionFailed,
} from "@earendil-works/pi-durable";
import type { FunctionReturnType } from "convex/server";
import {
    PI_MISSION_EXTENSION,
    PI_STATE_SECTION,
    piMissionInput,
} from "./modelInput";
import {
    modelCallSettings,
    SIMULATION_CONTEXT_WINDOW,
    SIMULATION_MODEL_ROUTE,
} from "./modelRouting";
import { createPiGeneration } from "./piGeneration";
import { recoverPiInvocationBody } from "./piInvocation";
import { createPiMissionTools } from "./piMissionTools";
import { configuredNativeModel } from "./piModelProfiles";
import { createPiModelRequest } from "./piModelRequest";
import { createNativeInputDelivery } from "./piNativeInput";
import { createPiReplyPublication } from "./piReplyPublication";
import { createPiRetainedOperations } from "./piRetainedOperations";
import { nativeRunSettlement } from "./piRunFailure";
import { createPiSlice } from "./piSlice";
import { openMissionPiStorage } from "./piStorage";
import { createPiTurnPreparation } from "./piTurnPreparation";

export { piToolMetadata } from "./piModelAdapter";

/** Pi owns generation/tool scheduling. Application callbacks retain admission, effects and adoption. */
export async function runPiMission(
    ctx: ActionCtx,
    args: { missionId: Id<"agentMissions">; expectedGeneration: number },
    writer: string,
    executionDeadlineAt: number,
) {
    const mission = await ctx.runQuery(
        internal.execution.piControlReads.state,
        args,
    );
    const simulated = mission.provenance === "simulation";
    const configuredModel = await ctx.runQuery(
        internal.modelConfiguration.forMission,
        { missionId: mission._id },
    );
    const route = configuredModel ? revisionRoute(configuredModel) : undefined;
    const settings = modelCallSettings(
        route ?? SIMULATION_MODEL_ROUTE,
    ).generation;
    const terminal = ["completed", "cancelled"].includes(mission.status);
    if (
        !terminal &&
        !simulated &&
        (!route || !process.env.OPENROUTER_API_KEY?.trim())
    )
        throw executionError(
            route ? "missing_configuration" : "missing_authorized_route",
        );
    const definition = getAgentDefinition(
        mission.definitionId,
        mission.definitionVersion,
    );
    const slice = createPiSlice();
    const { context } = slice;
    const storage = await openMissionPiStorage(
        ctx,
        args.missionId,
        args.expectedGeneration,
        writer,
        context,
    );
    if (!storage.lease) throw executionError("pi_writer_fenced");
    const { sessionId, writer: leaseWriter, epoch } = storage.lease;
    const piLease = { sessionId, writer: leaseWriter, epoch };
    const { base, model, simulation } = selectPiModel(
        configuredModel,
        route?.model,
        { simulated, terminal, maxOutputTokens: settings.maxOutputTokens },
    );
    slice.start(executionDeadlineAt);
    const operations = createPiRetainedOperations({
        ctx,
        args,
        piLease,
        definition,
        slice,
    });
    const generation = createPiGeneration({
        ctx,
        args,
        definition,
        connection: {
            base,
            simulation,
            route,
            settings,
        },
        slice,
        piLease,
        executionDeadlineAt,
    });
    const registry = createRegistry();
    let harness: Harness;
    let root: Conversation;
    let nativeSettled = false;
    const nativeDelivery = createNativeInputDelivery(ctx, args, storage);
    const turn = createPiTurnPreparation({
        ctx,
        args,
        definition,
        context,
        conversation: () => root,
        delivery: nativeDelivery,
        operations,
        offerTools: (current) => tools.offer(current),
        contextWindow: model.contextWindow,
        terminal,
    });
    const modelRequest = createPiModelRequest({
        ctx,
        args,
        definition,
        terminal,
        simulated,
        storage,
        piLease,
        slice,
        harness: () => harness,
        turn,
        operations,
        generation,
    });
    const publication = createPiReplyPublication({
        ctx,
        args,
        definition,
        mission,
        storage,
        slice,
    });
    const tools = await createPiMissionTools({
        ctx,
        args,
        definition,
        storage,
        slice,
        operations,
        registry,
        harness: () => harness,
        conversation: () => root,
        extension: {
            name: PI_MISSION_EXTENSION,
            sections: [
                {
                    key: PI_STATE_SECTION,
                    tag: false,
                    async render(input) {
                        try {
                            return await turn.renderStateSection(input);
                        } catch (error) {
                            slice.stop(error);
                            throw error;
                        }
                    },
                },
            ],
            tasks: [operations.task],
            hooks: [
                hook(GenerationTask, {
                    hasRetainedResponse: async ({ attempt, cutoff }, api) =>
                        modelRequest.hasRetainedResponse(
                            api.taskId,
                            attempt,
                            cutoff,
                        ),
                    async afterTools() {
                        operations.adoptPendingWakes();
                        if (await tools.completionAccepted()) return;
                        await turn.afterTools();
                    },
                    onYield: () => turn.onYield(),
                }),
            ],
        },
    });

    const models = createModels();
    models.setProvider(modelRequest.provider(base, settings.maxRetries));
    harness = await Harness.open(
        storage,
        {
            models,
            registry,
            settings: {
                toolExecution: "sequential",
                retry: MODEL_TRANSIENT_RETRY_POLICY,
                stream: {
                    maxRetries: settings.maxRetries,
                },
                compaction: {
                    enabled: true,
                    backgroundTokens: 0,
                },
            },
            onWake(value) {
                slice.recordWake(value, generation.retryAfterAt());
            },
            onReport({ error }) {
                slice.stop(error);
            },
        },
        context,
    );
    const heartbeat = setInterval(() => {
        void storage.renewLease().catch(slice.stop);
    }, PI_LEASE_RENEW_INTERVAL_MS);
    try {
        if (!terminal) {
            try {
                await operations.settle();
            } catch (error) {
                slice.stop(error);
                throw error;
            }
        }
        root = await harness.root(context, {
            agent: {
                model: { provider: base.id, modelId: model.id },
                thinkingLevel: "off",
                instructions: definition.instructions,
            },
        });
        publication.preview(harness, root, modelRequest.generating);
        if (!terminal) {
            const active = await harness.snapshot(AgentDoc, root.id, context);
            if (
                active?.model?.provider !== base.id ||
                active.model.modelId !== model.id ||
                active.thinkingLevel !== "off" ||
                active.instructions !== definition.instructions
            ) {
                await root.configure(
                    {
                        model: { provider: base.id, modelId: model.id },
                        thinkingLevel: "off",
                        instructions: definition.instructions,
                    },
                    context,
                );
            }
        }
        if (mission.status === "cancelled") {
            await root.abort(context);
            nativeSettled = true;
            return;
        }
        if (!terminal) await turn.refresh();
        if (!terminal || definition.nativeConversation) await turn.syncInputs();
        const submission = definition.nativeConversation
            ? undefined
            : await root.submit(
                  {
                      type: "input",
                      content: piMissionInput(definition.completionTransport),
                      requestId: `mission:${mission._id}`,
                  },
                  context,
              );
        await Promise.race([root.waitForIdle(context), slice.sleeping]);
        if (slice.yieldIfAsleep()) return;
        const settled = submission
            ? await submission.wait(context)
            : terminal
              ? { status: "done" as const }
              : await nativeRunSettlement(
                    {
                        harness,
                        storage,
                        conversationId: root.id,
                        missionId: args.missionId,
                    },
                    context,
                );
        await publication.replaceNativeReply(root);
        if (definition.nativeConversation && !slice.hasStopped())
            await nativeDelivery.synchronizeControls(root, context);
        nativeSettled =
            !slice.hasStopped() &&
            (await harness.inspect(context)).tasks.length === 0;
        if (settled.status !== "done") {
            const current = await ctx.runQuery(
                internal.execution.piControlReads.state,
                args,
            );
            const last = current.lastInvocationId
                ? await ctx.runQuery(
                      internal.execution.piControlReads.invocation,
                      {
                          invocationId: current.lastInvocationId,
                          expectedGeneration: args.expectedGeneration,
                      },
                  )
                : null;
            const json = last
                ? await recoverPiInvocationBody(
                      ctx,
                      last,
                      "received",
                      args,
                      context.abortSignal,
                  )
                : undefined;
            const response = json ? JSON.parse(json) : null;
            throw executionError(
                response?.kind === "blocked"
                    ? response.code
                    : settled.status === "unanswered" &&
                        settled.reason === "no_model"
                      ? "missing_authorized_route"
                      : "execution_interrupted",
            );
        }
        slice.throwIfFailed();
    } catch (error) {
        if (slice.isPlannedYield()) return;
        throw slice.fail(
            error instanceof SessionFailed && "cause" in error
                ? (error.cause ?? error)
                : error,
        );
    } finally {
        clearInterval(heartbeat);
        await publication.close();
        if (slice.hasStopped()) nativeSettled = false;
        const closing = slice.beginClosing();
        await harness.close(BACKGROUND_CONTEXT);
        await ctx.runMutation(internal.execution.piControl.closeWorker, {
            ...args,
            writer,
            nativeSettled,
            adoptedWakeCount: operations.adoptedWakeCount(),
            ...closing(),
        });
    }
}

/** The provider and model this mission generates with, and the scripted provider of a simulation. */
function selectPiModel(
    configured: FunctionReturnType<
        typeof internal.modelConfiguration.forMission
    >,
    routeModel: string | undefined,
    {
        simulated,
        terminal,
        maxOutputTokens,
    }: {
        simulated: boolean;
        terminal: boolean;
        maxOutputTokens: number | undefined;
    },
) {
    const faux = fauxProvider({
        models: [
            {
                id: "controlled",
                contextWindow: SIMULATION_CONTEXT_WINDOW,
                maxTokens: maxOutputTokens,
            },
        ],
    });
    const upstream = openrouterProvider();
    const nativeModel = configured
        ? configuredNativeModel(configured.model, configured.descriptor)
        : undefined;
    const base = simulated
        ? faux.provider
        : nativeModel
          ? {
                ...upstream,
                getModels: () => [nativeModel],
                getAllModels: () => [nativeModel],
            }
          : upstream;
    const model = simulated
        ? faux.getModel()
        : (base.getModels().find((m) => m.id === routeModel) ??
          (terminal ? base.getModels()[0] : undefined));
    if (!model) throw executionError("missing_authorized_route");
    return { base, model, simulation: simulated ? faux : undefined };
}
