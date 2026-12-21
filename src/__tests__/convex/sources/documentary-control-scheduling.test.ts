// biome-ignore assist/source/organizeImports: harness import must stay first to register the DNS mock
import {
    fixture,
    mockControlReply,
    settleUnusableExaminations,
    lookup,
} from "@/__tests__/setup/documentary-control";

import { internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import type { documentarySubmissionValue } from "@convex/domain/sourcesContracts";
import { runPiMission } from "@convex/integrations/piMission";
import {
    nodeActionGenerationDeadline,
    RESOURCE_POLICY_VERSION,
    SOURCES_QUALIFICATION_RESEARCH_WINDOW_MS,
} from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { assert, expect, test, vi } from "vitest";
import {
    documentaryReply,
    providerFixtureResponse,
} from "@/__tests__/setup/model-stream";
import { nativeToolReply } from "@/__tests__/setup/pi-native";
import {
    beginFixtureInvocation,
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { readRetainedBody } from "@/__tests__/setup/retained-history";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    unexaminedGapDeclaration,
} from "@/__tests__/setup/sources-mission";
test("Sources returns a durable wait before documentary I/O and retains its eventual result", async () => {
    expect(await lookup("openrouter.ai")).toEqual([
        { address: "93.184.216.34", family: 4 },
    ]);
    vi.useFakeTimers();
    const f = await fixture();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
        entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        entered();
        await gate;
        return documentaryReply(init);
    });
    const dispatch = dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    let worker: Promise<unknown> | undefined;
    try {
        const first = await Promise.race([
            dispatch,
            started.then(() => ({ kind: "synchronous_io" })),
        ]);
        expect(first.kind).toBe("waiting");
        expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
            status: "waiting",
            waitReference: expect.any(String),
            scheduledExecution: expect.objectContaining({
                phase: "queued",
                jobId: expect.any(String),
            }),
        });
        worker = f.t.action(internal.sourcesMissionActions.execute, {
            epoch: 1,
            requestId: f.requestId,
            expectedGeneration: 4,
        });
        await started;
        expect(
            await f.t.action(internal.sourcesMissionActions.execute, {
                epoch: 1,
                requestId: f.requestId,
                expectedGeneration: 4,
            }),
        ).toBeNull();
    } finally {
        release();
        await dispatch;
        await worker;
    }
    const result = await dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject({ kind: "success" });
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "success" },
    });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.qualifications).toHaveLength(1);
    expect(preparation?.sourcesMission?.work).toHaveLength(1);
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toHaveLength(1);
});

test("an interrupted structured stream keeps its visible prefix without adopting it", async () => {
    const f = await fixture();
    const prefix = '{"coherence":true,';
    vi.stubGlobal("fetch", async () => {
        let pulled = false;
        return new Response(
            new ReadableStream(
                {
                    pull(controller) {
                        if (pulled) {
                            controller.error(
                                new DOMException(
                                    "interrupted stream",
                                    "TimeoutError",
                                ),
                            );
                            return;
                        }
                        pulled = true;
                        controller.enqueue(
                            new TextEncoder().encode(
                                `data: ${JSON.stringify({ id: "partial-control", choices: [{ index: 0, delta: { content: prefix } }] })}\n\n`,
                            ),
                        );
                    },
                },
                { highWaterMark: 0 },
            ),
            {
                headers: {
                    "content-type": "text/event-stream",
                    "x-generation-id": "partial-control",
                },
            },
        );
    });
    await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    const invocation = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", undefined))
            .first(),
    );
    expect(invocation).toHaveProperty("visibleOutput.textId");
    const visible = invocation?.visibleOutput;
    assert(visible);
    expect(visible.complete).toBe(false);
    expect(await readRetainedBody(f.t, visible.textId)).toBe(prefix);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
});

