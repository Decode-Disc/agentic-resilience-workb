// biome-ignore assist/source/organizeImports: harness import must stay first to register the DNS mock
import {
    documentaryControlFixture,
    fixture,
    mockControlReply,
    registeredSourcesWorker,
    lookup,
} from "@/__tests__/setup/documentary-control";

import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { readPreparedNeed } from "@convex/domain/preparedNeed";
import type { documentarySubmissionValue } from "@convex/domain/sourcesContracts";
import { SOURCES_QUALIFICATION_RESEARCH_WINDOW_MS } from "@convex/resourcePolicy";
import { getFunctionName } from "convex/server";
import type { Infer } from "convex/values";
import { assert, expect, test, vi } from "vitest";
import {
    documentaryReply,
    examinerReply,
    providerFixtureResponse,
} from "@/__tests__/setup/model-stream";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { readRetainedBody } from "@/__tests__/setup/retained-history";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    unexaminedGapDeclaration,
} from "@/__tests__/setup/sources-mission";
test.each([
    {
        reasons: [
            "The quotation is a vendor expectation.",
            "The quotation gives no measured customer outcome.",
        ],
    },
    { reasons: [null] },
])("scoped restrictions preserve independent reasons or explicit absence through handoff ($reasons)", async ({
    reasons,
}) => {
    expect(await lookup("openrouter.ai")).toEqual([
        { address: "93.184.216.34", family: 4 },
    ]);
    const quotation =
        "The issuer expects its new workflow software to speed up claim review.";
    const f = await documentaryControlFixture("attributed_argument", quotation);
    const outcomes = "customer-outcomes";
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                needs: [
                    ...preparation.sourcesMission.needs,
                    {
                        id: outcomes,
                        version: 1,
                        information: "Independent customer outcomes",
                        questionIds: [],
                        commonContext: false,
                    },
                ],
            },
        });
    });
    const [change] = f.input.changes;
    assert(change);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify vendor evidence for two needs",
            input: {
                ...f.input,
                changes: [
                    {
                        contribution: {
                            ...change.contribution,
                            statement: quotation,
                            attribution: "Issuer",
                            modality: "expectation",
                            needIds: ["common-context", outcomes],
                        },
                    },
                ],
            },
        },
    );
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        const wire = JSON.parse(String(init?.body));
        const submitted = JSON.parse(wire.messages.at(-1).content);
        const id = submitted.contributions[0].id;
        return providerFixtureResponse({
            id: "offline-scoped-examination",
            model: "z-ai/glm-5.3-flash",
            choices: [
                {
                    index: 0,
                    message: {
                        role: "assistant",
                        content: JSON.stringify(
                            examinerReply({
                                findings: {
                                    [id]: {
                                        conclusion: "supported",
                                        permittedUse:
                                            "attributed_argument_only",
                                        diagnostic:
                                            "Faithful to the publisher description.",
                                        needs: {
                                            "common-context":
                                                "attributed_argument_only",
                                            [outcomes]: "blocked",
                                        },
                                    },
                                },
                                restrictions: reasons.map((diagnostic) => ({
                                    targets: [
                                        {
                                            contributionId: id,
                                            needId: outcomes,
                                        },
                                    ],
                                    maximumUse: "blocked",
                                    diagnostic,
                                })),
                            }),
                        ),
                    },
                    finish_reason: "stop",
                },
            ],
            usage: {
                prompt_tokens: 10,
                completion_tokens: 10,
                total_tokens: 20,
                cost: 0.00001,
            },
        });
    });
    const receipt = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    assert(receipt.kind === "success", JSON.stringify(receipt));
    const value: Infer<typeof documentarySubmissionValue> = JSON.parse(
        receipt.valueJson,
    );
    expect(value).toMatchObject({
        controlVersion: 3,
        reference: expect.any(String),
        restrictionCount: reasons.length,
        needOrder: ["common-context", outcomes],
        effectiveContributions: [
            {
                permittedUse: "attributed_argument_only",
                usesByNeed: ["attributed_argument_only", "blocked"],
            },
        ],
    });
    const retained = await f.t.run(async (ctx) => {
        const event = await ctx.db.get(value.reference);
        const task = await ctx.db.get(value.taskId);
        assert(task?.output.kind === "documentary_qualification");
        const control = await ctx.db.get(task.output.controlTaskId);
        assert(control?.output.kind === "documentary_control");
        assert("examination" in control.output);
        assert(control.output.examination.state === "examined");
        assert(event?.contextObservation);
        return {
            textId: event.contextObservation.textId,
            contribution: task.output.contributions[0],
            control: control.output.examination.control,
        };
    });
    expect(retained.contribution).toMatchObject({
        statement: quotation,
        attribution: "Issuer",
        evidence: [{ captureId: f.captureId, quotation }],
    });
    const journal = await readRetainedBody(f.t, retained.textId);
    expect(JSON.parse(journal)).toMatchObject({
        event: "contributions_qualified",
        taskId: value.taskId,
        control: {
            findings: retained.control.findings,
            restrictions: reasons.map((diagnostic) =>
                expect.objectContaining({ diagnostic }),
            ),
        },
    });
    expect(value).not.toHaveProperty("control");
    const workspaceReading = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.getSource, {
            runId: f.runId,
            sourceId: f.sourceId,
        });
    expect(workspaceReading?.contributions).toEqual([
        expect.objectContaining({
            diagnostic: "Faithful to the publisher description.",
            restrictions: reasons.map((diagnosticPreview) =>
                expect.objectContaining({ diagnosticPreview }),
            ),
            needs: {
                "common-context": "attributed_argument_only",
                [outcomes]: "blocked",
            },
        }),
    ]);
    const readingRequestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "read the scoped examination",
            input: {
                kind: "read_in_context",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: f.captureId,
                }),
            },
        },
    );
    const reading = await dispatchFixtureOperation(f.t, {
        requestId: readingRequestId,
        expectedGeneration: 4,
    });
    assert(reading.kind === "success");
    const { examination } = JSON.parse(reading.valueJson);
    expect(examination).toMatchObject({
        state: "examined",
        qualification: {
            taskId: value.taskId,
            reference: value.reference,
            needOrder: ["common-context", outcomes],
            contributions: [
                {
                    restrictions: reasons.map((diagnosticPreview) => ({
                        needIndexes: [1],
                        maximumUse: "blocked",
                        diagnosticPreview,
                        diagnosticComplete: true,
                    })),
                },
            ],
        },
    });
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "complete-scoped-material",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const completion = await f.t.mutation(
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
                    {
                        needId: outcomes,
                        gap: unexaminedGapDeclaration(),
                        unperformed: [
                            "Independent outcomes research is still needed.",
                        ],
                    },
                ],
            },
        },
    );
    expect(completion.kind).toBe("completed");
    await f.t.mutation(internal.sourcesMission.finish, {
        preparationId: f.preparationId,
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    const [common, restricted] = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        return Promise.all([
            readPreparedNeed(ctx, run, "common-context"),
            readPreparedNeed(ctx, run, outcomes),
        ]);
    });
    expect(common).toMatchObject({
        kind: "available",
        value: {
            controlledDocuments: [
                {
                    contributions: [
                        {
                            useForThisNeed: "attributed_argument_only",
                            restrictions: [],
                        },
                    ],
                },
            ],
        },
    });
    expect(restricted).toMatchObject({
        kind: "available",
        value: {
            controlledDocuments: [
                {
                    contributions: [
                        {
                            useForThisNeed: "blocked",
                            restrictions: reasons.map((diagnosticPreview) =>
                                expect.objectContaining({
                                    diagnosticPreview,
                                }),
                            ),
                        },
                    ],
                },
            ],
        },
    });
    const saved = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(saved?.sourcesMission?.result).toMatchObject({
        outcome: "partial",
        documents: [expect.objectContaining({ captureId: f.captureId })],
        needs: [
            expect.objectContaining({
                needId: "common-context",
                contributions: [
                    expect.objectContaining({
                        qualificationTaskId: value.taskId,
                        contributionId: retained.contribution?.id,
                    }),
                ],
            }),
            expect.objectContaining({ needId: outcomes, contributions: [] }),
        ],
    });
    expect(
        saved?.sourcesMission?.result?.needs.find(
            (need) => need.needId === outcomes,
        )?.gap,
    ).toEqual(unexaminedGapDeclaration());
});

