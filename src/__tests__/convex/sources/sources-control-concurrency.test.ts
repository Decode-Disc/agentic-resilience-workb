import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { completeSources } from "@convex/domain/sources";
import type { SourcesOperation } from "@convex/domain/sourcesContracts";
import { structuredModelCapacity } from "@convex/execution/providerCallReceipts";
import {
    campaignManifestSchema,
    emptyCampaignLimits,
} from "@convex/qualificationCampaignPolicy";
import {
    initializeQualificationUsage,
    qualificationModelReservationUsd,
    updateQualificationUsage,
} from "@convex/qualificationUsage";
import { afterEach, assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import {
    addIndependentCapture,
    type IndependentDocument,
} from "@/__tests__/setup/parallel-controls";
import { configurableCampaign } from "@/__tests__/setup/qualification-v2";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    seedCapturedSources,
    startSourcesOperation,
} from "@/__tests__/setup/sources-mission";

const examiner = vi.hoisted(() => vi.fn());
vi.mock("@convex/integrations/documentaryControl", () => ({
    examineDocumentaryContributions: examiner,
}));
afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    examiner.mockReset();
});

test.each([
    ["qualification", "qualification"],
    ["qualification", "check"],
    ["check", "qualification"],
    ["check", "check"],
] as const)("%s and %s share one unsettled control per source without spending a refused allowance", async (first, second) => {
    const f = await seedCapturedSources();
    const input = (
        kind: "qualification" | "check",
        statement: string,
        readRequestId: typeof f.readRequestId,
    ): SourcesOperation => {
        const evidence = [
            {
                readRequestId,
                passageOrder: f.passage.order,
            },
        ];
        return kind === "check"
            ? {
                  kind: "request_documentary_check",
                  needId: "common-context",
                  sourceId: f.sourceId,
                  proposition: statement,
                  evidence,
              }
            : {
                  kind: "submit_documentary_qualification",
                  sourceId: f.sourceId,
                  captureId: f.captureId,
                  expectedTaskId: null,
                  producer: { state: "not_established" },
                  changes: [
                      {
                          contribution: {
                              needIds: ["common-context"],
                              statement,
                              period: "undated",
                              modality: "reported",
                              attribution: "publisher",
                              kind: "context",
                              evidence,
                          },
                      },
                  ],
              };
    };
    const firstId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "first-control",
        input: input(first, "First contribution", f.readRequestId),
    });
    const secondId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "second-control",
        input: input(second, "Second contribution", f.readRequestId),
    });
    await startSourcesOperation(f.t, {
        requestId: firstId,
        expectedGeneration: 4,
    });
    await f.t.mutation(internal.sourcesMission.reserve, {
        epoch: 1,
        requestId: firstId,
        expectedGeneration: 4,
    });
    // Independent controls run side by side, but a source carries only one
    // unsettled control: the second is refused at claim until the first settles.
    expect(
        await startSourcesOperation(f.t, {
            requestId: secondId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "outcome",
        outcome: { kind: "unavailable", code: "operation_in_progress" },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(1);
    await f.t.run((ctx) =>
        ctx.db.patch(firstId, {
            status: "completed",
            outcome: { kind: "unavailable", code: "missing_configuration" },
        }),
    );
    await startSourcesOperation(f.t, {
        requestId: secondId,
        expectedGeneration: 4,
    });
    await f.t.mutation(internal.sourcesMission.reserve, {
        epoch: 1,
        requestId: secondId,
        expectedGeneration: 4,
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(2);
});

test("overlapping qualifications cannot admit material that exceeds final handoff capacity", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    // 80 needs x 15 contributions = ~298 KiB per qualification: 2 retained (~596 KiB) + 1 active (~894 KiB) fits < 1 MiB,
    // while a 2nd concurrent active control (~1,192 KiB) exceeds CONVEX_MAX_DOCUMENT_BYTES well below the concurrency cap of 3.
    const needIds = Array.from(
        { length: 80 },
        (_, i) => `instruction:${String(i).padStart(32, "0")}`,
    );
    const doc2 = await addIndependentCapture(f, "cap-retained-2");
    const doc3 = await addIndependentCapture(f, "cap-active-3");
    const doc4 = await addIndependentCapture(f, "cap-blocked-4");
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                envelope: {
                    ...preparation.sourcesMission.envelope,
                    maxNeeds: 80,
                },
                needs: needIds.map((id) => ({
                    id,
                    version: 1,
                    information: "Documentary request",
                    questionIds: [],
                    commonContext: false,
                })),
            },
        });
    });

    examiner.mockImplementation(async (input, route, dependencies) => {
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: scopedFixtureControl(
                input.contributions,
                input.contributions.map((c: { id: string }) => ({
                    contributionId: c.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Controlled context.",
                })),
            ),
        };
    });

    const enqueueHeavy = (
        doc: {
            sourceId: typeof f.sourceId;
            captureId: typeof f.captureId;
            readRequestId: typeof f.readRequestId;
        },
        cause: string,
    ) =>
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause,
            input: {
                kind: "submit_documentary_qualification",
                sourceId: doc.sourceId,
                captureId: doc.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: Array.from({ length: 15 }, (_, i) => ({
                    contribution: {
                        needIds,
                        statement: `Heavy context ${cause}-${i}`,
                        period: "2026",
                        modality: "reported",
                        attribution: "publisher",
                        kind: "context" as const,
                        evidence: [
                            {
                                readRequestId: doc.readRequestId,
                                passageOrder: f.passage.order,
                            },
                        ],
                    },
                })),
            },
        });

    // Retain 2 heavy qualifications first (~596 KiB retained).
    const retained1 = await enqueueHeavy(
        {
            sourceId: f.sourceId,
            captureId: f.captureId,
            readRequestId: f.readRequestId,
        },
        "retained-1",
    );
    const retained2 = await enqueueHeavy(doc2, "retained-2");
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: retained1,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: retained2,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    examiner.mockClear();

    // Reserve control #3 and hold it in-flight (~894 KiB retained + reserved, only 1 active control).
    const active3 = await enqueueHeavy(doc3, "active-3");
    await startSourcesOperation(f.t, {
        requestId: active3,
        expectedGeneration: 4,
    });
    await f.t.mutation(internal.sourcesMission.reserve, {
        epoch: 1,
        requestId: active3,
        expectedGeneration: 4,
    });

    // Independent control #4 (only 2nd concurrent control, below cap of 3) MUST be refused specifically with sources_result_capacity without dispatching examiner.
    const blocked4 = await enqueueHeavy(doc4, "blocked-4");
    const blockedOutcome = await dispatchSourcesOperation(f.t, {
        requestId: blocked4,
        expectedGeneration: 4,
    });
    expect(blockedOutcome).toMatchObject({
        kind: "unavailable",
        code: "sources_result_capacity",
    });
    expect(examiner).not.toHaveBeenCalled();

    // Once active control #3 fails without retaining, its reservedCompletionBytes are freed and a fresh control on doc #4 succeeds.
    await f.t.run((ctx) =>
        ctx.db.patch(active3, {
            status: "completed",
            outcome: { kind: "unavailable", code: "missing_configuration" },
        }),
    );
    const retry4 = await enqueueHeavy(doc4, "retry-4");
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: retry4,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    expect(examiner).toHaveBeenCalledTimes(1);
    const material = await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: needIds.map((needId) => ({
                needId,
                gap: gapDeclaration(),
                unperformed: ["Control failed before retention."],
                workRequestIds: [retained1, retained2, active3, retry4],
            })),
        }),
    );
    expect(material.documents).toHaveLength(3);
});

