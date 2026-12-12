import { isAdmitted } from "@convex/domain/visitorAdmission";
import { type Infer, type ObjectType, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
    type ActionCtx,
    env,
    type MutationCtx,
    type QueryCtx,
} from "./_generated/server";
import { ASSESSMENT_DIMENSION_KEYS } from "./domain/researchPlan";
import { computePassageKey, sha256Hex } from "./domain/sourcePassages";
import {
    materializeQualificationOutput,
    prepareQualificationInput,
} from "./domain/sourceQualification";
import {
    type evidenceMatrixScenarioValidator,
    executeEvidenceMatrixSeedPipeline,
    FIXTURE_ARTIFACT_TEXT,
    FIXTURE_PASSAGES,
    findSeededRun,
    fixtureReservationKey,
    recordedReadingValidator,
    recordedSourceMetadata,
    type SourceReviewFixtureResult,
} from "./e2eFixtureSeeding";
import { buildCccShowcaseManifest } from "./fixtures/cccShowcase";
import { requireBrowserFixtureContext } from "./runWorkspace";
import { workflow } from "./workflow";

export const seedEvidenceMatrixScenarioArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
    scenarioKind: v.union(v.literal("showcase"), v.literal("unavailable")),
};
export type seedEvidenceMatrixScenarioArgsType = ObjectType<
    typeof seedEvidenceMatrixScenarioArgs
>;

export async function seedEvidenceMatrix(
    ctx: ActionCtx,
    args: seedEvidenceMatrixScenarioArgsType,
): Promise<Infer<typeof evidenceMatrixScenarioValidator>> {
    if (env.E2E_FIXTURES_ENABLED !== "true") {
        throw new Error("E2E fixtures are disabled");
    }
    return executeEvidenceMatrixSeedPipeline(
        {
            slotKey: args.slotKey,
            fixtureKey: args.fixtureKey,
            scenarioKind: args.scenarioKind,
        },
        {
            storeBlob: (blob) => ctx.storage.store(blob),
            deleteBlob: (storageId) => ctx.storage.delete(storageId),
            commitSeed: async (commitArgs) =>
                ctx.runMutation(
                    internal.e2eFixtures.commitEvidenceMatrixSeed,
                    commitArgs,
                ),
        },
    );
}

export const commitEvidenceMatrixSeedArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
    scenarioKind: v.union(v.literal("showcase"), v.literal("unavailable")),
    storageId: v.id("_storage"),
    contentHash: v.string(),
    byteCount: v.number(),
};
export type commitEvidenceMatrixSeedArgsType = ObjectType<
    typeof commitEvidenceMatrixSeedArgs
>;

