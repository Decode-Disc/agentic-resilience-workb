import type { Doc } from "@convex/_generated/dataModel";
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

/** A refusal from before research resumed: the agent may ask again, while the system never pays again on its own. */
export function refusedForBudgetBefore(
    request: Pick<
        Doc<"agentOperationRequests">,
        "outcome" | "expectedGeneration"
    >,
    generation: number,
) {
    return (
        request.outcome?.kind === "unavailable" &&
        request.outcome.code === SPENDING_LIMIT_REACHED &&
        request.expectedGeneration < generation
    );
}