test("two independent captures overlap concurrently, finish out of order, and are both retained", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    const secondDoc = await addIndependentCapture(f, "two");

    let releaseFirst: () => void = () => {};
    let releaseSecond: () => void = () => {};
    let bothEntered: () => void = () => {};
    const firstGate = new Promise<void>((r) => {
        releaseFirst = r;
    });
    const secondGate = new Promise<void>((r) => {
        releaseSecond = r;
    });
    const bothArrived = new Promise<void>((r) => {
        bothEntered = r;
    });
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    examiner.mockImplementation(async (input, route, dependencies) => {
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        const callIndex = ++calls;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (calls === 2) bothEntered();
        await (callIndex === 1 ? firstGate : secondGate);
        inFlight -= 1;
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: scopedFixtureControl(
                input.contributions,
                input.contributions.map((c: { id: string }) => ({
                    contributionId: c.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Controlled context.",
                })),
            ),
        };
    });

    const firstId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "parallel-1",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: "First independent document contribution.",
                        period: "2026",
                        modality: "reported",
                        attribution: "publisher",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: f.readRequestId,
                                passageOrder: f.passage.order,
                            },
                        ],
                    },
                },
            ],
        },
    });
    const secondId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "parallel-2",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: secondDoc.sourceId,
            captureId: secondDoc.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: "Second independent document contribution.",
                        period: "2026",
                        modality: "reported",
                        attribution: "publisher",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: secondDoc.readRequestId,
                                passageOrder: f.passage.order,
                            },
                        ],
                    },
                },
            ],
        },
    });

    const firstPromise = dispatchSourcesOperation(f.t, {
        requestId: firstId,
        expectedGeneration: 4,
    });
    const secondPromise = dispatchSourcesOperation(f.t, {
        requestId: secondId,
        expectedGeneration: 4,
    });
    await bothArrived;
    expect(maxInFlight).toBe(2);
    // Finish second BEFORE first (out-of-order completion).
    releaseSecond();
    expect(await secondPromise).toMatchObject({ kind: "success" });
    releaseFirst();
    expect(await firstPromise).toMatchObject({ kind: "success" });
    expect(examiner).toHaveBeenCalledTimes(2);
    const prep = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(prep?.sourcesMission?.qualifications).toHaveLength(2);
});

