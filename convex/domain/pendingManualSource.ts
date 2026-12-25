import type { Id } from "@convex/_generated/dataModel";
import { mergeRunCompanyMetadata } from "./companyMetadata";
import {
    originForReadingEntry,
    readingEntry,
    storedReadingTarget,
} from "./documentReadingPlan";
import { upsertSourceReviewItem } from "./sourceReviewProjection";

/** Adds a document the analyst supplied to the dossier, unread and awaiting a decision. */
export async function insertPendingManualSource(
    ctx: Parameters<typeof upsertSourceReviewItem>[0],
    input: {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
        reviewerVisitorId: Id<"visitors">;
        canonicalUrl: string;
        title: string;
        providerReference: string;
        now: number;
    },
): Promise<Id<"sources">> {
    const run = await ctx.db.get(input.runId);
    const company = mergeRunCompanyMetadata(
        run?.companySnapshot,
        run?.companyId ? await ctx.db.get(run.companyId) : null,
    );
    const origin = company
        ? originForReadingEntry(
              readingEntry(input.canonicalUrl, company.cik, "analyst"),
          )
        : "analyst_url";
    const sec = company
        ? storedReadingTarget(
              { canonicalUrl: input.canonicalUrl, origin },
              company.cik,
          ).sec
        : undefined;
    const sourceId = await ctx.db.insert("sources", {
        dateEvidence: [],
        runId: input.runId,
        canonicalUrl: input.canonicalUrl,
        title: input.title,
        origin,
        category: "analyst_supplied",
        secAccessionNumber: sec?.accession,
        secPrimaryDocument: sec?.primaryDocument,
        providerReference: input.providerReference,
        createdAt: input.now,
    });
    const decisionId = await ctx.db.insert("sourceDecisions", {
        runId: input.runId,
        corpusRevisionId: input.corpusRevisionId,
        sourceId,
        decisionKey: `manual:${sourceId}`,
        decision: "pending",
        reviewerVisitorId: input.reviewerVisitorId,
        occurredAt: input.now,
    });
    await upsertSourceReviewItem(ctx, {
        runId: input.runId,
        corpusRevisionId: input.corpusRevisionId,
        sourceId,
        decision: "pending",
        sourceCreatedAt: input.now,
        latestDecisionId: decisionId,
        decisionOccurredAt: input.now,
    });
    await ctx.db.insert("auditEvents", {
        actor: { type: "visitor", visitorId: input.reviewerVisitorId },
        action: "manual_source_added",
        targetType: "source",
        targetId: sourceId,
        occurredAt: input.now,
    });
    return sourceId;
}
