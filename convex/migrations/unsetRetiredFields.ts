import { internalMutation } from "@convex/_generated/server";
import { v } from "convex/values";

/**
 * Temporary migration: unsets the retired `configurationHash`,
 * `sourceQualificationAttemptCount` and `modelAttemptCount` fields.
 * Run it (repeatedly, until all counts are zero) against a deployment still
 * on the pre-narrowing schema before pushing the narrowed schema; delete
 * this module once every local deployment has been migrated.
 */
export const unsetRetiredFields = internalMutation({
    args: { batchSize: v.optional(v.number()) },
    returns: v.object({
        qualificationLots: v.number(),
        researchRuns: v.number(),
        sourceSelectionProposalRebuilds: v.number(),
    }),
    handler: async (ctx, args) => {
        const batchSize = Math.min(
            Math.max(1, Math.floor(args.batchSize ?? 100)),
            1000,
        );
        const lots = await ctx.db
            .query("qualificationLots")
            .filter((q) => q.neq(q.field("configurationHash"), undefined))
            .take(batchSize);
        for (const lot of lots)
            await ctx.db.patch(lot._id, { configurationHash: undefined });
        const runs = await ctx.db
            .query("researchRuns")
            .filter((q) =>
                q.neq(q.field("sourceQualificationAttemptCount"), undefined),
            )
            .take(batchSize);
        for (const run of runs)
            await ctx.db.patch(run._id, {
                sourceQualificationAttemptCount: undefined,
            });
        const preparations = await ctx.db
            .query("sourceSelectionProposalRebuilds")
            .filter((q) => q.neq(q.field("modelAttemptCount"), undefined))
            .take(batchSize);
        for (const preparation of preparations)
            await ctx.db.patch(preparation._id, {
                modelAttemptCount: undefined,
            });
        return {
            qualificationLots: lots.length,
            researchRuns: runs.length,
            sourceSelectionProposalRebuilds: preparations.length,
        };
    },
});
