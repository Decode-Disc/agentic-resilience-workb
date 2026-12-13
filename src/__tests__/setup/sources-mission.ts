import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { secSubmissionsUrl } from "@convex/domain/secUrls";
import { stableStringify } from "@convex/domain/sourcePassages";
import { sourceCaptureScopeKey } from "@convex/domain/sourceRetrievalPolicy";
import { upsertSourceReviewItem } from "@convex/domain/sourceReviewProjection";
import { initializeSources } from "@convex/domain/sources";
import { sourcesDefinition as retainedSourcesDefinition } from "@convex/domain/sourcesAgent";
import type { sourcesCompletionProposalValidator } from "@convex/domain/sourcesContracts";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import type { AgentDefinition } from "@convex/execution/agentDefinition";
import { stageObservedBody } from "@convex/execution/observedReply";
import { preparePiResult } from "@convex/integrations/piInvocation";

import type { Infer } from "convex/values";
import { vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import {
    claimFixtureOperation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { retainFixtureOutput } from "./pi-mission";
import {
    seedInspectedEvidence,
    seedSourcePreparation,
} from "./source-preparation";

/** Declares an already-adopted read for capacity/history fixtures; reading behavior tests dispatch the real operation. */
export async function recordDocumentaryRead(
    ctx: MutationCtx,
    args: {
        runId: Id<"researchRuns">;
        missionId?: Id<"agentMissions">;
        captureId: Id<"sourceCaptures">;
        evidence: readonly { passageOrder: number; quotation: string }[];
    },
) {
    const capture = await ctx.db.get(args.captureId);
    const run = await ctx.db.get(args.runId);
    if (!capture?.contentHash || !run)
        throw new Error("Recorded read requires a captured source");
    const source = await ctx.db.get(capture.sourceId);
    if (!source) throw new Error("Recorded read requires source metadata");
    const passages = [
        ...new Map(args.evidence.map((e) => [e.passageOrder, e])).values(),
    ];
    return ctx.db.insert("agentOperationRequests", {
        runId: args.runId,
        missionId: args.missionId,
        actor: args.missionId ? "agent" : "system",
        cause: "recorded-documentary-read",
        logicalKey: `recorded-read:${args.captureId}:${args.missionId ?? "native"}:${passages.length}`,
        expectedGeneration: run.executionGeneration,
        operationVersion: 1,
        status: "completed",
        createdAt: 1,
        completedAt: 1,
        adoptedAt: 1,
        input: {
            kind: "search_available_material",
            sourceId: capture.sourceId,
            query: "recorded passage selection",
        },
        pin: {
            kind: "saved_material_inspection_v1",
            expectedCaptureId: capture._id,
            expectedContentHash: capture.contentHash,
        },
        outcome: {
            kind: "success",
            captureId: capture._id,
            valueJson: JSON.stringify({
                kind: "search_available_material",
                sourceId: capture.sourceId,
                captureId: capture._id,
                contentHash: capture.contentHash,
                canonicalUrl: source.canonicalUrl,
                retrievedAt: capture.retrievedAt,
                passages: passages.map((e) => ({
                    passageOrder: e.passageOrder,
                    exactQuote: e.quotation,
                    headingPath: [],
                })),
                omittedPassageCount: 0,
                limitReached: false,
            }),
        },
    });
}

export const sourcesTestEnvelope = {
    version: 1 as const,
    maxNeeds: 12,
    initialSearches: 4,
    complementSearches: 3,
    acquisitions: 10,
    controls: 20,
};

export const SOURCES_TEST_WINDOW_MINUTES = 15;

/** Drives the real scheduled action explicitly, leaving unrelated fixture timers untouched. */
export async function dispatchSourcesOperation(
    t: Awaited<ReturnType<typeof seedCapturedSources>>["t"],
    args: {
        requestId: Id<"agentOperationRequests">;
        expectedGeneration: number;
    },
) {
    const result = await dispatchFixtureOperation(t, args);
    if (result.kind !== "waiting") return result;
    const request = await t.run((ctx) => ctx.db.get(args.requestId));
    if (request?.scheduledExecution?.phase === "waiting_provider")
        return result;
    if (request?.scheduledExecution?.phase !== "queued")
        throw new Error("Expected a scheduled Sources operation");
    const action =
        request.input.kind === "acquire_document"
            ? internal.sourceCaptureActions.acquireDocument
            : internal.sourcesMissionActions.execute;
    return (
        (await t.action(action, {
            ...args,
            epoch: request.scheduledExecution.epoch,
        })) ?? dispatchFixtureOperation(t, args)
    );
}

/** Starts a Sources mission on one source; each read dispatches a new acquisition under the dossier's current generation. */
export async function seedSourcesAcquisition(
    source: Partial<
        Pick<
            Doc<"sources">,
            | "canonicalUrl"
            | "origin"
            | "category"
            | "secAccessionNumber"
            | "secPrimaryDocument"
            | "secForm"
        >
    > = {},
) {
    const fixture = await seedSourcePreparation();
    const { t, sourceId, runId, corpusRevisionId } = fixture;
    await t.run(async ({ db }) => {
        await db.patch(sourceId, {
            origin: "analyst_url",
            category: "analyst_supplied",
            ...source,
        });
        await db.patch(runId, { sourcesProtocol: "sources_mission_v1" });
    });
    const preparationId = await t.mutation(internal.sourcesMission.claim, {
        runId,
        corpusRevisionId,
        expectedGeneration: 3,
        envelope: sourcesTestEnvelope,
    });
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: "read-source",
        expectedGeneration: 3,
    });
    const request = async (expectedGeneration: number, cause: string) => {
        const requestId = await t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration,
                cause,
                input: {
                    kind: "acquire_document",
                    reference: documentaryReference({
                        issuer: "source",
                        sourceId,
                    }),
                },
            },
        );
        return {
            requestId,
            execute: () =>
                dispatchSourcesOperation(t, { requestId, expectedGeneration }),
        };
    };
    return {
        ...fixture,
        preparationId,
        missionId,
        ...(await request(3, "acquire-document")),
        read: async (cause: string) => {
            const run = await t.run(({ db }) => db.get(runId));
            if (!run) throw new Error("Missing Sources dossier");
            return (await request(run.executionGeneration, cause)).execute();
        },
    };
}

