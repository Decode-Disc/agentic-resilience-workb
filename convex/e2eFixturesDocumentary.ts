import { type ObjectType, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { env, type MutationCtx, type QueryCtx } from "./_generated/server";
import { sha256Hex } from "./domain/sourcePassages";
import { sourceCaptureScopeKey } from "./domain/sourceRetrievalPolicy";
import { initializeSources } from "./domain/sources";
import { readEffectiveDeploymentSettings } from "./deploymentSettingsEffective";
import {
    type DocumentaryControlV2,
    modelFacingDocumentaryControl,
    SOURCES_PROTOCOL,
} from "./domain/sourcesContracts";
import {
    DOCUMENTARY_PASSAGE,
    FINANCE_PASSAGE,
    fixtureReservationKey,
} from "./e2eFixtureSeeding";
import { recordContextObservation } from "./execution/journal";
import { missionObjectiveKey } from "./execution/missionData";
import {
    requireBrowserFixtureContext,
    requireBrowserTestOwner,
} from "./runWorkspace";
import { fixtureSourceReader } from "./sourcesWorkspace";

export const seedDocumentaryRevisionScenarioArgs = {
    slotKey: v.string(),
    fixtureKey: v.string(),
};
export type seedDocumentaryRevisionScenarioArgsType = ObjectType<
    typeof seedDocumentaryRevisionScenarioArgs
>;

export async function seedDocumentaryRevision(
    ctx: MutationCtx,
    args: seedDocumentaryRevisionScenarioArgsType,
): Promise<{
    runId: Id<"researchRuns">;
    sourceId: Id<"sources">;
    captureId: Id<"sourceCaptures">;
    qualificationIds: Id<"aiTaskResults">[];
}> {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["127.0.0.1", "localhost"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        )
    )
        throw new Error("Local documentary fixtures are disabled");
    const slotKey = args.slotKey.trim();
    const fixtureKey = args.fixtureKey.trim();
    if (!slotKey || !fixtureKey || fixtureKey.length > 80)
        throw new Error("Invalid documentary fixture identifier");
    const visitor = await requireBrowserTestOwner(ctx, slotKey);
    const contextId = await requireBrowserFixtureContext(ctx, visitor);
    const reservationKey = fixtureReservationKey(fixtureKey, contextId);
    const existing = await ctx.db
        .query("researchRuns")
        .withIndex("by_owner_and_reservation_key", (q) =>
            q
                .eq("ownerVisitorId", visitor._id)
                .eq("reservationKey", reservationKey),
        )
        .unique();
    if (existing) {
        let preparation = existing.sourcePreparationId
            ? await ctx.db.get(existing.sourcePreparationId)
            : null;
        if (!preparation) {
            preparation = await ctx.db
                .query("sourceSelectionProposalRebuilds")
                .withIndex("by_operation_key", (q) =>
                    q.eq("operationKey", `documentary:${reservationKey}`),
                )
                .unique();
            if (preparation)
                await ctx.db.patch(existing._id, {
                    sourcePreparationId: preparation._id,
                });
        }
        const source = await ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) => q.eq("runId", existing._id))
            .first();
        const qualificationIds =
            preparation?.sourcesMission?.qualifications ?? [];
        if (!preparation || !source || qualificationIds.length !== 3)
            throw new Error("Documentary fixture is partially seeded");
        return {
            runId: existing._id,
            sourceId: source._id,
            captureId: preparation.sourcesMission!.captureIds[0]!,
            qualificationIds,
        };
    }

    const now = Date.now();
    const companyId = await ctx.db.insert("companies", {
        cik: "0001678710",
        legalName: "CCC Intelligent Solutions Holdings",
        ticker: "CCC",
        exchange: "NASDAQ",
        websiteUrl: "https://example.com/",
        canonicalizedAt: now,
    });
    const runId = await ctx.db.insert("researchRuns", {
        purpose: "browser_test",
        browserTestContextId: contextId,
        ownerVisitorId: visitor._id,
        reservationKey,
        reservationStatus: "consumed",
        companyId,
        companySnapshot: {
            cik: "0001678710",
            legalName: "CCC Intelligent Solutions Holdings",
            ticker: "CCC",
            exchange: "NASDAQ",
            websiteUrl: "https://example.com/",
        },
        sourcesProtocol: SOURCES_PROTOCOL,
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
    const sourceId = await ctx.db.insert("sources", {
        dateEvidence: [],
        runId,
        canonicalUrl: "https://example.com/e2e/ccc-10k",
        title: "CCC 2025 Form 10-K",
        origin: "analyst_url",
        category: "analyst_supplied",
        createdAt: now,
    });
    const text = `${DOCUMENTARY_PASSAGE}\n\n${FINANCE_PASSAGE}`;
    const contentHash = sha256Hex(text);
    const envelope = (await readEffectiveDeploymentSettings(ctx))
        .sourcesEnvelope;
    const preparationId: Id<"sourceSelectionProposalRebuilds"> =
        await ctx.runMutation(internal.sourcePreparation.claimForDiscovery, {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 1,
        });
    const data = await initializeSources(ctx, preparationId, envelope);
    await ctx.db.patch(preparationId, {
        sourcesMission: {
            ...data,
            controls: 3,
            needs: [
                {
                    id: "common-context",
                    version: 1,
                    information: "Common context",
                    questionIds: [],
                    commonContext: true,
                },
                {
                    id: "customer-outcomes",
                    version: 1,
                    information: "Independent customer outcomes",
                    questionIds: [],
                    commonContext: false,
                },
            ],
        },
    });
    await ctx.runMutation(internal.execution.missions.start, {
        runId,
        expectedGeneration: 1,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: missionObjectiveKey({ kind: "sources_v1", preparationId }),
    });
    const captureId = await ctx.db.insert("sourceCaptures", {
        runId,
        corpusRevisionId,
        sourceId,
        preparationId,
        executionGeneration: 1,
        captureKey: `e2e:documentary:${fixtureKey}`,
        requestInputHash: sha256Hex(fixtureKey),
        status: "committed",
        requestedUrl: "https://example.com/e2e/ccc-10k",
        resolvedUrl: "https://example.com/e2e/ccc-10k",
        contentHash,
        byteCount: new TextEncoder().encode(text).length,
        mediaType: "text/plain",
        retrievalVersion: "test-v1",
        normalizerVersion: "test-v1",
        retrievedAt: now,
        readingCompleteness: "complete",
        omittedPassageCount: 0,
        createdAt: now,
        updatedAt: now,
    });
    const scopeKey = sourceCaptureScopeKey(runId);
    for (const [order, passage] of [
        DOCUMENTARY_PASSAGE,
        FINANCE_PASSAGE,
    ].entries())
        await ctx.db.insert("sourceSearchPassages", {
            scopeKey,
            captureId,
            sourceId,
            contentHash,
            policyVersion: "documentary-fixture-v1",
            order,
            startOffset: text.indexOf(passage),
            endOffset: text.indexOf(passage) + passage.length,
            quotation: passage,
            quotationHash: sha256Hex(passage),
            headingPath: [],
            searchText: passage,
        });

    const speed = {
        id: "speed",
        version: 1,
        needIds: ["customer-outcomes"],
        statement:
            "Users can access insurer requirements and workflow rules, which can accelerate estimate reviews.",
        period: "undated",
        modality: "assertion",
        attribution: "Issuer",
        kind: "attributed_argument" as const,
        evidence: [
            { captureId, passageOrder: 0, quotation: DOCUMENTARY_PASSAGE },
        ],
    };
    const finance = (version: number) => ({
        id: "finance",
        version,
        needIds: ["common-context"],
        statement:
            version === 1
                ? "The filing reports fiscal-year revenue mix."
                : "The filing reports fiscal-year revenue mix and contract length.",
        period: "undated",
        modality: "description",
        attribution: "Issuer",
        kind: "context" as const,
        evidence: [{ captureId, passageOrder: 1, quotation: FINANCE_PASSAGE }],
    });
    const revisions = [
        {
            contributions: [speed],
            control: {
                findings: {
                    speed: {
                        conclusion: "supported" as const,
                        permittedUse: "context_only" as const,
                        diagnostic:
                            "Passage 53 records a claim from CCC and gives no independent customer measurements of review speed.",
                        needs: {
                            "customer-outcomes": "context_only" as const,
                        },
                    },
                },
                objections: [],
            } as DocumentaryControlV2,
            uses: [
                {
                    id: "speed",
                    version: 1,
                    permittedUse: "context_only" as const,
                    usesByNeed: [null, "context_only"],
                },
            ],
        },
        {
            contributions: [speed, finance(1)],
            control: {
                findings: {
                    speed: {
                        conclusion: "supported" as const,
                        permittedUse: "attributed_argument_only" as const,
                        diagnostic: "exact_support",
                        needs: {
                            "customer-outcomes":
                                "attributed_argument_only" as const,
                        },
                    },
                    finance: {
                        conclusion: "supported" as const,
                        permittedUse: "context_only" as const,
                        diagnostic:
                            "The revenue mix is described in the passage.",
                        needs: {
                            "common-context": "context_only" as const,
                        },
                    },
                },
                objections: [],
            } as DocumentaryControlV2,
            uses: [
                {
                    id: "speed",
                    version: 1,
                    permittedUse: "attributed_argument_only" as const,
                    usesByNeed: [null, "attributed_argument_only"],
                },
                {
                    id: "finance",
                    version: 1,
                    permittedUse: "context_only" as const,
                    usesByNeed: ["context_only", null],
                },
            ],
        },
        {
            contributions: [speed, finance(2)],
            control: {
                findings: {
                    speed: {
                        conclusion: "supported" as const,
                        permittedUse: "attributed_argument_only" as const,
                        diagnostic:
                            "The passage supports the attributed claim.",
                        needs: {
                            "customer-outcomes":
                                "attributed_argument_only" as const,
                        },
                    },
                    finance: {
                        conclusion: "supported" as const,
                        permittedUse: "context_only" as const,
                        diagnostic:
                            "The contract length is stated in the passage.",
                        needs: {
                            "common-context": "context_only" as const,
                        },
                    },
                },
                objections: [],
            } as DocumentaryControlV2,
            uses: [
                {
                    id: "speed",
                    version: 1,
                    permittedUse: "attributed_argument_only" as const,
                    usesByNeed: [null, "attributed_argument_only"],
                },
                {
                    id: "finance",
                    version: 2,
                    permittedUse: "context_only" as const,
                    usesByNeed: ["context_only", null],
                },
            ],
        },
    ];
    const qualificationIds: Id<"aiTaskResults">[] = [];
    const work: Array<{
        requestId: Id<"agentOperationRequests">;
        kind: string;
        needIds: string[];
        sourceId: Id<"sources">;
    }> = [];
    for (const [index, revision] of revisions.entries()) {
        const controlId = await ctx.db.insert("aiTaskResults", {
            runId,
            corpusRevisionId,
            sourceId,
            sourceCaptureId: captureId,
            taskType: "documentary_control",
            executionMode: "showcase",
            schemaVersion: "documentary-control-v2",
            adapterVersion: "fixture",
            inputHash: `documentary-control-fixture:${index}`,
            createdAt: now + index,
            output: {
                kind: "documentary_control",
                preparationId,
                evidence: revision.contributions.flatMap(
                    (item) => item.evidence,
                ),
                inputHash: `documentary-control-fixture:${index}`,
                examination: {
                    state: "examined",
                    contractVersion: 2,
                    control: revision.control,
                },
            },
        });
        const qualificationId = await ctx.db.insert("aiTaskResults", {
            runId,
            corpusRevisionId,
            sourceId,
            sourceCaptureId: captureId,
            taskType: "documentary_qualification",
            executionMode: "showcase",
            schemaVersion: "documentary-qualification-v1",
            adapterVersion: "fixture",
            inputHash: `documentary-qualification-fixture:${index}`,
            createdAt: now + index,
            output: {
                kind: "documentary_qualification",
                preparationId,
                captureId,
                contentHash,
                version: index + 1,
                ...(index > 0
                    ? { previousTaskId: qualificationIds[index - 1]! }
                    : {}),
                contributions: revision.contributions,
                controlTaskId: controlId,
            },
        });
        qualificationIds.push(qualificationId);
        const reference = await recordContextObservation(ctx, runId, {
            key: `documentary-qualification:${qualificationId}`,
            topic: "documentary",
            actor: { type: "system" },
            value: {
                event: "contributions_qualified",
                taskId: qualificationId,
                preparationId,
                captureId,
                contentHash,
                contributions: revision.contributions,
                controlTaskId: controlId,
                control: modelFacingDocumentaryControl(revision.control),
            },
        });
        const requestId = await ctx.runMutation(
            internal.execution.operations.seedFixtureReceipt,
            {
                runId,
                sourceId,
                captureId,
                slotKey,
                expectedTaskId: index > 0 ? qualificationIds[index - 1]! : null,
                logicalKey: `documentary-fixture:${fixtureKey}:${index}`,
                valueJson: JSON.stringify({
                    taskId: qualificationId,
                    controlVersion: 2,
                    reference,
                    restrictionCount: 0,
                    needOrder: ["common-context", "customer-outcomes"],
                    effectiveContributions: revision.uses,
                }),
            },
        );
        work.push({
            requestId,
            kind: "submit_documentary_qualification",
            needIds: ["common-context", "customer-outcomes"],
            sourceId,
        });
    }
    const seededPreparation = await ctx.db.get(preparationId);
    if (!seededPreparation?.sourcesMission)
        throw new Error("Documentary fixture preparation is unavailable");
    await ctx.db.patch(runId, { lifecycleState: "sources_prepared" });
    await ctx.db.patch(preparationId, {
        sourcesMission: {
            ...seededPreparation.sourcesMission,
            captureIds: [captureId],
            qualifications: qualificationIds,
            work,
        },
    });
    return { runId, sourceId, captureId, qualificationIds };
}

export const inspectDocumentaryRevisionScenarioArgs = {
    slotKey: v.string(),
    runId: v.id("researchRuns"),
    sourceId: v.id("sources"),
    budgetLimited: v.optional(v.boolean()),
};
export type inspectDocumentaryRevisionScenarioArgsType = ObjectType<
    typeof inspectDocumentaryRevisionScenarioArgs
>;

export async function inspectDocumentaryRevision(
    ctx: QueryCtx,
    args: inspectDocumentaryRevisionScenarioArgsType,
) {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["127.0.0.1", "localhost"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        )
    )
        throw new Error("Local documentary fixtures are disabled");
    return fixtureSourceReader(ctx, {
        runId: args.runId,
        sourceId: args.sourceId,
        slotKey: args.slotKey.trim(),
        ...(args.budgetLimited
            ? { capacity: { bytes: 10 * 1024 * 1024, ranges: 12 } }
            : {}),
    });
}
