import { type Infer, v } from "convex/values";

export const SPENDING_LIMIT_REACHED = "spending_limit_reached";

export const spendingLimit = v.object({
    limit: v.union(
        v.literal("workspace"),
        v.literal("guardrail"),
        v.literal("key"),
    ),
    limitUsd: v.optional(v.number()),
    spentUsd: v.optional(v.number()),
    resetsAt: v.optional(v.number()),
});
export type SpendingLimit = Infer<typeof spendingLimit>;
