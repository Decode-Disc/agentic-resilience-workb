import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import {
    type AgentDefinition,
    agentToolSchemas,
    modelOperationOutcome,
    renderCompletionToolOutcome,
    renderCompletionToolRefusal,
    SUBMIT_COMPLETION_TOOL,
} from "@convex/execution/agentDefinition";
import { executionError } from "@convex/execution/errors";
import {
    operationInputFeedback,
    placeMisplacedFields,
    repairDiagnostic,
} from "@convex/execution/operationContracts";
import {
    AgentDoc,
    type Conversation,
    defineExtension,
    defineTool,
    type Extension,
    type Harness,
    type Registry,
} from "@earendil-works/pi-durable";
import type { GenericValidator } from "convex/values";
import { ValidationError, validate } from "convex-helpers/validators";
import { lookupPiOperation, recoverHistoricalCompletion } from "./piInvocation";
import { piExecutionMode, piToolMetadata } from "./piModelAdapter";
import type { createPiRetainedOperations } from "./piRetainedOperations";
import type { PiSlice } from "./piSlice";
import type { openMissionPiStorage } from "./piStorage";
import type { PiTurnContext } from "./piTurnPreparation";

/**
 * Refuses arguments with the repairs the application records for them. Pi's own validation runs after this and would
 * repeat the whole submission to the model without saying where its text stops being valid.
 */
function admittedArguments(validator: GenericValidator, input: unknown) {
    try {
        validate(validator, input, { throw: true });
    } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        throw new Error(
            operationInputFeedback(validator, error, input)
                .map(repairDiagnostic)
                .join("\n"),
        );
    }
    return input;
}