test("concurrency ceiling allows 3 independent controls and refuses a 4th while 3 are active", async () => {
    const f = await seedCapturedSources();
    const doc2 = await addIndependentCapture(f, "c2");
    const doc3 = await addIndependentCapture(f, "c3");
    const doc4 = await addIndependentCapture(f, "c4");
    const ids = await enqueueIndependentControls(f, doc2, doc3, doc4);
    const [firstId, , , fourthId] = ids;
    assert(firstId && fourthId);
    for (const id of ids.slice(0, 3)) {
        const claimed = await startSourcesOperation(f.t, {
            requestId: id,
            expectedGeneration: 4,
        });
        expect(claimed).toMatchObject({
            kind: "outcome",
            outcome: { kind: "waiting" },
        });
        await f.t.mutation(internal.sourcesMission.reserve, {
            epoch: 1,
            requestId: id,
            expectedGeneration: 4,
        });
    }
    expect(
        await startSourcesOperation(f.t, {
            requestId: fourthId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "outcome",
        outcome: { kind: "unavailable", code: "operation_in_progress" },
    });
    // Settling one of the 3 active controls frees a slot so the 4th is admitted.
    await f.t.run((ctx) =>
        ctx.db.patch(firstId, {
            status: "completed",
            outcome: { kind: "unavailable", code: "missing_configuration" },
        }),
    );
    expect(
        await startSourcesOperation(f.t, {
            requestId: fourthId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "outcome",
        outcome: { kind: "waiting" },
    });
});

test("cancelling a run while two independent controls are in flight prevents late adoption of either", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    const secondDoc = await addIndependentCapture(f, "cancel");

    let releaseBoth: () => void = () => {};
    let bothEntered: () => void = () => {};
    const gate = new Promise<void>((r) => {
        releaseBoth = r;
    });
    const arrived = new Promise<void>((r) => {
        bothEntered = r;
    });
    let calls = 0;
    examiner.mockImplementation(async (input, route, dependencies) => {
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        if (++calls === 2) bothEntered();
        await gate;
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: scopedFixtureControl(
                input.contributions,
                input.contributions.map((c: { id: string }) => ({
                    contributionId: c.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Late controlled context.",
                })),
            ),
        };
    });

    const [firstId, secondId] = await enqueueIndependentControls(f, secondDoc);
    assert(firstId && secondId);

    const firstPromise = dispatchSourcesOperation(f.t, {
        requestId: firstId,
        expectedGeneration: 4,
    });
    const secondPromise = dispatchSourcesOperation(f.t, {
        requestId: secondId,
        expectedGeneration: 4,
    });
    await arrived;

    // Advance the run's execution generation while both controls are in flight.
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.runId, { executionGeneration: 5 });
    });
    releaseBoth();

    const [firstOutcome, secondOutcome] = await Promise.all([
        firstPromise,
        secondPromise,
    ]);
    expect(firstOutcome.kind).not.toBe("success");
    expect(secondOutcome.kind).not.toBe("success");
    const [req1, req2] = await f.t.run((ctx) =>
        Promise.all([ctx.db.get(firstId), ctx.db.get(secondId)]),
    );
    expect(req1?.adoptedAt).toBeUndefined();
    expect(req2?.adoptedAt).toBeUndefined();
    const prep = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(prep?.sourcesMission?.qualifications ?? []).toHaveLength(0);
});

