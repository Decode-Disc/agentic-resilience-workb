import { coveragePresetValidator } from "@convex/domain/validators";
import { type ObjectType, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
    type ActionCtx,
    env,
    type MutationCtx,
    type QueryCtx,
} from "./_generated/server";
import {
    materializeSourceComparisonOutput,
    prepareSourceComparisonInput,
    SOURCE_COMPARISON_VERSION,
} from "./domain/sourceComparison";
import {
    extractPassagesFromNormalizedText,
    sha256Hex,
} from "./domain/sourcePassages";
import {
    prepareQualificationInput,
    SOURCE_QUALIFICATION_VERSION,
} from "./domain/sourceQualification";
import { readPinnedSourceQualification } from "./domain/sourceUsage";
import {
    assertSourceReadingFixtureReplay,
    fixtureReservationKey,
    recordedSourceMetadata,
    SOURCE_COMPARISON_FIXTURE_TEXT,
    SOURCE_READING_FIXTURE_TEXT,
    type SourceReviewFixtureResult,
    sourceComparisonFixturePrimaryText,
    storeFixtureArtifact,
} from "./e2eFixtureSeeding";
import {
    sourceCandidateLimit,
    sourcePreparationEnabled,
} from "./resourceLimits";
import { MAX_PASSAGES_PER_SOURCE } from "./resourcePolicy";
import { requireBrowserFixtureContext } from "./runWorkspace";
import { createSourceSelectionProposal } from "./sourceSelectionProposals";
import { workflow } from "./workflow";

export const completeSourceReviewScenarioArgs = {
    runId: v.id("researchRuns"),
    corpusRevisionId: v.id("corpusRevisions"),
    decisionId: v.id("checkpointDecisions"),
    expectedExecutionGeneration: v.number(),
};
export type completeSourceReviewScenarioArgsType = ObjectType<
    typeof completeSourceReviewScenarioArgs
>;

export async function completeSourceReview(
    ctx: MutationCtx,
    args: completeSourceReviewScenarioArgsType,
) {
    if (env.E2E_FIXTURES_ENABLED !== "true")
        throw new Error("E2E fixtures are disabled");
    const fixtureRun = await ctx.db.get(args.runId);
    if (
        !fixtureRun?.reservationKey?.startsWith("e2e:") ||
        !(
            fixtureRun.companySnapshot?.cik.startsWith("e2e-") ||
            (fixtureRun.reservationKey.includes(":utility-") &&
                fixtureRun.companySnapshot?.legalName.endsWith(
                    "· Recorded review",
                ))
        )
    ) {
        throw new Error("E2E source review scenario not found");
    }
    await ctx.runMutation(
        internal.evidenceExecution.completeSourceReview,
        args,
    );
    const run = await ctx.db.get(args.runId);
    if (run?.executionStatus !== "running") return null;
    // Prepared proposals use the captured-byte path, including explicit
    // missing-capture failures. Legacy fixture URLs must never reach a provider.
    const sources = await ctx.runQuery(
        internal.evidenceArtifacts.listFrozenSourcesForRun,
        {
            runId: run._id,
            executionGeneration: run.executionGeneration,
        },
    );
    for (const source of sources) {
        const prepared = await ctx.runQuery(
            internal.evidenceArtifacts.getFrozenSourceForExecution,
            {
                runId: run._id,
                corpusRevisionId: source.corpusRevisionId,
                sourceId: source.sourceId,
                acceptedDecisionId: source.acceptedDecisionId,
                executionGeneration: run.executionGeneration,
            },
        );
        if (prepared?.preparedCapture !== undefined) continue;
        await ctx.runMutation(
            internal.evidenceArtifacts.updateEvidenceSourceStatus,
            {
                runId: run._id,
                corpusRevisionId: source.corpusRevisionId,
                sourceId: source.sourceId,
                acceptedDecisionId: source.acceptedDecisionId,
                executionGeneration: run.executionGeneration,
                status: "failed",
                failureReason: "e2e_fixture_acquisition_unavailable",
            },
        );
    }
    return null;
}

export const seedSourceReviewScenarioArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
    recoveryScenario: v.optional(v.boolean()),
    legacySelectionReasons: v.optional(v.boolean()),
    emptyDocumentaryMaterial: v.optional(v.boolean()),
    recordedScenario: v.optional(
        v.object({
            companyName: v.string(),
            companyCik: v.string(),
            ticker: v.string(),
            websiteUrl: v.string(),
            researchAngle: v.string(),
            coveragePreset: v.optional(coveragePresetValidator),
            sources: v.array(v.object(recordedSourceMetadata)),
        }),
    ),
};
export type seedSourceReviewScenarioArgsType = ObjectType<
    typeof seedSourceReviewScenarioArgs
>;

