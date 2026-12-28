import type { ActionCtx } from "@convex/_generated/server";
import { WRITE_CONFLICT_RETRY } from "@convex/resourcePolicy";
import { getFunctionName } from "convex/server";

/** The error an action receives once Convex has used its own attempts; the mutation then committed nothing. */
const EXHAUSTED_WRITE_CONFLICT =
    /changed while this mutation was being run and on every subsequent retry/;

function isWriteConflict(error: unknown): boolean {
    return (
        error instanceof Error && EXHAUSTED_WRITE_CONFLICT.test(error.message)
    );
}

/** `getFunctionName` throws on a component's reference; naming the log line must never replace the conflict. */
function loggedName(mutation: Parameters<typeof getFunctionName>[0]): string {
    try {
        return getFunctionName(mutation);
    } catch {
        return "unnamed";
    }
}

/**
 * The same action context, whose mutations wait and run again when concurrent work kept changing
 * what they read. Convex repeats a mutation only a few times within an action, while operations of
 * one mission that finish together write the rows each of them reads. Every other error, including a
 * refusal by the mutation itself, reaches the caller unchanged. Nested actions wrap their own context.
 */
export function withWriteConflictRetry<
    Context extends Pick<ActionCtx, "runMutation">,
>(ctx: Context): Context {
    const runMutation: ActionCtx["runMutation"] = async (mutation, ...args) => {
        for (let attempt = 1; ; attempt++) {
            try {
                return await ctx.runMutation(mutation, ...args);
            } catch (error) {
                if (
                    !isWriteConflict(error) ||
                    attempt > WRITE_CONFLICT_RETRY.additionalAttempts
                )
                    throw error;
                const delay =
                    Math.min(
                        WRITE_CONFLICT_RETRY.maximumDelayMs,
                        WRITE_CONFLICT_RETRY.initialDelayMs *
                            2 ** (attempt - 1),
                    ) *
                    (0.5 + Math.random() / 2);
                console.warn("write_conflict_retry", {
                    mutation: loggedName(mutation),
                    attempt,
                    delayMs: Math.round(delay),
                });
                await new Promise((resolve) =>
                    // resource-policy-exception: Canonical conflict backoff, spread so the operations that collided do not collide again.
                    setTimeout(resolve, delay),
                );
            }
        }
    };
    return { ...ctx, runMutation };
}
