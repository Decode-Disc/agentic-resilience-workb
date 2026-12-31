import { api, internal } from "@convex/_generated/api";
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
import { OBSERVED_LINK_LABEL_MAX_CHARACTERS } from "@convex/resourcePolicy";

import type { Infer } from "convex/values";
import { vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import {
    claimFixtureOperation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { setDeploymentSettings } from "./deployment-settings";
import { retainFixtureOutput } from "./pi-mission";
import { readRetainedBody } from "./retained-history";
import {
    seedInspectedEvidence,
    seedSourcePreparation,
} from "./source-preparation";

/** The longest label a recorded link keeps, in the characters that take the most bytes. */
export const longestLinkLabel = "🦉".repeat(OBSERVED_LINK_LABEL_MAX_CHARACTERS);

/**
 * The declaration a Sources completion carries for one need: one point still missing, or an explicit
 * none identified when examined material leaves no documentary gap.
 */
export function gapDeclaration(missing?: string, detail: string | null = null) {
    return missing === undefined
        ? ({ kind: "none_identified" } as const)
        : { kind: "stated" as const, points: [{ missing, detail }] };
}

/** The declaration for a need no search or reading examined; its unperformed work explains why. */
export function unexaminedGapDeclaration() {
    return { kind: "not_examined" } as const;
}

/** Declares an already-adopted referenced read for capacity/history fixtures; reading behavior tests dispatch the real operation. */
export async function recordDocumentaryRead(
    ctx: MutationCtx,
    args: {
        runId: Id<"researchRuns">;
        missionId: Id<"agentMissions">;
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
    const missionId = args.missionId;
    const mission = await ctx.db.get(missionId);
    if (mission?.scope.kind !== "sources_v1")
        throw new Error("Recorded read requires a Sources mission");
    const preparation = await ctx.db.get(mission.scope.preparationId);
    const passages = [
        ...new Map(args.evidence.map((e) => [e.passageOrder, e])).values(),
    ];
    const indexed = await ctx.db
        .query("sourceSearchPassages")
        .withIndex("by_scope_capture_order", (q) =>
            q
                .eq("scopeKey", sourceCaptureScopeKey(args.runId))
                .eq("captureId", capture._id),
        )
        .collect()
        .catch(() => []);
    const buildValue = (operationId: Id<"agentOperationRequests">) =>
        JSON.stringify({
            kind: "search_available_material",
            sourceId: capture.sourceId,
            captureId: capture._id,
            contentHash: capture.contentHash,
            canonicalUrl:
                capture.resolvedUrl ??
                capture.requestedUrl ??
                source.canonicalUrl,
            retrievedAt: capture.retrievedAt ?? null,
            document: {
                title: source.title,
                form: null,
                publishedAt: null,
                date: null,
                dateKind: null,
                dates: {
                    publication: { status: "unknown", evidence: [] },
                    filing: { status: "unknown", evidence: [] },
                    event: { status: "unknown", evidence: [] },
                },
            },
            representationCompleteness:
                capture.representationCompleteness ?? "complete",
            passages: passages.map((e, index) => {
                const row = indexed.find((p) => p.order === e.passageOrder);
                return {
                    reference: documentaryReference({
                        issuer: "operation",
                        operationId,
                        item: "passage",
                        index,
                    }),
                    passageOrder: e.passageOrder,
                    exactQuote: e.quotation,
                    headingPath: row?.headingPath ?? [],
                    range: {
                        startOffset: row?.startOffset ?? 0,
                        endOffset: row?.endOffset ?? e.quotation.length,
                    },
                };
            }),
            limitReached: false,
        });
    const requestId = await ctx.db.insert("agentOperationRequests", {
        protocolVersion: 3,
        runId: args.runId,
        missionId,
        actor: "agent",
        cause: "recorded-documentary-read",
        logicalKey: `recorded-read:${args.captureId}:${missionId}:${passages.map((e) => e.passageOrder).join("-")}`,
        expectedGeneration: run.executionGeneration,
        operationVersion: 1,
        status: "completed",
        createdAt: 1,
        completedAt: 1,
        adoptedAt: 1,
        input: {
            kind: "search_available_material",
            reference: documentaryReference({
                issuer: "capture",
                captureId: capture._id,
            }),
            query: "recorded passage selection",
        },
        pin: {
            kind: "documentary_v1",
            scope: {
                kind: "sources",
                preparationId: mission.scope.preparationId,
                needListRevision:
                    preparation?.sourcesMission?.needListRevision ?? 1,
            },
            target: {
                kind: "capture",
                sourceId: capture.sourceId,
                captureId: capture._id,
                contentHash: capture.contentHash,
            },
        },
        outcome: {
            kind: "success",
            captureId: capture._id,
            valueJson: buildValue(
                "000000000000000000000000agentOperationRequests" as Id<"agentOperationRequests">,
            ),
        },
    });
    await ctx.db.patch(requestId, {
        outcome: {
            kind: "success",
            captureId: capture._id,
            valueJson: buildValue(requestId),
        },
    });
    return requestId;
}

/**
 * Seeds a capture of `contributions` × 8 distinct passages, records them as one read, and returns a
 * submission whose contributions each cite 8 of them. At 3,400 characters per passage the examination
 * serializes well above 128 KiB; 15 contributions at 3,900 characters exceed one Convex document.
 */
export async function seedLargeDocumentarySubmission(
    contributions: number,
    blockCharacters = 3400,
) {
    const quotations = Array.from({ length: contributions * 8 }, (_, index) => {
        const sentence = `Segment ${index} describes workflow capability ${index} for the platform. `;
        return sentence
            .repeat(Math.ceil(blockCharacters / sentence.length))
            .slice(0, blockCharacters)
            .trim();
    });
    const f = await seedCapturedSources({ text: quotations.join("\n\n") });
    const readRequestId = await f.t.run((ctx) =>
        recordDocumentaryRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            captureId: f.captureId,
            evidence: quotations.map((quotation, passageOrder) => ({
                passageOrder,
                quotation,
            })),
        }),
    );
    const input = {
        kind: "submit_documentary_qualification" as const,
        sourceId: f.sourceId,
        captureId: f.captureId,
        expectedTaskId: null,
        producer: { state: "not_established" as const },
        changes: Array.from({ length: contributions }, (_, contribution) => ({
            contribution: {
                needIds: ["common-context"],
                statement: `Segment group ${contribution} is described.`,
                period: "undated",
                modality: "publisher statement",
                attribution: "Publisher",
                kind: "context" as const,
                evidence: Array.from({ length: 8 }, (_, offset) => ({
                    readRequestId,
                    passageOrder: contribution * 8 + offset,
                })),
            },
        })),
    };
    return { ...f, input };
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
            | "title"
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
export async function seedSecFilingAcquisition(
    options: {
        /** The file at the acquired address; the filing's primary document by default. */
        file?: string;
        /** The filing's form, a 10-K by default. */
        form?: string;
        /** The events SEC reports for the filing, as its submissions feed gives them. */
        items?: string;
        source?: Parameters<typeof seedSourcesAcquisition>[0];
    } = {},
) {
    const cik = "1373715";
    const accessionNumber = "0001373715-26-000001";
    const primaryDocument = "filing.htm";
    const file = options.file ?? primaryDocument;
    const form = options.form ?? "10-K";
    const canonicalUrl = `https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/${file}`;
    const f = await seedSourcesAcquisition({
        canonicalUrl,
        origin: "sec",
        category: "regulatory",
        secAccessionNumber: accessionNumber,
        secPrimaryDocument: file,
        secForm: form,
        ...options.source,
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
                form,
                items: options.items,
            },
        ],
    });
    return { ...f, canonicalUrl, cik, accessionNumber, fetchId };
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

/** Writes the test Source preparation envelope and window into the deployment settings singleton of `t`. */
export async function activateSourcesMission(
    t: Parameters<typeof setDeploymentSettings>[0],
    envelope = sourcesTestEnvelope,
) {
    await setDeploymentSettings(t, {
        sourcesEnvelope: envelope,
        sourcesPreparationWindowMinutes: SOURCES_TEST_WINDOW_MINUTES,
    });
}

/** Retained-receipt fixtures share the real operation path; optional model output replaces only simulation and requires vi.restoreAllMocks() at teardown. */
export async function seedCapturedSources(
    options: {
        text?: string;
        modelResponse?: NonNullable<AgentDefinition["simulate"]>;
    } = {},
) {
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
    // Pin the fixture mission to the current retained Sources definition version.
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

/** Fixes a framing and leaves one analyst request waiting for delivery to the Source researcher. */
export async function seedInstruction(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    options: {
        text?: string;
        target?: Doc<"workbenchInstructions">["target"];
    } = {},
) {
    const frameId = await f.t.run(async (ctx) => {
        const frameId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Studied workflow", questions: [] },
            requestKey: "fixed",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            agentExecutionVersion: 3,
            startMode: "framed",
            fixedFramingRevisionId: frameId,
            currentFramingRevisionId: frameId,
        });
        return frameId;
    });
    const analyst = f.t.withIdentity({ subject: f.userId });
    const messageId = await analyst.mutation(
        api.execution.conversations.submit,
        {
            runId: f.runId,
            requestKey: "documentary-request",
            text:
                options.text ??
                "Please inspect the linked interoperability guide",
            delivery: "queue",
        },
    );
    const instructionId = await f.t.run(async (ctx) => {
        const requestId = await ctx.db.insert("agentOperationRequests", {
            protocolVersion: 3,
            missionId: f.missionId,
            runId: f.runId,
            actor: "agent",
            cause: "fixture",
            input: {
                kind: "transmit_source_request",
                messageId,
                interpretedNeed: "Inspect interoperability guide",
                coverageRole: null,
            },
            operationVersion: 1,
            expectedGeneration: 4,
            logicalKey: "instruction",
            status: "completed",
            createdAt: 1,
        });
        return ctx.db.insert("workbenchInstructions", {
            runId: f.runId,
            requestId,
            messageId,
            interpretedNeed: "Inspect interoperability guide",
            framingRevisionId: frameId,
            target: options.target,
            status: "waiting",
            outcome: "Waiting",
            createdAt: 1,
        });
    });
    return { ...f, analyst, instructionId };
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

/** Copies the fixture source and capture under `key` so a test can qualify further documents. */
export async function cloneFixtureCapture(
    ctx: MutationCtx,
    f: { sourceId: Id<"sources">; captureId: Id<"sourceCaptures"> },
    key: string,
) {
    const source = await ctx.db.get(f.sourceId);
    const capture = await ctx.db.get(f.captureId);
    if (!source || !capture) throw new Error("Missing capture fixture");
    const { _id: _s, _creationTime: _st, ...sourceValue } = source;
    const { _id: _c, _creationTime: _ct, ...captureValue } = capture;
    const sourceId = await ctx.db.insert("sources", {
        ...sourceValue,
        canonicalUrl: `https://example.com/${key}`,
    });
    const captureId = await ctx.db.insert("sourceCaptures", {
        ...captureValue,
        sourceId,
        captureKey: key,
    });
    return { sourceId, captureId };
}

/** Reads the retained `sources_prepared` observation that the Sources handoff recorded for the run. */
export async function readSourcesHandoff(
    t: Awaited<ReturnType<typeof seedCapturedSources>>["t"],
    runId: Id<"researchRuns">,
) {
    const textId = await t.run(async (ctx) => {
        const entries = await ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_run_and_native_input_sequence", (q) =>
                q.eq("runId", runId),
            )
            .collect();
        const event = entries.find((entry) =>
            entry.cause.startsWith("sources-handoff:"),
        );
        if (!event?.contextObservation)
            throw new Error("Missing Sources handoff observation");
        return event.contextObservation.textId;
    });
    return JSON.parse(await readRetainedBody(t, textId));
}