export async function seedSourceReview(
    ctx: MutationCtx,
    args: seedSourceReviewScenarioArgsType,
): Promise<{
    runId: Id<"researchRuns">;
    corpusRevisionId: Id<"corpusRevisions">;
    proposalId: Id<"sourceSelectionProposals">;
    proposalVersion: number;
    sourceIds: Array<Id<"sources">>;
}> {
    if (env.E2E_FIXTURES_ENABLED !== "true") {
        throw new Error("E2E fixtures are disabled");
    }
    if (
        args.recordedScenario &&
        (args.recoveryScenario ||
            args.recordedScenario.sources.length <
                (args.emptyDocumentaryMaterial ? 0 : 1) ||
            args.recordedScenario.sources.length > 8 ||
            !["127.0.0.1", "localhost"].includes(
                new URL(env.CONVEX_CLOUD_URL).hostname,
            ))
    )
        throw new Error("Invalid local recorded review scenario");
    if (
        args.emptyDocumentaryMaterial &&
        (!args.recordedScenario ||
            args.recordedScenario.sources.length ||
            args.recoveryScenario ||
            args.legacySelectionReasons)
    )
        throw new Error(
            "Empty qualification requires a company and no recorded sources",
        );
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
    if (
        visitor?.status !== "active" ||
        visitor.invitationId !== invitation._id
    ) {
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
            throw new Error("Fixture belongs to another browser test context");
        const revision = await ctx.db.get(existingRun.activeCorpusRevisionId);
        const proposal = revision?.sourceSelectionProposalId
            ? await ctx.db.get(revision.sourceSelectionProposalId)
            : null;
        const sources = await ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (query) =>
                query.eq("runId", existingRun._id),
            )
            .collect();
        if (
            revision &&
            proposal &&
            sources.length ===
                (args.recordedScenario?.sources.length ??
                    (args.recoveryScenario ? sourceCandidateLimit() : 3))
        ) {
            if (
                args.recordedScenario &&
                (existingRun.companySnapshot?.cik !==
                    args.recordedScenario.companyCik ||
                    existingRun.companySnapshot?.legalName !==
                        args.recordedScenario.companyName ||
                    (args.recordedScenario.coveragePreset !== undefined &&
                        existingRun.coveragePreset !==
                            args.recordedScenario.coveragePreset) ||
                    existingRun.researchAngle !==
                        args.recordedScenario.researchAngle ||
                    args.recordedScenario.sources.some(
                        (expected) =>
                            !sources.some(
                                (actual) =>
                                    actual.canonicalUrl ===
                                        expected.canonicalUrl &&
                                    actual.title === expected.title &&
                                    actual.origin === expected.origin &&
                                    actual.category === expected.category &&
                                    actual.secForm === expected.secForm,
                            ),
                    ))
            )
                throw new Error("Recorded fixture replay mismatch");
            return {
                runId: existingRun._id,
                corpusRevisionId: revision._id,
                proposalId: proposal._id,
                proposalVersion: proposal.version,
                sourceIds: args.recordedScenario
                    ? args.recordedScenario.sources.map((expected) => {
                          const source = sources.find(
                              (s) => s.canonicalUrl === expected.canonicalUrl,
                          );
                          if (!source)
                              throw new Error("Recorded source missing");
                          return source._id;
                      })
                    : sources.map(({ _id }) => _id),
            };
        }
    }

    const now = Date.now();
    const existingCompany = args.recordedScenario
        ? await ctx.db
              .query("companies")
              .withIndex("by_cik", (q) =>
                  q.eq("cik", args.recordedScenario?.companyCik ?? ""),
              )
              .unique()
        : null;
    const companyId =
        existingCompany?._id ??
        (await ctx.db.insert("companies", {
            cik: args.recordedScenario?.companyCik ?? `e2e-${fixtureKey}`,
            legalName:
                args.recordedScenario?.companyName.replace(
                    " · Recorded review",
                    "",
                ) ?? "Reactive Systems Test Company",
            ticker: args.recordedScenario?.ticker ?? "RXT",
            exchange: "NASDAQ",
            websiteUrl:
                args.recordedScenario?.websiteUrl ?? "https://example.com/",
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
            cik: args.recordedScenario?.companyCik ?? `e2e-${fixtureKey}`,
            legalName:
                args.recordedScenario?.companyName ??
                "Reactive Systems Test Company",
            ticker: args.recordedScenario?.ticker ?? "RXT",
            exchange: "NASDAQ",
            websiteUrl:
                args.recordedScenario?.websiteUrl ?? "https://example.com/",
        },
        coveragePreset: args.recordedScenario?.coveragePreset ?? "balanced",
        researchAngle:
            args.recordedScenario?.researchAngle ??
            "Reactive source review verification",
        lifecycleState: "discovering_sources",
        executionStatus: "running",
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
    // Fresh qualification dossiers get their plan after Start fixes the framing.
    if (!args.emptyDocumentaryMaterial)
        await ctx.runMutation(internal.researchPlanning.createForRun, {
            runId,
            expectedExecutionGeneration: 1,
        });
    const sourceInputs = args.recordedScenario?.sources ?? [
        {
            canonicalUrl: "https://example.com/e2e/annual-report",
            title: "Annual report",
            origin: "analyst_url" as const,
            category: "analyst_supplied",
        },
        {
            canonicalUrl: "https://example.com/e2e/product-architecture",
            title: "Product architecture overview",
            origin: "analyst_url" as const,
            category: "analyst_supplied",
        },
        {
            canonicalUrl:
                "https://www.morningstar.com/stocks/opaque-e2e-analysis",
            title: "Reactive Systems Test Company analysis",
            origin: "exa" as const,
            category: "counter_evidence",
        },
    ];
    if (args.recoveryScenario) {
        sourceInputs[0] = {
            canonicalUrl: "https://example.com/docs/platform.html",
            title: "Official product documentation",
            origin: "exa",
            category: "official_product",
        };
        for (
            let index = sourceInputs.length;
            index < sourceCandidateLimit();
            index += 1
        )
            sourceInputs.push({
                canonicalUrl: `https://example.com/e2e/reference-${index}`,
                title: `Fixture reference ${index}`,
                origin: "exa",
                category: "official_product",
            });
    }
    const sourceIds = [];
    for (const [index, source] of sourceInputs.entries()) {
        const sourceId = await ctx.db.insert("sources", {
            runId,
            canonicalUrl: source.canonicalUrl,
            title: source.title,
            origin: source.origin,
            category: source.category,
            secForm: "secForm" in source ? source.secForm : undefined,
            providerReference: `e2e:${fixtureKey}:${index}`,
            createdAt: now + index,
        });
        sourceIds.push(sourceId);
    }
    const proposal: {
        proposalId: Id<"sourceSelectionProposals">;
        version: number;
    } = await ctx.runMutation(
        internal.sourceSelectionProposals.generateForRun,
        { runId, expectedExecutionGeneration: 1 },
    );
    if (args.recoveryScenario)
        await ctx.db.patch(proposal.proposalId, {
            rebuildOutcome: "partial",
            failedDiscoveryFamilies: ["official_product"],
        });
    if (args.legacySelectionReasons) {
        const items = await ctx.db
            .query("sourceSelectionProposalItems")
            .withIndex("by_proposal_and_rank_and_source", (q) =>
                q.eq("proposalId", proposal.proposalId),
            )
            .take(sourceIds.length);
        for (const item of items)
            await ctx.db.patch(item._id, { selectionRationale: undefined });
    }
    if (args.emptyDocumentaryMaterial) {
        await ctx.db.patch(runId, {
            lifecycleState: "framing",
            executionStatus: "idle",
            reservationStatus: undefined,
        });
        return {
            runId,
            corpusRevisionId,
            proposalId: proposal.proposalId,
            proposalVersion: proposal.version,
            sourceIds,
        };
    }
    const workflowId = await workflow.start(
        ctx,
        internal.e2eFixtures.sourceReviewWorkflow,
        { runId },
    );
    await ctx.db.patch(runId, { workflowId });
    await ctx.runMutation(internal.researchRuns.transition, {
        runId,
        expectedExecutionGeneration: 1,
        lifecycleState: "awaiting_source_review",
        executionStatus: "paused",
        stepKey: "source_review",
    });
    return {
        runId,
        corpusRevisionId,
        proposalId: proposal.proposalId,
        proposalVersion: proposal.version,
        sourceIds,
    };
}

export const inspectSourceReviewScenarioArgs = {
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
};
export type inspectSourceReviewScenarioArgsType = ObjectType<
    typeof inspectSourceReviewScenarioArgs
>;

export async function inspectSourceReview(
    ctx: QueryCtx,
    args: inspectSourceReviewScenarioArgsType,
) {
    if (env.E2E_FIXTURES_ENABLED !== "true") {
        throw new Error("E2E fixtures are disabled");
    }
    const run = await ctx.db.get(args.runId);
    const reservationKey = fixtureReservationKey(
        args.fixtureKey.trim(),
        run?.browserTestContextId,
    );
    if (!run?.activeCorpusRevisionId || run.reservationKey !== reservationKey) {
        throw new Error("E2E source review scenario not found");
    }
    const revision = await ctx.db.get(run.activeCorpusRevisionId);
    if (!revision) {
        throw new Error("E2E corpus revision not found");
    }
    const reviewItems = await ctx.db
        .query("sourceReviewItems")
        .withIndex("by_revision_and_queue", (query) =>
            query.eq("corpusRevisionId", revision._id),
        )
        .collect();
    const decisions = [];
    for (const item of reviewItems) {
        const source = await ctx.db.get(item.sourceId);
        if (!source) {
            throw new Error("E2E source not found");
        }
        decisions.push({ title: source.title, decision: item.decision });
    }
    const providerCalls = await ctx.db
        .query("providerCalls")
        .withIndex("by_run", (query) => query.eq("runId", run._id))
        .take(100);
    const capture = await ctx.db
        .query("sourceCaptures")
        .withIndex("by_capture_key", (q) =>
            q.eq("captureKey", `e2e:${run._id}:source-reading`),
        )
        .unique();
    const preparation = run.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    const proposalItem =
        capture && revision.sourceSelectionProposalId
            ? await ctx.db
                  .query("sourceSelectionProposalItems")
                  .withIndex("by_proposal_and_source", (q) =>
                      q
                          .eq(
                              "proposalId",
                              revision.sourceSelectionProposalId as Id<"sourceSelectionProposals">,
                          )
                          .eq("sourceId", capture.sourceId),
                  )
                  .unique()
            : null;
    const pinned = proposalItem
        ? await readPinnedSourceQualification(ctx.db, proposalItem)
        : null;
    const comparisonTasks = await Promise.all(
        (proposalItem?.comparisonTaskIds ?? []).map((id) => ctx.db.get(id)),
    );
    const fixtureComparison = comparisonTasks.find(
        (task) =>
            task?.executionMode === "showcase" &&
            task.adapterVersion === "e2e-illustrative-comparison-v1" &&
            task.output.kind === "source_comparison",
    );
    const comparisonOutcome =
        fixtureComparison?.output.kind === "source_comparison"
            ? fixtureComparison.output.findings[0]?.disposition
            : undefined;
    const versions = capture
        ? await ctx.db
              .query("sourceVersions")
              .withIndex("by_revision_and_source", (q) =>
                  q
                      .eq("corpusRevisionId", revision._id)
                      .eq("sourceId", capture.sourceId),
              )
              .order("desc")
              .take(2)
        : [];
    const version = versions.find(
        (item) =>
            item.runId === run._id && item.sourceCaptureId === capture?._id,
    );
    const passages = version
        ? await ctx.db
              .query("sourcePassages")
              .withIndex("by_source_version_and_order", (q) =>
                  q.eq("sourceVersionId", version._id),
              )
              .take(MAX_PASSAGES_PER_SOURCE + 1)
        : [];
    return {
        preparationEnabled: sourcePreparationEnabled(),
        lifecycleState: run.lifecycleState,
        executionStatus: run.executionStatus,
        revisionStatus: revision.status,
        decisions,
        providerCallCount: providerCalls.length,
        ...(preparation
            ? {
                  preparation: {
                      preparationId: preparation._id,
                      executionGeneration: preparation.executionGeneration,
                      deadlineAt: preparation.deadlineAt,
                  },
              }
            : {}),
        ...(pinned && capture
            ? {
                  sourceReading: {
                      sourceId: capture.sourceId,
                      sourceCaptureId: pinned.sourceCaptureId,
                      qualificationTaskId: pinned.qualificationTaskId,
                      ...(comparisonOutcome ? { comparisonOutcome } : {}),
                      contentHash: capture.contentHash,
                      storageId: capture.storageId,
                      ...(version
                          ? {
                                materializedVersion: {
                                    sourceVersionId: version._id,
                                    contentHash: version.contentHash,
                                    storageId: version.storageId,
                                    passageCount: passages.length,
                                },
                            }
                          : {}),
                  },
              }
            : {}),
    };
}

export const seedInspectedSourceReviewScenarioArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
    comparisonOutcome: v.optional(
        v.union(
            v.literal("no_conflict_observed"),
            v.literal("possible_conflict"),
        ),
    ),
};
export type seedInspectedSourceReviewScenarioArgsType = ObjectType<
    typeof seedInspectedSourceReviewScenarioArgs
