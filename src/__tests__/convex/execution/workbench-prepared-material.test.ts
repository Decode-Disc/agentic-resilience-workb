import { api, internal } from "@convex/_generated/api";
import { readResearchState } from "@convex/domain/researchState";
import { controlledSourcesContributions } from "@convex/domain/sources";
import type { preparedNeedInspectionValidator } from "@convex/domain/sourcesContracts";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { modelOperationOutcome } from "@convex/execution/agentDefinition";
import { withContextListTotals } from "@convex/execution/contextListTotals";
import { MAX_OPERATION_RESULT_BYTES } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    beginFixtureInvocation,
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    gapDeclaration,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";
import { workbenchAdmissionInput } from "@/__tests__/setup/workbench";

type PreparedNeedInspection = Infer<typeof preparedNeedInspectionValidator>;
type DocumentaryUse = NonNullable<
    PreparedNeedInspection["unreturnedContributions"]
>[number]["permittedUse"];

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

const fullGap = `${"The filing describes integration mechanisms. ".repeat(8)}Customer-level switching dependency is not established by the examined material.`;
const unperformed =
    "The customer comparison could not be completed; no finding of absence follows.";

async function preparedConversation(control = false) {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "prepared-material",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begun.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration(fullGap),
                        unperformed: [unperformed],
                        readRequestIds: [f.readRequestId],
                    },
                ],
            },
        }),
    ).toMatchObject({ kind: "completed" });
    await f.t.run(async (ctx) => {
        const framingRevisionId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: {
                scope: "Prepared documentary workflow",
                questions: [],
            },
            requestKey: "prepared-material-framing",
            contentHash: "prepared-material-framing-hash",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            lifecycleState: "sources_prepared",
            executionStatus: "idle",
            currentFramingRevisionId: framingRevisionId,
            fixedFramingRevisionId: framingRevisionId,
        });
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.preparationId, { status: "blocked" }),
    );
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    await f.t.run((ctx) =>
        ctx.db.patch(f.invitationId, { slotKey: "analyst-4" }),
    );
    const contextId = await f.t.mutation(
        internal.runWorkspace.openBrowserTestContext,
        {
            slotKey: "analyst-4",
            contextKey: "prepared-material",
            durationMs: 60_000,
        },
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            purpose: "browser_test",
            browserTestContextId: contextId,
        }),
    );
    const client = f.t.withIdentity({ subject: f.userId });
    await client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "explain-limits",
        text: "Explain the documentary limitation and what remains unfinished.",
        delivery: "queue",
    });
    if (control)
        await f.t.run((ctx) =>
            ctx.db.insert("responseControlSettings", {
                key: "global",
                revision: 1,
                updatedAt: 1,
                enabled: true,
                model: "typesafe/jev-1.14",
                contradictionThreshold: 0.95,
                supportThreshold: 0.7,
            }),
        );
    const turn = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(turn);
    return { ...f, turn };
}

test("Workbench can read a full prepared need and unperformed-work reasons beyond the context preview", async () => {
    const f = await preparedConversation();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.turn.missionId,
        expectedGeneration: 1,
        taskKey: "consult-prepared-need",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, f.turn.missionId),
    });
    assert(begun.kind === "ready");
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 1,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "prepared-need",
                    name: "consult_prepared_material",
                    inputJson: JSON.stringify({ needId: "common-context" }),
                },
            ],
        },
    });
    expect(finished, JSON.stringify(finished)).toMatchObject({
        kind: "waiting",
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome.kind).toBe("success");
    assert(outcome.kind === "success");
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        preparationId: f.preparationId,
        need: { id: "common-context" },
        outcome: {
            gap: gapDeclaration(fullGap),
            unperformed: [unperformed],
        },
        nextCapability: "investigation_unavailable",
    });
    const value = JSON.parse(outcome.valueJson);
    expect(value.contributionCounts).toEqual({
        total: 0,
        byUseForThisNeed: {
            documentary: 0,
            attributed_argument_only: 0,
            context_only: 0,
            blocked: 0,
        },
        inThisResult: 0,
        notReturnable: 0,
        remaining: 0,
    });
    expect(value).not.toHaveProperty("continuation");
});

