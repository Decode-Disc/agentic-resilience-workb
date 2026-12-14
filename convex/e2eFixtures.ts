import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
    env,
    internalAction,
    internalMutation,
    internalQuery,
    type MutationCtx,
} from "./_generated/server";
import { coveragePresetValidator } from "./domain/validators";
import { isAdmitted } from "./domain/visitorAdmission";
import {
    evidenceMatrixScenarioValidator,
    fixtureReservationKey,
} from "./e2eFixtureSeeding";
import {
    inspectDocumentaryRevision,
    inspectDocumentaryRevisionScenarioArgs,
    seedDocumentaryRevision,
    seedDocumentaryRevisionScenarioArgs,
} from "./e2eFixturesDocumentary";
import {
    commitEvidenceMatrixSeedArgs,
    commitEvidenceMatrixSeedHandler,
    inspectEvidenceMatrix,
    inspectEvidenceMatrixScenarioArgs,
    seedEvidenceMatrix,
    seedEvidenceMatrixScenarioArgs,
} from "./e2eFixturesEvidenceMatrix";
import {
    BROWSER_TEST_SLOT,
    requireBrowserFixtureContext,
    requireBrowserTestOwner,
} from "./runWorkspace";
import { readerValidator } from "./sourcesWorkspace";

export const seedFramingScenarioArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
    company: v.object({
        name: v.string(),
        cik: v.string(),
        ticker: v.optional(v.string()),
        websiteUrl: v.optional(v.string()),
    }),
    researchAngle: v.optional(v.string()),
    coveragePreset: v.optional(coveragePresetValidator),
};

/**
 * Seeds a minimal framed dossier for qualification: a browser-test run and one
 * draft corpus revision, with no sources, planning, or selection proposals.
 * startMode stays unset so activateWorkbench still initializes framing.
 */
export const seedFramingScenario = internalMutation({
    args: seedFramingScenarioArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
    }),
    handler: async (
        ctx: MutationCtx,
        args: {
            slotKey: string;
            fixtureKey: string;
            company: {
                name: string;
                cik: string;
                ticker?: string;
                websiteUrl?: string;
            };
            researchAngle?: string;
            coveragePreset?:
                | "balanced"
                | "first_party_depth"
                | "independent_scrutiny";
        },
    ): Promise<{
        runId: Id<"researchRuns">;
        corpusRevisionId: Id<"corpusRevisions">;
    }> => {
        if (env.E2E_FIXTURES_ENABLED !== "true") {
            throw new Error("E2E fixtures are disabled");
        }
        const slotKey = args.slotKey.trim();
        const fixtureKey = args.fixtureKey.trim();
        if (!slotKey || !fixtureKey || fixtureKey.length > 80) {
            throw new Error("Invalid E2E fixture identifier");
        }
        const invitation = await ctx.db
            .query("invitations")
            .withIndex("by_slot_key", (query) => query.eq("slotKey", slotKey))
            .unique();
        if (
            invitation?.status !== "claimed" ||
            !invitation.claimedByVisitorId
        ) {
            throw new Error("Claimed E2E invitation not found");
        }
        const visitor = await ctx.db.get(invitation.claimedByVisitorId);
        if (!isAdmitted(visitor, invitation)) {
            throw new Error("Active E2E visitor not found");
        }
        const browserTestContextId = await requireBrowserFixtureContext(
            ctx,
            visitor,
        );
        const reservationKey = fixtureReservationKey(
            fixtureKey,
            browserTestContextId,
        );
        const existingRun = await ctx.db
            .query("researchRuns")
            .withIndex("by_owner_and_reservation_key", (query) =>
                query
                    .eq("ownerVisitorId", visitor._id)
                    .eq("reservationKey", reservationKey),
            )
            .unique();
        if (existingRun?.activeCorpusRevisionId) {
            if (
                existingRun.purpose !== "browser_test" ||
                existingRun.browserTestContextId !== browserTestContextId
            )
                throw new Error(
                    "Fixture belongs to another browser test context",
                );
            if (
                existingRun.companySnapshot?.cik !== args.company.cik ||
                existingRun.companySnapshot?.legalName !== args.company.name ||
                (args.coveragePreset !== undefined &&
                    existingRun.coveragePreset !== args.coveragePreset) ||
                (args.researchAngle !== undefined &&
                    existingRun.researchAngle !== args.researchAngle)
            )
                throw new Error("Framing fixture replay mismatch");
            return {
                runId: existingRun._id,
                corpusRevisionId: existingRun.activeCorpusRevisionId,
            };
        }
        const now = Date.now();
        const existingCompany = await ctx.db
            .query("companies")
            .withIndex("by_cik", (q) => q.eq("cik", args.company.cik))
            .unique();
        const companyId =
            existingCompany?._id ??
            (await ctx.db.insert("companies", {
                cik: args.company.cik,
                legalName: args.company.name,
                ticker: args.company.ticker ?? "RXT",
                exchange: "NASDAQ",
                websiteUrl: args.company.websiteUrl ?? "https://example.com/",
                canonicalizedAt: now,
            }));
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "browser_test",
            browserTestContextId,
            ownerVisitorId: visitor._id,
            reservationKey,
            reservationStatus: "consumed",
            companyId,
            companySnapshot: {
                cik: args.company.cik,
                legalName: args.company.name,
                ticker: args.company.ticker ?? "RXT",
                exchange: "NASDAQ",
                websiteUrl: args.company.websiteUrl ?? "https://example.com/",
            },
            coveragePreset: args.coveragePreset ?? "balanced",
            researchAngle:
                args.researchAngle ??
                "Simulation: propose a claims workflow research program.",
            lifecycleState: "framing",
            executionStatus: "idle",
            executionGeneration: 1,
            nextEventSequence: 1,
            workflowVersion: 1,
            createdAt: now,
            updatedAt: now,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: now,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });
        return { runId, corpusRevisionId };
    },
});

