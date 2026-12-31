// biome-ignore assist/source/organizeImports: harness import must stay first to register the DNS mock
import {
    documentaryControlFixture,
    fixture,
    mockControlReply,
    registeredSourcesWorker,
    fixtureExaminationReply,
    lookup,
    longDocumentFixture,
} from "@/__tests__/setup/documentary-control";

import type {
    DocumentaryContribution,
    DocumentaryControlV3,
} from "@convex/domain/sourcesContracts";
import { readPreparedNeed } from "@convex/domain/preparedNeed";
import { completeSources } from "@convex/domain/sources";
import { executePreparationModel } from "@convex/sources/preparationModel";
import { executionError } from "@convex/execution/errors";
import { api, internal } from "@convex/_generated/api";
import { SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS } from "@convex/resourcePolicy";
import {
    initializeQualificationUsage,
    readQualificationUsage,
    updateQualificationUsage,
} from "@convex/qualificationUsage";
import { type FunctionArgs, getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import {
    documentaryReply,
    providerFixtureResponse,
    scopedFixtureControl,
} from "@/__tests__/setup/model-stream";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
    recordFixtureAttempt,
} from "@/__tests__/setup/pi-mission";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    seedCapturedSources,
    startSourcesOperation,
} from "@/__tests__/setup/sources-mission";
test("a scheduled Sources recovery completes its wake and schedules a successor", async () => {
    const f = await fixture();
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    expect(await startSourcesOperation(f.t, args)).toMatchObject({
        kind: "outcome",
        outcome: { kind: "waiting" },
    });
    const wakeId = await f.t.run(async (ctx) => {
        const request = await ctx.db.get(f.requestId);
        const execution = request?.scheduledExecution;
        assert(execution?.phase === "running");
        assert(execution.wakeId);
        await ctx.scheduler.cancel(execution.jobId);
        await ctx.scheduler.cancel(execution.wakeId);
        const now = Date.now();
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        const invocationId = await ctx.db.insert("agentInvocations", {
            runId: f.runId,
            missionId: f.missionId,
            generation: args.expectedGeneration,
            definitionVersion: mission.definitionVersion,
            taskKey: "interrupted-documentary-check",
            provenance: "simulation",
            status: "returned",
            inputJson: "{}",
            createdAt: now,
        });
        await ctx.db.insert("providerCalls", {
            runId: f.runId,
            missionId: f.missionId,
            invocationId,
            sourceId: f.sourceId,
            preparationId: f.preparationId,
            inputHash: "interrupted-documentary-check",
            operationRequestId: f.requestId,
            operationEpoch: execution.epoch,
            executionGeneration: execution.dispatchGeneration,
            service: "model",
            operation: "source_documentary_control",
            operationKey: "interrupted-documentary-check",
            status: "failed",
            attempt: 1,
            createdAt: now,
        });
        await ctx.db.patch(f.runId, { executionStatus: "paused" });
        const wakeId = await ctx.scheduler.runAfter(
            1,
            internal.execution.operations.wakeStructuredExecution,
            { ...args, epoch: execution.epoch },
        );
        await ctx.db.patch(f.requestId, {
            scheduledExecution: {
                ...execution,
                platformDeadlineAt: now,
                wakeId,
            },
        });
        return wakeId;
    });

    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    await f.t.run(async (ctx) => {
        const execution = (await ctx.db.get(f.requestId))?.scheduledExecution;
        assert(execution?.phase === "waiting_provider");
        assert(execution.wakeId);
        expect(execution.wakeId).not.toBe(wakeId);
        expect((await ctx.db.system.get(wakeId))?.state.kind).toBe("success");
        expect((await ctx.db.system.get(execution.wakeId))?.state.kind).toBe(
            "success",
        );
    });
});