export async function commitEvidenceMatrixSeedHandler(
    ctx: MutationCtx,
    args: commitEvidenceMatrixSeedArgsType,
) {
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
    if (invitation?.status !== "claimed" || !invitation.claimedByVisitorId) {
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
    // Idempotent replay: same slot + fixture key returns the existing run
    // and never duplicates runs, artifacts, claims, events, or workflows.
    const seededRun = await findSeededRun(
        ctx,
        visitor._id,
        fixtureKey,
        args.scenarioKind,
        browserTestContextId,
    );
    if (seededRun) {
        const stored = await ctx.db.get(seededRun.runId);
        if (
            stored?.purpose !== "browser_test" ||
            stored.browserTestContextId !== browserTestContextId
        )
            throw new Error("Fixture belongs to another browser test context");
        return {
            runId: seededRun.runId,
            corpusRevisionId: (await ctx.db.get(seededRun.runId))
                ?.activeCorpusRevisionId as Id<"corpusRevisions">,
            sourceIds: seededRun.sourceIds,
            scenarioKind: seededRun.scenarioKind,
            executionGeneration: seededRun.executionGeneration,
            reused: true,
        };
    }

    const now = Date.now();
    const reservationKey = fixtureReservationKey(
        `${fixtureKey}:${args.scenarioKind}`,
        browserTestContextId,
    );
    const companyId = await ctx.db.insert("companies", {
        cik: `e2e-${fixtureKey}`,
        legalName: "CCC Intelligent Solutions Holdings Inc.",
        ticker: "CCCS",
        exchange: "NASDAQ",
        websiteUrl: "https://example.com/",
        canonicalizedAt: now,
    });
    const runId = await ctx.db.insert("researchRuns", {
        purpose: "browser_test",
        browserTestContextId,
        ownerVisitorId: visitor._id,
        reservationKey,
        reservationStatus: "consumed",
        companyId,
        companySnapshot: {
            cik: `e2e-${fixtureKey}`,
            legalName: "CCC Intelligent Solutions Holdings Inc.",
            ticker: "CCCS",
            exchange: "NASDAQ",
            websiteUrl: "https://example.com/",
        },
        coveragePreset: "balanced",
        lifecycleState: "extracting_evidence",
        executionStatus: "running",
        executionGeneration: 1,
        nextEventSequence: 1,
        workflowVersion: 2,
        createdAt: now,
        updatedAt: now,
    });
    const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
        runId,
        revision: 1,
        status: "approved",
        approvedByVisitorId: visitor._id,
        approvedAt: now,
        createdAt: now,
    });
    await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });

    // Research plan + dimension questions (no research angle -> 10 keys).
    const planId = await ctx.db.insert("researchPlans", {
        runId,
        version: 2,
        coveragePreset: "balanced",
        queries: [],
        createdAt: now,
    });
    for (const dimensionKey of ASSESSMENT_DIMENSION_KEYS) {
        await ctx.db.insert("researchPlanQuestions", {
            runId,
            researchPlanId: planId,
            planVersion: 2,
            questionKey: `dimension:${dimensionKey}`,
            prompt: `What public evidence addresses ${dimensionKey} for CCC Intelligent Solutions Holdings Inc.?`,
            dimensionKeys: [dimensionKey],
            createdAt: now,
        });
    }

    const sourceId = await ctx.db.insert("sources", {
        dateEvidence: [],
        runId,
        canonicalUrl: `https://fixture.example/${fixtureKey}/ccc-10k`,
        title: "CCC 10-K Annual Report",
        origin: "analyst_url",
        category: "analyst_supplied",
        providerReference: `e2e:${fixtureKey}`,
        createdAt: now,
    });
    const decisionId = await ctx.db.insert("sourceDecisions", {
        runId,
        corpusRevisionId,
        sourceId,
        decisionKey: `e2e:${fixtureKey}:accepted`,
        decision: "accepted",
        reviewerVisitorId: visitor._id,
        occurredAt: now,
    });
    await ctx.db.insert("sourceReviewItems", {
        runId,
        corpusRevisionId,
        sourceId,
        decision: "accepted",
        decisionRank: 0,
        sourceCreatedAt: now,
        latestDecisionId: decisionId,
        decisionOccurredAt: now,
    });
    const storedArtifact = args;
    const contentHash = storedArtifact.contentHash;
    const sourceVersionId = await ctx.db.insert("sourceVersions", {
        runId,
        corpusRevisionId,
        sourceId,
        acceptedDecisionId: decisionId,
        contentHash,
        normalizerVersion: "sec-html-v1",
        storageId: storedArtifact.storageId,
        mediaType: "text/html",
        byteCount: storedArtifact.byteCount,
        canonicalUrl: `https://fixture.example/${fixtureKey}/ccc-10k`,
        retrievalVersion: "sec-v1",
        executionGeneration: 1,
        createdAt: now,
    });
    await ctx.db.insert("evidenceSourceStatuses", {
        runId,
        corpusRevisionId,
        sourceId,
        sourceVersionId,
        acceptedDecisionId: decisionId,
        executionGeneration: 1,
        status: "succeeded",
        createdAt: now,
        updatedAt: now,
    });

    // Committed passages with exact quotation hashes and passage keys.
    let runningOffset = 0;
    for (let index = 0; index < FIXTURE_PASSAGES.length; index++) {
        const text = FIXTURE_PASSAGES[index];
        if (text === undefined) throw new Error("Fixture passage missing");
        const startOffset = FIXTURE_ARTIFACT_TEXT.indexOf(text, runningOffset);
        runningOffset = startOffset + text.length;
        const locator = {
            kind: "web" as const,
            canonicalUrl: `https://fixture.example/${fixtureKey}/ccc-10k`,
            sourceVersionHash: contentHash,
            exactQuotation: text,
            startOffset,
            endOffset: startOffset + text.length,
            boundingText: text,
        };
        const quotationHash = sha256Hex(text);
        await ctx.db.insert("sourcePassages", {
            sourceVersionId,
            locatorVersion: "web-v1",
            passageKey: computePassageKey({
                sourceId,
                sourceVersionHash: contentHash,
                locatorVersion: "web-v1",
                locator,
                order: index,
                quotationHash,
            }),
            quotationHash,
            order: index,
            exactQuotation: text,
            locator,
            createdAt: now,
        });
    }

    // Proposal projection so the policy path has authorityTier/documentKind.
    const proposalId = await ctx.db.insert("sourceSelectionProposals", {
        runId,
        corpusRevisionId,
        version: 1,
        policyVersion: "source-selection-v6",
        coveragePreset: "balanced",
        recommendedTarget: 1,
        candidateFingerprint: `e2e:${fixtureKey}`,
        status: "ready",
        counts: { recommended: 1, needsAttention: 0, alternative: 0 },
        gaps: [],
        createdAt: now,
    });
    await ctx.db.insert("sourceSelectionProposalItems", {
        runId,
        corpusRevisionId,
        proposalId,
        sourceId,
        disposition: "recommended",
        sourceFamily: "analyst_supplied",
        documentKind: "regulatory_annual",
        authorityTier: "analyst_supplied",
        companyLinkageBasis: "structural",
        coverageContributions: ["regulatory_annual"],
        rank: 0,
        reasonCodes: ["added_by_analyst"],
        createdAt: now,
    });
    await ctx.db.patch(corpusRevisionId, {
        sourceSelectionProposalId: proposalId,
    });

    if (args.scenarioKind === "showcase") {
        // Compute the exact normalized claim input to register the CCC
        // manifest keyed by its durable input hash. Only showcase registers
        // a manifest; arbitrary non-manifest input stays unavailable.
        const normalized = await ctx.runQuery(
            internal.claimGeneration.getNormalizedClaimInput,
            {
                runId,
                executionGeneration: 1,
            },
        );
        if (!normalized) {
            throw new Error("Showcase normalized claim input unavailable");
        }
        const manifest = buildCccShowcaseManifest(normalized.normalizedInput);
        await ctx.runMutation(
            internal.fixtureManifestStore.registerFixtureManifestEntry,
            {
                inputHash: manifest.inputHash,
                fixtureId: manifest.fixtureId,
                fixtureVersion: manifest.fixtureVersion,
                schemaVersion: manifest.schemaVersion,
                adapterVersion: manifest.adapterVersion,
                claims: manifest.claims,
            },
        );
    }

    // Guarded fixture start: the REAL Phase 5 workflow. All source statuses
    // are already terminal, so retrieval fan-out dispatches zero branches;
    // claim generation, policy, and the strong evidence_ready handoff run
    // through the unmodified production code.
    const workflowId = await workflow.start(
        ctx,
        internal.evidenceWorkflow.run,
        { runId, executionGeneration: 1 },
        {
            startAsync: true,
            onComplete: internal.evidenceWorkflow.onComplete,
            context: { runId },
        },
    );
    await ctx.db.patch(runId, {
        workflowId,
        nextEventSequence: 2,
        updatedAt: now,
    });
    await ctx.db.insert("runEvents", {
        runId,
        sequence: 1,
        type: "corpus_revision_approved",
        lifecycleState: "extracting_evidence",
        executionStatus: "running",
        stepKey: "extract_evidence",
        occurredAt: now,
    });
    await ctx.db.insert("workflowSteps", {
        runId,
        key: "extract_evidence",
        state: "running",
        attempt: 1,
        startedAt: now,
        updatedAt: now,
    });
    return {
        runId,
        corpusRevisionId,
        sourceIds: [sourceId],
        scenarioKind: args.scenarioKind,
        executionGeneration: 1,
        reused: false,
    };
}