test.each([
    "context_only",
    "blocked",
] as const)("prepared-need reads retain %s restrictions after qualification replacement", async (permittedUse) => {
    const f = await preparedConversation();
    const restriction = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const data = preparation?.sourcesMission;
        const capture = await ctx.db.get(f.captureId);
        assert(data?.result && capture?.contentHash);
        const base = {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            executionMode: "showcase" as const,
            schemaVersion: "fixture-v1",
            adapterVersion: "fixture-v1",
            inputHash: "retained-restrictions",
            createdAt: Date.now(),
        };
        const controlTaskId = await ctx.db.insert("aiTaskResults", {
            ...base,
            taskType: "documentary_control",
            output: {
                kind: "documentary_control",
                preparationId: f.preparationId,
                evidence: [],
                inputHash: base.inputHash,
                examination: {
                    state: "examined",
                    contractVersion: 3,
                    control: { findings: {}, restrictions: [] },
                },
            },
        });
        const contribution = {
            id: "retained-context",
            version: 1,
            needIds: ["common-context"],
            statement: "Retained illustrative context.",
            period: "2026",
            modality: "description",
            attribution: "Fixture",
            kind: "context" as const,
            evidence: [
                {
                    captureId: f.captureId,
                    passageOrder: f.passage.order,
                    quotation: f.passage.quotation,
                },
            ],
        };
        const output = {
            kind: "documentary_qualification" as const,
            preparationId: f.preparationId,
            captureId: f.captureId,
            contentHash: capture.contentHash,
            version: 1,
            contributions: [contribution],
            controlTaskId,
        };
        const previousTaskId = await ctx.db.insert("aiTaskResults", {
            ...base,
            taskType: "documentary_qualification",
            output,
        });
        const currentTaskId = await ctx.db.insert("aiTaskResults", {
            ...base,
            taskType: "documentary_qualification",
            output: {
                ...output,
                version: 2,
                previousTaskId,
                contributions: [
                    contribution,
                    {
                        ...contribution,
                        id: "other-context",
                        needIds: ["another-need"],
                    },
                ],
            },
        });
        const retained = {
            qualificationTaskId: previousTaskId,
            contributionId: contribution.id,
            version: 1,
            controlTaskId,
            permittedUse,
        };
        const references =
            permittedUse === "blocked"
                ? []
                : [
                      {
                          qualificationTaskId: currentTaskId,
                          contributionId: contribution.id,
                          version: 1,
                      },
                  ];
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...data,
                qualifications: [currentTaskId],
                restrictedContributions: [
                    retained,
                    { ...retained, contributionId: "other-context" },
                    { ...retained, version: 2 },
                ],
                result: {
                    ...data.result,
                    documents:
                        permittedUse === "blocked"
                            ? []
                            : [
                                  {
                                      sourceId: f.sourceId,
                                      captureId: f.captureId,
                                      contentHash: capture.contentHash,
                                      qualificationTaskId: currentTaskId,
                                      qualificationVersion: 2,
                                      contributions: [
                                          { id: contribution.id, version: 1 },
                                      ],
                                  },
                              ],
                    needs: data.result.needs.map((need) => ({
                        ...need,
                        contributions: references,
                    })),
                },
            },
        });
        return retained;
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.turn.missionId,
            expectedGeneration: 1,
            cause: "read-effective-restrictions",
            input: {
                kind: "consult_prepared_material",
                needId: "common-context",
            },
        },
    );
    const result = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    assert(result.kind === "success");
    expect(JSON.parse(result.valueJson).restrictions).toEqual([restriction]);
});

