import type { Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import {
    requireBrowserFixtureContext,
    requireBrowserTestRunOwner,
} from "@convex/runWorkspace";

/** Validates retained fixture provenance without granting or renewing execution authority. */
export async function readLocalFixtureRun(
    ctx: MutationCtx | QueryCtx,
    args: { runId: Id<"researchRuns">; fixtureKey: string },
) {
    const run = await ctx.db.get(args.runId);
    if (run?.purpose !== "browser_test")
        throw new Error("Local simulation scope required");
    const visitor = await requireBrowserTestRunOwner(ctx, run);
    const context = run.browserTestContextId
        ? await ctx.db.get(run.browserTestContextId)
        : null;
    if (
        !/^[a-z0-9-]{1,80}$/.test(args.fixtureKey) ||
        run.ownerVisitorId !== visitor._id ||
        context?.ownerVisitorId !== visitor._id ||
        !run.reservationKey?.endsWith(`:${args.fixtureKey}`)
    )
        throw new Error("Local simulation scope required");
    return { run, visitor, context };
}

/** Additionally requires the visitor's active browser fixture context. */
export async function requireLocalFixtureRun(
    ctx: MutationCtx | QueryCtx,
    args: { runId: Id<"researchRuns">; fixtureKey: string },
) {
    const scope = await readLocalFixtureRun(ctx, args);
    const contextId = await requireBrowserFixtureContext(ctx, scope.visitor);
    if (scope.run.browserTestContextId !== contextId)
        throw new Error("Local simulation scope required");
    return scope;
}
