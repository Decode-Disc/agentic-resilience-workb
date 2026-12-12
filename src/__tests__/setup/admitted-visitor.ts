import type { Doc } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";

/** Seeds the admission link as one fixture operation, preserving caller-owned invitation metadata. */
export async function seedAdmittedVisitor(
    ctx: Pick<MutationCtx, "db">,
    visitor: Omit<Doc<"visitors">, "_id" | "_creationTime" | "status">,
) {
    const visitorId = await ctx.db.insert("visitors", {
        ...visitor,
        status: "active",
    });
    await ctx.db.patch(visitor.invitationId, {
        status: "claimed",
        claimedByVisitorId: visitorId,
    });
    return visitorId;
}