>;

export async function seedInspectedSourceReview(
    ctx: ActionCtx,
    args: seedInspectedSourceReviewScenarioArgsType,
): Promise<SourceReviewFixtureResult> {
    if (env.E2E_FIXTURES_ENABLED !== "true")
        throw new Error("E2E fixtures are disabled");
    const base = await ctx.runMutation(
        internal.e2eFixtures.seedSourceReviewScenario,
        { slotKey: args.slotKey, fixtureKey: args.fixtureKey },
    );
    const existing = await ctx.runQuery(
        internal.e2eFixtures.inspectSourceReviewScenario,
        {
            runId: base.runId,
            fixtureKey: args.fixtureKey,
        },
    );
    if (existing.sourceReading) {
        assertSourceReadingFixtureReplay(
            existing.sourceReading.comparisonOutcome,
            args.comparisonOutcome,
        );
        return base;
    }
    const storage = {
        storeBlob: (blob: Blob) => ctx.storage.store(blob),
        deleteBlob: (storageId: Id<"_storage">) =>
            ctx.storage.delete(storageId),
    };
    const commit = (artifact: {
        storageId: Id<"_storage">;
        contentHash: string;
        byteCount: number;
    }) => {
        const comparisonOutcome = args.comparisonOutcome;
        const baseInput = {
            runId: base.runId,
            fixtureKey: args.fixtureKey,
            ...artifact,
        };
        return comparisonOutcome
            ? storeFixtureArtifact(
                  sourceComparisonFixturePrimaryText(comparisonOutcome),
                  {
                      ...storage,
                      commitSeed: (primary) =>
                          ctx.runMutation(
                              internal.e2eFixtures.commitSourceReadingFixture,
                              {
                                  ...baseInput,
                                  comparison: {
                                      outcome: comparisonOutcome,
                                      ...primary,
                                  },
                              },
                          ),
                  },
              )
            : ctx.runMutation(
                  internal.e2eFixtures.commitSourceReadingFixture,
                  baseInput,
              );
    };
    const result = await storeFixtureArtifact(
        args.comparisonOutcome
            ? SOURCE_COMPARISON_FIXTURE_TEXT
            : SOURCE_READING_FIXTURE_TEXT,
        { ...storage, commitSeed: commit },
    );
    return {
        runId: result.runId,
        corpusRevisionId: result.corpusRevisionId,
        proposalId: result.proposalId,
        proposalVersion: result.proposalVersion,
        sourceIds: result.sourceIds,
    };
}