test.each([
    { hasIdentity: true, cancelled: true },
    { hasIdentity: true, cancelled: false },
    { hasIdentity: true, cancelled: undefined },
    { hasIdentity: false, cancelled: undefined },
])("an interrupted documentary control retains its observations without replay or adoption: $hasIdentity / cancellation $cancelled", async ({
    hasIdentity,
    cancelled,
}) => {
    expect(await lookup("openrouter.ai")).toEqual([
        { address: "93.184.216.34", family: 4 },
    ]);
    const f = await fixture();
    let emittedReasoning = false;
    let dispatches = 0;
    let observedBeforeRead: unknown;
    let billingReads = 0;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url) => {
            if (
                String(url).startsWith(
                    "https://openrouter.ai/api/v1/generation?",
                )
            ) {
                billingReads++;
                return providerFixtureResponse({
                    data: {
                        id: "documentary-generation",
                        total_cost: 0.0002137,
                        cancelled,
                    },
                });
            }
            dispatches++;
            return new Response(
                new ReadableStream(
                    {
                        async pull(controller) {
                            if (
                                !emittedReasoning &&
                                hasIdentity &&
                                cancelled === true
                            ) {
                                emittedReasoning = true;
                                const frame = {
                                    id: "documentary-generation",
                                    choices: [
                                        {
                                            index: 0,
                                            delta: {
                                                reasoning:
                                                    "Observed before interruption",
                                            },
                                            finish_reason: null,
                                        },
                                    ],
                                };
                                controller.enqueue(
                                    new TextEncoder().encode(
                                        `data: ${JSON.stringify(frame)}\n\n`,
                                    ),
                                );
                                return;
                            }
                            observedBeforeRead = await f.t.run((ctx) =>
                                ctx.db
                                    .query("providerCalls")
                                    .withIndex("by_run", (q) =>
                                        q.eq("runId", f.runId),
                                    )
                                    .first(),
                            );
                            controller.error(
                                new DOMException(
                                    "Documentary deadline elapsed token=fixture-private-token",
                                    "TimeoutError",
                                ),
                            );
                        },
                    },
                    { highWaterMark: 0 },
                ),
                {
                    headers: {
                        "content-type": "text/event-stream",
                        ...(hasIdentity
                            ? { "x-generation-id": "documentary-generation" }
                            : {}),
                        "x-request-id": "documentary-request",
                    },
                },
            );
        }),
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject(
        hasIdentity
            ? { kind: "waiting", reference: `operation:${f.requestId}` }
            : { kind: "unavailable", code: "request_timeout" },
    );
    expect(observedBeforeRead).toMatchObject({
        status: "started",
        providerObservation: {
            ...(hasIdentity ? { generationId: "documentary-generation" } : {}),
            requestId: "documentary-request",
            httpStatus: 200,
        },
    });
    const saved = await f.t.run(async (ctx) => ({
        calls: await ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(5),
        preparation: await ctx.db.get(f.preparationId),
    }));
    expect(saved.calls).toHaveLength(1);
    expect(saved.calls[0]).toMatchObject({
        status: "failed",
        dispatchOutcome: "response_received",
        errorCode: "request_timeout",
        transportDiagnostic: {
            phase: "provider_transport",
            name: "TimeoutError",
            message: "Documentary deadline elapsed token=[redacted]",
        },
    });
    const call = saved.calls[0];
    assert(call);
    if (hasIdentity && cancelled === true) {
        const parts = await f.t.run(async (ctx) => {
            assert(call.invocationId);
            const invocation = await ctx.db.get(call.invocationId);
            assert(invocation?.reasoningTextId);
            const id = invocation.reasoningTextId;
            return ctx.db
                .query("retainedTextFragments")
                .withIndex("by_text_and_index", (q) => q.eq("textId", id))
                .collect();
        });
        expect(parts.map((part) => part.content)).toEqual([
            "Observed before interruption",
        ]);
    }
    expect(call.reportedCost).toBeUndefined();
    const contextId = await f.t.run(async (ctx) => {
        const contextId = await ctx.db.insert("browserTestContexts", {
            ownerVisitorId: f.visitorId,
            authUserId: f.userId,
            contextKey: "documentary-cancellation-accounting",
            status: "active",
            expiresAt: Date.now() + 60000,
            createdAt: Date.now(),
        });
        await initializeQualificationUsage(ctx, contextId, [f.runId]);
        const tracking = {
            qualificationContextId: contextId,
            costAccountingPolicy: "known_final_v1" as const,
            qualificationReservationUsd: 1,
        };
        await ctx.db.patch(call._id, tracking);
        await updateQualificationUsage(ctx, null, { ...call, ...tracking });
        return contextId;
    });
    expect(
        await f.t.run((ctx) => readQualificationUsage(ctx, contextId)),
    ).toMatchObject({ unknown: 1 });
    const beforeBudget = (await f.t.run((ctx) => ctx.db.get(f.runId)))
        ?.sourcePreparationBudget;
    assert(beforeBudget);
    if (hasIdentity) {
        expect(call.billing).toMatchObject({ state: "pending" });
        await f.t.action(internal.integrations.openRouterGeneration.reconcile, {
            providerCallId: call._id,
            attempt: 1,
        });
        expect(await f.t.run((ctx) => ctx.db.get(call._id))).toMatchObject({
            status: "failed",
            errorCode: "request_timeout",
            reportedCost: 0.0002137,
            billing: { state: "confirmed" },
        });
        expect(billingReads).toBe(1);
    } else {
        expect(call.billing).toBeUndefined();
        expect(billingReads).toBe(0);
    }
    const verified = hasIdentity && cancelled === true;
    const after = await f.t.run(async (ctx) => ({
        call: await ctx.db.get(call._id),
        run: await ctx.db.get(f.runId),
        preparation: await ctx.db.get(f.preparationId),
        lotUsage: await readQualificationUsage(ctx, contextId),
        runUsage: await readQualificationUsage(ctx, contextId, f.runId),
    }));
    expect(after.lotUsage).toMatchObject({
        unknown: verified ? 0 : 1,
        pending: 0,
        usage: { model: 1 },
    });
    expect(after.lotUsage?.usage.costUsd).toBeCloseTo(
        hasIdentity ? 0.0002137 : 1,
        12,
    );
    expect(after.runUsage).toMatchObject({ unknown: verified ? 0 : 1 });
    expect(after.run?.sourcePreparationBudget).toEqual({
        ...beforeBudget,
        reserved: beforeBudget.reserved - (verified ? 1 : 0),
        incidents: beforeBudget.incidents + (verified ? 1 : 0),
    });
    expect(after.call?.reportedCostFinal).not.toBe(true);
    expect(after.call).toMatchObject({
        status: "failed",
        errorCode: "request_timeout",
    });
    if (verified)
        expect(after.call?.providerObservation).toMatchObject({
            generationId: "documentary-generation",
            termination: {
                kind: "cancelled",
                source: "generation_lookup",
                generationId: "documentary-generation",
            },
        });
    expect(after.preparation?.sourcesMission?.qualifications).toEqual([]);
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: f.requestId,
            expectedGeneration: 4,
        }),
    ).toEqual(result);
    if (hasIdentity)
        await f.t.action(internal.integrations.openRouterGeneration.reconcile, {
            providerCallId: call._id,
            attempt: 1,
        });
    expect(await f.t.run((ctx) => ctx.db.get(call._id))).toEqual(after.call);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.runId)))?.sourcePreparationBudget,
    ).toEqual(after.run?.sourcePreparationBudget);
    assert(call.inputHash);
    expect(
        await f.t.query(internal.providerCalls.nextPreparationAttemptForInput, {
            preparationId: f.preparationId,
            sourceId: f.sourceId,
            operation: "source_documentary_control",
            inputHash: call.inputHash,
            now: Date.now(),
        }),
    ).toMatchObject(
        verified ? { attempt: 2 } : { errorCode: "attempt_outcome_unknown" },
    );
    if (cancelled === false) {
        assert(after.call?.billing?.retryAt);
        vi.setSystemTime(after.call.billing.retryAt);
        const lookup = { providerCallId: call._id, attempt: 2 };
        expect(
            await f.t.mutation(internal.providerCalls.claimBilling, lookup),
        ).toEqual({ generationId: "documentary-generation" });
        const usage = () =>
            f.t.run(async (ctx) =>
                Promise.all([
                    readQualificationUsage(ctx, contextId),
                    readQualificationUsage(ctx, contextId, f.runId),
                ]),
            );
        for (const scope of await usage())
            expect(scope?.usage.costUsd).toBeCloseTo(0.0002137, 12);
        await f.t.mutation(internal.providerCalls.settleBilling, {
            ...lookup,
            generationId: "documentary-generation",
            cancelled: true,
            reason: "invalid_response",
        });
        for (const scope of await usage()) {
            expect(scope?.unknown).toBe(0);
            expect(scope?.usage.costUsd).toBeCloseTo(0.0002137, 12);
        }
    }
    if (verified) {
        await recordFixtureAttempt(f.t, {
            preparationId: call.preparationId,
            runId: call.runId,
            corpusRevisionId: call.corpusRevisionId,
            sourceId: call.sourceId,
            executionGeneration: call.executionGeneration,
            workflowVersion: call.workflowVersion,
            stepKey: call.stepKey,
            inputHash: call.inputHash,
            service: "model",
            operation: call.operation,
            operationKey: call.operationKey,
            operationEpoch: call.operationEpoch,
            attempt: call.attempt,
            status: "failed",
            dispatchOutcome: call.dispatchOutcome,
            errorCode: "request_timeout",
            reportedCost: 0.5,
        });
        const conflict = await f.t.run(async (ctx) => ({
            call: await ctx.db.get(call._id),
            run: await ctx.db.get(f.runId),
            usage: await readQualificationUsage(ctx, contextId),
        }));
        expect(conflict.call).toMatchObject({
            reportedCost: 0.0002137,
            billing: { state: "conflict", reason: "amount_conflict" },
        });
        expect(conflict.usage).toMatchObject({
            unknown: 0,
            conflicts: 1,
            usage: { costUsd: 1 },
        });
        expect(conflict.run?.sourcePreparationBudget).toEqual(
            after.run?.sourcePreparationBudget,
        );
        expect(
            await f.t.query(
                internal.providerCalls.nextPreparationAttemptForInput,
                {
                    preparationId: f.preparationId,
                    sourceId: f.sourceId,
                    operation: call.operation,
                    inputHash: call.inputHash,
                    now: Date.now(),
                },
            ),
        ).toEqual(expect.objectContaining({ errorCode: "billing_conflict" }));
    }
    expect(dispatches).toBe(1);
});