test.each([
    false,
    true,
])("matching remote cancellation permits one successor epoch on the original work reservation (successor invalid: %s)", async (invalidSuccessor) => {
    const f = await fixture();
    let generations = 0;
    let lookups = 0;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "GET") {
            lookups++;
            return Response.json({
                data: { id: "offline-recovery", cancelled: true },
            });
        }
        generations++;
        if (generations > 1)
            return invalidSuccessor
                ? providerFixtureResponse({
                      id: "offline-invalid-recovery",
                      model: "z-ai/glm-5.3-flash",
                      choices: [
                          {
                              index: 0,
                              message: { role: "assistant", content: "{}" },
                              finish_reason: "stop",
                          },
                      ],
                  })
                : documentaryReply(init);
        return new Response(
            `data: ${JSON.stringify({
                id: "offline-recovery",
                model: "z-ai/glm-5.3-flash",
                choices: [
                    {
                        index: 0,
                        delta: { content: `{${" ".repeat(4096)}` },
                        finish_reason: null,
                    },
                ],
            })}\n\n`,
            {
                headers: {
                    "content-type": "text/event-stream",
                    "x-generation-id": "offline-recovery",
                },
            },
        );
    });
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    expect(await dispatchSourcesOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    const original = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(f.requestId),
        preparation: await ctx.db.get(f.preparationId),
        call: await ctx.db.query("providerCalls").first(),
    }));
    assert(original.call);
    expect(original.request?.scheduledExecution).toMatchObject({
        phase: "waiting_provider",
        epoch: 1,
        callId: original.call._id,
    });
    expect(original.call).toMatchObject({
        status: "failed",
        errorCode: "structured_output_whitespace",
        operationEpoch: 1,
    });
    await f.t.mutation(internal.execution.operations.wakeStructuredExecution, {
        ...args,
        epoch: 1,
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.requestId)))?.scheduledExecution,
    ).toMatchObject({
        phase: "waiting_provider",
        epoch: 1,
    });
    expect(generations).toBe(1);

    await f.t.action(internal.integrations.openRouterGeneration.reconcile, {
        providerCallId: original.call._id,
        attempt: 1,
    });
    await f.t.mutation(internal.execution.operations.wakeStructuredExecution, {
        ...args,
        epoch: 1,
    });
    const next = await f.t.run((ctx) => ctx.db.get(f.requestId));
    expect(next?.scheduledExecution).toMatchObject({
        phase: "queued",
        epoch: 2,
        firstInvocationId: original.call.invocationId,
    });
    expect(next?.deadlineAt).toBe(original.request?.deadlineAt);
    const late = { ...args, epoch: 1 };
    expect(
        await f.t.mutation(internal.execution.operations.recordResult, {
            ...late,
            outcome: { kind: "unavailable", code: "operation_interrupted" },
        }),
    ).toMatchObject({ kind: "refused", code: "stale_execution" });
    expect(
        await f.t.mutation(
            internal.execution.operations.settleDispatchFailure,
            {
                ...late,
                failure: {
                    category: "uncertain_effect",
                    code: "operation_interrupted",
                },
            },
        ),
    ).toMatchObject({ kind: "refused", code: "stale_execution" });
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toEqual(next);
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 1,
        }),
    ).toBeNull();
    const outcome = await f.t.action(internal.sourcesMissionActions.execute, {
        ...args,
        epoch: 2,
    });
    expect(outcome).toMatchObject({
        kind: invalidSuccessor ? "waiting" : "success",
    });
    if (invalidSuccessor) {
        for (const epoch of [2, 1, 2])
            await f.t.mutation(
                internal.execution.operations.wakeStructuredExecution,
                { ...args, epoch },
            );
    }
    const final = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(f.requestId),
        preparation: await ctx.db.get(f.preparationId),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(final.request?.scheduledExecution).toMatchObject({
        phase: "finished",
        epoch: 2,
    });
    expect(final.preparation?.sourcesMission?.work).toEqual(
        original.preparation?.sourcesMission?.work,
    );
    expect(final.preparation?.sourcesMission?.qualifications).toHaveLength(
        invalidSuccessor ? 0 : 1,
    );
    if (invalidSuccessor)
        expect(final.request?.outcome).toMatchObject({
            kind: "unavailable",
            code: "explicit_recovery_required",
        });
    expect(final.calls).toHaveLength(2);
    expect(final.calls[0]).toMatchObject({
        inputHash: original.call.inputHash,
        operationEpoch: 1,
        providerObservation: {
            termination: {
                kind: "cancelled",
                generationId: "offline-recovery",
            },
        },
    });
    expect(final.calls[0]?.reportedCost).toBeUndefined();
    expect(final.calls[1]).toMatchObject({
        inputHash: original.call.inputHash,
        operationEpoch: 2,
        status: invalidSuccessor ? "failed" : "succeeded",
    });
    expect({ generations, lookups }).toEqual({ generations: 2, lookups: 1 });
});