/** One pending control per document: the fixture's own, then each independent one. */
async function enqueueIndependentControls(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    ...others: IndependentDocument[]
) {
    const enqueue = (document: IndependentDocument, cause: string) =>
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause,
            input: {
                kind: "submit_documentary_qualification",
                sourceId: document.sourceId,
                captureId: document.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: `Statement for ${cause}`,
                            period: "2026",
                            modality: "reported",
                            attribution: "publisher",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: document.readRequestId,
                                    passageOrder: f.passage.order,
                                },
                            ],
                        },
                    },
                ],
            },
        });
    const ids: Id<"agentOperationRequests">[] = [];
    for (const [index, document] of [f, ...others].entries())
        ids.push(await enqueue(document, `control-${index + 1}`));
    return ids;
}

test("a control waits while only its sibling holds the last budget unit, and is refused once that unit is spent", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    const secondDoc = await addIndependentCapture(f, "budget");

    // Leave exactly 1 work unit remaining in the preparation budget.
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.preparationId, {
            modelLimits: { work: 2, incidents: 2 },
        });
        await ctx.db.patch(f.missionId, {
            modelLimits: { work: 2, incidents: 2 },
        });
        await ctx.db.patch(f.runId, {
            sourcePreparationBudget: {
                version: 2,
                work: 1,
                incidents: 0,
                reserved: 0,
                dispatches: 1,
            },
        });
    });

    const [firstId, secondId] = await enqueueIndependentControls(f, secondDoc);
    assert(firstId && secondId);

    // Reserve the 1st control (takes the last remaining work slot).
    await startSourcesOperation(f.t, {
        requestId: firstId,
        expectedGeneration: 4,
    });
    await f.t.mutation(internal.sourcesMission.reserve, {
        epoch: 1,
        requestId: firstId,
        expectedGeneration: 4,
    });

    const dispatchSecond = () =>
        dispatchSourcesOperation(f.t, {
            requestId: secondId,
            expectedGeneration: 4,
        });
    expect(await dispatchSecond()).toMatchObject({
        kind: "unavailable",
        code: "operation_in_progress",
    });
    expect(await f.t.run((ctx) => ctx.db.get(secondId))).toMatchObject({
        status: "pending",
    });
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.sourcePreparationBudget);
        await ctx.db.patch(f.runId, {
            sourcePreparationBudget: {
                ...run.sourcePreparationBudget,
                work: 2,
            },
        });
        await ctx.db.patch(firstId, {
            status: "completed",
            outcome: { kind: "unavailable", code: "missing_configuration" },
        });
    });
    // A read in flight is no reason to wait: only a control can give budget back.
    const readId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "read-in-flight",
        input: { kind: "consult_mission_state" },
    });
    await f.t.run((ctx) => ctx.db.patch(readId, { status: "running" }));
    expect(await dispatchSecond()).toMatchObject({
        kind: "unavailable",
        code: "work_budget_exhausted",
    });
    expect(examiner).not.toHaveBeenCalled();
});