test("response review receives the exact prepared limitation already consulted by Workbench", async () => {
    const f = await preparedConversation(true);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.turn.missionId,
            expectedGeneration: 1,
            cause: "read-limitation",
            input: {
                kind: "consult_prepared_material",
                needId: "common-context",
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "success" });
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.turn.missionId,
        expectedGeneration: 1,
        taskKey: "explain-prepared-limit",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, f.turn.missionId),
    });
    assert(begun.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begun.invocationId,
            expectedGeneration: 1,
            response: {
                kind: "complete",
                text: "The examined material does not establish customer dependency; the comparison remains unfinished.",
            },
        }),
    ).toMatchObject({ kind: "blocked", code: "pending_operations" });
    const turn = await f.t.run((ctx) => ctx.db.get(f.turn.turnId));
    const check = turn?.responseControl?.checks[0];
    assert(check);
    expect(check.factsJson).toContain(fullGap);
    expect(check.factsJson).toContain(unperformed);
});

test("a changed documentary limitation invalidates Workbench facts even when its preview is identical", async () => {
    const f = await preparedConversation();
    const context = async () => {
        const built = await f.t.query(internal.execution.context.build, {
            missionId: f.turn.missionId,
            expectedGeneration: 1,
        });
        assert(built.kind === "ready");
        return JSON.parse(built.inputJson).domain;
    };
    const before = await context();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission?.result);
        const data = preparation.sourcesMission;
        const result = data.result;
        assert(result);
        await ctx.db.patch(preparation._id, {
            sourcesMission: {
                ...data,
                result: {
                    ...result,
                    needs: result.needs.map((need) => ({
                        ...need,
                        gap: gapDeclaration(
                            `${fullGap} A newly identified limitation affects the proposed use.`,
                        ),
                    })),
                },
            },
        });
    });
    const after = await context();
    expect(after.documentaryPreparation.needs[0].gapPreview).toBe(
        before.documentaryPreparation.needs[0].gapPreview,
    );
    expect(after.factsRevisionHash).not.toBe(before.factsRevisionHash);
});

test("workspace and Workbench context expose the completed Sources mission independently of its limited result", async () => {
    const f = await preparedConversation();
    const snapshot = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.workbench.snapshot, { runId: f.runId });
    expect(snapshot.preparation).toMatchObject({
        missionStatus: "completed",
        status: "blocked",
    });
    const context = await f.t.query(internal.execution.context.build, {
        missionId: f.turn.missionId,
        expectedGeneration: 1,
    });
    assert(context.kind === "ready");
    expect(
        JSON.parse(context.inputJson).domain.documentaryPreparation,
    ).toMatchObject({ executionStop: null, result: { outcome: "blocked" } });
});

test.each([
    "unknown-need",
    "capacity",
    "changed-result",
    "revoked-owner",
    "stale-generation",
] as const)("prepared-material consultation refuses %s without returning a partial or foreign result", async (variant) => {
    const f = await preparedConversation();
    if (variant === "capacity")
        await f.t.run(async (ctx) => {
            const preparation = await ctx.db.get(f.preparationId);
            assert(preparation?.sourcesMission?.result);
            const data = preparation.sourcesMission;
            const result = data.result;
            assert(result);
            await ctx.db.patch(preparation._id, {
                sourcesMission: {
                    ...data,
                    result: {
                        ...result,
                        needs: result.needs.map((need) => ({
                            ...need,
                            gap: gapDeclaration("x".repeat(65_536)),
                        })),
                    },
                },
            });
        });
    const enqueue = () =>
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.turn.missionId,
            expectedGeneration: variant === "stale-generation" ? 0 : 1,
            cause: `prepared-${variant}`,
            input: {
                kind: "consult_prepared_material",
                needId:
                    variant === "unknown-need"
                        ? "unobserved"
                        : "common-context",
            },
        });
    if (variant === "stale-generation") {
        await expect(enqueue()).rejects.toThrow("stale_execution");
        return;
    }
    const requestId = await enqueue();
    const piLease = await claimFixturePiLease(f.t, f.turn.missionId, 1);
    if (variant === "revoked-owner")
        await f.t.run((ctx) =>
            ctx.db.patch(f.visitorId, { status: "revoked" }),
        );
    if (variant === "changed-result")
        await f.t.run(async (ctx) => {
            const preparation = await ctx.db.get(f.preparationId);
            assert(preparation?.sourcesMission?.result);
            const data = preparation.sourcesMission;
            const result = data.result;
            assert(result);
            await ctx.db.patch(preparation._id, {
                sourcesMission: {
                    ...data,
                    result: {
                        ...result,
                        needs: result.needs.map((need) => ({
                            ...need,
                            gap: gapDeclaration("A changed result."),
                        })),
                    },
                },
            });
        });
    const outcome = await dispatchFixtureOperation(f.t, {
        piLease,
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toMatchObject({
        kind: "refused",
        code: {
            "unknown-need": "documentary_need_unavailable",
            capacity: "operation_result_capacity",
            "changed-result": "version_conflict",
            "revoked-owner": "not_authorized",
        }[variant],
    });
});