/** The tools offered to Pi, installed with the mission extension that carries them. */
export async function createPiMissionTools({
    ctx,
    args,
    definition,
    storage,
    slice,
    operations,
    registry,
    extension,
    harness,
    conversation,
}: {
    ctx: ActionCtx;
    args: { missionId: Id<"agentMissions">; expectedGeneration: number };
    definition: AgentDefinition;
    storage: Awaited<ReturnType<typeof openMissionPiStorage>>;
    slice: PiSlice;
    operations: Pick<
        ReturnType<typeof createPiRetainedOperations>,
        "resultText" | "dispatch"
    >;
    registry: Registry;
    /** Everything of the extension except its tools. */
    extension: Omit<Extension, "tools">;
    /** Read on use: the harness and its root are opened after the tools are installed. */
    harness: () => Harness;
    conversation: () => Conversation;
}) {
    const { context } = slice;

    async function buildTools(snapshot?: unknown) {
        const projected = agentToolSchemas(definition, snapshot);
        const all = agentToolSchemas(definition);
        const operationTools = await Promise.all(
            Object.entries(definition.operations).map(
                async ([name, operation]) => {
                    const schema = projected[name] ?? all[name] ?? operation;
                    return defineTool({
                        ...(await piToolMetadata(name, schema)),
                        prepareArguments: (input) =>
                            // The same placement as the retained request, so both judge one submission alike.
                            admittedArguments(
                                schema.inputValidator,
                                placeMisplacedFields(
                                    schema.inputValidator,
                                    input,
                                ),
                            ),
                        // The model-facing projection carries no effect kind.
                        executionMode: piExecutionMode(
                            name,
                            operation.effectKind,
                        ),
                        async execute(_input, api, toolContext) {
                            try {
                                const request = await lookupPiOperation(
                                    ctx,
                                    { ...args, callId: api.callId },
                                    toolContext.abortSignal,
                                );
                                if (!request)
                                    throw executionError(
                                        "operation_correlation_invalid",
                                    );
                                const text = await operations.resultText(
                                    request,
                                    api,
                                    toolContext,
                                );
                                return {
                                    output: [{ type: "text" as const, text }],
                                };
                            } catch (error) {
                                slice.stop(error);
                                throw error;
                            }
                        },
                    });
                },
            ),
        );
        if (definition.completionTransport !== "native_tool")
            return operationTools;
        const completionSchema =
            projected[SUBMIT_COMPLETION_TOOL] ?? all[SUBMIT_COMPLETION_TOOL];
        if (!completionSchema)
            throw executionError("definition_contract_invalid");
        const completionTool = defineTool({
            ...(await piToolMetadata(SUBMIT_COMPLETION_TOOL, completionSchema)),
            prepareArguments: (input) =>
                admittedArguments(completionSchema.inputValidator, input),
            executionMode: piExecutionMode(SUBMIT_COMPLETION_TOOL, undefined),
            async execute(_input, api) {
                try {
                    if (!storage.lease)
                        throw executionError("pi_writer_fenced");
                    const lease = storage.lease;
                    const lookup = {
                        ...lease,
                        callId: api.callId,
                    };
                    const read =
                        internal.execution.piControlReads.completionDisposition;
                    let disposition = await ctx.runQuery(read, lookup);
                    if (disposition.kind === "historical") {
                        await recoverHistoricalCompletion(
                            ctx,
                            lease,
                            disposition.invocation,
                            context.abortSignal,
                        );
                        disposition = await ctx.runQuery(read, lookup);
                    }
                    if (disposition.kind === "historical")
                        throw executionError("completion_correlation_invalid");
                    if (disposition.kind === "operation") {
                        const outcome = await operations.dispatch(
                            disposition.requestId,
                        );
                        return {
                            output: [
                                {
                                    type: "text" as const,
                                    text: modelOperationOutcome(
                                        definition,
                                        disposition.requestId,
                                        outcome,
                                    ),
                                },
                            ],
                        };
                    }
                    if (disposition.kind === "accepted") {
                        return {
                            output: [
                                {
                                    type: "text" as const,
                                    text: renderCompletionToolOutcome({
                                        kind: "accepted",
                                    }),
                                },
                            ],
                            control: { terminate: true },
                        };
                    }
                    if (disposition.kind === "pending")
                        throw executionError("pi_slice_complete");
                    return {
                        isError: true,
                        output: [
                            {
                                type: "text" as const,
                                text: renderCompletionToolRefusal(
                                    disposition.code,
                                    disposition.correction,
                                ),
                            },
                        ],
                    };
                } catch (error) {
                    slice.stop(error);
                    throw error;
                }
            },
        });
        return [...operationTools, completionTool];
    }

    let tools = await buildTools();
    function install() {
        registry.install(defineExtension({ ...extension, tools }));
    }
    install();

    return {
        /** Offers the model the tools admitted by the current state. */
        async offer(current: PiTurnContext) {
            const snapshot: unknown = JSON.parse(current.inputJson);
            const admission = current.workbenchOperationAdmission ?? snapshot;
            tools = await buildTools(admission);
            install();
            const offered = new Set(
                Object.keys(agentToolSchemas(definition, admission)),
            );
            const modelTools = tools.filter((tool) => offered.has(tool.name));
            const root = conversation();
            const previous = (
                await harness().snapshot(AgentDoc, root.id, context)
            )?.modelTools;
            if (
                !Array.isArray(previous) ||
                previous.length !== modelTools.length ||
                modelTools.some((tool, index) => tool.name !== previous[index])
            ) {
                await root.configure({ modelTools }, context);
            }
        },
        /** Whether the completion tool already ended the mission, so no further turn is prepared. */
        async completionAccepted() {
            if (
                definition.completionTransport !== "native_tool" ||
                !storage.lease
            )
                return false;
            const lease = storage.lease;
            const read =
                internal.execution.piControlReads.terminalCompletionAccepted;
            let accepted = await ctx.runQuery(read, lease);
            if (typeof accepted === "object") {
                await recoverHistoricalCompletion(
                    ctx,
                    lease,
                    accepted.invocation,
                    context.abortSignal,
                );
                accepted = await ctx.runQuery(read, lease);
            }
            return accepted === true;
        },
    };
}