export const inspectEvidenceMatrixScenarioArgs = {
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
};
export type inspectEvidenceMatrixScenarioArgsType = ObjectType<
    typeof inspectEvidenceMatrixScenarioArgs
>;

export async function inspectEvidenceMatrix(
    ctx: QueryCtx,
    args: inspectEvidenceMatrixScenarioArgsType,
) {
    if (env.E2E_FIXTURES_ENABLED !== "true") {
        throw new Error("E2E fixtures are disabled");
    }
    const fixtureKey = args.fixtureKey.trim();
    const run = await ctx.db.get(args.runId);
    const expectedShowcaseKey = fixtureReservationKey(
        `${fixtureKey}:showcase`,
        run?.browserTestContextId,
    );
    const expectedUnavailableKey = fixtureReservationKey(
        `${fixtureKey}:unavailable`,
        run?.browserTestContextId,
    );
    if (
        !run?.activeCorpusRevisionId ||
        (run.reservationKey !== expectedShowcaseKey &&
            run.reservationKey !== expectedUnavailableKey)
    ) {
        throw new Error("E2E evidence matrix scenario not found");
    }
    const nativeRun = await ctx.db.get(run._id);
    if (!nativeRun) throw new Error("E2E evidence matrix run not found");
    const corpusRevisionId = nativeRun.activeCorpusRevisionId;
    if (!corpusRevisionId) {
        throw new Error("E2E evidence matrix revision missing");
    }
    const providerCalls = await ctx.db
        .query("providerCalls")
        .withIndex("by_run", (query) => query.eq("runId", run._id))
        .take(100);
    const sourceVersions = await ctx.db
        .query("sourceVersions")
        .withIndex("by_run", (query) => query.eq("runId", run._id))
        .take(50);
    let passageCount = 0;
    for (const version of sourceVersions) {
        const passages = await ctx.db
            .query("sourcePassages")
            .withIndex("by_source_version_and_order", (query) =>
                query.eq("sourceVersionId", version._id),
            )
            .take(50);
        passageCount += passages.length;
    }
    const claims = await ctx.db
        .query("claims")
        .withIndex("by_run_and_corpus", (query) =>
            query.eq("runId", run._id).eq("corpusRevisionId", corpusRevisionId),
        )
        .take(130);
    const evaluations = await ctx.db
        .query("policyEvaluations")
        .withIndex("by_run_and_corpus_revision", (query) =>
            query.eq("runId", run._id).eq("corpusRevisionId", corpusRevisionId),
        )
        .take(130);
    return {
        runId: run._id,
        fixtureKey: args.fixtureKey.trim(),
        lifecycleState: run.lifecycleState,
        executionStatus: run.executionStatus,
        ...(run.pauseReason ? { pauseReason: run.pauseReason } : {}),
        showcase: run.lifecycleState === "evidence_ready",
        providerCallCount: providerCalls.length,
        workflowIdPresent: run.workflowId !== undefined,
        sourceCount: sourceVersions.length,
        passageCount,
        claimCount: claims.length,
        claimIds: claims.map((claim) => claim._id),
        claimStatements: claims.map((claim) => claim.statement),
        policyEvaluationCount: evaluations.length,
    };
}

export const seedRecordedSourceReviewArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
    company: v.object({
        cik: v.string(),
        legalName: v.string(),
        ticker: v.string(),
    }),
    websiteUrl: v.string(),
    researchAngle: v.string(),
    sources: v.array(
        v.object({
            ...recordedSourceMetadata,
            protocolVersion: v.optional(
                v.union(
                    v.literal("source-qualification-v3"),
                    v.literal("source-qualification-v4"),
                ),
            ),
            text: v.string(),
            contentHash: v.string(),
            originalInputHash: v.string(),
            asOfTime: v.number(),
            originalResearchAngle: v.string(),
            responseJson: v.string(),
        }),
    ),
};
export type seedRecordedSourceReviewArgsType = ObjectType<
    typeof seedRecordedSourceReviewArgs
>;

export async function seedRecordedSourceReviewHandler(
    ctx: ActionCtx,
    args: seedRecordedSourceReviewArgsType,
): Promise<SourceReviewFixtureResult> {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["localhost", "127.0.0.1"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        )
    )
        throw new Error("Local recorded fixtures are disabled");
    if (
        args.sources.length < 1 ||
        args.sources.length > 8 ||
        new TextEncoder().encode(JSON.stringify(args)).length > 12 * 1024 * 1024
    )
        throw new Error("Recorded scenario exceeds fixture bounds");
    const prepared = args.sources.map((source) => {
        const input = prepareQualificationInput({
            protocolVersion:
                source.protocolVersion ?? "source-qualification-v3",
            company: args.company,
            canonicalUrl: source.canonicalUrl,
            title: source.title,
            asOfTime: source.asOfTime,
            researchAngle: source.originalResearchAngle,
            text: source.text,
        });
        if (
            sha256Hex(source.text) !== source.contentHash ||
            input.request.document.contentHash !== source.contentHash ||
            input.inputHash !== source.originalInputHash
        )
            throw new Error("Recorded qualification input changed");
        return {
            source,
            input,
            result: materializeQualificationOutput(
                input,
                JSON.parse(source.responseJson),
            ),
        };
    });
    const stored: Id<"_storage">[] = [];
    try {
        const readings: Infer<typeof recordedReadingValidator>[] = [];
        for (const { source, input, result } of prepared) {
            const storageId = await ctx.storage.store(
                new Blob([source.text], { type: "text/plain" }),
            );
            stored.push(storageId);
            readings.push({
                qualificationVersion: input.request.protocolVersion,
                canonicalUrl: source.canonicalUrl,
                title: source.title,
                origin: source.origin,
                category: source.category,
                secForm: source.secForm,
                storageId,
                contentHash: source.contentHash,
                byteCount: new TextEncoder().encode(source.text).length,
                inputHash: input.inputHash,
                responseHash: sha256Hex(source.responseJson),
                normalizerVersion: input.normalizerVersion,
                readingCompleteness: input.readingCompleteness,
                omittedPassageCount: input.omittedPassageCount,
                selectedPassages: input.request.document.passages.map(
                    ({ passageKey, startOffset, endOffset }) => ({
                        passageKey,
                        startOffset,
                        endOffset,
                    }),
                ),
                ...(result.status === "valid"
                    ? { qualification: result.qualification }
                    : { failureReason: result.reason }),
            });
        }
        const result = await ctx.runMutation(
            internal.e2eFixtures.commitRecordedSourceReview,
            {
                slotKey: args.slotKey,
                fixtureKey: args.fixtureKey,
                companyName: `${args.company.legalName} · Recorded review`,
                companyCik: args.company.cik,
                ticker: args.company.ticker,
                websiteUrl: args.websiteUrl,
                researchAngle: args.researchAngle,
                readings,
            },
        );
        if (result.reused)
            for (const id of stored) await ctx.storage.delete(id);
        return {
            runId: result.runId,
            corpusRevisionId: result.corpusRevisionId,
            proposalId: result.proposalId,
            proposalVersion: result.proposalVersion,
            sourceIds: result.sourceIds,
        };
    } catch (error) {
        for (const id of stored) await ctx.storage.delete(id);
        throw error;
    }
}

export const commitRecordedSourceReviewArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
    companyName: v.string(),
    companyCik: v.string(),
    ticker: v.string(),
    websiteUrl: v.string(),
    researchAngle: v.string(),
    readings: v.array(recordedReadingValidator),
};
export type commitRecordedSourceReviewArgsType = ObjectType<
    typeof commitRecordedSourceReviewArgs
>;

export async function commitRecordedSourceReviewHandler(
    ctx: MutationCtx,
    args: commitRecordedSourceReviewArgsType,
): Promise<SourceReviewFixtureResult & { reused: boolean }> {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["localhost", "127.0.0.1"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        ) ||
        args.readings.length < 1 ||
        args.readings.length > 8
    )
        throw new Error("Local recorded fixtures are disabled");
    const base = await ctx.runMutation(
        internal.e2eFixtures.seedSourceReviewScenario,
        {
            slotKey: args.slotKey,
            fixtureKey: args.fixtureKey,
            recordedScenario: {
                companyName: args.companyName,
                companyCik: args.companyCik,
                ticker: args.ticker,
                websiteUrl: args.websiteUrl,
                researchAngle: args.researchAngle,
                sources: args.readings.map(
                    ({ canonicalUrl, title, origin, category, secForm }) => ({
                        canonicalUrl,
                        title,
                        origin,
                        category,
                        secForm,
                    }),
                ),
            },
        },
    );
    const run = await ctx.db.get(base.runId);
    const revision = await ctx.db.get(base.corpusRevisionId);
    if (!run?.ownerVisitorId || !revision)
        throw new Error("Recorded fixture is missing");
    // Recorded source previews must not invoke the local renderer or fetch a public page.
    const preview = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300"><rect width="800" height="300" fill="#f4f4f4"/><text x="32" y="145" font-size="22">Recorded fixture. Open Source details to inspect passages.</text></svg>')}`;
    for (const sourceId of base.sourceIds)
        await ctx.runMutation(internal.browserPreviewInternals.storePreview, {
            sourceId,
            dataUrl: preview,
            visitorId: run.ownerVisitorId,
            sizeBytes: new TextEncoder().encode(preview).length,
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        });
    if (run.sourcePreparationId) {
        const captures = await ctx.db
            .query("sourceCaptures")
            .withIndex("by_preparation_and_source", (q) =>
                q.eq(
                    "preparationId",
                    run.sourcePreparationId as Id<"sourceSelectionProposalRebuilds">,
                ),
            )
            .take(9);
        if (
            captures.length !== args.readings.length ||
            captures.some(
                (capture) =>
                    !args.readings.some(
                        (reading) =>
                            reading.canonicalUrl === capture.requestedUrl &&
                            reading.contentHash === capture.contentHash &&
                            reading.inputHash === capture.requestInputHash &&
                            capture.captureKey.endsWith(
                                `:${reading.responseHash}`,
                            ),
                    ),
            )
        )
            throw new Error("Recorded fixture replay mismatch");
        return { ...base, reused: true };
    }
    if (revision.status !== "draft")
        throw new Error("Recorded fixture already approved");
    await ctx.db.patch(base.runId, {
        lifecycleState: "discovering_sources",
        executionStatus: "running",
    });
    const preparationId = await ctx.runMutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId: base.runId,
            corpusRevisionId: base.corpusRevisionId,
            expectedExecutionGeneration: 1,
        },
    );
    const now = Date.now();
    for (const [index, reading] of args.readings.entries()) {
        const sourceId = base.sourceIds[index];
        if (!sourceId) throw new Error("Recorded source missing");
        const artifact = await ctx.db.system.get("_storage", reading.storageId);
        if (!artifact || artifact.size !== reading.byteCount)
            throw new Error("Recorded artifact missing");
        const sourceCaptureId = await ctx.db.insert("sourceCaptures", {
            runId: base.runId,
            corpusRevisionId: base.corpusRevisionId,
            sourceId,
            preparationId,
            executionGeneration: 1,
            captureKey: `recorded:${base.runId}:${index}:${reading.responseHash}`,
            requestInputHash: reading.inputHash,
            status: "committed",
            requestedUrl: reading.canonicalUrl,
            resolvedUrl: reading.canonicalUrl,
            storageId: reading.storageId,
            contentHash: reading.contentHash,
            byteCount: reading.byteCount,
            mediaType: "text/plain",
            normalizerVersion: reading.normalizerVersion,
            retrievalVersion: "recorded-utility-v1",
            readingCompleteness: reading.readingCompleteness,
            omittedPassageCount: reading.omittedPassageCount,
            createdAt: now,
            updatedAt: now,
        });
        const taskId = reading.qualification
            ? await ctx.db.insert("aiTaskResults", {
                  runId: base.runId,
                  corpusRevisionId: base.corpusRevisionId,
                  sourceId,
                  sourceCaptureId,
                  taskType: "source_qualification",
                  executionMode: "showcase",
                  schemaVersion:
                      reading.qualificationVersion ?? "source-qualification-v3",
                  adapterVersion: "recorded-utility-v1",
                  inputHash: reading.inputHash,
                  createdAt: now,
                  output: {
                      kind: "source_qualification",
                      sourceCaptureId,
                      contentHash: reading.contentHash,
                      readingCompleteness: reading.readingCompleteness,
                      omittedPassageCount: reading.omittedPassageCount,
                      selectedPassages: reading.selectedPassages,
                      qualification: reading.qualification,
                  },
              })
            : undefined;
        await ctx.runMutation(internal.sourcePreparation.recordResult, {
            preparationId,
            outcome: {
                sourceId,
                result: taskId
                    ? { status: "qualified", sourceCaptureId, taskId }
                    : {
                          status: "unavailable",
                          sourceCaptureId,
                          reasonCode:
                              reading.failureReason ??
                              "recorded_qualification_unavailable",
                      },
            },
        });
    }
    const proposal = await ctx.runMutation(internal.sourcePreparation.finish, {
        preparationId,
        expectedExecutionGeneration: 1,
    });
    await ctx.runMutation(internal.researchRuns.transition, {
        runId: base.runId,
        expectedExecutionGeneration: 1,
        lifecycleState: "awaiting_source_review",
        executionStatus: "paused",
        stepKey: "source_review",
    });
    return {
        ...base,
        proposalId: proposal.proposalId,
        proposalVersion: proposal.version,
        reused: false,
    };
}