test("normalization refusals preserve domain refusal codes and diagnostics for unobserved needs and messages", async () => {
    const f = await preparedConversation();
    const client = f.t.withIdentity({ subject: f.userId });
    const definition = getAgentDefinition("workbench_v1");
    const needBegun = await beginFixtureInvocation(f.t, {
        missionId: f.turn.missionId,
        expectedGeneration: 1,
        taskKey: "normalization-refusal-need",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, f.turn.missionId),
    });
    assert(needBegun.kind === "ready");
    const needFinished = await f.t.mutation(
        internal.execution.invocations.finish,
        {
            invocationId: needBegun.invocationId,
            expectedGeneration: 1,
            response: {
                kind: "operations",
                requests: [
                    {
                        callId: "unobserved-need",
                        name: "consult_prepared_material",
                        inputJson: JSON.stringify({ needId: "invented-need" }),
                    },
                ],
            },
        },
    );
    const needReqId = needFinished.requestIds[0];
    assert(needReqId);
    const needOutcome = await dispatchFixtureOperation(f.t, {
        requestId: needReqId,
        expectedGeneration: 1,
    });
    expect(needOutcome).toMatchObject({
        kind: "refused",
        code: "documentary_need_not_observed",
        issues: [
            {
                path: "needId",
                expected: expect.stringContaining("needReferences"),
            },
        ],
    });
    expect(
        JSON.parse(modelOperationOutcome(definition, needReqId, needOutcome))
            .diagnostic,
    ).toContain("needReferences");
    const endBegun = await beginFixtureInvocation(f.t, {
        missionId: f.turn.missionId,
        expectedGeneration: 1,
        taskKey: "normalization-end-first-turn",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, f.turn.missionId),
    });
    assert(endBegun.kind === "ready");
    await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: endBegun.invocationId,
        expectedGeneration: 1,
        response: { kind: "complete", text: "Prepared limits explained." },
    });
    await f.t.run(async (ctx) => {
        const framingId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: {
                scope: "ServiceNow workflow",
                questions: [
                    {
                        id: "q1",
                        shortLabel: "Q1",
                        text: "Who controls the workflow?",
                        rationale: "Check control.",
                    },
                ],
            },
            contentHash: "fixed-framing-hash",
            requestKey: "fixed-framing",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            currentFramingRevisionId: framingId,
            fixedFramingRevisionId: framingId,
            sourcesProtocol: "sources_mission_v1",
        });
    });
    const unobservedMessageId = await f.t.run(async (ctx) => {
        const earlier = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_status", (q) => q.eq("runId", f.runId))
            .first();
        assert(earlier);
        return earlier._id;
    });
    await client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "active-first-message",
        text: "Check licensing terms.",
        delivery: "queue",
    });
    await client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "active-second-message",
        text: "Check commercial terms in the filings.",
        delivery: "queue",
    });
    const activeTurn = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(activeTurn);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: activeTurn.missionId,
        expectedGeneration: 1,
        taskKey: "normalization-refusal-message",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, activeTurn.missionId),
    });
    assert(begun.kind === "ready");
    const admitted = await f.t.run((ctx) => ctx.db.get(begun.invocationId));
    expect(admitted?.workbenchOperationAdmission).toMatchObject({
        toolAvailability: { single: false, sourceRequest: "modern" },
        messageIds: [expect.any(String), expect.any(String)],
    });
    expect(admitted?.workbenchOperationAdmission?.messageIds).not.toContain(
        unobservedMessageId,
    );
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 1,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "unobserved-message",
                    name: "transmit_source_request",
                    inputJson: JSON.stringify({
                        messageId: unobservedMessageId,
                        interpretedNeed: "Check commercial terms.",
                        target: {
                            kind: "existing_need",
                            needId: "common-context",
                        },
                    }),
                },
            ],
        },
    });
    const messageReqId = finished.requestIds[0];
    assert(messageReqId);
    const messageOutcome = await dispatchFixtureOperation(f.t, {
        requestId: messageReqId,
        expectedGeneration: 1,
    });
    expect(messageOutcome).toMatchObject({
        kind: "refused",
        code: "instruction_not_observed",
        issues: [
            {
                path: "messageId",
                expected: expect.stringContaining("conversationInstructions"),
            },
        ],
    });
    expect(
        JSON.parse(
            modelOperationOutcome(definition, messageReqId, messageOutcome),
        ).diagnostic,
    ).toContain("conversationInstructions");
});