export const commitSourceReadingFixtureArgs = {
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
    storageId: v.id("_storage"),
    contentHash: v.string(),
    byteCount: v.number(),
    comparison: v.optional(
        v.object({
            outcome: v.union(
                v.literal("no_conflict_observed"),
                v.literal("possible_conflict"),
            ),
            storageId: v.id("_storage"),
            contentHash: v.string(),
            byteCount: v.number(),
        }),
    ),
};
export type commitSourceReadingFixtureArgsType = ObjectType<
    typeof commitSourceReadingFixtureArgs
>;

export async function commitSourceReading(
    ctx: MutationCtx,
    args: commitSourceReadingFixtureArgsType,
): Promise<SourceReviewFixtureResult & { reused: boolean }> {
    if (env.E2E_FIXTURES_ENABLED !== "true")
        throw new Error("E2E fixtures are disabled");
    const existing = await ctx.runQuery(
        internal.e2eFixtures.inspectSourceReviewScenario,
        {
            runId: args.runId,
            fixtureKey: args.fixtureKey,
        },
    );
    const run = await ctx.db.get(args.runId);
    const revision = run?.activeCorpusRevisionId
        ? await ctx.db.get(run.activeCorpusRevisionId)
        : null;
    const proposal = revision?.sourceSelectionProposalId
        ? await ctx.db.get(revision.sourceSelectionProposalId)
        : null;
    if (
        !run ||
        !revision ||
        !proposal ||
        run.companySnapshot?.cik !== `e2e-${args.fixtureKey.trim()}`
    )
        throw new Error("E2E source review scenario not found");
    const sources = await ctx.db
        .query("sources")
        .withIndex("by_run_and_url", (q) => q.eq("runId", run._id))
        .take(4);
    const source = sources[0];
    if (!source || sources.length !== 3)
        throw new Error("E2E source collection changed");
    const result = {
        runId: run._id,
        corpusRevisionId: revision._id,
        sourceIds: sources.map((item) => item._id),
    };
    if (existing.sourceReading) {
        assertSourceReadingFixtureReplay(
            existing.sourceReading.comparisonOutcome,
            args.comparison?.outcome,
        );
        return {
            ...result,
            proposalId: proposal._id,
            proposalVersion: proposal.version,
            reused: true,
        };
    }
    if (
        revision.status !== "draft" ||
        run.sourcePreparationId ||
        run.executionGeneration !== 1 ||
        run.lifecycleState !== "awaiting_source_review" ||
        run.executionStatus !== "paused"
    )
        throw new Error("E2E reading fixture is no longer editable");
    const fixtureText = args.comparison
        ? SOURCE_COMPARISON_FIXTURE_TEXT
        : SOURCE_READING_FIXTURE_TEXT;
    const artifact = await ctx.db.system.get("_storage", args.storageId);
    if (
        !artifact ||
        artifact.size !== args.byteCount ||
        args.byteCount !== new TextEncoder().encode(fixtureText).length ||
        args.contentHash !== sha256Hex(fixtureText)
    )
        throw new Error("E2E reading artifact does not match the fixture");
    if (args.comparison) {
        const primaryText = sourceComparisonFixturePrimaryText(
            args.comparison.outcome,
        );
        const primaryArtifact = await ctx.db.system.get(
            "_storage",
            args.comparison.storageId,
        );
        if (
            !primaryArtifact ||
            primaryArtifact.size !== args.comparison.byteCount ||
            args.comparison.byteCount !==
                new TextEncoder().encode(primaryText).length ||
            args.comparison.contentHash !== sha256Hex(primaryText)
        )
            throw new Error("E2E primary artifact does not match the fixture");
    }
    const now = Date.now();
    const title = "Illustrative workflow argument";
    const researchAngle = "Illustrative source preparation";
    await ctx.db.patch(source._id, { title });
    await ctx.db.patch(run._id, {
        lifecycleState: "discovering_sources",
        executionStatus: "running",
        researchAngle,
    });
    const preparationId = await ctx.runMutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId: run._id,
            corpusRevisionId: revision._id,
            expectedExecutionGeneration: 1,
        },
    );
    const preparation = await ctx.db.get(preparationId);
    if (!preparation) throw new Error("E2E preparation was not created");
    const prepared = prepareQualificationInput({
        company: run.companySnapshot,
        canonicalUrl: source.canonicalUrl,
        title,
        asOfTime: preparation.createdAt,
        text: fixtureText,
        researchAngle,
        retrievalCompleteness: "partial",
    });
    if (prepared.request.document.contentHash !== args.contentHash)
        throw new Error("E2E reading normalization changed");
    const readingPassages = prepared.request.document.passages.filter((item) =>
        item.text.startsWith("The author argues that"),
    );
    const passage = readingPassages[0];
    if (!passage) throw new Error("E2E reading passage is unavailable");
    const quotation = {
        passageKey: passage.passageKey,
        quotation: passage.text,
    };
    const sourceCaptureId = await ctx.db.insert("sourceCaptures", {
        runId: run._id,
        corpusRevisionId: revision._id,
        sourceId: source._id,
        preparationId,
        executionGeneration: 1,
        captureKey: `e2e:${run._id}:source-reading`,
        requestInputHash: sha256Hex(`e2e:${run._id}:source-reading`),
        status: "committed",
        requestedUrl: source.canonicalUrl,
        resolvedUrl: source.canonicalUrl,
        storageId: args.storageId,
        contentHash: args.contentHash,
        byteCount: args.byteCount,
        mediaType: "text/plain",
        normalizerVersion: prepared.normalizerVersion,
        retrievalVersion: "e2e-illustrative-source-v1",
        readingCompleteness: "partial",
        omittedPassageCount: 0,
        createdAt: now,
        updatedAt: now,
    });
    const taskId = await ctx.db.insert("aiTaskResults", {
        runId: run._id,
        corpusRevisionId: revision._id,
        sourceId: source._id,
        sourceCaptureId,
        taskType: "source_qualification",
        executionMode: "showcase",
        schemaVersion: SOURCE_QUALIFICATION_VERSION,
        adapterVersion: "e2e-illustrative-source-v1",
        inputHash: prepared.inputHash,
        createdAt: now,
        output: {
            kind: "source_qualification",
            sourceCaptureId,
            contentHash: args.contentHash,
            readingCompleteness: "partial",
            omittedPassageCount: 0,
            selectedPassages: prepared.request.document.passages.map(
                ({ passageKey, startOffset, endOffset }) => ({
                    passageKey,
                    startOffset,
                    endOffset,
                }),
            ),
            qualification: {
                companyMatch: "subject",
                companyPassages: [quotation],
                documentKind: "independent_analysis",
                reportingPeriodEnd: null,
                reportingPeriodPassages: [],
                findings: readingPassages.map((item, index) => ({
                    role:
                        index === 0
                            ? ("counter_evidence_primary" as const)
                            : ("independent_analysis_primary" as const),
                    kind: "attributed_argument" as const,
                    summary: item.text,
                    passages: [
                        {
                            passageKey: item.passageKey,
                            quotation: item.text,
                        },
                    ],
                    period: "unspecified" as const,
                    periodPassages: [],
                    dependsOnFlaggedAssertion: false,
                })),
                limitations: [
                    {
                        code: "partial_reading",
                        explanation:
                            "Illustrative partial reading for interface verification.",
                        passages: [],
                    },
                ],
            },
        },
    });
    if (args.comparison) {
        const primarySource = sources[1];
        if (!primarySource)
            throw new Error("E2E primary source is unavailable");
        const primaryText = sourceComparisonFixturePrimaryText(
            args.comparison.outcome,
        );
        const primaryTitle = "Illustrative primary company report";
        await ctx.db.patch(primarySource._id, {
            title: primaryTitle,
            origin: "exa",
            category: "official_product",
        });
        const primaryCaptureId = await ctx.db.insert("sourceCaptures", {
            runId: run._id,
            corpusRevisionId: revision._id,
            sourceId: primarySource._id,
            preparationId,
            executionGeneration: 1,
            captureKey: `e2e:${run._id}:source-reading-primary`,
            requestInputHash: sha256Hex(
                `e2e:${run._id}:source-reading-primary`,
            ),
            status: "committed",
            requestedUrl: primarySource.canonicalUrl,
            resolvedUrl: primarySource.canonicalUrl,
            storageId: args.comparison.storageId,
            contentHash: args.comparison.contentHash,
            byteCount: args.comparison.byteCount,
            mediaType: "text/plain",
            normalizerVersion: prepared.normalizerVersion,
            retrievalVersion: "e2e-illustrative-source-v1",
            readingCompleteness: "complete",
            omittedPassageCount: 0,
            createdAt: now,
            updatedAt: now,
        });
        const targetTask = await ctx.db.get(taskId);
        if (targetTask?.output.kind !== "source_qualification")
            throw new Error("E2E qualification is unavailable");
        const comparisonInput = prepareSourceComparisonInput({
            company: run.companySnapshot,
            target: {
                runId: run._id,
                corpusRevisionId: revision._id,
                sourceId: source._id,
                captureId: sourceCaptureId,
                contentHash: args.contentHash,
                qualificationTaskId: taskId,
                title,
                canonicalUrl: source.canonicalUrl,
                text: fixtureText,
                selectedPassages: targetTask.output.selectedPassages,
                qualification: targetTask.output.qualification,
            },
            primaryCandidates: [
                {
                    sourceId: primarySource._id,
                    captureId: primaryCaptureId,
                    contentHash: args.comparison.contentHash,
                    title: primaryTitle,
                    canonicalUrl: primarySource.canonicalUrl,
                    authorityTier: "company_primary",
                    documentKind: "official_product_documentation",
                    reportingPeriodEnd: null,
                    text: primaryText,
                    passages: extractPassagesFromNormalizedText({
                        text: primaryText,
                        canonicalUrl: primarySource.canonicalUrl,
                        sourceVersionHash: args.comparison.contentHash,
                    }).map((item) => ({
                        passageKey: `p${item.order}`,
                        quotation: item.exactQuotation,
                        startOffset: item.locator.startOffset ?? 0,
                        endOffset: item.locator.endOffset ?? 0,
                        headingPath: item.headingPath ?? [],
                    })),
                },
            ],
        });
        const response = {
            findings: comparisonInput.request.findings.map((finding) => {
                const reference = comparisonInput.request.primaryPassages.find(
                    (item) =>
                        finding.primaryPassageKeys.includes(
                            item.referenceKey,
                        ) &&
                        item.quotation.includes(
                            finding.findingIndex === 0
                                ? "outstanding borrowing"
                                : "describes agents",
                        ),
                );
                if (!reference)
                    throw new Error("E2E comparison context is unavailable");
                return {
                    findingIndex: finding.findingIndex,
                    disposition:
                        finding.findingIndex === 0
                            ? args.comparison?.outcome
                            : "no_conflict_observed",
                    explanation:
                        finding.findingIndex === 0 &&
                        args.comparison?.outcome === "possible_conflict"
                            ? "The illustrative report records borrowing, which conflicts with the premise in this passage."
                            : "The illustrative report addresses the same premise within the compared passages.",
                    comparableDimensions: [
                        "entity",
                        "concept",
                        "period",
                        "unit_basis",
                        "argument_effect",
                    ],
                    targetPassageKeys: finding.targetPassages.map(
                        (item) => item.referenceKey,
                    ),
                    primaryPassageKeys: [reference.referenceKey],
                };
            }),
        };
        const comparison = materializeSourceComparisonOutput(
            comparisonInput,
            response,
        );
        if (comparison.status !== "valid")
            throw new Error("E2E comparison result is invalid");
        await ctx.db.insert("aiTaskResults", {
            runId: run._id,
            corpusRevisionId: revision._id,
            sourceId: source._id,
            sourceCaptureId,
            taskType: "source_comparison",
            executionMode: "showcase",
            schemaVersion: SOURCE_COMPARISON_VERSION,
            adapterVersion: "e2e-illustrative-comparison-v1",
            inputHash: comparisonInput.inputHash,
            output: comparison.output,
            createdAt: now,
        });
    }
    for (const item of sources)
        await ctx.runMutation(internal.sourcePreparation.recordResult, {
            preparationId,
            outcome: {
                sourceId: item._id,
                result:
                    item._id === source._id
                        ? { status: "qualified", sourceCaptureId, taskId }
                        : {
                              status: "unavailable",
                              reasonCode: "illustrative_source_not_read",
                          },
            },
        });
    const completed = await ctx.runMutation(internal.sourcePreparation.finish, {
        preparationId,
        expectedExecutionGeneration: 1,
    });
    await ctx.runMutation(internal.researchRuns.transition, {
        runId: run._id,
        expectedExecutionGeneration: 1,
        lifecycleState: "awaiting_source_review",
        executionStatus: "paused",
        stepKey: "source_review",
    });
    return {
        ...result,
        proposalId: completed.proposalId,
        proposalVersion: completed.version,
        reused: false,
    };
}