/**
 * Local-only E2E seed. Ownership derives exclusively from a claimed invitation
 * slot + bounded fixture key; visitor/auth IDs are never accepted. Showcase
 * seeds a real-looking artifact with exact passage hashes, registers the
 * deterministic durable CCC manifest, and starts the REAL evidence workflow
 * with terminal source statuses so retrieval dispatches zero I/O. Unavailable
 * seeds the same committed corpus but registers no manifest, so the workflow
 * pauses at claim_generation_unavailable with zero claims. No claim, policy,
 * lifecycle, or evidence_ready row is ever hand-inserted: those come only from
 * the production workflow.
 *
 * This is an internalAction only because Convex File Storage writes are
 * actions-only; all database seeding and the guarded workflow start run inside
 * the commitEvidenceMatrixSeed mutation in one transaction.
 */
export const seedEvidenceMatrixScenario = internalAction({
    args: seedEvidenceMatrixScenarioArgs,
    returns: evidenceMatrixScenarioValidator,
    handler: seedEvidenceMatrix,
});

/**
 * Guarded mutation that seeds all evidence-matrix fixture rows and starts the
 * real Phase 5 workflow. Never accepts visitor/auth IDs; ownership is derived
 * exclusively from the claimed invitation slot + bounded fixture key.
 */
export const commitEvidenceMatrixSeed = internalMutation({
    args: commitEvidenceMatrixSeedArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
        sourceIds: v.array(v.id("sources")),
        scenarioKind: v.union(v.literal("showcase"), v.literal("unavailable")),
        executionGeneration: v.number(),
        reused: v.boolean(),
    }),
    handler: commitEvidenceMatrixSeedHandler,
});

/**
 * Bounded inspector. Only lifecycle/execution/runId/counts/showcase flag,
 * claim identity/statements, providerCallCount, workflowId presence. Never
 * returns secrets, raw bodies, or internal hashes. Requires an exact
 * reservationKey match and the local-only gate.
 */
export const inspectEvidenceMatrixScenario = internalQuery({
    args: inspectEvidenceMatrixScenarioArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        fixtureKey: v.string(),
        lifecycleState: v.string(),
        executionStatus: v.string(),
        pauseReason: v.optional(v.string()),
        showcase: v.boolean(),
        providerCallCount: v.number(),
        workflowIdPresent: v.boolean(),
        sourceCount: v.number(),
        passageCount: v.number(),
        claimCount: v.number(),
        claimIds: v.array(v.id("claims")),
        claimStatements: v.array(v.string()),
        policyEvaluationCount: v.number(),
    }),
    handler: inspectEvidenceMatrix,
});

