import type { Doc, TableNames } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { internalMutation } from "@convex/_generated/server";
import { v } from "convex/values";

/** Temporary migration: unsets retired stored fields on deployments still holding them; delete once every local deployment is migrated. */
async function unsetField<TableName extends TableNames>(
    ctx: MutationCtx,
    tableName: TableName,
    field: string,
    batchSize: number,
): Promise<number> {
    const documents = await ctx.db
        .query(tableName)
        .filter((q) => q.neq(q.field(field as never), undefined))
        .take(batchSize);
    for (const document of documents) {
        const fields = document as Record<string, unknown>;
        if (fields[field] === undefined) continue;
        const patch: Record<string, unknown> = { [field]: undefined };
        await ctx.db.patch(document._id, patch as Partial<Doc<TableName>>);
    }
    return documents.length;
}

/**
 * Unsets the retired `configurationHash`, `sourceQualificationAttemptCount`
 * and `modelAttemptCount` fields, at most `batchSize` documents per table.
 * Run it repeatedly, until all counts are zero, against a deployment still
 * on the pre-narrowing schema before pushing the narrowed schema.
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
        return {
            qualificationLots: await unsetField(
                ctx,
                "qualificationLots",
                "configurationHash",
                batchSize,
            ),
            researchRuns: await unsetField(
                ctx,
                "researchRuns",
                "sourceQualificationAttemptCount",
                batchSize,
            ),
            sourceSelectionProposalRebuilds: await unsetField(
                ctx,
                "sourceSelectionProposalRebuilds",
                "modelAttemptCount",
                batchSize,
            ),
        };
    },
});