test("a scheduled Sources wait blocks another effect while saved-material reads remain available", async () => {
    const f = await fixture();
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    const waiting = await dispatchFixtureOperation(f.t, args);
    expect(waiting.kind).toBe("waiting");
    expect(await dispatchFixtureOperation(f.t, args)).toEqual(waiting);
    const next = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "second-effect",
        input: {
            kind: "discover_sources_for_need",
            needId: "common-context",
            query: "Additional evidence",
        },
    });
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: next,
            expectedGeneration: 4,
        }),
    ).toEqual({ kind: "unavailable", code: "operation_in_progress" });
    const read = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "read-while-waiting",
        input: { kind: "consult_mission_state" },
    });
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: read,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    expect(await f.t.run((ctx) => ctx.db.get(next))).toMatchObject({
        status: "pending",
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.preparationId))).toMatchObject({
        sourcesMission: { work: [] },
    });
});

test("a revision refusal before worker start settles waiting work and permits the next effect", async () => {
    const f = await fixture();
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                needListRevision:
                    preparation.sourcesMission.needListRevision + 1,
            },
        });
    });
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "version_conflict" });
    expect((await f.t.run((ctx) => ctx.db.get(f.requestId)))?.status).toBe(
        "completed",
    );
    const next = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause: "after-refused-start",
        input: {
            kind: "discover_sources_for_need",
            needId: "common-context",
            query: "New evidence",
        },
    });
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: next,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "waiting" });
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

test("an inline retained request cannot masquerade as an owned scheduled epoch", async () => {
    const f = await fixture();
    await f.t.run((ctx) => ctx.db.patch(f.requestId, { status: "running" }));
    mockControlReply("context_only");
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            requestId: f.requestId,
            expectedGeneration: 4,
            epoch: 1,
        }),
    ).toBeNull();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
});

test("a queued Sources job cannot start under a changed generation", async () => {
    const f = await fixture();
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    await f.t.run((ctx) => ctx.db.patch(f.runId, { executionGeneration: 5 }));
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "stale_execution" });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.requestId)))?.scheduledExecution
            ?.phase === "running",
    ).toBe(false);
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.get(f.preparationId))).toMatchObject({
        sourcesMission: { work: [] },
    });
});

test("cancellation cancels a queued Sources job before any work starts", async () => {
    const f = await fixture();
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    const request = await f.t.run((ctx) => ctx.db.get(f.requestId));
    const scheduledJobId =
        request?.scheduledExecution?.phase === "queued"
            ? request.scheduledExecution.jobId
            : undefined;
    assert(scheduledJobId);
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            executionStatus: "cancelled",
            executionGeneration: 5,
        }),
    );
    await f.t.mutation(
        internal.execution.cancellation.continueRunCancellation,
        { runId: f.runId, cancelledAt: Date.now(), cancelledGeneration: 4 },
    );
    const job = await f.t.run((ctx) => ctx.db.system.get(scheduledJobId));
    expect(job?.state.kind).toBe("canceled");
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 1,
        }),
    ).toBeNull();
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.get(f.preparationId))).toMatchObject({
        sourcesMission: { work: [] },
    });
});

test("rebinding result adoption cannot start an old scheduled job in a new generation", async () => {
    const f = await fixture();
    await dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.runId, { executionGeneration: 5 });
        await ctx.db.patch(f.missionId, { generation: 5 });
        await ctx.db.patch(f.preparationId, { executionGeneration: 5 });
        await ctx.db.patch(f.requestId, { adoptionGeneration: 5 });
    });
    expect(
        await f.t.mutation(
            internal.execution.operations.beginScheduledExecution,
            { epoch: 1, requestId: f.requestId, expectedGeneration: 5 },
        ),
    ).toBe(false);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.requestId)))?.scheduledExecution
            ?.phase,
    ).toBe("queued");
});