test("an oversized Sources submission returns the capacity field and its corrected proposal can be controlled", async () => {
    const f = await fixture();
    const input = f.input;
    const change = input.changes[0];
    assert(change);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "oversized-documentary-submission",
            input: {
                ...input,
                changes: Array.from(
                    { length: SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS + 1 },
                    () => change,
                ),
            },
        },
    );
    const refused = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(refused).toMatchObject({
        kind: "unavailable",
        code: "qualification_invalid",
        issues: [
            {
                path: "changes",
                expected: expect.stringContaining(
                    String(SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS),
                ),
            },
        ],
    });
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .take(2),
        ),
    ).toEqual([]);
    mockControlReply("context_only");
    const correctedId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "corrected-documentary-submission",
            input: {
                ...input,
                changes: Array.from(
                    { length: SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS },
                    () => change,
                ),
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: correctedId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const retained = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const taskId = preparation?.sourcesMission?.qualifications[0];
        assert(taskId);
        return ctx.db.get(taskId);
    });
    assert(retained?.output.kind === "documentary_qualification");
    expect(retained.output.contributions).toHaveLength(
        SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS,
    );
});

test("Sources refresh reserves one new provider attempt and preserves the earlier captured bytes", async () => {
    const f = await seedCapturedSources();
    vi.stubEnv("EXA_API_KEY", "offline-only");
    const source = await f.t.run((ctx) => ctx.db.get(f.sourceId));
    assert(source);
    const original =
        "The initial publication lists local approval of enterprise workflows.";
    const revised =
        "The updated publication lists centralized approval of enterprise workflows.";
    const provider = vi.fn();
    for (const text of [original, revised])
        provider.mockImplementationOnce(async () =>
            providerFixtureResponse({
                results: [
                    {
                        id: source.canonicalUrl,
                        url: source.canonicalUrl,
                        text,
                        // Dated, so reading it needs no publication date request.
                        publishedDate: "2026-11-17",
                    },
                ],
                searchTime: 1,
                costDollars: { total: 0.01 },
            }),
        );
    vi.stubGlobal("fetch", provider);
    const acquire = async (reference: string, cause: string) => {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause,
                input: { kind: "acquire_document", reference },
            },
        );
        const result = await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        });
        assert(result.kind === "success", JSON.stringify(result));
        return JSON.parse(result.valueJson);
    };
    const first = await acquire(
        JSON.stringify({ version: 2, issuer: "source", sourceId: f.sourceId }),
        "capture-first",
    );
    const context = await f.t.query(internal.execution.context.build, {
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    assert(context.kind === "ready");
    const entry = JSON.parse(context.inputJson).activeWork.captures.find(
        (capture: { captureId: string }) =>
            capture.captureId === first.captureId,
    );
    const refresh = entry.readingReferences[0].refreshReference;
    const second = await acquire(refresh, "capture-revised");
    expect(second).toMatchObject({ sourceId: first.sourceId });
    expect(second.captureId).not.toBe(first.captureId);
    expect(second.contentHash).not.toBe(first.contentHash);
    expect((await acquire(refresh, "reuse-revised")).captureId).toBe(
        second.captureId,
    );
    const state = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const older = await ctx.db.get("sourceCaptures", first.captureId);
        const newer = await ctx.db.get("sourceCaptures", second.captureId);
        assert(older?.storageId && newer?.storageId);
        return {
            ids: preparation?.sourcesMission?.captureIds,
            originalText: await (
                await ctx.storage.get(older.storageId)
            )?.text(),
            refreshedText: await (
                await ctx.storage.get(newer.storageId)
            )?.text(),
        };
    });
    expect(state).toMatchObject({
        ids: expect.arrayContaining([first.captureId, second.captureId]),
        originalText: original,
        refreshedText: revised,
    });
    expect(provider).toHaveBeenCalledTimes(2);
});

