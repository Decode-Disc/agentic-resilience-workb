import type { MutationCtx, QueryCtx } from "./_generated/server";
import { readWorkspace } from "./runWorkspace";

/** Shared admission boundary for administrative reads and configuration changes. */
export async function requireAdmin(ctx: QueryCtx | MutationCtx) {
    const { visitor } = await readWorkspace(ctx);
    if (visitor.role !== "admin") throw new Error("Unauthorized");
    const invitation = await ctx.db.get(visitor.invitationId);
    if (
        invitation?.status !== "claimed" ||
        invitation.claimedByVisitorId !== visitor._id
    )
        throw new Error("Unauthorized");
    return visitor;
}