/** Replaces the settled preparation with `details.length` controlled contributions of one need. */
async function preparedContributions(
    details: string[],
    restricted: number[] = [],
    uses: { overall: DocumentaryUse; forNeed: DocumentaryUse }[] = [],
    otherNeed: number[] = [],
) {
    const f = await preparedConversation();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const data = preparation?.sourcesMission;
        const capture = await ctx.db.get(f.captureId);
        assert(data?.result && capture?.contentHash);
        const base = {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            executionMode: "showcase" as const,
            schemaVersion: "fixture-v1",
            adapterVersion: "fixture-v1",
            inputHash: "prepared-pages",
            createdAt: Date.now(),
        };
        const controlTaskId = await ctx.db.insert("aiTaskResults", {
            ...base,
            taskType: "documentary_control",
            output: {
                kind: "documentary_control",
                preparationId: f.preparationId,
                evidence: [],
                inputHash: base.inputHash,
                examination: {
                    state: "examined",
                    contractVersion: 3,
                    control: {
                        findings: Object.fromEntries(
                            uses.map(({ overall, forNeed }, index) => [
                                `contribution-${index}`,
                                {
                                    conclusion: "supported" as const,
                                    diagnostic: null,
                                    permittedUse: overall,
                                    needs: { "common-context": forNeed },
                                },
                            ]),
                        ),
                        restrictions: [],
                    },
                },
            },
        });
        const contributions = details.map((detail, index) => ({
            id: `contribution-${index}`,
            version: 1,
            needIds: [
                otherNeed.includes(index) ? "another-need" : "common-context",
            ],
            statement: `Illustrative statement ${index}.`,
            period: "2026",
            modality: "description",
            attribution: detail,
            kind: uses[index]
                ? ("asserted_fact" as const)
                : ("context" as const),
            evidence: [
                {
                    captureId: f.captureId,
                    passageOrder: f.passage.order,
                    quotation: f.passage.quotation,
                },
            ],
        }));
        const qualificationTaskId = await ctx.db.insert("aiTaskResults", {
            ...base,
            taskType: "documentary_qualification",
            output: {
                kind: "documentary_qualification",
                preparationId: f.preparationId,
                captureId: f.captureId,
                contentHash: capture.contentHash,
                version: 1,
                contributions,
                controlTaskId,
            },
        });
        const identities = contributions.map(({ id, version }) => ({
            id,
            version,
        }));
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...data,
                qualifications: [qualificationTaskId],
                restrictedContributions: restricted.map((index) => ({
                    qualificationTaskId,
                    contributionId: `contribution-${index}`,
                    version: 1,
                    controlTaskId,
                    permittedUse: "context_only" as const,
                })),
                result: {
                    ...data.result,
                    documents: [
                        {
                            sourceId: f.sourceId,
                            captureId: f.captureId,
                            contentHash: capture.contentHash,
                            qualificationTaskId,
                            qualificationVersion: 1,
                            contributions: identities,
                        },
                    ],
                    needs: data.result.needs.map((need) => ({
                        ...need,
                        contributions: identities.flatMap(
                            ({ id, version }, index) =>
                                otherNeed.includes(index)
                                    ? []
                                    : [
                                          {
                                              qualificationTaskId,
                                              contributionId: id,
                                              version,
                                          },
                                      ],
                        ),
                    })),
                },
            },
        });
    });
    return f;
}