export const inspectRecordedSourceReviewArgs = {
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
};
export type inspectRecordedSourceReviewArgsType = ObjectType<
    typeof inspectRecordedSourceReviewArgs
>;

export async function inspectRecordedSourceReviewHandler(
    ctx: QueryCtx,
    args: inspectRecordedSourceReviewArgsType,
) {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["localhost", "127.0.0.1"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        )
    )
        throw new Error("Local recorded fixtures are disabled");
    const run = await ctx.db.get(args.runId);
    if (
        !run?.activeCorpusRevisionId ||
        run.reservationKey !==
            fixtureReservationKey(args.fixtureKey, run.browserTestContextId) ||
        !run.companySnapshot?.legalName.endsWith("· Recorded review")
    )
        throw new Error("Recorded fixture not found");
    const revision = await ctx.db.get(run.activeCorpusRevisionId);
    if (!revision?.sourceSelectionProposalId)
        throw new Error("Recorded proposal not found");
    return {
        sources: await ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) => q.eq("runId", run._id))
            .take(8),
        items: await ctx.db
            .query("sourceSelectionProposalItems")
            .withIndex("by_proposal_and_rank_and_source", (q) =>
                q.eq(
                    "proposalId",
                    revision.sourceSelectionProposalId as Id<"sourceSelectionProposals">,
                ),
            )
            .take(8),
        tasks: await ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", run._id))
            .take(8),
        providerCalls: (
            await ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", run._id))
                .take(1)
        ).length,
        revisionStatus: revision.status,
    };
}
