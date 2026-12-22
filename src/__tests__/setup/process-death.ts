import type { ActionCtx } from "@convex/_generated/server";
import { vi } from "vitest";

/** The registered action whose handler the Convex runtime runs. */
export const registeredHandler = (action: unknown) =>
    action as { _handler(ctx: ActionCtx, args: unknown): Promise<unknown> };

/** The process of the action's next run dies during the given call, or at once: no later call of its context reaches the database. Returns the error that run fails with. */
export function killNextRun(
    action: unknown,
    during?: (die: () => never) => unknown,
) {
    let dead = !during;
    const lost = new Error("Process died");
    const alive =
        <Args extends unknown[], Result>(
            call: (...args: Args) => Promise<Result>,
        ) =>
        (...args: Args) =>
            dead ? Promise.reject(lost) : call(...args);
    during?.(() => {
        dead = true;
        throw lost;
    });
    const registered = registeredHandler(action);
    const handler = registered._handler;
    vi.spyOn(registered, "_handler").mockImplementationOnce((ctx, args) =>
        handler(
            {
                ...ctx,
                runQuery: alive(ctx.runQuery) as typeof ctx.runQuery,
                runMutation: alive(ctx.runMutation) as typeof ctx.runMutation,
            },
            args,
        ),
    );
    return lost;
}