let consultations = 0;
async function consult(
    f: Awaited<ReturnType<typeof preparedConversation>>,
    continuation?: string,
    needId = "common-context",
) {
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.turn.missionId,
            expectedGeneration: 1,
            cause: `prepared-page-${consultations++}`,
            input: {
                kind: "consult_prepared_material",
                needId,
                ...(continuation === undefined ? {} : { continuation }),
            },
        },
    );
    return dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
}

/** Follows the returned continuation until none is returned. */
async function consultAll(f: Awaited<ReturnType<typeof preparedConversation>>) {
    const parts = [];
    let continuation: string | undefined;
    do {
        const outcome = await consult(f, continuation);
        assert(outcome.kind === "success", JSON.stringify(outcome));
        expect(
            new TextEncoder().encode(outcome.valueJson).length,
        ).toBeLessThanOrEqual(MAX_OPERATION_RESULT_BYTES);
        const part = JSON.parse(outcome.valueJson) as PreparedNeedInspection;
        parts.push(part);
        continuation = part.continuation;
        assert(parts.length <= 20, "continuation does not end");
    } while (continuation);
    return parts;
}

const shownIds = (part: PreparedNeedInspection) =>
    (part.controlledDocuments ?? []).flatMap((qualification) =>
        qualification.contributions.map(({ id }) => id),
    );

/** Every contribution's overall use, followed by a narrower use for the consulted need. */
const narrowedUses = [
    { overall: "documentary", forNeed: "documentary" },
    { overall: "documentary", forNeed: "context_only" },
    { overall: "documentary", forNeed: "blocked" },
    { overall: "context_only", forNeed: "context_only" },
] satisfies { overall: DocumentaryUse; forNeed: DocumentaryUse }[];

test("a consulted need names the use for that need apart from the overall use that the state counts", async () => {
    const f = await preparedContributions(
        narrowedUses.map(() => "Fixture"),
        [],
        narrowedUses,
    );
    const [part] = await consultAll(f);
    const contributions = (part?.controlledDocuments ?? []).flatMap(
        (qualification) => qualification.contributions,
    );
    expect(
        contributions.map((contribution) => [
            contribution.permittedUse,
            contribution.useForThisNeed,
            contribution.useStatusForThisNeed,
        ]),
    ).toEqual([
        ["documentary", "documentary", "support_with_restrictions"],
        ["documentary", "context_only", "support_with_restrictions"],
        ["documentary", "blocked", "inspection_only"],
        ["context_only", "context_only", "support_with_restrictions"],
    ]);
    const state = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        return readResearchState(ctx, run);
    });
    // The two tallies differ only because they count different uses of the same four contributions.
    expect(state.sources?.progress?.qualifications.effectiveUses).toEqual({
        documentary: 3,
        attributed_argument_only: 0,
        context_only: 1,
        blocked: 0,
    });
    expect(part?.contributionCounts).toEqual({
        total: 4,
        byUseForThisNeed: {
            documentary: 1,
            attributed_argument_only: 0,
            context_only: 2,
            blocked: 1,
        },
        inThisResult: 4,
        notReturnable: 0,
        remaining: 0,
    });
});