test("Sources controls the capture cited before a newer capture was registered", async () => {
    const f = await documentaryControlFixture("context");

    const readRequestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "review-first-capture",
            input: {
                kind: "search_available_material",
                reference: JSON.stringify({
                    issuer: "capture",
                    captureId: f.captureId,
                    version: 2,
                }),
                query: "workflow",
            },
        },
    );
    const read = await dispatchSourcesOperation(f.t, {
        requestId: readRequestId,
        expectedGeneration: 4,
    });
    assert(read.kind === "success", JSON.stringify(read));
    const passageOrder = JSON.parse(read.valueJson).passages[0]?.passageOrder;
    expect(passageOrder).toBeTypeOf("number");
    const submission = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "review-submit-first-capture",
            input: {
                ...f.input,
                changes: f.input.changes.map(({ contribution }) => ({
                    contribution: {
                        ...contribution,
                        evidence: [{ readRequestId, passageOrder }],
                    },
                })),
            },
        },
    );
    const newer = await f.t.run(async (ctx) => {
        const capture = await ctx.db.get(f.captureId);
        const preparation = await ctx.db.get(f.preparationId);
        assert(capture && preparation?.sourcesMission);
        const { _id, _creationTime, ...original } = capture;
        const captureId = await ctx.db.insert("sourceCaptures", {
            ...original,
            captureKey: `review-second-capture-${_id}`,
            updatedAt: original.updatedAt + 1,
        });
        await ctx.db.patch(preparation._id, {
            sourcesMission: {
                ...preparation.sourcesMission,
                captureIds: [
                    ...preparation.sourcesMission.captureIds,
                    captureId,
                ],
            },
        });
        return captureId;
    });
    expect(newer).not.toBe(f.captureId);
    const evidence: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        const wire = JSON.parse(String(init?.body));
        evidence.push(...JSON.parse(wire.messages.at(-1).content).evidence);
        return documentaryReply(init);
    });
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId: submission,
        expectedGeneration: 4,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const expected = {
        captureId: f.captureId,
        contentHash: f.passage.contentHash,
        passage: expect.objectContaining({
            order: passageOrder,
            quotation: f.passage.quotation,
        }),
    };
    expect(evidence).toEqual([expect.objectContaining(expected)]);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "complete-exact-capture",
        provenance: "simulation",
    });
    assert(begun.kind === "ready", JSON.stringify(begun));
    const completed = await f.t.mutation(
        internal.execution.invocations.finish,
        {
            invocationId: begun.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration(),
                        unperformed: [],
                    },
                ],
            },
        },
    );
    expect(completed.kind).toBe("completed");
    await f.t.mutation(internal.sourcesMission.finish, {
        preparationId: f.preparationId,
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    const reader = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.getSource, {
            runId: f.runId,
            sourceId: f.sourceId,
        });
    expect(reader?.capture).toMatchObject({ captureId: f.captureId });
    expect(
        reader?.sections.flatMap((section) => section.passages),
    ).toContainEqual({
        order: passageOrder,
        quotation: f.passage.quotation,
    });
});

test.each([
    "day",
    "instant",
] as const)("Sources control retains %s precision from publication evidence recorded by the capture", async (precision) => {
    const f = await fixture();
    const publishedAt = Date.parse("2020-01-11T00:00:00.000Z");
    const raw = precision === "day" ? "2020-01-11" : "2020-01-11T00:00:00.000Z";
    await f.t.run(({ db }) =>
        db.patch(f.sourceId, {
            origin: "exa",
            dateEvidence: [
                {
                    kind: "publication",
                    value: raw,
                    precision,
                    captureId: f.captureId,
                    origin: { kind: "metadata", label: "publishedDate", raw },
                },
            ],
        }),
    );
    const received: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        const wire = JSON.parse(String(init?.body));
        const input = JSON.parse(wire.messages.at(-1).content);
        received.push(input.evidence[0].document);
        return documentaryReply(init);
    });
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(received).toMatchObject([
        {
            publishedAt,
            dates: { publication: { evidence: [{ value: raw, precision }] } },
        },
    ]);
});

test("documentary control retains provider reasoning only in the protected invocation journal", async () => {
    const f = await fixture();
    const marker = "PROVIDER_JOURNAL_ONLY";
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        const response = documentaryReply(init);
        const event = {
            id: "offline-valid",
            model: "z-ai/glm-5.3-flash",
            choices: [
                { index: 0, delta: { reasoning: marker }, finish_reason: null },
            ],
        };
        return new Response(
            `data: ${JSON.stringify(event)}\n\n${await response.text()}`,
            { headers: response.headers },
        );
    });
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const call = await f.t.run((ctx) => ctx.db.query("providerCalls").unique());
    assert(call?.invocationId);
    const reader = f.t.withIdentity({ subject: f.userId });
    const args = {
        runId: f.runId,
        invocationId: call.invocationId,
        part: "reasoning" as const,
        paginationOpts: { numItems: 1, cursor: null },
    };
    const read = api.adminOperations.listInvocationPayloadFragmentsPage;
    await expect(reader.query(read, args)).rejects.toThrow("Unauthorized");
    const snapshot = await reader.query(api.workbench.snapshot, {
        runId: f.runId,
    });
    const history = await reader.query(api.workbench.history, {
        runId: f.runId,
        paginationOpts: args.paginationOpts,
    });
    expect(JSON.stringify({ outcome, snapshot, history })).not.toContain(
        marker,
    );
    await f.t.run((ctx) => ctx.db.patch(f.visitorId, { role: "admin" }));
    const page = await reader.query(read, args);
    expect(page.page.map((p) => p.content)).toEqual([marker]);
});

test.each([
    "stop",
    null,
    "unknown-provider-reason",
] as const)("structured stream finish %s is retained only when supplied by the provider", async (finishReason) => {
    const f = await fixture();
    mockControlReply("context_only", finishReason);
    await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const [call] = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    assert(call);
    if (finishReason !== "stop") {
        expect(call.providerObservation?.termination).toBeUndefined();
        expect(call.status).toBe("failed");
    } else {
        expect(call.providerObservation?.termination).toEqual({
            kind: "finished",
            source: "stream",
            rawFinishReason: "stop",
            observedAt: expect.any(Number),
        });
        expect(call.status).toBe("succeeded");
    }
});