test.each([
    false,
    true,
])("the analyst can pause and resume documentary work after reclaiming the slot (successor queued: %s)", async (successorQueued) => {
    const f = await fixture();
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
        }),
    );
    const client = f.t.withIdentity({ subject: f.userId });
    const originalFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "GET")
            return Response.json({
                data: { id: "offline-pause", cancelled: true },
            });
        return new Response(
            `data: ${JSON.stringify({
                id: "offline-pause",
                model: "z-ai/glm-5.3-flash",
                choices: [
                    {
                        index: 0,
                        delta: { content: " ".repeat(4096) },
                        finish_reason: null,
                    },
                ],
            })}\n\n`,
            {
                headers: {
                    "content-type": "text/event-stream",
                    "x-generation-id": "offline-pause",
                },
            },
        );
    });
    vi.stubGlobal("fetch", originalFetch);
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    expect(await dispatchSourcesOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    const before = await f.t.run(async (ctx) => ({
        run: await ctx.db.get(f.runId),
        call: await ctx.db.query("providerCalls").first(),
        request: await ctx.db.get(f.requestId),
        preparation: await ctx.db.get(f.preparationId),
    }));
    assert(before.run && before.call && before.request);
    const callId = before.call._id;
    const reconcile = () =>
        f.t.action(internal.integrations.openRouterGeneration.reconcile, {
            providerCallId: callId,
            attempt: 1,
        });
    if (successorQueued) {
        await reconcile();
        await f.t.mutation(
            internal.execution.operations.wakeStructuredExecution,
            { ...args, epoch: 1 },
        );
        expect(
            (await f.t.run((ctx) => ctx.db.get(f.requestId)))
                ?.scheduledExecution,
        ).toMatchObject({
            phase: "queued",
            epoch: 2,
        });
    }
    const paused = await client.mutation(api.execution.researchControl.pause, {
        runId: f.runId,
        expectedGeneration: 4,
    });
    expect(paused).toBe(successorQueued ? 4 : 5);
    if (successorQueued) {
        expect(
            await f.t.action(internal.sourcesMissionActions.execute, {
                ...args,
                epoch: 2,
            }),
        ).toBeNull();
    }
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "paused",
        researchPauseRequested: false,
        executionGeneration: 5,
    });
    if (!successorQueued) await reconcile();
    await f.t.mutation(internal.execution.operations.wakeStructuredExecution, {
        ...args,
        epoch: 1,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
        status: "waiting",
        deadlineAt: before.request.deadlineAt,
        scheduledExecution: {
            phase: "waiting_provider",
            epoch: 1,
            callId: before.call._id,
        },
    });
    expect(originalFetch).toHaveBeenCalledTimes(2);
    const queued = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        const { _id, _creationTime, ...record } = run;
        return ctx.db.insert("researchRuns", {
            ...record,
            executionStatus: "running",
        });
    });
    await expect(
        client.mutation(api.execution.researchControl.resume, {
            runId: f.runId,
            expectedGeneration: 5,
        }),
    ).rejects.toThrow("execution_slot_unavailable");
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "paused",
        executionGeneration: 5,
    });
    await f.t.run((ctx) => ctx.db.patch(queued, { executionStatus: "idle" }));
    mockControlReply("context_only");
    expect(
        await client.mutation(api.execution.researchControl.resume, {
            runId: f.runId,
            expectedGeneration: 5,
        }),
    ).toBe(6);
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const after = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(f.requestId),
        prep: await ctx.db.get(f.preparationId),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(after.request).toMatchObject({
        status: "completed",
        expectedGeneration: 4,
        outcome: { kind: "success" },
        scheduledExecution: {
            phase: "finished",
            epoch: successorQueued ? 3 : 2,
            dispatchGeneration: 6,
        },
    });
    expect(after.request?.deadlineAt).toBe(before.request.deadlineAt);
    expect(after.prep?.sourcesMission?.work).toEqual(
        before.preparation?.sourcesMission?.work,
    );
    expect(after.prep?.sourcesMission?.qualifications).toHaveLength(1);
    expect(
        after.calls.map(({ operationEpoch, executionGeneration }) => [
            operationEpoch,
            executionGeneration,
        ]),
    ).toEqual([
        [1, 4],
        [successorQueued ? 3 : 2, 6],
    ]);
});