test("a field shared by the agent state and a consulted need has the same value in both", async () => {
    const f = await preparedContributions(
        ["a", "b", "c", "d", "e"],
        [],
        [...narrowedUses, { overall: "documentary", forNeed: "documentary" }],
        [4],
    );
    const [part] = await consultAll(f);
    const consulted = part?.controlledDocuments[0];
    const [stated] = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation);
        return controlledSourcesContributions(ctx, preparation);
    });
    assert(consulted && stated);
    // Rows are limited to the need, so these lists are the only shared names whose content may be shorter.
    const shared = (
        state: Record<string, unknown>,
        need: Record<string, unknown>,
        shortened: string,
    ) =>
        Object.keys(need).filter((name) => name in state && name !== shortened);
    const names = shared(stated, consulted, "contributions");
    expect(names).toContain("taskId");
    for (const name of names)
        expect({ [name]: Reflect.get(consulted, name) }).toEqual({
            [name]: Reflect.get(stated, name),
        });
    expect(consulted.contributions).toHaveLength(4);
    for (const contribution of consulted.contributions) {
        const same = stated.contributions.find(
            ({ id }) => id === contribution.id,
        );
        assert(same);
        const fields = shared(same, contribution, "restrictions");
        expect(fields).toContain("permittedUse");
        for (const name of fields)
            expect({ [name]: Reflect.get(contribution, name) }).toEqual({
                [name]: Reflect.get(same, name),
            });
    }
});

test("every list of a consulted need states the total of that need and leaves out the document's other needs", async () => {
    const f = await preparedContributions(
        ["a", "b", "c", "d", "e"],
        [0],
        [],
        [1, 3, 4],
    );
    const [part] = await consultAll(f);
    assert(part);
    // The shared state projection adds a total to any list without one, so a new bare list fails here.
    expect(withContextListTotals(part)).toEqual(part);
    expect(part).toMatchObject({
        controlledDocumentsTotal: 1,
        documentsTotal: 1,
        restrictionsTotal: 1,
        outcome: { contributionsTotal: 2, unperformedTotal: 1 },
        contributionCounts: { total: 2 },
    });
    expect(part.controlledDocuments?.[0]?.contributionsTotal).toBe(2);
    expect(part.controlledDocuments?.[0]).not.toHaveProperty(
        "contributionCount",
    );
    expect(part.documents[0]).toMatchObject({
        contributions: [{ id: "contribution-0" }, { id: "contribution-2" }],
        contributionsTotal: 2,
    });
});

test("every part of a long need states the uses of the whole need, including a contribution no result can hold", async () => {
    const uses = Array.from({ length: 40 }, (_, index) => ({
        overall: "documentary" as const,
        forNeed:
            index % 4 === 0
                ? ("context_only" as const)
                : ("documentary" as const),
    }));
    const f = await preparedContributions(
        uses.map((_, index) => "x".repeat(index === 20 ? 70_000 : 4_000)),
        [],
        uses,
    );
    const parts = await consultAll(f);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts)
        expect(part.contributionCounts).toMatchObject({
            total: 40,
            byUseForThisNeed: {
                documentary: 30,
                attributed_argument_only: 0,
                context_only: 10,
                blocked: 0,
            },
        });
    expect(parts.flatMap((part) => part.unreturnedContributions ?? [])).toEqual(
        [
            expect.objectContaining({
                contributionId: "contribution-20",
                permittedUse: "documentary",
                useForThisNeed: "context_only",
            }),
        ],
    );
});