export const seedAdministrationPaginationScenarioArgs = {
    fixtureKey: v.string(),
    slotKey: v.optional(v.string()),
};

async function seedAdministrationPagination(
    ctx: MutationCtx,
    args: { fixtureKey: string; slotKey?: string },
): Promise<{
    evaluationRunIds: Array<Id<"researchRuns">>;
    browserRunIds: Array<Id<"researchRuns">>;
}> {
    const visitor = await requireBrowserTestOwner(
        ctx,
        args.slotKey?.trim() || BROWSER_TEST_SLOT,
    );
    const contextId = await requireBrowserFixtureContext(ctx, visitor);
    const key = args.fixtureKey.trim();
    if (!/^[a-zA-Z0-9._:-]{1,80}$/.test(key))
        throw new Error("Invalid pagination fixture key");
    const result: {
        evaluationRunIds: Array<Id<"researchRuns">>;
        browserRunIds: Array<Id<"researchRuns">>;
    } = { evaluationRunIds: [], browserRunIds: [] };
    const now = Date.now();
    for (const purpose of ["evaluation", "browser_test"] as const) {
        const ids =
            purpose === "evaluation"
                ? result.evaluationRunIds
                : result.browserRunIds;
        for (
            let index = 0;
            index < (purpose === "evaluation" ? 40 : 20);
            index++
        ) {
            const reservationKey = fixtureReservationKey(
                `${key}:${purpose}:${index}`,
                contextId,
            );
            const existing = await ctx.db
                .query("researchRuns")
                .withIndex("by_owner_and_reservation_key", (q) =>
                    q
                        .eq("ownerVisitorId", visitor._id)
                        .eq("reservationKey", reservationKey),
                )
                .unique();
            if (existing) {
                if (
                    existing.purpose !== purpose ||
                    existing.browserTestContextId !== contextId
                )
                    throw new Error("Pagination fixture identity mismatch");
                ids.push(existing._id);
                continue;
            }
            ids.push(
                await ctx.db.insert("researchRuns", {
                    purpose,
                    browserTestContextId: contextId,
                    ownerVisitorId: visitor._id,
                    reservationKey,
                    companySnapshot: {
                        cik: `e2e-pagination-${index}`,
                        legalName: `Pagination fixture ${purpose} ${index + 1} · Not live`,
                        ticker: "TEST",
                        exchange: "TEST",
                    },
                    lifecycleState: "draft",
                    executionStatus: "idle",
                    executionGeneration: 0,
                    nextEventSequence: 0,
                    createdAt: now,
                    updatedAt: now,
                }),
            );
        }
    }
    return result;
}

/** Supplies pagination data on a fresh deployment without starting work or reserving research. */
export const seedAdministrationPaginationScenario = internalMutation({
    args: seedAdministrationPaginationScenarioArgs,
    returns: v.object({
        evaluationRunIds: v.array(v.id("researchRuns")),
        browserRunIds: v.array(v.id("researchRuns")),
    }),
    handler: seedAdministrationPagination,
});

/** Seeds a claimed-slot-owned dossier with three retained documentary revisions for the local reader check. */
export const seedDocumentaryRevisionScenario = internalMutation({
    args: seedDocumentaryRevisionScenarioArgs,
    returns: v.object({
        runId: v.id("researchRuns"),
        sourceId: v.id("sources"),
        captureId: v.id("sourceCaptures"),
        qualificationIds: v.array(v.id("aiTaskResults")),
    }),
    handler: seedDocumentaryRevision,
});

/** Bounded, slot-owned inspection of the real reader projection for the local check. */
export const inspectDocumentaryRevisionScenario = internalQuery({
    args: inspectDocumentaryRevisionScenarioArgs,
    returns: v.union(v.null(), readerValidator),
    handler: inspectDocumentaryRevision,
});