/** A Sources mission on one indexed filing of the dossier company. */
export async function seedSecFilingAcquisition() {
    const cik = "1373715";
    const accessionNumber = "0001373715-26-000001";
    const primaryDocument = "filing.htm";
    const canonicalUrl =
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/filing.htm";
    const f = await seedSourcesAcquisition({
        canonicalUrl,
        origin: "sec",
        category: "regulatory",
        secAccessionNumber: accessionNumber,
        secPrimaryDocument: primaryDocument,
        secForm: "10-K",
    });
    rateLimiterTest.register(f.t);
    const fetchId = await f.t.run(({ db }) =>
        db.insert("secFilingIndexFetches", {
            cik,
            url: secSubmissionsUrl(cik),
            source: "recent",
            rowCount: 1,
            settledAt: Date.UTC(2026, 1, 2),
        }),
    );
    await f.t.mutation(internal.secFilingIndex.fill, {
        fetchId,
        rows: [
            {
                accessionNumber,
                filingDate: "2026-02-01",
                primaryDocument,
                form: "10-K",
            },
        ],
    });
    return { ...f, canonicalUrl };
}

/** Enters the worker's start boundary for tests that exercise reservation/settlement separately. */
export async function startSourcesOperation(
    t: Awaited<ReturnType<typeof seedCapturedSources>>["t"],
    args: {
        requestId: Id<"agentOperationRequests">;
        expectedGeneration: number;
    },
) {
    const claimed = await claimFixtureOperation(t, args);
    if (claimed.kind === "outcome" && claimed.outcome.kind === "waiting")
        await t.mutation(
            internal.execution.operations.beginScheduledExecution,
            { ...args, epoch: 1 },
        );
    return claimed;
}

/** Ordinary starts require explicit Sources activation; tests that start research opt in here. Pair with `vi.unstubAllEnvs()`. */
export function activateSourcesMission(envelope = sourcesTestEnvelope) {
    vi.stubEnv("SOURCES_MISSION_ENABLED", "true");
    vi.stubEnv("SOURCES_MISSION_ENVELOPE", JSON.stringify(envelope));
    vi.stubEnv(
        "SOURCES_PREPARATION_WINDOW_MINUTES",
        String(SOURCES_TEST_WINDOW_MINUTES),
    );
}

