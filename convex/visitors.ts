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
        return visitor
            ? {
                  ...visitor,
                  workspace:
                      visitor.status === "active"
                          ? await workspaceForVisitor(ctx, visitor)
                          : null,
              }
            : null;
    },
});