test.each([
    ["execution/invocationLifecycle:finishOneShot", false],
    ["execution/invocationLifecycle:finishOneShot", true],
    ["sourcesMission:retainControl", false],
    ["execution/operations:recordResult", false],
])("a lost acknowledgement after %s recovers the committed qualification exactly once (above one document: %s)", async (committedMutation, aboveOneDocument) => {
    const f = await fixture("context", aboveOneDocument);
    mockControlReply("context_only");
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    const execute = await registeredSourcesWorker();
    let lost = false;
    const result = await f.t.action(async (ctx) => {
        const transport: typeof ctx = {
            ...ctx,
            runMutation: async (reference, ...mutationArgs) => {
                const committed = await ctx.runMutation(
                    reference,
                    ...mutationArgs,
                );
                if (!lost && getFunctionName(reference) === committedMutation) {
                    lost = true;
                    throw new Error("Response lost after commit");
                }
                return committed;
            },
        };
        return execute._handler(transport, { ...args, epoch: 1 });
    });
    expect(lost).toBe(true);
    assert(result?.kind === "success");
    const state = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(f.requestId),
        preparation: await ctx.db.get(f.preparationId),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state.request?.status).toBe("completed");
    expect(state.preparation?.sourcesMission?.qualifications).toHaveLength(1);
    expect(JSON.parse(result.valueJson).taskId).toBe(
        state.preparation?.sourcesMission?.qualifications[0],
    );
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.status).toBe("succeeded");
});

test("a lost acknowledgement after committing a provider wait leaves it recoverable", async () => {
    const f = await fixture();
    mockControlReply("context_only", null, "wait-ack-generation");
    const args = { requestId: f.requestId, expectedGeneration: 4, epoch: 1 };
    await dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const execute = await registeredSourcesWorker();
    let lost = false;
    const received = await f.t.action((ctx) =>
        execute._handler(
            {
                ...ctx,
                async runMutation(reference, ...mutationArgs) {
                    const result = await ctx.runMutation(
                        reference,
                        ...mutationArgs,
                    );
                    if (
                        !lost &&
                        getFunctionName(reference) ===
                            "execution/operations:recordResult"
                    ) {
                        lost = true;
                        expect(result).toMatchObject({ kind: "waiting" });
                        throw new Error(
                            "Acknowledgement lost after committing the wait",
                        );
                    }
                    return result;
                },
            },
            args,
        ),
    );
    expect(lost).toBe(true);
    expect(received).toMatchObject({ kind: "waiting" });
    const waiting = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(f.requestId),
        call: await ctx.db.query("providerCalls").first(),
        mission: await ctx.db.get(f.missionId),
    }));
    expect(waiting.request).toMatchObject({
        status: "waiting",
        scheduledExecution: {
            phase: "waiting_provider",
            wakeId: expect.any(String),
        },
    });
    expect(waiting.mission?.status).not.toBe("blocked");
    assert(waiting.call);
    vi.stubGlobal("fetch", async () =>
        Response.json({ data: { id: "wait-ack-generation", cancelled: true } }),
    );
    await f.t.action(internal.integrations.openRouterGeneration.reconcile, {
        providerCallId: waiting.call._id,
        attempt: 1,
    });
    await f.t.mutation(
        internal.execution.operations.wakeStructuredExecution,
        args,
    );
    mockControlReply("context_only");
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 2,
        }),
    ).toMatchObject({ kind: "success" });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toHaveLength(1);
});

test("a fenced worker cannot adopt a successful one-shot after Pause takes effect", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
        }),
    );
    mockControlReply("context_only");
    const client = f.t.withIdentity({ subject: f.userId });
    const args = { requestId: f.requestId, expectedGeneration: 4, epoch: 1 };
    await dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const execute = await registeredSourcesWorker();
    let fenced = false;
    await f.t.action((ctx) =>
        execute._handler(
            {
                ...ctx,
                async runMutation(reference, ...mutationArgs) {
                    const result = await ctx.runMutation(
                        reference,
                        ...mutationArgs,
                    );
                    if (
                        getFunctionName(reference) ===
                        "execution/invocationLifecycle:finishOneShot"
                    ) {
                        expect(
                            await client.mutation(
                                api.execution.researchControl.pause,
                                {
                                    runId: f.runId,
                                    expectedGeneration: 4,
                                },
                            ),
                        ).toBe(4);
                        await f.t.run(async (db) => {
                            const request = await db.db.get(f.requestId);
                            assert(
                                request?.scheduledExecution?.phase ===
                                    "running",
                            );
                            await db.scheduler.cancel(
                                request.scheduledExecution.jobId,
                            );
                        });
                        await f.t.mutation(
                            internal.execution.operations
                                .wakeStructuredExecution,
                            args,
                        );
                        expect(
                            await f.t.run((db) => db.db.get(f.runId)),
                        ).toMatchObject({
                            executionStatus: "paused",
                            executionGeneration: 5,
                            researchPauseRequested: false,
                        });
                        fenced = true;
                        throw new Error(
                            "Successful result acknowledgement arrived after the worker was fenced",
                        );
                    }
                    return result;
                },
            },
            args,
        ),
    );
    expect(fenced).toBe(true);
    const paused = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(f.requestId),
        preparation: await ctx.db.get(f.preparationId),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(paused.request).toMatchObject({
        status: "waiting",
        scheduledExecution: { phase: "waiting_provider", epoch: 1 },
    });
    expect(paused.preparation?.sourcesMission?.qualifications).toEqual([]);
    expect(paused.calls).toHaveLength(1);
    expect(paused.calls[0]?.status).toBe("succeeded");
});

test("terminal v2 documentary history replays unchanged and an unfinished v2 request cannot run", async () => {
    const f = await fixture();
    const captured = {
        kind: "success" as const,
        valueJson: JSON.stringify({
            taskId: "historical-task",
            control: { coherence: true, findings: [], limitations: [] },
        }),
    };
    await f.t.run((ctx) =>
        ctx.db.patch(f.requestId, {
            operationVersion: 2,
            status: "completed",
            outcome: captured,
        }),
    );
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    expect(await dispatchFixtureOperation(f.t, args)).toEqual(captured);
    await f.t.run((ctx) =>
        ctx.db.patch(f.requestId, {
            status: "waiting",
            outcome: undefined,
        }),
    );
    expect(await dispatchFixtureOperation(f.t, args)).toEqual({
        kind: "refused",
        code: "operation_version_conflict",
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
        status: "waiting",
        operationVersion: 2,
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

test("Pause settles at the generation boundary while a safe documentary wait remains retained", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
        }),
    );
    const client = f.t.withIdentity({ subject: f.userId });
    mockControlReply("context_only", null, "mixed-pause-generation");
    const args = { requestId: f.requestId, expectedGeneration: 4, epoch: 1 };
    await dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const execute = await registeredSourcesWorker();
    await f.t.action((ctx) =>
        execute._handler(
            {
                ...ctx,
                async runMutation(reference, ...mutationArgs) {
                    const result = await ctx.runMutation(
                        reference,
                        ...mutationArgs,
                    );
                    if (
                        getFunctionName(reference) ===
                        getFunctionName(
                            internal.execution.providerCallReceipts
                                .observeGeneration,
                        )
                    ) {
                        expect(
                            await client.mutation(
                                api.execution.researchControl.pause,
                                {
                                    runId: f.runId,
                                    expectedGeneration: 4,
                                },
                            ),
                        ).toBe(4);
                    }
                    return result;
                },
            },
            args,
        ),
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
        status: "waiting",
        scheduledExecution: { phase: "waiting_provider", epoch: 1 },
    });
    // With no other engaged operation, Pause settles at the generation
    // boundary while the documentary wait itself remains retained.
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "paused",
        researchPauseRequested: false,
        executionGeneration: 5,
    });
    const first = await f.t.run((ctx) => ctx.db.get(f.requestId));
    await f.t.mutation(
        internal.execution.operations.wakeStructuredExecution,
        args,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toEqual(first);
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toHaveLength(1);
});