test.each([
    "discovery",
    "acquisition",
    "check",
] as const)("Sources %s records its result through the scheduled worker", async (family) => {
    const f = await fixture();
    vi.stubEnv("EXA_API_KEY", "offline-only");
    const source = await f.t.run((ctx) => ctx.db.get(f.sourceId));
    assert(source);
    vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) =>
        String(url).includes("openrouter")
            ? documentaryReply(init)
            : providerFixtureResponse({
                  results:
                      family === "acquisition"
                          ? [
                                {
                                    id: source.canonicalUrl,
                                    url: source.canonicalUrl,
                                    title: "Workflow documentation",
                                    text: "Workflow software supports enterprise teams and their operational processes.",
                                },
                            ]
                          : [],
                  searchTime: 1,
                  costDollars: { total: 0.01 },
              }),
    );
    const input =
        family === "discovery"
            ? {
                  kind: "discover_sources_for_need" as const,
                  needId: "common-context",
                  query: "Additional evidence",
              }
            : family === "acquisition"
              ? {
                    kind: "acquire_document" as const,
                    reference: documentaryReference({
                        issuer: "source",
                        sourceId: f.sourceId,
                    }),
                }
              : {
                    kind: "request_documentary_check" as const,
                    needId: "common-context",
                    sourceId: f.sourceId,
                    proposition: "The source describes workflow software.",
                    evidence: [
                        {
                            readRequestId: f.readRequestId,
                            passageOrder: f.passage.order,
                        },
                    ],
                };
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: `scheduled-${family}`,
            input,
        },
    );
    const args = { requestId, expectedGeneration: 4 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    const outcome =
        family === "acquisition"
            ? await f.t.action(internal.sourceCaptureActions.acquireDocument, {
                  ...args,
                  epoch: 1,
              })
            : await f.t.action(internal.sourcesMissionActions.execute, {
                  ...args,
                  epoch: 1,
              });
    expect(outcome).toMatchObject({ kind: "success" });
    expect(
        await (family === "acquisition"
            ? f.t.action(internal.sourceCaptureActions.acquireDocument, {
                  ...args,
                  epoch: 1,
              })
            : f.t.action(internal.sourcesMissionActions.execute, {
                  ...args,
                  epoch: 1,
              })),
    ).toBeNull();
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "success",
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        scheduledExecution: expect.objectContaining({ phase: "finished" }),
        outcome: { kind: "success" },
    });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.work).toHaveLength(1);
    expect(preparation?.sourcesMission?.work[0]?.requestId).toBe(requestId);
    if (family === "discovery")
        expect(preparation?.sourcesMission?.searches).toBe(1);
    if (family === "check") {
        expect(preparation?.sourcesMission?.controls).toBe(1);
        assert(outcome?.kind === "success");
        expect(JSON.parse(outcome.valueJson)).toMatchObject({
            needOrder: ["common-context"],
            effectiveContributions: [
                {
                    id: "target",
                    version: 1,
                    permittedUse: "context_only",
                    usesByNeed: ["context_only"],
                },
            ],
        });
        expect(preparation?.sourcesMission?.qualifications).toEqual([]);
    }
    if (family === "acquisition") {
        assert(outcome?.kind === "success");
        expect(preparation?.sourcesMission?.captureIds).toContain(
            JSON.parse(outcome.valueJson).captureId,
        );
    }
});

test("a transaction rollback cannot leave a scheduled Sources job or waiting request behind", async () => {
    const f = await fixture();
    const piLease = await claimFixturePiLease(f.t, f.missionId, 4);
    const before = await f.t.run((ctx) =>
        ctx.db.system.query("_scheduled_functions").collect(),
    );
    await expect(
        f.t.run(async (ctx) => {
            await ctx.runMutation(internal.execution.operations.claim, {
                requestId: f.requestId,
                expectedGeneration: 4,
                piLease,
            });
            throw new Error("abort scheduling transaction");
        }),
    ).rejects.toThrow("abort scheduling transaction");
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
        status: "pending",
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.requestId)))?.scheduledExecution,
    ).toBeUndefined();
    expect(
        await f.t.run((ctx) =>
            ctx.db.system.query("_scheduled_functions").collect(),
        ),
    ).toEqual(before);
});

test("a lost scheduled worker remains unknown and cannot be restarted by delivery or polling", async () => {
    const f = await fixture();
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    expect(
        await f.t.mutation(
            internal.execution.operations.beginScheduledExecution,
            { ...args, epoch: 1 },
        ),
    ).toBe(true);
    const mission = await f.t.run((ctx) => ctx.db.get(f.missionId));
    assert(mission);
    vi.setSystemTime(mission.deadlineAt - 1);
    const piLease = await claimFixturePiLease(f.t, f.missionId, 4);
    vi.setSystemTime(mission.deadlineAt);
    await f.t.mutation(internal.execution.operations.expire, args);
    expect(await f.t.run((ctx) => ctx.db.get(f.requestId))).toMatchObject({
        status: "unknown",
    });
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 1,
        }),
    ).toBeNull();
    expect(
        await dispatchFixtureOperation(f.t, { ...args, piLease }),
    ).toMatchObject({
        kind: "refused",
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.get(f.preparationId))).toMatchObject({
        sourcesMission: { work: [] },
    });
});

