import { internal } from "@convex/_generated/api";
import {
    campaignManifestSchema,
    emptyCampaignLimits,
} from "@convex/qualificationCampaignPolicy";
import schema from "@convex/schema";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

const modules = import.meta.glob("/convex/**/*.ts");

function campaignManifest() {
    return campaignManifestSchema.parse({
        version: 2,
        key: "campaign",
        objective: "Qualify the protected Workbench path",
        capability: "workbench",
        mode: "deterministic",
        batteryHash: "a".repeat(64),
        costAccountingPolicy: "known_final_v1",
        expectations: [{ id: "framing", checks: ["saved"] }],
        configurations: [
            {
                id: "current",
                purpose: "harness_stress",
                models: {
                    workbench: { model: "fixture", reasoning: "recommended" },
                },
            },
        ],
        scenarios: [
            {
                id: "framing",
                company: {
                    cik: "1818201",
                    name: "Simulation company",
                    ticker: "FIX",
                    websiteUrl: "https://example.com",
                },
                framing: {
                    scope: "Simulation documentary workflow",
                    questions: [
                        {
                            id: "position",
                            text: "Which participants control this workflow?",
                            shortLabel: "Control",
                            rationale:
                                "Inspect documentary evidence before drawing conclusions.",
                        },
                    ],
                },
                steps: [{ id: "frame", action: "save_framing" }],
            },
        ],
        correctionPaths: ["convex/execution"],
        maximumLots: 2,
        repetitionsPerCandidate: 1,
        expiresAt: Date.now() + 60000,
        perLot: emptyCampaignLimits(),
        total: emptyCampaignLimits(),
    });
}

// The narrowed schema no longer admits the retired fields, so this covers the
// migration's no-op/idempotent path on a clean deployment; the unset path was
// verified against the pre-narrowing schema before the fields were removed.
test("unsetRetiredFields is a no-op on documents without the retired fields", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "migration-test",
            role: "analyst",
            codeDigest: "migration-test-digest",
            status: "claimed",
            createdAt: 1,
        });
        const visitorId = await ctx.db.insert("visitors", {
            authUserId: userId,
            invitationId,
            role: "analyst",
            status: "active",
            analysesReserved: 0,
            admittedAt: 1,
        });
        await ctx.db.patch(invitationId, { claimedByVisitorId: visitorId });
        const manifest = campaignManifest();
        const campaignId = await ctx.db.insert("qualificationCampaigns", {
            key: manifest.key,
            manifest,
            manifestHash: "a".repeat(64),
            ownerVisitorId: visitorId,
            status: "active",
            allocated: emptyCampaignLimits(),
            lots: 1,
            createdAt: 1,
        });
        const lotId = await ctx.db.insert("qualificationLots", {
            campaignId,
            key: "lot-1",
            candidateHash: "b".repeat(64),
            configurationId: "current",
            changedPaths: ["convex/schema.ts"],
            status: "running",
            allocation: manifest.perLot,
            createdAt: 1,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            lifecycleState: "framing",
            executionStatus: "idle",
            executionGeneration: 7,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        const preparationId = await ctx.db.insert(
            "sourceSelectionProposalRebuilds",
            {
                runId,
                corpusRevisionId,
                executionGeneration: 7,
                policyVersion: "source-qualification-v3",
                operationKey: "migration-test-preparation",
                status: "started",
                leaseExpiresAt: 100,
                createdAt: 1,
            },
        );
        return { lotId, runId, preparationId };
    });

    for (const args of [{}, { batchSize: 1 }, {}] as const) {
        const result = await t.mutation(
            internal.migrations.unsetRetiredFields.unsetRetiredFields,
            args,
        );
        expect(result).toEqual({
            qualificationLots: 0,
            researchRuns: 0,
            sourceSelectionProposalRebuilds: 0,
        });
    }
    const docs = await t.run(async (ctx) => ({
        lot: await ctx.db.get(ids.lotId),
        run: await ctx.db.get(ids.runId),
        preparation: await ctx.db.get(ids.preparationId),
    }));
    expect(docs.lot).toMatchObject({
        key: "lot-1",
        candidateHash: "b".repeat(64),
        status: "running",
    });
    expect(docs.run).toMatchObject({
        purpose: "research",
        executionGeneration: 7,
    });
    expect(docs.preparation).toMatchObject({
        operationKey: "migration-test-preparation",
        status: "started",
    });
});
