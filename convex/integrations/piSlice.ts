import { executionError, executionFailureCode } from "@convex/execution/errors";
import {
    NATIVE_WORKER_POLICY,
    PI_SLICE_YIELD_SAFETY_MS,
    PI_WORKER_SLICE_MS,
} from "@convex/resourcePolicy";
import {
    BACKGROUND_CONTEXT,
    withAbortSignal,
} from "@earendil-works/chord/context";
import type { Wake } from "@earendil-works/pi-durable";

/** The lifetime of one worker slice: why it stops, when it is over and when the next one wakes. */
export function createPiSlice() {
    const abort = new AbortController();
    const context = withAbortSignal(abort.signal, BACKGROUND_CONTEXT);
    let startedAt: number;
    let deadline: number;
    let failure: unknown;
    let wake: Wake = { active: true };
    let resumeAt: number | undefined;
    let yieldSleep!: () => void;
    const sleeping = new Promise<void>((resolve) => {
        yieldSleep = resolve;
    });
    const plannedYield = () =>
        executionFailureCode(failure) === "pi_slice_complete";

    /** Sets the next wake without ending the slice. */
    function resumeAfter(time: number) {
        resumeAt = time;
    }
    /** Sets the next wake and releases whoever waits for the slice to fall asleep. */
    function sleepUntil(time: number) {
        resumeAfter(time);
        yieldSleep();
    }

    return {
        context,
        signal: abort.signal,
        sleeping,
        /** Starts the time budget, once the retained session has been loaded. */
        start(executionDeadlineAt: number) {
            startedAt = Date.now();
            deadline = Math.min(
                startedAt + PI_WORKER_SLICE_MS,
                executionDeadlineAt,
            );
        },
        isOver: () => Date.now() - startedAt > PI_WORKER_SLICE_MS,
        /** End of an in-slice wait, leaving time for a durable checkpoint. */
        waitUntil: (duration: number) =>
            Math.min(
                Date.now() + duration,
                deadline - PI_SLICE_YIELD_SAFETY_MS,
            ),
        stop(error: unknown) {
            failure ??= error;
            abort.abort(error);
        },
        /** Records the failure that unwound the worker; an earlier one wins. */
        fail(error: unknown): unknown {
            failure ??= error;
            return failure;
        },
        hasStopped: () => Boolean(failure),
        isPlannedYield: () => Boolean(failure) && plannedYield(),
        throwIfFailed() {
            if (failure && !plannedYield()) throw failure;
        },
        resumeAfter,
        sleepUntil,
        recordWake(value: Wake, retryAfterAt: number | undefined) {
            wake = value;
            if (value.at !== undefined && value.at > Date.now()) {
                // A generation retry sleeps until Pi's backoff; a longer provider Retry-After postpones the wake.
                sleepUntil(Math.max(value.at, retryAfterAt ?? 0));
            }
        },
        /** Turns a slice that only has a future wake left into a planned yield. */
        yieldIfAsleep(): boolean {
            if (
                resumeAt === undefined &&
                !(wake.at !== undefined && wake.at > Date.now())
            )
                return false;
            failure = executionError("pi_slice_complete");
            abort.abort(failure);
            return true;
        },
        /** Call before closing the harness, which may report another wake. */
        beginClosing() {
            const nextWake = wake;
            /** The error or next wake that `closeWorker` records. */
            return (): { error: string } | { at?: number } => {
                if (failure && !plannedYield())
                    return {
                        error:
                            executionFailureCode(failure) ??
                            "execution_interrupted",
                    };
                if (plannedYield())
                    return {
                        at:
                            resumeAt ??
                            Date.now() + NATIVE_WORKER_POLICY.resumeDelayMs,
                    };
                return nextWake.at !== undefined || nextWake.active
                    ? {
                          at:
                              nextWake.at ??
                              Date.now() + NATIVE_WORKER_POLICY.resumeDelayMs,
                      }
                    : {};
            };
        },
    };
}

export type PiSlice = ReturnType<typeof createPiSlice>;