test.each([
    ["unknown need", "documentary_control_target_invalid"],
    ["duplicate target", "documentary_control_target_invalid"],
    [
        "duplicate target after a repeated restriction",
        "documentary_control_target_invalid",
    ],
    ["blank diagnostic", "documentary_control_restriction_invalid"],
    ["unexplained narrower use", "documentary_control_restriction_required"],
] as const)("the scheduled examiner rejects %s without adopting a qualification", async (defect, reason) => {
    const f = await fixture();
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
        fixtureExaminationReply(init, (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            const id = contribution.id;
            const control = scopedFixtureControl(contributions, [
                {
                    contributionId: id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Exact passage",
                },
            ]);
            const finding = control.findings[id];
            assert(finding);
            const target = { contributionId: id, needId: "common-context" };
            const restriction = {
                targets: [target],
                maximumUse: "blocked" as const,
                diagnostic: "Limited evidence",
            };
            if (defect === "unknown need")
                control.restrictions = [
                    {
                        ...restriction,
                        targets: [{ ...target, needId: "foreign-need" }],
                    },
                ];
            else if (defect === "duplicate target")
                control.restrictions = [
                    { ...restriction, targets: [target, target] },
                ];
            else if (defect === "duplicate target after a repeated restriction")
                control.restrictions = [
                    restriction,
                    { ...restriction, targets: [target, target] },
                ];
            else if (defect === "blank diagnostic")
                control.restrictions = [{ ...restriction, diagnostic: "  " }];
            else finding.needs["common-context"] = "blocked";
            return control;
        }),
    );
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    expect(outcome).toMatchObject({
        kind: "waiting",
        reference: `operation:${f.requestId}`,
    });
    const state = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        budget: (await ctx.db.get(f.runId))?.sourcePreparationBudget,
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state.preparation?.sourcesMission?.qualifications).toEqual([]);
    expect(state.preparation?.sourcesMission?.restrictedContributions).toEqual(
        [],
    );
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({
        status: "failed",
        errorCode: "invalid_output",
        diagnostic: { reason },
    });
    expect(state.budget).toMatchObject({
        dispatches: 1,
        incidents: 1,
        reserved: 0,
        work: 0,
    });
});

/** Dispatches one examination whose reply carries the given restrictions, and returns the retained restrictions. */
async function retainedRestrictions(
    restrictions: (
        contributionId: string,
    ) => DocumentaryControlV3["restrictions"],
) {
    const f = await fixture();
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
        fixtureExaminationReply(init, (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            const control = scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Exact passage",
                },
            ]);
            control.restrictions = restrictions(contribution.id);
            return control;
        }),
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: f.requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const state = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        controls: (await ctx.db.query("aiTaskResults").collect()).filter(
            (task) => task.taskType === "documentary_control",
        ),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state.preparation?.sourcesMission?.qualifications).toHaveLength(1);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.status).toBe("succeeded");
    expect(state.controls).toHaveLength(1);
    const output = state.controls[0]?.output;
    assert(output?.kind === "documentary_control");
    assert("control" in output.examination);
    return output.examination.control.restrictions;
}

const limitedEvidence = (contributionId: string) => ({
    targets: [{ contributionId, needId: "common-context" }],
    maximumUse: "blocked" as const,
    diagnostic: "Limited evidence",
});

test("the scheduled examiner merges repeated restrictions instead of refusing the reply", async () => {
    let contributionId = "";
    const restrictions = await retainedRestrictions((id) => {
        contributionId = id;
        const restriction = limitedEvidence(id);
        return [
            restriction,
            {
                ...restriction,
                targets: [
                    ...restriction.targets,
                    { contributionId: id, needId: null },
                ],
                diagnostic: " Limited evidence ",
            },
        ];
    });
    expect(restrictions).toEqual([
        {
            targets: [
                { contributionId, needId: "common-context" },
                { contributionId, needId: null },
            ],
            maximumUse: "blocked",
            diagnostic: "Limited evidence",
        },
    ]);
});

test.each([
    ["maximum use", { maximumUse: "context_only" }],
    ["explanation", { diagnostic: "A different limit" }],
] as const)("restrictions with a different %s stay separate", async (_label, difference) => {
    const restrictions = await retainedRestrictions((id) => [
        limitedEvidence(id),
        { ...limitedEvidence(id), ...difference },
    ]);
    expect(restrictions).toHaveLength(2);
});

