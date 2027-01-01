import type { Doc } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { seedAdmittedVisitor } from "./admitted-visitor";

/** Seeds an analyst's CCC research run with its active corpus revision; by default the revision is approved and evidence extraction is running. */
export async function seedEvidenceRun(
    ctx: Pick<MutationCtx, "db">,
    options: {
        companyCik?: string;
        run?: Partial<
            Pick<
                Doc<"researchRuns">,
                "lifecycleState" | "executionStatus" | "workflowId"
            >
        >;
        revisionStatus?: Doc<"corpusRevisions">["status"];
    } = {},
) {
    const userId = await ctx.db.insert("users", { isAnonymous: true });
    const invitationId = await ctx.db.insert("invitations", {
        slotKey: `evidence-run:${userId}`,
        role: "analyst",
        codeDigest: `evidence-run-digest:${userId}`,
        status: "claimed",
        createdAt: 100,
    });
    const visitorId = await seedAdmittedVisitor(ctx, {
        authUserId: userId,
        invitationId,
        role: "analyst",
        analysesReserved: 1,
        admittedAt: 100,
    });
    const companyId = await ctx.db.insert("companies", {
        cik: options.companyCik ?? "1818201",
        legalName: "CCC Intelligent Solutions Holdings Inc.",
        ticker: "CCCS",
        exchange: "NASDAQ",
        canonicalizedAt: 100,
    });
    const runId = await ctx.db.insert("researchRuns", {
        purpose: "research",
        ownerVisitorId: visitorId,
        companyId,
        coveragePreset: "balanced",
        lifecycleState: "extracting_evidence",
        executionStatus: "running",
        executionGeneration: 1,
        nextEventSequence: 1,
        createdAt: 100,
        updatedAt: 100,
        ...options.run,
    });
    const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
        runId,
        revision: 1,
        status: options.revisionStatus ?? "approved",
        approvedByVisitorId: visitorId,
        approvedAt: 100,
        createdAt: 100,
    });
    await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });
    return {
        userId,
        invitationId,
        visitorId,
        companyId,
        runId,
        corpusRevisionId,
    };
}