test("the owned wake closes an abandoned generation after an abandoned lookup is reclaimed", async () => {
    const f = await fixture();
    const deadlineAt = Date.now() + SOURCES_QUALIFICATION_RESEARCH_WINDOW_MS;
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.missionId, { deadlineAt });
        await ctx.db.patch(f.requestId, { deadlineAt });
        await ctx.db.patch(f.preparationId, {
            deadlineAt,
            leaseExpiresAt: deadlineAt,
        });
    });
    let generations = 0;
    let lookups = 0;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "GET") {
            lookups++;
            return Response.json({
                data: { id: "offline-abandoned-worker", cancelled: true },
            });
        }
        generations++;
        if (generations > 1) return documentaryReply(init);
        return new Response("data: [DONE]\n\n", {
            headers: {
                "content-type": "text/event-stream",
                "x-generation-id": "offline-abandoned-worker",
            },
        });
    });
    const args = { requestId: f.requestId, expectedGeneration: 4, epoch: 1 };
    await dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const execute = await registeredSourcesWorker();
    let lost = false;
    await expect(
        f.t.action(async (ctx) =>
            execute._handler(
                {
                    ...ctx,
                    async runMutation(reference, ...mutationArgs) {
                        const name = getFunctionName(reference);
                        if (
                            name ===
                            "execution/operations:settleDispatchFailure"
                        )
                            throw new Error("Worker terminated");
                        const result = await ctx.runMutation(
                            reference,
                            ...mutationArgs,
                        );
                        if (
                            !lost &&
                            name ===
                                getFunctionName(
                                    internal.execution.providerCallReceipts
                                        .observeGeneration,
                                )
                        ) {
                            lost = true;
                            throw new Error(
                                "Worker terminated after provider observation",
                            );
                        }
                        return result;
                    },
                },
                args,
            ),
        ),
    ).rejects.toThrow("Worker terminated");
    expect(lost).toBe(true);
    const started = await f.t.run(async (ctx) => ({
        request: await ctx.db.get(f.requestId),
        call: await ctx.db.query("providerCalls").first(),
    }));
    const active = started.request?.scheduledExecution;
    assert(active?.phase === "running" && active.wakeId && started.call);
    expect(started.call).toMatchObject({
        status: "started",
        billing: { state: "pending" },
    });
    await f.t.mutation(internal.providerCalls.claimBilling, {
        providerCallId: started.call._id,
        attempt: 1,
    });
    const callId = started.call._id;
    const wakeId = active.wakeId;
    const checking = await f.t.run((ctx) => ctx.db.get(callId));
    assert(checking?.billing?.retryAt && checking.billing.wakeId);
    vi.setSystemTime(checking.billing.retryAt);
    await f.t.action(internal.integrations.openRouterGeneration.reconcile, {
        providerCallId: started.call._id,
        attempt: 2,
    });
    await f.t.mutation(internal.providerCalls.settleBilling, {
        providerCallId: started.call._id,
        attempt: 1,
        generationId: "offline-abandoned-worker",
        cost: 0.5,
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(callId)))?.reportedCost,
    ).toBeUndefined();
    await f.t.mutation(
        internal.execution.operations.wakeStructuredExecution,
        args,
    );
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.requestId)))?.scheduledExecution
            ?.phase,
    ).toBe("running");
    expect(generations).toBe(1);

    vi.setSystemTime(active.platformDeadlineAt);
    const wake = await f.t.run((ctx) => ctx.db.system.get(wakeId));
    expect(wake?.scheduledTime).toBe(active.platformDeadlineAt);
    await f.t.mutation(
        internal.execution.operations.wakeStructuredExecution,
        args,
    );
    expect(await f.t.run((ctx) => ctx.db.get(callId))).toMatchObject({
        status: "failed",
        errorCode: "structured_result_unavailable",
        billing: { state: "unavailable", attempt: 2 },
        providerObservation: { termination: { kind: "cancelled" } },
    });
    const pending = (await f.t.run((ctx) => ctx.db.get(f.requestId)))
        ?.scheduledExecution;
    assert(pending?.phase === "queued" && pending.epoch === 2);
    await f.t.mutation(
        internal.execution.operations.wakeStructuredExecution,
        args,
    );
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.requestId)))?.scheduledExecution,
    ).toEqual(pending);
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 2,
        }),
    ).toMatchObject({ kind: "success" });
    expect(generations).toBe(2);
    const end = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(
        end?.sourcesMission?.work.filter(
            (item) => item.requestId === f.requestId,
        ),
    ).toHaveLength(1);
    expect(end?.sourcesMission?.qualifications).toHaveLength(1);
    expect(lookups).toBe(1);
});