test("losing the acknowledgement of failed reply retention completes with the retained failure", async () => {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "lost-retention-failure",
            input: {
                ...f.input,
                changes: Array.from({ length: 15 }, (_, i) => ({
                    contribution: {
                        ...change.contribution,
                        statement: `The document establishes observation ${i}.`,
                    },
                })),
            },
        },
    );
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
        fixtureExaminationReply(init, (contributions) =>
            scopedFixtureControl(
                contributions,
                contributions.map(({ id }) => ({
                    contributionId: id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "界".repeat(1800),
                })),
            ),
        ),
    );
    const args = { requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    const execute = await registeredSourcesWorker();
    let unavailable = false;
    let lost = false;
    const outcome = await f.t.action((ctx) =>
        execute._handler(
            {
                ...ctx,
                async runMutation(reference, ...mutationArgs) {
                    const name = getFunctionName(reference);
                    if (
                        name ===
                        "execution/invocationLifecycle:stageObservedReply"
                    ) {
                        unavailable = true;
                        throw new Error("Observation storage was unavailable");
                    }
                    const result = await ctx.runMutation(
                        reference,
                        ...mutationArgs,
                    );
                    if (
                        name === "execution/invocationLifecycle:finishOneShot"
                    ) {
                        lost = true;
                        throw new Error(
                            "Acknowledgement lost after recording retention failure",
                        );
                    }
                    return result;
                },
            },
            { ...args, epoch: 1 },
        ),
    );
    expect(unavailable && lost).toBe(true);
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "observable_reply_unavailable",
    });
    const state = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(requestId),
        preparation: await ctx.db.get(f.preparationId),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state.request).toMatchObject({ status: "completed", outcome });
    expect(state.preparation?.sourcesMission?.qualifications).toEqual([]);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.status).toBe("succeeded");
});

test("a priced structured stream lacking a finish still reconciles remote termination", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    mockControlReply("context_only", null, "offline-priced-eof");
    await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const call = await f.t.run((ctx) => ctx.db.query("providerCalls").first());
    assert(call);
    expect(call).toMatchObject({
        status: "failed",
        reportedCost: 0.00001,
        billing: { state: "pending", attempt: 0 },
    });
    expect(call.providerObservation?.termination).toBeUndefined();
    const lookup = vi.fn(async (url: RequestInfo | URL) => {
        expect(String(url)).toBe(
            "https://openrouter.ai/api/v1/generation?id=offline-priced-eof",
        );
        return Response.json({
            data: { id: "offline-priced-eof", total_cost: 0.00001 },
        });
    });
    vi.stubGlobal("fetch", lookup);
    await f.t.action(internal.integrations.openRouterGeneration.reconcile, {
        providerCallId: call._id,
        attempt: 1,
    });
    const reconciled = await f.t.run((ctx) => ctx.db.get(call._id));
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(reconciled).toMatchObject({
        status: "failed",
        reportedCost: 0.00001,
        billing: { state: "confirmed", attempt: 1 },
    });
    expect(reconciled?.providerObservation?.termination).toBeUndefined();
    assert(call.inputHash);
    expect(
        await f.t.query(internal.providerCalls.nextPreparationAttemptForInput, {
            preparationId: f.preparationId,
            sourceId: f.sourceId,
            operation: "source_documentary_control",
            inputHash: call.inputHash,
            now: Date.now(),
        }),
    ).toMatchObject({ errorCode: "attempt_outcome_unknown" });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
});

test("a corrected examination of the same launch passage preserves the launch but excludes the unsupported promise", async () => {
    const text = "The issuer launched workflow software for insurance claims.";
    const f = await documentaryControlFixture("attributed_argument", text);
    const [change] = f.input.changes;
    assert(change);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify launch and promise independently",
            input: {
                ...f.input,
                changes: [text, "The issuer promises faster reviews."].map(
                    (statement) => ({
                        contribution: { ...change.contribution, statement },
                    }),
                ),
            },
        },
    );
    const args = { requestId, expectedGeneration: 4 };
    let attempt = 0;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
        fixtureExaminationReply(init, (contributions) => {
            attempt++;
            return scopedFixtureControl(
                contributions,
                contributions.map((c) => ({
                    contributionId: c.id,
                    conclusion:
                        c.statement === text ? "supported" : "not_established",
                    permittedUse:
                        c.statement === text || attempt === 1
                            ? "attributed_argument_only"
                            : "blocked",
                    diagnostic:
                        "The quoted sentence announces the launch only.",
                })),
            );
        }),
    );
    expect(await dispatchSourcesOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
    await f.t.mutation(internal.execution.operations.wakeStructuredExecution, {
        ...args,
        epoch: 1,
    });
    const receipt = await f.t.action(internal.sourcesMissionActions.execute, {
        ...args,
        epoch: 2,
    });
    assert(receipt?.kind === "success", JSON.stringify(receipt));
    const result = JSON.parse(receipt.valueJson);
    expect(
        result.effectiveContributions.map(
            (c: { permittedUse: string }) => c.permittedUse,
        ),
    ).toEqual(["attributed_argument_only", "blocked"]);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([result.taskId]);
    expect(attempt).toBe(2);
});

test("a failed second reasoning fragment keeps the paid receipt and hides incomplete reasoning from the admin journal", async () => {
    const f = await fixture();
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        const response = documentaryReply(init);
        const frame = {
            id: "offline-valid",
            choices: [
                {
                    index: 0,
                    delta: { reasoning: "R".repeat(70000) },
                    finish_reason: null,
                },
            ],
        };
        return new Response(
            `data: ${JSON.stringify(frame)}\n\n${await response.text()}`,
            { headers: response.headers },
        );
    });
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    const execute = await registeredSourcesWorker();
    const outcome = await f.t.action((ctx) =>
        execute._handler(
            {
                ...ctx,
                async runMutation(ref, ...args) {
                    if (
                        getFunctionName(ref) ===
                        getFunctionName(
                            internal.execution.invocationLifecycle
                                .stageObservedReply,
                        )
                    ) {
                        const input = args[0] as FunctionArgs<
                            typeof internal.execution.invocationLifecycle.stageObservedReply
                        >;
                        if (
                            input.part === "reasoning" &&
                            input.fragment.index === 1
                        )
                            throw new Error("Second fragment unavailable");
                    }
                    return ctx.runMutation(ref, ...args);
                },
            },
            { ...args, epoch: 1 },
        ),
    );
    assert(outcome?.kind === "success", JSON.stringify(outcome));
    const eventId = await f.t.run(async (ctx) => {
        const call = await ctx.db.query("providerCalls").unique();
        assert(call?.invocationId);
        expect(call.status).toBe("succeeded");
        const invocation = await ctx.db.get(call.invocationId);
        assert(invocation?.reasoningTextId);
        expect((await ctx.db.get(invocation.reasoningTextId))?.received).toBe(
            1,
        );
        expect(
            (await ctx.db.get(f.preparationId))?.sourcesMission?.qualifications,
        ).toEqual([JSON.parse(outcome.valueJson).taskId]);
        await ctx.db.patch(f.visitorId, { role: "admin" });
        const event = (
            await ctx.db.query("agentExecutionEvents").collect()
        ).find((e) => e.invocationId === call.invocationId);
        assert(event);
        return event._id;
    });
    const detail = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.adminOperations.inspectJournalEvent, {
            eventId,
            runId: f.runId,
        });
    expect(detail.invocation?.hasReasoning).toBeUndefined();
});