/** A configurable campaign grant on the fixture's run, under which a first control is engaged and has not reserved its model call yet. */
async function engageSiblingUnderGrant(
    grant: (reservationUsd: number) => {
        maximumCostUsd: number;
        maximumRequests?: number;
    },
) {
    const f = await seedCapturedSources();
    const { catalogId } = await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    const secondDoc = await addIndependentCapture(f, "granted");
    const { contextId, reservationUsd } = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        const modelRevisionId = (await ctx.db.get(catalogId))
            ?.currentRevisionId;
        assert(run?.ownerVisitorId && modelRevisionId);
        const visitor = await ctx.db.get(run.ownerVisitorId);
        assert(visitor);
        await ctx.db.patch(f.preparationId, { modelRevisionId });
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation);
        const reservationUsd = qualificationModelReservationUsd(
            await structuredModelCapacity(ctx, preparation),
        );
        const manifest = campaignManifestSchema.parse({
            ...configurableCampaign(),
            batteryHash: "a".repeat(64),
        });
        const campaignId = await ctx.db.insert("qualificationCampaigns", {
            key: manifest.key,
            manifest,
            manifestHash: "c".repeat(64),
            ownerVisitorId: visitor._id,
            status: "active",
            allocated: emptyCampaignLimits(),
            lots: 1,
            createdAt: Date.now(),
        });
        const campaignLotId = await ctx.db.insert("qualificationLots", {
            campaignId,
            key: "lot",
            candidateHash: "b".repeat(64),
            changedPaths: [],
            status: "running",
            allocation: manifest.perLot,
            createdAt: Date.now(),
        });
        const scenario = manifest.scenarios[0];
        assert(scenario);
        const contextId = await ctx.db.insert("browserTestContexts", {
            campaignLotId,
            ownerVisitorId: visitor._id,
            authUserId: visitor.authUserId,
            contextKey: "granted",
            status: "active",
            createdAt: Date.now(),
            expiresAt: Date.now() + 3_600_000,
            paidQualification: {
                runId: f.runId,
                modelRevisionId,
                ...grant(reservationUsd),
                authorizedAt: Date.now(),
                scenarios: [{ id: scenario.id, runId: f.runId }],
            },
        });
        await ctx.db.patch(f.runId, { browserTestContextId: contextId });
        await initializeQualificationUsage(ctx, contextId, [f.runId]);
        return { contextId, reservationUsd };
    });
    const [firstId, secondId] = await enqueueIndependentControls(f, secondDoc);
    assert(firstId && secondId);
    await startSourcesOperation(f.t, {
        requestId: firstId,
        expectedGeneration: 4,
    });
    return { f, contextId, reservationUsd, firstId, secondId };
}

test.each([
    {
        maximumRequests: 1,
        claim: { kind: "unavailable", code: "operation_in_progress" },
        status: "pending",
    },
    { maximumRequests: 2, claim: { kind: "waiting" }, status: "waiting" },
])("beside an engaged sibling, a campaign grant of $maximumRequests model calls leaves the next control $status", async ({
    maximumRequests,
    claim,
    status,
}) => {
    // Dollars stay ample, so only the count of model calls can hold the control back.
    const { f, secondId } = await engageSiblingUnderGrant((reservationUsd) => ({
        maximumCostUsd: 3 * reservationUsd,
        maximumRequests,
    }));

    expect(
        await startSourcesOperation(f.t, {
            requestId: secondId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "outcome", outcome: claim });
    expect(await f.t.run((ctx) => ctx.db.get(secondId))).toMatchObject({
        status,
    });
});

test("a control waits while the campaign's dollars cover only its sibling, and starts once the sibling settles below its reservation", async () => {
    const { f, contextId, reservationUsd, firstId, secondId } =
        await engageSiblingUnderGrant((reservationUsd) => ({
            maximumCostUsd: 1.5 * reservationUsd,
        }));
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: secondId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "unavailable", code: "operation_in_progress" });
    expect(await f.t.run((ctx) => ctx.db.get(secondId))).toMatchObject({
        status: "pending",
    });
    // The first control settles at a tenth of what it reserved.
    await f.t.run(async (ctx) => {
        const callId = await ctx.db.insert("providerCalls", {
            runId: f.runId,
            qualificationContextId: contextId,
            operationRequestId: firstId,
            service: "model",
            operation: "source_documentary_control",
            operationKey: "first-control",
            attempt: 1,
            status: "succeeded",
            dispatchOutcome: "response_received",
            qualificationReservationUsd: reservationUsd,
            reportedCost: reservationUsd / 10,
            reportedCostFinal: true,
            costAccountingPolicy: "known_final_v1",
            createdAt: Date.now(),
            completedAt: Date.now(),
        });
        const call = await ctx.db.get(callId);
        assert(call);
        await updateQualificationUsage(ctx, null, call);
        await ctx.db.patch(firstId, {
            status: "completed",
            outcome: { kind: "unavailable", code: "missing_configuration" },
        });
    });
    await startSourcesOperation(f.t, {
        requestId: secondId,
        expectedGeneration: 4,
    });
    expect(await f.t.run((ctx) => ctx.db.get(secondId))).toMatchObject({
        status: "waiting",
    });
});