test("a need above one result is read in bounded parts holding each contribution once with its restrictions", async () => {
    const f = await preparedContributions(
        Array.from({ length: 40 }, () => "x".repeat(4_000)),
        [0, 39],
    );
    const parts = await consultAll(f);
    expect(parts.length).toBeGreaterThan(2);
    const ids = Array.from({ length: 40 }, (_, i) => `contribution-${i}`);
    expect(parts.flatMap(shownIds)).toEqual(ids);
    let read = 0;
    for (const part of parts) {
        const shown = shownIds(part);
        read += shown.length;
        expect(part.contributionCounts).toEqual({
            total: 40,
            byUseForThisNeed: {
                documentary: 0,
                attributed_argument_only: 0,
                context_only: 0,
                blocked: 40,
            },
            inThisResult: shown.length,
            notReturnable: 0,
            remaining: 40 - read,
        });
        expect(part).toMatchObject({
            restrictionsTotal: 2,
            outcome: { contributionsTotal: 40 },
            controlledDocuments: [{ contributionsTotal: 40 }],
            documents: [{ contributionsTotal: 40 }],
        });
        expect(part.outcome.gap).toEqual(gapDeclaration(fullGap));
        expect(part.outcome.unperformed).toEqual([unperformed]);
        expect(
            part.outcome.contributions.map((entry) => entry.contributionId),
        ).toEqual(shown);
        expect(
            part.documents.flatMap((document) =>
                document.contributions.map(({ id }) => id),
            ),
        ).toEqual(shown);
        expect(part.restrictions.map((entry) => entry.contributionId)).toEqual(
            shown.filter((id) =>
                ["contribution-0", "contribution-39"].includes(id),
            ),
        );
    }
});

test("a continuation of a changed preparation is refused instead of mixing versions", async () => {
    const f = await preparedContributions(
        Array.from({ length: 40 }, () => "x".repeat(4_000)),
    );
    const first = await consult(f);
    assert(first.kind === "success");
    const { continuation } = JSON.parse(
        first.valueJson,
    ) as PreparedNeedInspection;
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const data = preparation?.sourcesMission;
        const result = data?.result;
        assert(data && result);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...data,
                result: {
                    ...result,
                    needs: result.needs.map((need) => ({
                        ...need,
                        gap: gapDeclaration("A changed result."),
                    })),
                },
            },
        });
    });
    expect(await consult(f, continuation)).toMatchObject({
        kind: "refused",
        code: "prepared_material_version_conflict",
    });
});

test.each([
    "malformed",
    "other-need",
    "inside-a-part",
] as const)("a %s continuation is refused", async (variant) => {
    const f = await preparedContributions(
        Array.from({ length: 40 }, () => "x".repeat(4_000)),
    );
    const first = await consult(f);
    assert(first.kind === "success");
    const { continuation } = JSON.parse(
        first.valueJson,
    ) as PreparedNeedInspection;
    assert(continuation);
    const token = JSON.parse(continuation);
    const forged = {
        malformed: "not-a-continuation",
        "other-need": JSON.stringify({ ...token, scope: "another-need" }),
        "inside-a-part": JSON.stringify({ ...token, offset: 1 }),
    }[variant];
    expect(await consult(f, forged)).toMatchObject({
        kind: "refused",
        code: "material_continuation_invalid",
    });
});

test("a contribution too large for any result is named as not returned and the others stay readable", async () => {
    const f = await preparedContributions(
        ["short", "x".repeat(70_000), "short"],
        [1],
    );
    const parts = await consultAll(f);
    expect(parts.flatMap(shownIds)).toEqual([
        "contribution-0",
        "contribution-2",
    ]);
    expect(parts.flatMap((part) => part.unreturnedContributions ?? [])).toEqual(
        [
            expect.objectContaining({
                contributionId: "contribution-1",
                version: 1,
                reason: "operation_result_capacity",
            }),
        ],
    );
    expect(parts.at(-1)?.contributionCounts).toMatchObject({
        total: 3,
        remaining: 0,
    });
    expect(
        parts.reduce(
            (count, part) => count + part.contributionCounts.notReturnable,
            0,
        ),
    ).toBe(1);
    expect(
        parts
            .flatMap((part) => part.restrictions)
            .map((entry) => entry.contributionId),
    ).toEqual(["contribution-1"]);
});
