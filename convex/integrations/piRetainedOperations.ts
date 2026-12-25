import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import {
    type AgentDefinition,
    modelOperationOutcome,
    type OperationOutcome,
} from "@convex/execution/agentDefinition";
import {
    classifyDispatchFailure,
    executionError,
    executionFailureCode,
} from "@convex/execution/errors";
import {
    PI_IN_SLICE_POLL_INTERVAL_MS,
    PI_IN_SLICE_WAIT_MS,
    PI_OPERATION_WAIT_POLL_MS,
    PI_RETAINED_OPERATION_BATCH,
} from "@convex/resourcePolicy";
import type { Context } from "@earendil-works/chord/context";
import {
    defineTask,
    type TaskId,
    type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import type { FunctionReturnType } from "convex/server";
import { recoverPiInvocationBody } from "./piInvocation";
import type { PiSlice } from "./piSlice";
import type { PiConvexStorage } from "./piStorage";

/** Dispatches retained operations and waits for their results within one worker slice. */
export function createPiRetainedOperations({
    ctx,
    args,
    piLease,
    definition,
    slice,
}: {
    ctx: ActionCtx;
    args: { missionId: Id<"agentMissions">; expectedGeneration: number };
    piLease: Pick<
        NonNullable<PiConvexStorage["lease"]>,
        "sessionId" | "writer" | "epoch"
    >;
    definition: AgentDefinition;
    slice: PiSlice;
}) {
    const waitedInSlice = new Set<Id<"agentOperationRequests">>();
    const pendingToolWakes = new Set<Id<"agentOperationRequests">>();
    const adoptedWakes = new Set<Id<"agentOperationRequests">>();

    async function dispatch(
        requestId: Id<"agentOperationRequests">,
        operationKind?: Doc<"agentOperationRequests">["input"]["kind"],
    ): Promise<OperationOutcome> {
        const scope = {
            requestId,
            piLease,
            expectedGeneration: args.expectedGeneration,
        };
        if (
            operationKind &&
            definition.operations[operationKind]?.executeInTransaction
        ) {
            try {
                return await ctx.runMutation(
                    internal.execution.operations.executeLocal,
                    scope,
                );
            } catch (error) {
                if (executionFailureCode(error) === "pi_writer_fenced")
                    throw error;
                return ctx.runMutation(
                    internal.execution.operations.settleLocalRollback,
                    {
                        ...scope,
                        failure: classifyDispatchFailure(
                            error,
                            "before_callback",
                        ),
                    },
                );
            }
        }
        return ctx.runAction(internal.execution.operations.dispatch, scope);
    }

    async function wakeStatus(requestId: Id<"agentOperationRequests">) {
        return ctx.runQuery(internal.execution.piControl.operationWakeStatus, {
            ...piLease,
            missionId: args.missionId,
            generation: args.expectedGeneration,
            requestId,
        });
    }

    async function waitBrieflyInSlice(
        requestId: Id<"agentOperationRequests">,
        signal: AbortSignal,
    ) {
        waitedInSlice.add(requestId);
        const until = slice.waitUntil(PI_IN_SLICE_WAIT_MS);
        while (Date.now() < until) {
            signal.throwIfAborted();
            const current = await wakeStatus(requestId);
            signal.throwIfAborted();
            if (
                current.outcome &&
                current.outcome.kind !== "waiting" &&
                (current.status === "observed" ||
                    current.status === "completed")
            ) {
                return dispatch(requestId);
            }
            const remaining = until - Date.now();
            if (remaining <= 0) break;
            await new Promise<void>((resolve) => {
                const done = () => {
                    clearTimeout(timer);
                    signal.removeEventListener("abort", done);
                    resolve();
                };
                const timer = setTimeout(
                    done,
                    Math.min(remaining, PI_IN_SLICE_POLL_INTERVAL_MS),
                );
                signal.addEventListener("abort", done, { once: true });
            });
        }
        signal.throwIfAborted();
        return undefined;
    }

    const waitOperation = defineTask<
        { requestId: Id<"agentOperationRequests"> },
        { phase: "read" },
        string
    >({
        name: "workbench.operation-result",
        version: 1,
        initial: () => ({ phase: "read" }),
        phases: {
            read: async (task, runtime, taskContext) => {
                const outcome = await dispatch(task.input.requestId);
                if (outcome.kind === "waiting") {
                    waitedInSlice.add(task.input.requestId);
                    slice.sleepUntil(Date.now() + PI_OPERATION_WAIT_POLL_MS);
                    // Graceful close retains the read checkpoint as pending, so a result can resume it before recovery.
                    await new Promise<void>((resolve) => {
                        if (runtime.signal.aborted) resolve();
                        else
                            runtime.signal.addEventListener(
                                "abort",
                                () => resolve(),
                                { once: true },
                            );
                    });
                    return;
                }
                await runtime.commit(
                    () => ({
                        status: "terminal",
                        outcome: {
                            status: "completed",
                            result: modelOperationOutcome(
                                definition,
                                task.input.requestId,
                                outcome,
                            ),
                        },
                    }),
                    taskContext,
                );
            },
        },
        abort: (_task, runtime, taskContext) =>
            runtime.commit(
                () => ({ status: "terminal", outcome: { status: "aborted" } }),
                taskContext,
            ),
    });

    /** The text the operation tool returns: dispatch, a brief wait, then a durable wait task. */
    async function resultText(
        request: {
            _id: Id<"agentOperationRequests">;
            input: Pick<Doc<"agentOperationRequests">["input"], "kind">;
        },
        api: ToolExecutionApi,
        toolContext: Context,
    ): Promise<string> {
        let outcome = await dispatch(request._id, request.input.kind);
        if (outcome.kind === "waiting") {
            const ready = await waitBrieflyInSlice(
                request._id,
                toolContext.abortSignal ?? slice.signal,
            );
            if (ready && ready.kind !== "waiting") {
                (toolContext.abortSignal ?? slice.signal).throwIfAborted();
                pendingToolWakes.add(request._id);
                outcome = ready;
            }
        }
        let text = modelOperationOutcome(definition, request._id, outcome);
        if (outcome.kind === "waiting") {
            let taskId = await api.memo<number>("wait-task", toolContext);
            if (taskId === undefined) {
                const id = await api.createTask(
                    waitOperation,
                    { requestId: request._id },
                    {
                        ownership: {
                            kind: "task",
                            taskId: api.taskId,
                        },
                    },
                    toolContext,
                );
                taskId = await api.memo("wait-task", id, toolContext);
            }
            const result = await api.waitForTask(
                taskId as TaskId<string>,
                toolContext,
            );
            if (result.state.outcome.status !== "completed")
                throw executionError("continuation_unavailable");
            text = result.state.outcome.result;
            if (waitedInSlice.has(request._id)) {
                const current = await wakeStatus(request._id);
                if (current.outcome && current.outcome.kind !== "waiting")
                    pendingToolWakes.add(request._id);
            }
        }
        return text;
    }

    async function drain(
        next: () => Promise<Doc<"agentOperationRequests"> | null> = () =>
            ctx.runQuery(internal.execution.piControlReads.nextOperation, args),
    ) {
        for (let count = 0; count < PI_RETAINED_OPERATION_BATCH; count++) {
            const pending = await next();
            if (!pending) return;
            const outcome = await dispatch(pending._id, pending.input.kind);
            if (outcome.kind === "waiting") {
                const ready = await waitBrieflyInSlice(
                    pending._id,
                    slice.signal,
                );
                if (!ready || ready.kind === "waiting") {
                    slice.resumeAfter(Date.now() + PI_OPERATION_WAIT_POLL_MS);
                    throw executionError("pi_slice_complete");
                }
                slice.signal.throwIfAborted();
                adoptedWakes.add(pending._id);
            }
        }
        if (await next()) throw executionError("pi_slice_complete");
    }

    /** Runs what is pending, then settles the finished tool round if there is one. */
    async function settle() {
        let step:
            | FunctionReturnType<
                  typeof internal.execution.piControlReads.settlement
              >
            | undefined;
        await drain(async () => {
            step = await ctx.runQuery(
                internal.execution.piControlReads.settlement,
                args,
            );
            return step.kind === "pending" ? step.request : null;
        });
        let invocationId =
            step?.kind === "returned" ? step.invocationId : undefined;
        if (step?.kind === "reference") {
            const output = await recoverPiInvocationBody(
                ctx,
                step.invocation,
                "adopted",
                args,
                slice.context.abortSignal,
            );
            if (output && JSON.parse(output).kind === "operations")
                invocationId = step.invocation._id;
        }
        if (!invocationId) return;
        const settled = await ctx.runMutation(
            internal.execution.invocations.settle,
            { invocationId, expectedGeneration: args.expectedGeneration },
        );
        if (settled.kind !== "ready")
            throw executionError("pending_operations");
    }

    return {
        dispatch,
        resultText,
        /** The durable wait, to be registered with the harness. */
        task: waitOperation,
        drain,
        settle,
        /** Counts the results a finished tool round has handed to the model. */
        adoptPendingWakes() {
            for (const id of pendingToolWakes) adoptedWakes.add(id);
            pendingToolWakes.clear();
        },
        adoptedWakeCount: () => adoptedWakes.size,
    };
}