export const scaleSourceReviewFixtureArgs = {
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
    slotKey: v.string(),
};
export type scaleSourceReviewFixtureArgsType = ObjectType<
    typeof scaleSourceReviewFixtureArgs
>;

export async function scaleSourceReview(
    ctx: MutationCtx,
    args: scaleSourceReviewFixtureArgsType,
) {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["127.0.0.1", "localhost"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        )
    )
        throw new Error("Local E2E fixtures are disabled");
    const run = await ctx.db.get(args.runId);
    const revision = run?.activeCorpusRevisionId
        ? await ctx.db.get(run.activeCorpusRevisionId)
        : null;
    const invitation = await ctx.db
        .query("invitations")
        .withIndex("by_slot_key", (q) => q.eq("slotKey", args.slotKey))
        .unique();
    const preparation = run?.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    if (
        !run ||
        !revision ||
        !preparation ||
        run.reservationKey !==
            fixtureReservationKey(args.fixtureKey, run.browserTestContextId) ||
        run.companySnapshot?.cik !== `e2e-${args.fixtureKey}` ||
        invitation?.status !== "claimed" ||
        !invitation.claimedByVisitorId ||
        invitation.claimedByVisitorId !== run.ownerVisitorId ||
        revision.status !== "draft" ||
        run.executionStatus !== "paused" ||
        preparation.status === "started"
    )
        throw new Error("Editable owned E2E fixture required");
    const visitor = await ctx.db.get(invitation.claimedByVisitorId);
    if (visitor?.status !== "active" || visitor.invitationId !== invitation._id)
        throw new Error("Active fixture visitor required");
    const sources = await ctx.db
        .query("sources")
        .withIndex("by_run_and_url", (q) => q.eq("runId", run._id))
        .take(61);
    if (sources.length === 60)
        return {
            runId: run._id,
            corpusRevisionId: revision._id,
            sourceCount: 60,
        };
    if (sources.length !== 3) throw new Error("Unexpected fixture size");
    const reading = preparation.sourceOutcomes?.find(
        (o) => o.result.status === "qualified",
    );
    if (reading?.result.status !== "qualified")
        throw new Error("Inspected fixture required");
    const source = await ctx.db.get(reading.sourceId);
    const capture = await ctx.db.get(reading.result.sourceCaptureId);
    const qualification = await ctx.db.get(reading.result.taskId);
    if (
        !source ||
        !capture ||
        qualification?.output.kind !== "source_qualification"
    )
        throw new Error("Missing fixture evidence");
    const comparisons = await ctx.db
        .query("aiTaskResults")
        .withIndex("by_source_and_task_type_and_created_at", (q) =>
            q.eq("sourceId", source._id).eq("taskType", "source_comparison"),
        )
        .take(1);
    const outcomes = [...(preparation.sourceOutcomes ?? [])];
    for (let index = sources.length; index < 60; index++) {
        const canonicalUrl = `https://www.morningstar.com/e2e/${args.fixtureKey}/illustrative-${index}`;
        const sourceId = await ctx.db.insert("sources", {
            runId: run._id,
            canonicalUrl,
            title: `Illustrative performance source ${index}`,
            origin: "exa",
            category: "counter_evidence",
            createdAt: source.createdAt + index,
        });
        const {
            _id: _captureId,
            _creationTime: _captureCreation,
            ...captureData
        } = capture;
        const sourceCaptureId = await ctx.db.insert("sourceCaptures", {
            ...captureData,
            sourceId,
            requestedUrl: canonicalUrl,
            resolvedUrl: canonicalUrl,
            captureKey: `e2e:${args.fixtureKey}:performance:${index}`,
            requestInputHash: sha256Hex(
                `e2e:${args.fixtureKey}:performance:${index}`,
            ),
        });
        const {
            _id: _taskId,
            _creationTime: _taskCreation,
            ...qualificationData
        } = qualification;
        const taskId = await ctx.db.insert("aiTaskResults", {
            ...qualificationData,
            sourceId,
            sourceCaptureId,
            inputHash: sha256Hex(`qualification:${sourceId}`),
            output: { ...qualification.output, sourceCaptureId },
        });
        for (const comparison of comparisons) {
            if (comparison.output.kind !== "source_comparison") continue;
            const {
                _id: _comparisonId,
                _creationTime: _comparisonCreation,
                ...comparisonData
            } = comparison;
            for (let history = 0; history < 4; history++) {
                const inputHash = sha256Hex(
                    `comparison:${sourceId}:${history}`,
                );
                await ctx.db.insert("aiTaskResults", {
                    ...comparisonData,
                    sourceId,
                    sourceCaptureId,
                    inputHash,
                    comparisonContextHash: undefined,
                    createdAt: comparison.createdAt + history,
                    output: {
                        ...comparison.output,
                        inputHash,
                        targetSourceId: sourceId,
                        targetCaptureId: sourceCaptureId,
                        qualificationTaskId: taskId,
                        findings: comparison.output.findings.map((f) => ({
                            ...f,
                            explanation: f.explanation.repeat(60),
                        })),
                    },
                });
            }
        }
        outcomes.push({
            sourceId,
            result: { status: "qualified", sourceCaptureId, taskId },
        });
    }
    await ctx.db.patch(preparation._id, { sourceOutcomes: outcomes });
    await createSourceSelectionProposal(ctx, { run, revision });
    return {
        runId: run._id,
        corpusRevisionId: revision._id,
        sourceCount: 60,
    };
}