test("a paid documentary result past its qualification window preserves billing without adopting material", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.ownerVisitorId);
        const visitor = await ctx.db.get(run.ownerVisitorId);
        assert(visitor);
        await ctx.db.patch(visitor.invitationId, { slotKey: "analyst-4" });
    });
    const contextId = await f.t.mutation(
        internal.runWorkspace.openBrowserTestContext,
        {
            slotKey: "analyst-4",
            contextKey: "documentary-window",
            durationMs: 60000,
        },
    );
    const deadlineAt = Date.now() + 20000;
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        const mission = await ctx.db.get(f.missionId);
        assert(run && mission?.modelRevisionId);
        const { _id, _creationTime, ...fields } = run;
        const secondId = await ctx.db.insert("researchRuns", {
            ...fields,
            purpose: "browser_test",
            browserTestContextId: contextId,
            executionStatus: "idle",
            sourcePreparationId: undefined,
        });
        await ctx.db.patch(run._id, {
            purpose: "browser_test",
            browserTestContextId: contextId,
            researchStartedAt:
                deadlineAt - SOURCES_QUALIFICATION_RESEARCH_WINDOW_MS,
        });
        await ctx.db.patch(f.preparationId, {
            modelRevisionId: mission.modelRevisionId,
        });
        await ctx.db.patch(contextId, {
            paidQualification: {
                resourcePolicy: RESOURCE_POLICY_VERSION,
                costAccountingPolicy: "known_final_v1",
                runId: run._id,
                modelRevisionId: mission.modelRevisionId,
                maximumRequests: 40,
                maximumCostUsd: 2,
                authorizedAt: Date.now(),
                sourcesLot: [run._id, secondId],
            },
        });
    });
    const beforeTasks = await f.t.run((ctx) =>
        ctx.db.query("aiTaskResults").collect(),
    );
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            requests.push(new Request(input, init).url);
            vi.setSystemTime(deadlineAt + 1);
            return documentaryReply(init);
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: f.requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "unavailable", code: "execution_deadline" });
    expect(requests).toEqual(["https://openrouter.ai/api/v1/chat/completions"]);
    expect(
        await f.t.run((ctx) => ctx.db.query("aiTaskResults").collect()),
    ).toEqual(beforeTasks);
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect(),
        ),
    ).toMatchObject([
        {
            status: "succeeded",
            dispatchOutcome: "response_received",
            reportedCost: 0.00001,
        },
    ]);
    expect(
        await f.t.run((ctx) =>
            ctx.db.query("agentInvocationPayloads").collect(),
        ),
    ).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ part: "reply", state: "complete" }),
        ]),
    );
});

test("a real documentary examination retains exact evidence through the Sources handoff", async () => {
    const f = await fixture();
    let calls = 0;
    vi.stubGlobal(
        "fetch",
        async (_url: unknown, init: RequestInit | undefined) => {
            calls++;
            return documentaryReply(init);
        },
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    expect(result.kind).toBe("success");
    expect(calls).toBe(1);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "complete-controlled-material",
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
    const saved = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const taskId = preparation?.sourcesMission?.qualifications[0];
        assert(taskId);
        return {
            run: await ctx.db.get(f.runId),
            preparation,
            task: await ctx.db.get(taskId),
            receipts: await ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .take(5),
        };
    });
    expect(saved.run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
    expect(saved.preparation?.sourcesMission?.result).toMatchObject({
        outcome: "complete",
        documents: [expect.objectContaining({ captureId: f.captureId })],
    });
    expect(saved.task?.output).toMatchObject({
        kind: "documentary_qualification",
        contributions: [
            expect.objectContaining({
                statement: "The source describes workflow software.",
                evidence: [
                    {
                        captureId: f.captureId,
                        passageOrder: f.passage.order,
                        quotation: f.passage.quotation,
                    },
                ],
            }),
        ],
    });
    expect(saved.receipts).toEqual([
        expect.objectContaining({
            status: "succeeded",
            reportedCost: 0.00001,
            reportedCostFinal: true,
            reservedMaxOutputTokens: 8192,
        }),
    ]);
});

