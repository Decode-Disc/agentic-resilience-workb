import { internal } from "@convex/_generated/api";
import { emptyCampaignLimits } from "@convex/qualificationCampaignPolicy";
import { campaignManifestSchema } from "@convex/qualificationCampaignPolicy";
import schema from "@convex/schema";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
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

const modules = import.meta.glob("/convex/**/*.ts");

test("unsetRetiredFields removes only the retired fields and is idempotent", async () => {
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
            configurationId: "first",
            changedPaths: ["convex/schema.ts"],
            status: "running",
            allocation: manifest.perLot,
            createdAt: 1,
            configurationHash: "c".repeat(64),
        });
        const cleanLotId = await ctx.db.insert("qualificationLots", {
            campaignId,
            key: "lot-2",
            candidateHash: "b".repeat(64),
            changedPaths: [],
            status: "running",
            allocation: manifest.perLot,
            createdAt: 2,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            lifecycleState: "framing",
            executionStatus: "idle",
            executionGeneration: 7,
            nextEventSequence: 1,
            sourceQualificationAttemptCount: 3,
            createdAt: 1,
            updatedAt: 1,
        });
        const cleanRunId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            lifecycleState: "framing",
            executionStatus: "idle",
            executionGeneration: 7,
            nextEventSequence: 1,
            createdAt: 2,
            updatedAt: 2,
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
                modelAttemptCount: 4,
                createdAt: 1,
            },
        );
        return { lotId, cleanLotId, runId, cleanRunId, preparationId };
    });

    const first = await t.mutation(
        internal.migrations.unsetRetiredFields.unsetRetiredFields,
        {},
    );
    expect(first).toEqual({
        qualificationLots: 1,
        researchRuns: 1,
        sourceSelectionProposalRebuilds: 1,
    });
    const docs = await t.run(async (ctx) => ({
        lot: await ctx.db.get(ids.lotId),
        cleanLot: await ctx.db.get(ids.cleanLotId),
        run: await ctx.db.get(ids.runId),
        cleanRun: await ctx.db.get(ids.cleanRunId),
        preparation: await ctx.db.get(ids.preparationId),
    }));
    expect(docs.lot).toMatchObject({
        key: "lot-1",
        candidateHash: "b".repeat(64),
        status: "running",
    });
    expect(docs.lot?.configurationHash).toBeUndefined();
    expect(docs.cleanLot?.key).toBe("lot-2");
    expect(docs.run).toMatchObject({
        purpose: "research",
        executionGeneration: 7,
    });
    expect(docs.run?.sourceQualificationAttemptCount).toBeUndefined();
    expect(docs.cleanRun?.executionGeneration).toBe(7);
    expect(docs.cleanRun?.sourceQualificationAttemptCount).toBeUndefined();
    expect(docs.preparation).toMatchObject({
        operationKey: "migration-test-preparation",
        status: "started",
    });
    expect(docs.preparation?.modelAttemptCount).toBeUndefined();

    const second = await t.mutation(
        internal.migrations.unsetRetiredFields.unsetRetiredFields,
        {},
    );
    expect(second).toEqual({
        qualificationLots: 0,
        researchRuns: 0,
        sourceSelectionProposalRebuilds: 0,
    });

    const bounded = await t.run(async (ctx) => {
        await ctx.db.patch(ids.lotId, { configurationHash: "d".repeat(64) });
        await ctx.db.patch(ids.runId, {
            sourceQualificationAttemptCount: 9,
        });
        return true;
    });
    expect(bounded).toBe(true);
    const limited = await t.mutation(
        internal.migrations.unsetRetiredFields.unsetRetiredFields,
        { batchSize: 1 },
    );
    expect(limited).toEqual({
        qualificationLots: 1,
        researchRuns: 1,
        sourceSelectionProposalRebuilds: 0,
    });
    const third = await t.mutation(
        internal.migrations.unsetRetiredFields.unsetRetiredFields,
        {},
    );
    expect(third).toEqual({
        qualificationLots: 0,
        researchRuns: 0,
        sourceSelectionProposalRebuilds: 0,
    });
});
