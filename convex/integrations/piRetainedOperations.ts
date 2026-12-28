import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import {
    documentaryControlTargets,
    isDocumentaryControl,
} from "@convex/domain/documentaryControls";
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
    MAX_CONCURRENT_DOCUMENTARY_CONTROLS,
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
    const adoptedWakes = new Set<Id<"agentOperationRequests">>();
    const heldTargets: string[][] = [];
    const controlWaiters = new Set<() => void>();
    let blockedControls = 0;
    let settledControls = 0;
    const inFlight = new Map<
        Id<"agentOperationRequests">,
        Promise<OperationOutcome>
    >();

    /** Resolves when a control of this slice settles. */
    async function nextControlSettlement(signal: AbortSignal) {
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
            const wake = () => {
                signal.removeEventListener("abort", abort);
                resolve();
            };
            const abort = () => {
                controlWaiters.delete(wake);
                reject(signal.reason);
            };
            controlWaiters.add(wake);
            signal.addEventListener("abort", abort, { once: true });
        });
    }

    /** Runs a control once a slot is free and no control in flight shares its target. */
    async function inControlSlot<T>(
        targets: string[],
        signal: AbortSignal,
        run: () => Promise<T>,
    ) {
        while (
            heldTargets.length >= MAX_CONCURRENT_DOCUMENTARY_CONTROLS ||
            heldTargets.some((held) => held.some((t) => targets.includes(t)))
        )
            await nextControlSettlement(signal);
        heldTargets.push(targets);
        try {
            return await run();
        } finally {
            heldTargets.splice(heldTargets.indexOf(targets), 1);
            settledControls++;
            for (const wake of controlWaiters) wake();
            controlWaiters.clear();
        }
    }

    /** Dispatches a control, waiting for its siblings while the remaining budget does not admit it beside them. */
    async function dispatchControl(
        request: Pick<Doc<"agentOperationRequests">, "_id" | "input">,
        signal: AbortSignal,
    ) {
        for (;;) {
            const settledBefore = settledControls;
            const outcome = await dispatch(request._id, request.input.kind);
            if (
                outcome.kind !== "unavailable" ||
                outcome.code !== "operation_in_progress"
            )
                return outcome;
            // A sibling that settled during the dispatch already freed what this control lacked.
            if (settledControls !== settledBefore) continue;
            if (blockedControls + 1 >= heldTargets.length) return outcome;
            blockedControls++;
            try {
                await nextControlSettlement(signal);
            } finally {
                blockedControls--;
            }
        }
    }

    /**
     * Calls of one round that ask the same thing share a stored request. The server takes a second dispatch of a
     * running request for a lost one and blocks the mission, so overlapping dispatches join the one in flight.
     */
    function dispatch(
        requestId: Id<"agentOperationRequests">,
        operationKind?: Doc<"agentOperationRequests">["input"]["kind"],
    ): Promise<OperationOutcome> {
        let pending = inFlight.get(requestId);
        if (!pending) {
            pending = dispatchToServer(requestId, operationKind).finally(() =>
                inFlight.delete(requestId),
            );
            inFlight.set(requestId, pending);
        }
        return pending;
    }

    async function dispatchToServer(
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

    async function sleepAbortable(ms: number, signal: AbortSignal) {
        signal.throwIfAborted();
        await new Promise<void>((resolve) => {
            const done = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", done);
                resolve();
            };
            const timer = setTimeout(done, Math.max(1, ms));
            signal.addEventListener("abort", done, { once: true });
        });
        signal.throwIfAborted();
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
            await sleepAbortable(
                Math.min(remaining, PI_IN_SLICE_POLL_INTERVAL_MS),
                signal,
            );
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
        request: Pick<Doc<"agentOperationRequests">, "_id" | "input">,
        api: ToolExecutionApi,
        toolContext: Context,
    ): Promise<string> {
        const signal =
            toolContext.abortSignal && toolContext.abortSignal !== slice.signal
                ? AbortSignal.any([toolContext.abortSignal, slice.signal])
                : slice.signal;
        if (!isDocumentaryControl(request.input.kind))
            return awaitedText(
                request,
                await dispatch(request._id, request.input.kind),
                signal,
                api,
                toolContext,
            );
        return inControlSlot(
            documentaryControlTargets(request.input),
            signal,
            async () =>
                awaitedText(
                    request,
                    await dispatchControl(request, signal),
                    signal,
                    api,
                    toolContext,
                ),
        );
    }

    async function awaitedText(
        request: Pick<Doc<"agentOperationRequests">, "_id">,
        dispatched: OperationOutcome,
        signal: AbortSignal,
        api: ToolExecutionApi,
        toolContext: Context,
    ): Promise<string> {
        let outcome = dispatched;
        if (outcome.kind === "waiting") {
            const ready = await waitBrieflyInSlice(request._id, signal);
            if (ready && ready.kind !== "waiting") {
                signal.throwIfAborted();
                adoptedWakes.add(request._id);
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
                if (current.outcome && current.outcome.kind !== "waiting") {
                    adoptedWakes.add(request._id);
                }
            }
        }
        return text;
    }

    async function waitAnyBrieflyInSlice(
        requestIds: readonly Id<"agentOperationRequests">[],
        signal: AbortSignal,
    ) {
        for (const id of requestIds) waitedInSlice.add(id);
        const deadline = slice.waitUntil(PI_IN_SLICE_WAIT_MS);
        while (Date.now() < deadline) {
            signal.throwIfAborted();
            const statuses = await Promise.all(
                requestIds.map(async (id) => ({
                    id,
                    status: await wakeStatus(id),
                })),
            );
            signal.throwIfAborted();
            const settled = statuses.find(
                (entry) =>
                    entry.status.outcome &&
                    entry.status.outcome.kind !== "waiting" &&
                    (entry.status.status === "observed" ||
                        entry.status.status === "completed"),
            );
            if (settled) {
                await dispatch(settled.id);
                return settled.id;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            await sleepAbortable(
                Math.min(PI_IN_SLICE_POLL_INTERVAL_MS, remaining),
                signal,
            );
        }
        signal.throwIfAborted();
        return null;
    }

    /** The request a drain settles before anything else; none while only controls, or work they hold back, remain. */
    function nextToSettle(
        requests: Doc<"agentOperationRequests">[],
        controlsWaiting: boolean,
    ) {
        const settling = requests.find(
            ({ status, input }) =>
                status !== "pending" &&
                !(status === "waiting" && isDocumentaryControl(input.kind)),
        );
        if (settling) return settling;
        const next = requests.find(({ status }) => status === "pending");
        if (!next || isDocumentaryControl(next.input.kind)) return;
        // Another effect cannot start beside a control: dispatching it would only be refused until that control settles.
        const isRead =
            definition.operations[next.input.kind]?.effectKind === "read";
        return controlsWaiting && !isRead ? undefined : next;
    }

    async function drain(
        next: () => Promise<Doc<"agentOperationRequests"> | null> = () =>
            ctx.runQuery(internal.execution.piControlReads.nextOperation, args),
    ) {
        for (let count = 0; count < PI_RETAINED_OPERATION_BATCH; count++) {
            const first = await next();
            if (!first) return;
            // Anything engaged comes before what is pending, so only a control in first place can have others to join it.
            const requests = isDocumentaryControl(first.input.kind)
                ? await ctx.runQuery(
                      internal.execution.piControlReads.pendingOperations,
                      { ...args, limit: PI_RETAINED_OPERATION_BATCH },
                  )
                : [first];
            const waiting = requests.filter(
                ({ status, input }) =>
                    status === "waiting" && isDocumentaryControl(input.kind),
            );
            const settling = nextToSettle(requests, waiting.length > 0);
            if (settling) {
                const outcome = await dispatch(
                    settling._id,
                    settling.input.kind,
                );
                if (outcome.kind === "waiting") {
                    const ready = await waitBrieflyInSlice(
                        settling._id,
                        slice.signal,
                    );
                    if (!ready || ready.kind === "waiting") yieldSlice();
                    slice.signal.throwIfAborted();
                    adoptedWakes.add(settling._id);
                }
                continue;
            }
            // Only controls can progress: fill the free slots, then wait for whichever settles first.
            const held = waiting.map(({ _id, input }) => ({
                id: _id,
                targets: documentaryControlTargets(input),
            }));
            for (const { _id, input, status } of requests) {
                if (held.length >= MAX_CONCURRENT_DOCUMENTARY_CONTROLS) break;
                if (status !== "pending" || !isDocumentaryControl(input.kind))
                    continue;
                const targets = documentaryControlTargets(input);
                if (
                    held.some((h) => h.targets.some((t) => targets.includes(t)))
                )
                    continue;
                const outcome = await dispatch(_id, input.kind);
                if (outcome.kind === "waiting") held.push({ id: _id, targets });
            }
            if (!held.length) continue;
            const settled = await waitAnyBrieflyInSlice(
                held.map(({ id }) => id),
                slice.signal,
            );
            if (!settled) yieldSlice();
            slice.signal.throwIfAborted();
            adoptedWakes.add(settled);
        }
        if (await next()) throw executionError("pi_slice_complete");
    }

    /** Ends this worker's work until a retained result is worth looking for again. */
    function yieldSlice(): never {
        slice.resumeAfter(Date.now() + PI_OPERATION_WAIT_POLL_MS);
        throw executionError("pi_slice_complete");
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
        adoptedWakeCount: () => adoptedWakes.size,
    };
}