/** Retained-receipt fixtures share the real operation path; optional model output replaces only simulation and requires vi.restoreAllMocks() at teardown. */
export async function seedCapturedSources(
    options: {
        text?: string;
        modelResponse?: NonNullable<AgentDefinition["simulate"]>;
    } = {},
) {
    vi.stubEnv(
        "SOURCES_PREPARATION_WINDOW_MINUTES",
        String(SOURCES_TEST_WINDOW_MINUTES),
    );
    const f = await seedInspectedEvidence({ text: options.text });
    if (options.modelResponse) {
        vi.spyOn(retainedSourcesDefinition, "simulate").mockImplementation(
            options.modelResponse,
        );
    }
    const preparationId = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        if (!run?.sourcePreparationId)
            throw new Error("Missing preparation fixture");
        await ctx.db.patch(f.runId, {
            sourcesProtocol: "sources_mission_v1",
            lifecycleState: "discovering_sources",
        });
        await ctx.db.patch(f.corpusRevisionId, { status: "draft" });
        await ctx.db.patch(run.sourcePreparationId, {
            executionPlanVersion: "source_actions_v3",
            status: "started",
            executionGeneration: 4,
            deadlineAt: Date.now() + 60_000,
            leaseExpiresAt: Date.now() + 60_000,
        });
        const data = await initializeSources(
            ctx,
            run.sourcePreparationId,
            sourcesTestEnvelope,
        );
        await ctx.db.patch(run.sourcePreparationId, {
            sourcesMission: { ...data, captureIds: [f.captureId] },
        });
        return run.sourcePreparationId;
    });
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        expectedGeneration: 4,
        definitionId: retainedSourcesDefinition.id,
        scope: { kind: "sources_v1", preparationId },
        requestKey: "sources-fixture",
    });
    // These fixtures supply retained sourceId/passageOrder receipts to existing callers.
    await f.t.run((ctx) =>
        ctx.db.patch(missionId, {
            definitionVersion: retainedSourcesDefinition.version,
        }),
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "fixture-read",
            input: {
                kind: "search_available_material",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: f.captureId,
                }),
                query: "workflow",
            },
        },
    );
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    if (outcome.kind !== "success")
        throw new Error(`Fixture read failed: ${JSON.stringify(outcome)}`);
    const passage = await f.t.run((ctx) =>
        ctx.db
            .query("sourceSearchPassages")
            .withIndex("by_scope_capture_order", (q) =>
                q
                    .eq("scopeKey", sourceCaptureScopeKey(f.runId))
                    .eq("captureId", f.captureId),
            )
            .first(),
    );
    if (!passage) throw new Error("Fixture capture was not indexed");
    return {
        ...f,
        preparationId,
        missionId,
        passage,
        readRequestId: requestId,
    };
}

/** Records an analyst rejection through the decision and review rows that reservation and review reads consult. */
export async function rejectFixtureSource(
    f: Pick<
        Awaited<ReturnType<typeof seedCapturedSources>>,
        "t" | "runId" | "corpusRevisionId" | "sourceId"
    >,
    decisionKey: string,
) {
    await f.t.run(async (ctx) => {
        const occurredAt = Date.now();
        const decisionId = await ctx.db.insert("sourceDecisions", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            decision: "rejected",
            decisionKey,
            occurredAt,
        });
        const row = await ctx.db.get(f.sourceId);
        await upsertSourceReviewItem(ctx, {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            decision: "rejected",
            sourceCreatedAt: row?.createdAt ?? 1,
            latestDecisionId: decisionId,
            decisionOccurredAt: occurredAt,
        });
    });
}

/** Adds an adopted native reading only for scenarios exercising native documentary controls. */
export async function seedObservedSources(
    options: Parameters<typeof seedCapturedSources>[0] = {},
) {
    const f = await seedCapturedSources(options);
    const nativeReadRequestId = await f.t.mutation(
        internal.execution.operations.enqueueNative,
        {
            runId: f.runId,
            expectedGeneration: 4,
            cause: "fixture-native-read",
            input: {
                kind: "read_in_context",
                sourceId: f.sourceId,
                passageOrder: f.passage.order,
            },
        },
    );
    const nativeOutcome = await dispatchFixtureOperation(f.t, {
        requestId: nativeReadRequestId,
        expectedGeneration: 4,
    });
    if (nativeOutcome.kind !== "success")
        throw new Error("Native fixture read failed");
    return { ...f, nativeReadRequestId };
}

/** Retains exact Sources proposals through native observation before testing adoption or refusal. */
export async function retainSourcesProposal(
    t: Awaited<ReturnType<typeof seedCapturedSources>>["t"],
    authority: {
        invocationId: Id<"agentInvocations">;
        expectedGeneration: number;
    },
    response: Infer<typeof sourcesCompletionProposalValidator>,
) {
    const responseJson = stableStringify(response);
    const responseTextId = await t.action((ctx) =>
        stageObservedBody(ctx, authority, "response", responseJson),
    );
    const envelope = stableStringify({
        version: 1,
        provenance: "simulation",
        response,
    });
    const observableReplyTextId = await t.action((ctx) =>
        stageObservedBody(ctx, authority, "reply", envelope),
    );
    await retainFixtureOutput(t, {
        ...authority,
        ...(responseTextId ? { responseTextId } : { responseJson }),
        ...(observableReplyTextId
            ? { observableReplyTextId }
            : { observableReplyJson: envelope }),
    });
    return responseJson;
}

/** Prepares a native structured result before fixtures invoke its owning settlement mutation. */
export async function prepareSourcesResult(
    t: Awaited<ReturnType<typeof seedCapturedSources>>["t"],
    authority: Parameters<typeof stageObservedBody>[1],
    response: Infer<typeof sourcesCompletionProposalValidator>,
) {
    const responseJson = await retainSourcesProposal(t, authority, response);
    const { mission } = await t.query(
        internal.execution.invocationLifecycle.forExecution,
        authority,
    );
    const preparation = await t.action((ctx) =>
        preparePiResult(
            ctx,
            authority,
            response,
            responseJson,
            getAgentDefinition(mission.definitionId, mission.definitionVersion),
        ),
    );
    if (!preparation?.preparedResult)
        throw new Error("Sources fixture completion was not prepared");
    return preparation.preparedResult;
}