test("a failed reasoning write preserves the original Sources execution error", async () => {
    const f = await fixture();
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation);
    const original = executionError("stale_execution");
    let attempted = false;
    await expect(
        f.t.action((ctx) =>
            executePreparationModel(
                {
                    ...ctx,
                    async runMutation(ref, ...args) {
                        if (
                            getFunctionName(ref) ===
                            "execution/invocationLifecycle:stageObservedReply"
                        ) {
                            attempted = true;
                            throw new Error("Journal unavailable");
                        }
                        return ctx.runMutation(ref, ...args);
                    },
                },
                {
                    preparation,
                    executionDeadlineAt: Date.now() + 60000,
                    operation: "source_documentary_control",
                    inputHash: "a".repeat(64),
                    invocationInputJson: "{}",
                    sourceId: f.sourceId,
                    execute: async (_route, deps) => {
                        deps.onReasoningDelta?.("partial reasoning");
                        throw original;
                    },
                },
            ),
        ),
    ).rejects.toMatchObject({ data: { code: "stale_execution" } });
    expect(attempted).toBe(true);
});

test("contributions of one long document accumulate past one submission's bound and stay usable", async () => {
    const f = await longDocumentFixture(40);
    mockControlReply("documentary");
    const changes = f.input.changes;
    expect(await f.submit(changes.slice(0, 15))).toMatchObject({
        kind: "success",
    });
    const first = (await f.retained()).output?.contributions ?? [];
    expect(await f.submit(changes.slice(15, 30))).toMatchObject({
        kind: "success",
    });
    expect(await f.submit(changes.slice(30))).toMatchObject({
        kind: "success",
    });
    const all = await f.retained();
    expect(all.output?.contributions).toHaveLength(40);
    expect(all.output?.contributions.slice(0, 15)).toEqual(first);
    assert(all.control?.output.kind === "documentary_control");
    assert(all.control.output.examination.state === "examined");
    expect(
        Object.keys(all.control.output.examination.control.findings).sort(),
    ).toEqual(all.output?.contributions.map((c) => c.id).sort());
    expect(all.calls).toHaveLength(3);

    const corrected = first[0];
    const change = changes[0];
    assert(corrected && change);
    expect(
        await f.submit([
            {
                contributionId: corrected.id,
                expectedVersion: corrected.version,
                contribution: {
                    ...change.contribution,
                    statement: "Segment group 0 is described more narrowly.",
                },
            },
        ]),
    ).toMatchObject({ kind: "success" });
    const revised = await f.retained();
    expect(revised.output?.contributions).toHaveLength(40);
    expect(revised.output?.contributions[0]).toMatchObject({
        id: corrected.id,
        version: 2,
        statement: "Segment group 0 is described more narrowly.",
    });

    const material = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const data = preparation?.sourcesMission;
        assert(data);
        return completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: data.needListRevision,
            needs: data.needs.map((need) => ({
                needId: need.id,
                gap: { kind: "none_identified" },
                unperformed: [],
                workRequestIds: data.work
                    .filter((work) => work.needIds.includes(need.id))
                    .map((work) => work.requestId),
            })),
        });
    });
    expect(material.documents[0]?.contributions).toHaveLength(40);
    const consulted = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        return readPreparedNeed(ctx, run, "common-context");
    });
    assert(consulted.kind === "available", JSON.stringify(consulted));
    expect(
        (consulted.value.controlledDocuments ?? []).flatMap(
            (qualification) => qualification.contributions,
        ),
    ).toHaveLength(40);
});

test("a set larger than one stored document is refused before the examination and keeps the earlier contributions", async () => {
    const f = await longDocumentFixture(45, 3800);
    mockControlReply("documentary");
    for (const start of [0, 15])
        expect(
            await f.submit(f.input.changes.slice(start, start + 15)),
        ).toMatchObject({ kind: "success" });
    const before = await f.retained();
    expect(await f.submit(f.input.changes.slice(30))).toMatchObject({
        kind: "unavailable",
        code: "sources_result_capacity",
    });
    const after = await f.retained();
    expect(after.taskId).toBe(before.taskId);
    expect(after.output?.contributions).toHaveLength(30);
    expect(after.calls).toHaveLength(2);
});

/** Stands in for a long history of accepted submissions, which the controls allowance makes slow to replay. */
async function padRetainedQualification(
    f: Awaited<ReturnType<typeof longDocumentFixture>>,
    pad: (contribution: DocumentaryContribution) => DocumentaryContribution[],
) {
    const { taskId, output } = await f.retained();
    const template = output?.contributions[0];
    assert(taskId && output && template);
    await f.t.run((ctx) =>
        ctx.db.patch(taskId, {
            output: {
                ...output,
                contributions: [...output.contributions, ...pad(template)],
            },
        }),
    );
}

test.each([
    {
        // The qualification fits one document; the control that also stores a finding per contribution may not.
        record: "control record",
        contributions: 340,
        needs: 1,
    },
    { record: "submission receipt", contributions: 240, needs: 12 },
])("a set whose $record cannot be retained is refused before the examination", async ({
    contributions,
    needs,
}) => {
    const f = await longDocumentFixture(2);
    // The longest explanation the examiner's schema accepts.
    mockControlReply("documentary", "stop", undefined, "x".repeat(2000));
    expect(await f.submit(f.input.changes.slice(0, 1))).toMatchObject({
        kind: "success",
    });
    await padRetainedQualification(f, (template) =>
        Array.from({ length: contributions }, (_, index) => ({
            ...template,
            id: index.toString().padStart(64, "0"),
            needIds: Array.from({ length: needs }, (_, n) => `need-${n}`),
            evidence: template.evidence.slice(0, 1),
        })),
    );
    const before = await f.retained();
    expect(await f.submit(f.input.changes.slice(1))).toMatchObject({
        kind: "unavailable",
        code: "sources_result_capacity",
    });
    const after = await f.retained();
    expect(after.taskId).toBe(before.taskId);
    expect(after.calls).toHaveLength(1);
});
