import { isAdmitted } from "@convex/domain/visitorAdmission";
import { getAuthUserId } from "@convex-dev/auth/server";
import { query } from "./_generated/server";
import { visitorForAuthUser, workspaceForVisitor } from "./runWorkspace";

export const current = query({
    args: {},
    handler: async (ctx) => {
        const authUserId = await getAuthUserId(ctx);
        if (!authUserId) {
            return null;
        }
        const visitor = await visitorForAuthUser(ctx, authUserId);
        const invitation = visitor
            ? await ctx.db.get(visitor.invitationId)
            : null;
        const admitted = isAdmitted(visitor, invitation);
        return visitor
            ? {
                  ...visitor,
                  admitted,
                  workspace: admitted
                      ? await workspaceForVisitor(ctx, visitor)
                      : null,
              }
            : null;
    },
});
