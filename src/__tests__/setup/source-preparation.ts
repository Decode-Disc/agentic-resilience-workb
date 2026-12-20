import { internal } from "@convex/_generated/api";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { textDateEvidence } from "@convex/domain/documentDates";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { upsertSourceReviewItem } from "@convex/domain/sourceReviewProjection";
import schema from "@convex/schema";
import type { FunctionArgs } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { installModel } from "./model-configuration";

const modules = import.meta.glob("/convex/**/*.ts");

/** Creates owned public candidates without corpus approval or analytical artifacts. */
export async function seedSourcePreparation(
    options: { models?: boolean } = {},
    existing?: TestConvex<typeof schema>,
) {
    const t = existing ?? convexTest(schema, modules);
    const fixture = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: existing
                ? `source-preparation-test:${userId}`
                : "source-preparation-test",
            role: "analyst",
            codeDigest: "source-preparation-test-digest",
            status: "claimed",
            createdAt: 1,
        });
        const visitorId = await ctx.db.insert("visitors", {
            authUserId: userId,
            invitationId,
            role: "analyst",
            status: "active",
            analysesReserved: 1,
            admittedAt: 1,
        });
        await ctx.db.patch(invitationId, { claimedByVisitorId: visitorId });
        const companyId = await ctx.db.insert("companies", {
            cik: "1373715",
            legalName: "ServiceNow, Inc.",
            ticker: "NOW",
            exchange: "NYSE",
            websiteUrl: "https://www.servicenow.com/",
            canonicalizedAt: 1,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "discovering_sources",
            executionStatus: "running",
            executionGeneration: 3,
            workflowVersion: 1,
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
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });
        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://www.servicenow.com/products/workflows.html",
            title: "Workflow products",
            origin: "exa",
            category: "official_product",
            createdAt: 1,
        });
        const decisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId,
            decisionKey: "initial-pending",
            decision: "pending",
            occurredAt: 1,
        });
        await upsertSourceReviewItem(ctx, {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "pending",
            sourceCreatedAt: 1,
            latestDecisionId: decisionId,
            decisionOccurredAt: 1,
        });
        return {
            userId,
            visitorId,
            invitationId,
            companyId,
            runId,
            corpusRevisionId,
            sourceId,
        };
    });
    if (options.models)
        await installModel(
            t,
            {
                model: "z-ai/glm-5.3-flash",
                provider: "open-inference/fp4",
                reasoningEffort: "low",
            },
            "sources",
        );
    return { t, ...fixture };
}

/** Seeds an inspected proposal, records an analyst acceptance, then freezes its evidence execution. */
export async function seedInspectedEvidence(
    options: {
        text?: string;
    } = {},
    existing?: TestConvex<typeof schema>,
) {
    const fixture = await seedSourcePreparation({}, existing);
    const { t, runId, corpusRevisionId, sourceId } = fixture;
    await t.mutation(internal.researchPlanning.createForRun, {
        runId,
        expectedExecutionGeneration: 3,
    });
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    const text =
        options.text ??
        "# Workflow platform\n\nServiceNow provides workflow software through its platform.";
    const captureId = await t.run(async (ctx) => {
        const storageId = await ctx.storage.store(
            new Blob([text], { type: "text/plain" }),
        );
        const captureId = await ctx.db.insert("sourceCaptures", {
            runId,
            corpusRevisionId,
            sourceId,
            preparationId,
            executionGeneration: 3,
            captureKey: "inspected-evidence",
            requestInputHash: sha256Hex("test-input"),
            status: "committed",
            requestedUrl: "https://www.servicenow.com/products/workflows.html",
            resolvedUrl: "https://www.servicenow.com/products/workflows.html",
            storageId,
            contentHash: sha256Hex(text),
            byteCount: new TextEncoder().encode(text).length,
            mediaType: "text/plain",
            retrievalVersion: "test-v1",
            normalizerVersion: "test-v1",
            retrievedAt: Date.now(),
            readingCompleteness: "complete",
            omittedPassageCount: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
        const evidence = textDateEvidence(text);
        if (evidence.length) {
            await ctx.db.patch(sourceId, {
                dateEvidence: evidence.map((item) => ({ ...item, captureId })),
            });
        }
        return captureId;
    });
    await t.run(async (ctx) => {
        await ctx.db.patch(runId, {
            lifecycleState: "awaiting_source_review",
            executionStatus: "paused",
            pauseReason: "source_review",
            sourcePreparationId: preparationId,
        });
        const proposalId = await ctx.db.insert("sourceSelectionProposals", {
            runId,
            corpusRevisionId,
            sourcePreparationId: preparationId,
            version: 1,
            policyVersion: "source-selection-v6",
            coveragePreset: "balanced",
            recommendedTarget: 12,
            candidateFingerprint: "inspected-evidence-fixture",
            status: "ready",
            counts: { recommended: 1, needsAttention: 0, alternative: 0 },
            gaps: [],
            createdAt: Date.now(),
        });
        await ctx.db.patch(corpusRevisionId, {
            sourceSelectionProposalId: proposalId,
        });
        await ctx.db.insert("sourceSelectionProposalItems", {
            runId,
            corpusRevisionId,
            proposalId,
            sourceId,
            sourceCaptureId: captureId,
            disposition: "recommended",
            sourceFamily: "analyst_supplied",
            authorityTier: "analyst_supplied",
            documentKind: "regulatory_annual",
            rank: 0,
            reasonCodes: [],
            createdAt: Date.now(),
        });
        const decisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId,
            decisionKey: "accept-inspected",
            decision: "accepted",
            reviewerVisitorId: fixture.visitorId,
            reason: "Analyst reviewed the captured document",
            occurredAt: Date.now(),
        });
        await upsertSourceReviewItem(ctx, {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            sourceCreatedAt: 1,
            latestDecisionId: decisionId,
            decisionOccurredAt: Date.now(),
        });
    });
    const acceptedDecisionId = await t.run(async (ctx) => {
        const head = await ctx.db
            .query("sourceReviewItems")
            .withIndex("by_revision_and_source", (q) =>
                q
                    .eq("corpusRevisionId", corpusRevisionId)
                    .eq("sourceId", sourceId),
            )
            .unique();
        if (!head) throw new Error("Missing accepted source head");
        await ctx.db.patch(corpusRevisionId, {
            status: "approved",
            approvedByVisitorId: fixture.visitorId,
            approvedAt: Date.now(),
        });
        await ctx.db.patch(runId, {
            lifecycleState: "extracting_evidence",
            executionStatus: "running",
            executionGeneration: 4,
            pauseReason: undefined,
        });
        await ctx.db.insert("evidenceSourceStatuses", {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId: head.latestDecisionId,
            executionGeneration: 4,
            status: "queued",
            requestKey: "test-evidence",
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
        return head.latestDecisionId;
    });
    return {
        ...fixture,
        captureId,
        text,
        args: {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            executionGeneration: 4,
        },
    };
}

/** Assigns a retained inspection binding for fixtures that send the sourceId/passageOrder contract. */
export async function startRetainedInspection(
    t: Awaited<ReturnType<typeof seedInspectedEvidence>>["t"],
    args: Omit<
        FunctionArgs<typeof internal.execution.missions.start>,
        "definitionId"
    >,
) {
    const missionId = await t.mutation(internal.execution.missions.start, {
        ...args,
        definitionId: "saved_material_inspection_v1",
    });
    await t.run((ctx) =>
        ctx.db.patch(missionId, {
            definitionVersion: currentVersions.saved_material_inspection_v1,
        }),
    );
    return missionId;
}