test("documentary control sends the filing date to the model without its SEC fetch identity", async () => {
    const f = await fixture();
    const fetchId = await f.t.run((ctx) =>
        ctx.db.insert("secFilingIndexFetches", {
            cik: "1818201",
            source: "recent",
            url: "https://data.sec.gov/submissions/CIK0001818201.json",
            rowCount: 1,
            settledAt: Date.now(),
        }),
    );
    await f.t.run(({ db }) =>
        db.patch(f.sourceId, {
            origin: "sec",
            title: "10-K",
            secForm: "10-K",
            dateEvidence: [
                {
                    kind: "filing",
                    value: "2026-02-24",
                    precision: "day",
                    origin: {
                        kind: "sec_field",
                        label: "filingDate",
                        raw: "2026-02-24",
                        fetchId,
                    },
                },
            ],
        }),
    );
    const bodies: string[] = [];
    vi.stubGlobal(
        "fetch",
        async (_url: unknown, init: RequestInit | undefined) => {
            bodies.push(String(init?.body));
            return documentaryReply(init);
        },
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    expect(result.kind).toBe("success");
    expect(bodies).toHaveLength(1);
    const wire = JSON.parse(bodies[0] ?? "");
    const examination = JSON.parse(wire.messages.at(-1).content);
    expect(examination.evidence[0].document.dates.filing.evidence).toEqual([
        {
            kind: "filing",
            value: "2026-02-24",
            precision: "day",
            origin: {
                kind: "sec_field",
                label: "filingDate",
                raw: "2026-02-24",
            },
        },
    ]);
    expect(bodies[0]).not.toContain(fetchId);
    const source = await f.t.run(({ db }) => db.get(f.sourceId));
    expect(source?.dateEvidence?.[0]?.origin).toHaveProperty(
        "fetchId",
        fetchId,
    );
});

test.each([
    { windowMs: 15 * 60000, preparationWindowMs: 15 * 60000, succeeds: true },
    { windowMs: 30000, preparationWindowMs: 15 * 60000, succeeds: false },
])("a responsive documentary examination can continue beyond five minutes within its approved authority: $windowMs ms", async ({
    windowMs,
    preparationWindowMs,
    succeeds,
}) => {
    const f = await fixture();
    const deadlineAt = await f.t.run(async (ctx) => {
        const now = Date.now();
        const deadlineAt = now + windowMs;
        await ctx.db.patch(f.missionId, { deadlineAt });
        await ctx.db.patch(f.preparationId, {
            deadlineAt: now + preparationWindowMs,
            leaseExpiresAt: now + preparationWindowMs,
        });
        await ctx.db.patch(f.requestId, { deadlineAt });
        return deadlineAt;
    });
    mockControlReply("context_only");
    const respond = globalThis.fetch;
    const deadlines: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        deadlines.push(ms);
        const controller = new AbortController();
        setTimeout(
            () =>
                controller.abort(new DOMException("Timed out", "TimeoutError")),
            ms,
        );
        return controller.signal;
    });
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
        entered = resolve;
    });
    let transportAborted = false;
    let leaseMs: number | undefined;
    let leaseExpiresAt: number | undefined;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            const call = await f.t.run((ctx) =>
                ctx.db.query("providerCalls").first(),
            );
            leaseExpiresAt = call?.leaseExpiresAt;
            leaseMs =
                call?.leaseExpiresAt !== undefined
                    ? call.leaseExpiresAt - call.createdAt
                    : undefined;
            return new Promise<Response>((resolve, reject) => {
                const signal = init?.signal;
                assert(signal);
                const abort = () => {
                    transportAborted = true;
                    reject(signal.reason);
                };
                signal.addEventListener("abort", abort, { once: true });
                release = () => {
                    signal.removeEventListener("abort", abort);
                    void respond(url, init).then(resolve, reject);
                };
                entered();
                if (signal.aborted) abort();
            });
        }),
    );
    const dispatch = dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    await started;
    await vi.advanceTimersByTimeAsync(succeeds ? 350000 : windowMs - 1);
    expect(transportAborted).toBe(false);
    if (!succeeds) await vi.advanceTimersByTimeAsync(1);
    if (!transportAborted) release();
    const result = await dispatch;
    expect(transportAborted).toBe(!succeeds);
    expect(result).toMatchObject(
        succeeds
            ? { kind: "success" }
            : { kind: "refused", code: "execution_deadline" },
    );
    expect(deadlines.length).toBeGreaterThan(0);
    expect(deadlines.every((ms) => ms > 0 && ms <= windowMs)).toBe(true);
    expect(leaseMs).toBeGreaterThan(0);
    expect(leaseExpiresAt).toBe(deadlineAt + 10000);
    const receipts = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    expect(receipts).toEqual([
        expect.objectContaining(
            succeeds
                ? {
                      status: "succeeded",
                      reportedCost: 0.00001,
                      reportedCostFinal: true,
                  }
                : {
                      status: "failed",
                      errorCode: "request_timeout",
                      reportedCostFinal: false,
                  },
        ),
    ]);
    if (!succeeds) expect(receipts[0]).not.toHaveProperty("reportedCost");
    const retained = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(retained?.sourcesMission?.qualifications).toHaveLength(
        succeeds ? 1 : 0,
    );
});