test("an active non-control mutation blocks an incoming documentary control", async () => {
    const f = await seedCapturedSources();
    const acquireId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "active-acquire",
            input: {
                kind: "acquire_document",
                reference: documentaryReference({
                    issuer: "source",
                    sourceId: f.sourceId,
                }),
            },
        },
    );
    const secondDoc = await addIndependentCapture(f, "after-acq");
    const controlId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "blocked-by-acquire",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: secondDoc.sourceId,
                captureId: secondDoc.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Blocked by active acquire",
                            period: "2026",
                            modality: "reported",
                            attribution: "publisher",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: secondDoc.readRequestId,
                                    passageOrder: f.passage.order,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );
    await startSourcesOperation(f.t, {
        requestId: acquireId,
        expectedGeneration: 4,
    });
    expect(
        await startSourcesOperation(f.t, {
            requestId: controlId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "outcome",
        outcome: { kind: "unavailable", code: "operation_in_progress" },
    });
});

test("sibling documentary control failure does not block an independent control from succeeding and retaining", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    const secondDoc = await addIndependentCapture(f, "sibling-ok");
    const thirdDoc = await addIndependentCapture(f, "sibling-qualified");

    examiner.mockImplementation(async (input, route, dependencies) => {
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        if (input.contributions[0].statement === "Sibling A claim") {
            return {
                status: "failed",
                model: route.model,
                latencyMs: 1,
                dispatchOutcome: "response_received",
                failureCode: "documentary_control_unperformed",
                error: "Simulated examiner failure on sibling A",
            };
        }
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: scopedFixtureControl(
                input.contributions,
                input.contributions.map((c: { id: string }) => ({
                    contributionId: c.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Independent sibling retained.",
                })),
            ),
        };
    });

    const firstId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "sibling-fail-a",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: "Sibling A claim",
                        period: "2026",
                        modality: "reported",
                        attribution: "publisher",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: f.readRequestId,
                                passageOrder: f.passage.order,
                            },
                        ],
                    },
                },
            ],
        },
    });
    const secondId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "sibling-succeed-b",
        input: {
            kind: "request_documentary_check",
            needId: "common-context",
            sourceId: secondDoc.sourceId,
            proposition: "Sibling B check proposition",
            evidence: [
                {
                    readRequestId: secondDoc.readRequestId,
                    passageOrder: f.passage.order,
                },
            ],
        },
    });

    const thirdId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "sibling-succeed-c",
        input: {
            kind: "submit_documentary_qualification",
            sourceId: thirdDoc.sourceId,
            captureId: thirdDoc.captureId,
            expectedTaskId: null,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: "Sibling C claim",
                        period: "2026",
                        modality: "reported",
                        attribution: "publisher",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: thirdDoc.readRequestId,
                                passageOrder: f.passage.order,
                            },
                        ],
                    },
                },
            ],
        },
    });

    const [outcomeA, outcomeB, outcomeC] = await Promise.all(
        [firstId, secondId, thirdId].map((requestId) =>
            dispatchSourcesOperation(f.t, {
                requestId,
                expectedGeneration: 4,
            }),
        ),
    );
    assert(outcomeA && outcomeB && outcomeC);
    expect(outcomeA.kind).toBe("unavailable");
    expect(outcomeB).toMatchObject({ kind: "success" });
    expect(outcomeC).toMatchObject({ kind: "success" });
    expect(examiner).toHaveBeenCalledTimes(3);

    const { mission, qualified, controlled } = await f.t.run(async (ctx) => {
        const mission = (await ctx.db.get(f.preparationId))?.sourcesMission;
        const results = await ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect();
        return {
            mission,
            qualified: await Promise.all(
                (mission?.qualifications ?? []).map(
                    async (id) => (await ctx.db.get(id))?.sourceId,
                ),
            ),
            controlled: results
                .filter((task) => task.taskType === "documentary_control")
                .map((task) => task.sourceId),
        };
    });
    expect(qualified).toEqual([thirdDoc.sourceId]);
    // The check keeps its control record; the failed sibling keeps none.
    expect([...controlled].sort()).toEqual(
        [secondDoc.sourceId, thirdDoc.sourceId].sort(),
    );
    // The failed control still spent its place in the recorded allowance.
    expect(mission?.controls).toBe(3);
});
