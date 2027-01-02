import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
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

/** The one UTC date rendering shared by analyst and administrator copy. */
export function formatSpendingResetUtc(resetsAt: number): string {
    const reset = new Date(resetsAt);
    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "UTC",
        dateStyle: "long",
    });
    return `${formatter.format(reset)} at ${reset.toISOString().slice(11, 16)} UTC`;
}

/** Analyst wording for a reached workspace budget, with no amounts or limit scope. */
export function spendingLimitSentence(resetsAt?: number): string {
    return resetsAt === undefined
        ? "The workspace has reached its spending budget. Work can resume once the budget is renewed or raised."
        : `The workspace has reached its spending budget. Work can resume from ${formatSpendingResetUtc(resetsAt)}.`;
}

/** Reads only the reset date of a spending-limit stop from its refused model calls; other block codes trigger no database read. */
export async function readSpendingLimitResumesAt(
    ctx: QueryCtx,
    stop: { blockCode?: string | null; missionId: Id<"agentMissions"> },
): Promise<number | undefined> {
    if (stop.blockCode !== SPENDING_LIMIT_REACHED) return undefined;
    const calls = await Promise.all(
        (["agent_reasoning", "agent_compaction"] as const).map((operation) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_mission_service_status_operation", (q) =>
                    q
                        .eq("missionId", stop.missionId)
                        .eq("service", "model")
                        .eq("status", "failed")
                        .eq("operation", operation),
                )
                .order("desc")
                .first(),
        ),
    );
    const refused = calls.filter(
        (call): call is Doc<"providerCalls"> =>
            call !== null && call.spendingLimit !== undefined,
    );
    const latest = refused.reduce<Doc<"providerCalls"> | undefined>(
        (recent, call) =>
            !recent || call.createdAt > recent.createdAt ? call : recent,
        undefined,
    );
    return latest?.spendingLimit?.resetsAt;
}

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