test("the documentary provider lease cannot outlive remaining preparation authority plus its grace", async () => {
    const f = await fixture();
    const deadlineAt = await f.t.run(async (ctx) => {
        const deadlineAt = Date.now() + 30000;
        await ctx.db.patch(f.missionId, { deadlineAt });
        await ctx.db.patch(f.preparationId, { deadlineAt });
        await ctx.db.patch(f.requestId, { deadlineAt });
        return deadlineAt;
    });
    mockControlReply("context_only");
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: f.requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const call = await f.t.run((ctx) => ctx.db.query("providerCalls").first());
    expect(call?.leaseExpiresAt).toBe(deadlineAt + 10000);
});

test.each([
    "attributed_argument",
    "forecast",
] as const)("an incompatible documentary permission for %s cannot become an admitted control", async (kind) => {
    const f = await fixture(kind);
    mockControlReply("documentary");
    const result = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject({
        kind: "waiting",
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([]);
});

test("a successful submission returns its effective permitted use with the pinned contribution identity", async () => {
    const f = await fixture();
    mockControlReply("context_only");
    const result = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    assert(result.kind === "success");
    const value: Infer<typeof documentarySubmissionValue> = JSON.parse(
        result.valueJson,
    );
    const task = await f.t.run((ctx) => ctx.db.get(value.taskId));
    assert(task?.output.kind === "documentary_qualification");
    expect(value.needOrder).toEqual(["common-context"]);
    expect(value.effectiveContributions).toEqual([
        {
            id: task.output.contributions[0]?.id,
            version: 1,
            permittedUse: "context_only",
            usesByNeed: ["context_only"],
        },
    ]);
});

test("a reused historical control cannot bypass the contribution-kind permission guard", async () => {
    const f = await fixture("attributed_argument");
    mockControlReply("context_only");
    const first = await dispatchSourcesOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 4,
    });
    assert(first.kind === "success");
    const { taskId }: Infer<typeof documentarySubmissionValue> = JSON.parse(
        first.valueJson,
    );
    const task = await f.t.run((ctx) => ctx.db.get(taskId));
    assert(task?.output.kind === "documentary_qualification");
    const qualification = task.output;
    const contribution = qualification.contributions[0];
    assert(contribution);
    await f.t.run(async (ctx) => {
        const control = await ctx.db.get(qualification.controlTaskId);
        assert(
            control?.output.kind === "documentary_control" &&
                "examination" in control.output,
        );
        const exam = control.output.examination;
        assert(exam.state === "examined");
        const finding = exam.control.findings[contribution.id];
        assert(finding);
        await ctx.db.patch(control._id, {
            output: {
                ...control.output,
                examination: {
                    ...exam,
                    control: {
                        ...exam.control,
                        findings: {
                            ...exam.control.findings,
                            [contribution.id]: {
                                ...finding,
                                permittedUse: "documentary",
                            },
                        },
                    },
                },
            },
        });
    });
    const { id, version, evidence: _evidence, ...content } = contribution;
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "reused-historical-control",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: taskId,
                changes: [
                    {
                        contributionId: id,
                        expectedVersion: version,
                        contribution: {
                            ...content,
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
        },
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject({
        kind: "unavailable",
        code: "documentary_control_invalid",
        issues: [
            {
                path: "control",
                expected: "documentary_control_permission_invalid",
            },
        ],
    });
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.qualifications,
    ).toEqual([taskId]);
});

test("an unperformed real documentary examination reaches Sources with precise bounded feedback", async () => {
    const f = await fixture();
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
        calls++;
        return providerFixtureResponse({
            id: `offline-${calls}`,
            model: "z-ai/glm-5.3-flash",
            choices: [
                {
                    index: 0,
                    message: {
                        role: "assistant",
                        content:
                            '{"coherence":true,"limitations":[],"findings":{}}',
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
    const result = await settleUnusableExaminations(f);
    expect(result).toMatchObject({
        kind: "unavailable",
        code: "explicit_recovery_required",
        issues: [
            {
                path: "documentaryControl",
                expected:
                    "A complete documentary examination matching the submitted contribution identities (schema_invalid).",
            },
        ],
    });
    expect(calls).toBe(2);
    const receipts = await f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(3),
    );
    const inputHash = receipts[0]?.inputHash;
    assert(inputHash);
    expect(
        await f.t.query(internal.providerCalls.nextPreparationAttemptForInput, {
            preparationId: f.preparationId,
            sourceId: f.sourceId,
            operation: "source_documentary_control",
            inputHash,
            now: Date.now(),
        }),
    ).toMatchObject({
        errorCode: "explicit_recovery_required",
        diagnosticReason: "schema_invalid",
    });
    const request = await f.t.run((ctx) => ctx.db.get(f.requestId));
    expect(request?.outcome).toEqual(result);
    const tasks = await f.t.run((ctx) =>
        ctx.db
            .query("aiTaskResults")
            .withIndex("by_run_and_task_type_and_input_hash", (q) =>
                q
                    .eq("runId", f.runId)
                    .eq("taskType", "documentary_qualification"),
            )
            .take(2),
    );
    expect(tasks).toEqual([]);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "after-control-failure",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(begun.inputJson).toContain("schema_invalid");
});

test("the native Sources continuation actually receives the unperformed examination feedback", async () => {
    const f = await fixture();
    let nativeRequests = 0;
    vi.stubGlobal(
        "fetch",
        async (_url: unknown, init: RequestInit | undefined) => {
            const wire = JSON.parse(String(init?.body));
            if (wire.stream && !wire.response_format) {
                nativeRequests++;
                expect(JSON.stringify(wire.messages)).toContain(
                    "explicit_recovery_required",
                );
                expect(JSON.stringify(wire.messages)).toContain(
                    "schema_invalid",
                );
                const completion = {
                    kind: "complete" as const,
                    needs: [
                        {
                            needId: "common-context",
                            gap: unexaminedGapDeclaration(),
                            unperformed: [
                                "The documentary examination remains technically unfinished.",
                            ],
                        },
                    ],
                };
                return nativeToolReply("submit_completion", completion);
            }
            return providerFixtureResponse({
                id: "offline-invalid",
                model: "z-ai/glm-5.3-flash",
                choices: [
                    {
                        index: 0,
                        message: {
                            role: "assistant",
                            content:
                                '{"coherence":true,"limitations":[],"findings":{}}',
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
        },
    );
    await settleUnusableExaminations(f);
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: f.missionId, expectedGeneration: 4 },
            "offline-structured-continuation",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(nativeRequests).toBe(1);
    const saved = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(saved?.sourcesMission?.result).toMatchObject({
        outcome: "blocked",
        needs: [
            expect.objectContaining({
                unperformed: [
                    "The documentary examination remains technically unfinished.",
                ],
            }),
        ],
    });
});