test("a boundary-crossing raw delta aborts before its retained append acknowledgement", async () => {
    const f = await fixture();
    const received = " ".repeat(4096) + "x".repeat(64000);
    let aborted = false;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        init?.signal?.addEventListener(
            "abort",
            () => {
                aborted = true;
            },
            { once: true },
        );
        return new Response(
            `data: ${JSON.stringify({
                id: "offline-delayed-append",
                model: "z-ai/glm-5.3-flash",
                choices: [
                    {
                        index: 0,
                        delta: { content: received },
                        finish_reason: null,
                    },
                ],
            })}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
        );
    });
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
        enter = resolve;
    });
    const delayed = new Promise<void>((resolve) => {
        release = resolve;
    });
    const args = { requestId: f.requestId, expectedGeneration: 4, epoch: 1 };
    await dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const execute = await registeredSourcesWorker();
    let held = false;
    const worker = f.t.action(async (ctx) =>
        execute._handler(
            {
                ...ctx,
                async runMutation(reference, ...mutationArgs) {
                    const result = await ctx.runMutation(
                        reference,
                        ...mutationArgs,
                    );
                    if (
                        !held &&
                        getFunctionName(reference) ===
                            "execution/invocationLifecycle:appendVisibleOutput"
                    ) {
                        held = true;
                        enter();
                        await delayed;
                    }
                    return result;
                },
            },
            args,
        ),
    );
    await entered;
    try {
        expect(aborted).toBe(true);
    } finally {
        release();
    }
    expect(await worker).toMatchObject({ kind: "waiting" });
    const visible = await f.t.run(async (ctx) => {
        const call = await ctx.db.query("providerCalls").first();
        const invocation = call?.invocationId
            ? await ctx.db.get(call.invocationId)
            : null;
        return invocation?.visibleOutput;
    });
    assert(visible?.textId);
    expect(await readRetainedBody(f.t, visible.textId)).toBe(received);
});
