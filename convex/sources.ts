import {
    readingEntry,
    storedReadingTarget,
} from "@convex/domain/documentaryAccess";
import { originForReadingEntry } from "@convex/domain/documentReadingPlan";
import { hasAnalystSourceProvenance } from "@convex/domain/sourceSelectionPolicy";
import { manualSourceIntakeError } from "./domain/manualSourceIntake";
import { readSourceCandidateCapacity } from "./domain/sourceCandidateCapacity";
import { upsertSourceReviewItem } from "./domain/sourceReviewProjection";
import { MAX_HISTORICAL_SOURCE_CANDIDATES } from "./resourcePolicy";
import { requireWorkspaceRun } from "./runWorkspace";
import { mergeRunCompanyMetadata } from "./domain/companyMetadata";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery } from "./_generated/server";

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

const manualSourceDenied = (code: "not_authenticated" | "not_authorized") =>
    new ConvexError(manualSourceIntakeError(code).data);

export async function authorizeReviewRead(
    ctx: QueryCtx,
    args: {
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
    },
    denied?: (code: "not_authenticated" | "not_authorized") => Error,
) {
    const { run } = await requireWorkspaceRun(ctx, args.runId, denied);
    const revision = await ctx.db.get(args.corpusRevisionId);
    if (revision?.runId !== run._id)
        throw denied?.("not_authorized") ?? new Error("Unauthorized");
    return { run, revision };
}

export const persistManualCandidate = internalMutation({
    args: {
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
        executionGeneration: v.number(),
        providerReference: v.string(),
        canonicalUrl: v.string(),
        title: v.string(),
    },
    returns: v.id("sources"),
    handler: async (ctx, args) => {
        const { run, visitor } = await requireWorkspaceRun(
            ctx,
            args.runId,
            manualSourceDenied,
        );
        const revision = await ctx.db.get(args.corpusRevisionId);
        if (revision?.runId !== run._id || revision.status !== "draft") {
            throw manualSourceDenied("not_authorized");
        }
        if (run.executionGeneration !== args.executionGeneration) {
            throw new ConvexError(
                manualSourceIntakeError("stale_execution").data,
            );
        }
        if (
            run.executionStatus !== "paused" ||
            ![
                "awaiting_evidence_sufficiency_review",
                "awaiting_source_review",
            ].includes(run.lifecycleState)
        ) {
            throw new ConvexError(
                manualSourceIntakeError("dossier_not_accepting_sources").data,
            );
        }
        const capacity = await readSourceCandidateCapacity(ctx.db, run._id);
        if (capacity.remaining < 1) {
            throw new ConvexError(
                manualSourceIntakeError("candidate_limit").data,
            );
        }
        const duplicate = await ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (builder) =>
                builder
                    .eq("runId", run._id)
                    .eq("canonicalUrl", args.canonicalUrl),
            )
            .unique();
        if (duplicate) {
            throw new ConvexError(
                manualSourceIntakeError("duplicate_source", {
                    field: "url",
                }).data,
            );
        }
        const now = Date.now();
        return insertPendingManualSource(ctx, {
            runId: run._id,
            corpusRevisionId: revision._id,
            reviewerVisitorId: visitor._id,
            canonicalUrl: args.canonicalUrl,
            title: args.title,
            providerReference: args.providerReference,
            now,
        });
    },
});

export const authorizeManualCandidate = internalQuery({
    args: {
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
    },
    returns: v.object({
        executionGeneration: v.number(),
        workflowVersion: v.number(),
        stepKey: v.union(
            v.literal("evidence_sufficiency_review"),
            v.literal("source_review"),
        ),
        hasCapacity: v.boolean(),
    }),
    handler: async (ctx, args) => {
        const { run, revision } = await authorizeReviewRead(
            ctx,
            args,
            manualSourceDenied,
        );
        if (
            revision.status !== "draft" ||
            run.activeCorpusRevisionId !== revision._id ||
            run.executionStatus !== "paused" ||
            ![
                "awaiting_evidence_sufficiency_review",
                "awaiting_source_review",
            ].includes(run.lifecycleState)
        ) {
            throw new ConvexError(
                manualSourceIntakeError("dossier_not_accepting_sources").data,
            );
        }
        const capacity = await readSourceCandidateCapacity(ctx.db, run._id);
        return {
            executionGeneration: run.executionGeneration,
            workflowVersion: run.workflowVersion ?? 2,
            stepKey:
                run.lifecycleState === "awaiting_evidence_sufficiency_review"
                    ? ("evidence_sufficiency_review" as const)
                    : ("source_review" as const),
            hasCapacity: capacity.remaining >= 1,
        };
    },
});

export const findManualCandidateByProviderReference = internalQuery({
    args: {
        runId: v.id("researchRuns"),
        providerReference: v.string(),
        corpusRevisionId: v.id("corpusRevisions"),
        legacyRequestSuffix: v.optional(v.string()),
    },
    returns: v.union(
        v.object({
            sourceId: v.id("sources"),
            canonicalUrl: v.string(),
            title: v.string(),
        }),
        v.null(),
    ),
    handler: async (ctx, args) => {
        await authorizeReviewRead(ctx, args, manualSourceDenied);
        const sources = await ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (builder) =>
                builder.eq("runId", args.runId),
            )
            .take(MAX_HISTORICAL_SOURCE_CANDIDATES + 1);
        const source = sources.find(
            (candidate) =>
                hasAnalystSourceProvenance(candidate) &&
                (candidate.providerReference === args.providerReference ||
                    (args.legacyRequestSuffix !== undefined &&
                        candidate.providerReference?.includes(
                            `:corpus:${args.corpusRevisionId}:step:`,
                        ) &&
                        candidate.providerReference.endsWith(
                            args.legacyRequestSuffix,
                        ))),
        );
        return source
            ? {
                  sourceId: source._id,
                  canonicalUrl: source.canonicalUrl,
                  title: source.title,
              }
            : null;
    },
});
