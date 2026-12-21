import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { sourcesResourceStatus } from "@convex/domain/sources";
import { SOURCES_PROTOCOL } from "@convex/domain/sourcesContracts";
import { readWorkbenchFacts } from "@convex/domain/workbenchContext";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { acquireDocument } from "@convex/sourceCaptureActions";
import { execute as executeSourcesOperationAction } from "@convex/sourcesMissionActions";
import { getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import { withoutListTotals } from "@/__tests__/setup/context-list-totals";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import {
    dispatchSourcesOperation,
    rejectFixtureSource,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";

type Fixture = Awaited<ReturnType<typeof seedCapturedSources>>;

async function enqueueAcquisition(f: Fixture, cause: string) {
    return f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 4,
        cause,
        input: {
            kind: "acquire_document",
            reference: documentaryReference({
                issuer: "source",
                sourceId: f.sourceId,
            }),
        },
    });
}

const registeredAcquire = acquireDocument as typeof acquireDocument & {
    _handler(
        ctx: ActionCtx,
        args: {
            requestId: Id<"agentOperationRequests">;
            expectedGeneration: number;
            epoch: number;
        },
    ): Promise<unknown>;
};

const registeredSourcesExecute =
    executeSourcesOperationAction as typeof executeSourcesOperationAction & {
        _handler(
            ctx: ActionCtx,
            args: {
                requestId: Id<"agentOperationRequests">;
                expectedGeneration: number;
                epoch: number;
            },
        ): Promise<unknown>;
    };

/** Runs acquireDocument with a one-shot hook around the first call to `reference`. */
async function runAcquisitionWithMutationHook(
    f: Fixture,
    requestId: Id<"agentOperationRequests">,
    reference: unknown,
    hook: () => Promise<void>,
    when: "before" | "after" = "before",
) {
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "waiting" });
    const targetName = getFunctionName(reference as never);
    let hooked = false;
    return f.t.action((ctx) =>
        registeredAcquire._handler(
            {
                ...ctx,
                runMutation: (async (ref: unknown, args: unknown) => {
                    const delegate = () =>
                        (
                            ctx.runMutation as (
                                r: unknown,
                                a: unknown,
                            ) => Promise<unknown>
                        )(ref, args);
                    if (
                        !hooked &&
                        getFunctionName(ref as never) === targetName
                    ) {
                        hooked = true;
                        if (when === "before") {
                            await hook();
                            return delegate();
                        }
                        const result = await delegate();
                        await hook();
                        return result;
                    }
                    return delegate();
                }) as typeof ctx.runMutation,
            },
            { requestId, expectedGeneration: 4, epoch: 1 },
        ),
    );
}

async function incidentEvents(f: Fixture) {
    return f.t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_mission_and_kind", (q) =>
                q
                    .eq("missionId", f.missionId)
                    .eq("kind", "operation_execution_incident"),
            )
            .collect(),
    );
}

/** An uncertain acquisition settles unavailable, is stored as such, and records exactly one operation_unknown event. */
async function expectAcquisitionUncertain(
    f: Fixture,
    requestId: Id<"agentOperationRequests">,
    outcome: unknown,
) {
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "operation_outcome_unknown",
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        outcome: { kind: "unavailable", code: "operation_outcome_unknown" },
    });
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("agentExecutionEvents")
                .withIndex("by_mission_and_kind", (q) =>
                    q
                        .eq("missionId", f.missionId)
                        .eq("kind", "operation_unknown"),
                )
                .collect(),
        ),
    ).toEqual([
        expect.objectContaining({
            requestId,
            code: "operation_outcome_unknown",
        }),
    ]);
}

async function capturesFor(f: Fixture) {
    return (
        await f.t.run((ctx) => ctx.db.query("sourceCaptures").collect())
    ).filter((capture) => capture.sourceId === f.sourceId);
}

async function acquisitionsOf(f: Fixture) {
    return (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
        ?.acquisitions;
}

test("an exhausted discovery allowance refuses only discovery and records its specific reason", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                searches: 6,
                envelope: {
                    ...preparation.sourcesMission.envelope,
                    initialSearches: 6,
                },
            },
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "exhausted-discovery",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "another independent source",
            },
        },
    );
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(outcome).toMatchObject({
        kind: "refused",
        code: "sources_discovery_limit",
    });
    const readingId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "reading-after-discovery-limit",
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
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: readingId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        outcome: { kind: "refused", code: "sources_discovery_limit" },
    });
});

test("Sources and Workbench expose the same phase-bound discovery allowance", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                phase: "investigation_complement",
                searches: 2,
            },
        });
    });
    const source = await f.t.query(internal.execution.context.build, {
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    assert(source.kind === "ready");
    const workbench = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        return readWorkbenchFacts(ctx, run);
    });
    assert(workbench.kind === "ready");
    const allowance = JSON.parse(source.inputJson).activeWork.allowance;
    expect(allowance.searches).toEqual({
        used: 2,
        limit: 3,
        exhaustedCode: null,
        operation: "discover_sources_for_need",
    });
    const operationNames = Object.keys(
        getAgentDefinition("sources_v1")?.operations ?? {},
    );
    expect(operationNames).toContain(allowance.searches.operation);
    expect(operationNames).toContain(allowance.acquisitions.operation);
    expect(
        withoutListTotals(workbench.context.documentaryPreparation),
    ).toMatchObject({
        allowance: withoutListTotals(allowance),
    });
});

test("an exhausted discovery allowance reports exhaustedCode without the internal blockCode wording", async () => {
    const f = await seedCapturedSources();
    const allowance = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                searches: 6,
                envelope: {
                    ...preparation.sourcesMission.envelope,
                    initialSearches: 6,
                },
            },
        });
        const updated = await ctx.db.get(f.preparationId);
        assert(updated?.sourcesMission);
        return sourcesResourceStatus(updated.sourcesMission);
    });
    expect(allowance.searches).toEqual({
        used: 6,
        limit: 6,
        exhaustedCode: "sources_discovery_limit",
        operation: "discover_sources_for_need",
    });
    expect(allowance.searches).not.toHaveProperty("blockCode");
});

/** Spends the whole allowance of one resource the way a long mission would, without running that many operations. */
async function exhaustAllowance(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    resource: "acquisitions" | "controls",
) {
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                [resource]: preparation.sourcesMission.envelope[resource],
            },
        });
    });
}

test("an exhausted controls allowance keeps its own refusal reason", async () => {
    const f = await seedCapturedSources();
    await exhaustAllowance(f, "controls");
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "exhausted-controls",
            input: {
                kind: "request_documentary_check",
                sourceId: f.sourceId,
                needId: "common-context",
                proposition: "The document describes the workflow.",
                evidence: [
                    {
                        readRequestId: f.readRequestId,
                        passageOrder: f.passage.order,
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "sources_control_limit" });
});

test("an exhausted acquisitions allowance is refused at reservation under its own code", async () => {
    const f = await seedCapturedSources();
    await exhaustAllowance(f, "acquisitions");
    const requestId = await enqueueAcquisition(f, "exhausted-acquisitions");
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "sources_acquisition_limit" });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        outcome: { kind: "refused", code: "sources_acquisition_limit" },
    });
});

test("a source rejected after admission refuses acquisition", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(f, "rejected-before-execution");
    const capturesBefore = await capturesFor(f);
    // The rejection lands after admission and the scheduled pin checks, in the
    // window immediately before reserve reads the source decision — the same
    // interleaving the analyst decision races in production.
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.sourcesMission.reserve,
        () => rejectFixtureSource(f, "rejected-acquire-fixture"),
    );
    expect(outcome).toEqual({ kind: "refused", code: "source_rejected" });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "source_rejected" },
    });
    expect((await capturesFor(f)).map((capture) => capture._id)).toEqual(
        capturesBefore.map((capture) => capture._id),
    );
});

test("a source rejected before a scheduled acquisition begins is refused with source_rejected, not an incident", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(f, "rejected-before-begin");
    const capturesBefore = await capturesFor(f);
    const acquisitionsBefore = await acquisitionsOf(f);
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.execution.operations.beginScheduledExecution,
        () => rejectFixtureSource(f, "rejected-before-begin-fixture"),
    );
    expect(outcome).toEqual({ kind: "refused", code: "source_rejected" });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "source_rejected" },
    });
    expect((await capturesFor(f)).map((capture) => capture._id)).toEqual(
        capturesBefore.map((capture) => capture._id),
    );
    expect(await acquisitionsOf(f)).toBe(acquisitionsBefore);
    expect(await incidentEvents(f)).toEqual([]);
});

test("a changed acquisition target after claim is refused with version_conflict at begin, not an incident", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(f, "changed-before-begin");
    const acquisitionsBefore = await acquisitionsOf(f);
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.execution.operations.beginScheduledExecution,
        () =>
            f.t.run((ctx) =>
                ctx.db.patch(f.sourceId, {
                    canonicalUrl: "https://example.org/changed-after-claim",
                }),
            ),
    );
    expect(outcome).toEqual({ kind: "refused", code: "version_conflict" });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "version_conflict" },
    });
    expect(await acquisitionsOf(f)).toBe(acquisitionsBefore);
    expect(await incidentEvents(f)).toEqual([]);
});

test("a changed acquisition target after begin stays uncertain in the effect phase", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(f, "changed-after-begin");
    const acquisitionsBefore = await acquisitionsOf(f);
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.execution.operations.beginScheduledExecution,
        () =>
            f.t.run((ctx) =>
                ctx.db.patch(f.sourceId, {
                    canonicalUrl: "https://example.org/changed-after-begin",
                }),
            ),
        "after",
    );
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "operation_outcome_unknown",
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "unavailable", code: "operation_outcome_unknown" },
    });
    expect(await acquisitionsOf(f)).toBe(acquisitionsBefore);
    expect(await incidentEvents(f)).toEqual([
        expect.objectContaining({
            requestId,
            code: "operation_outcome_unknown",
            protectedDiagnostic: expect.objectContaining({
                phase: "effect_callback",
            }),
        }),
    ]);
});

test("an unsupported resource policy at begin is refused from the returned pin branch, not an incident", async () => {
    const f = await seedCapturedSources();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "unsupported-resource-policy",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "another independent source",
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "waiting" });
    const scheduled = await f.t.run((ctx) => ctx.db.get(requestId));
    assert(scheduled?.scheduledExecution);
    await f.t.run((ctx) =>
        ctx.db.patch(f.preparationId, {
            resourcePolicy: "unsupported_policy",
        }),
    );
    const outcome = await f.t.action(internal.sourcesMissionActions.execute, {
        requestId,
        expectedGeneration: 4,
        epoch: scheduled.scheduledExecution.epoch,
    });
    expect(outcome).toEqual({
        kind: "refused",
        code: "resource_policy_unsupported",
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "resource_policy_unsupported" },
    });
    expect(await incidentEvents(f)).toEqual([]);
});

test("a non-pin failure before a scheduled acquisition begins stays an incident", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(f, "corrupt-correlation");
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "waiting" });
    const read = await f.t.run((ctx) => ctx.db.get(f.readRequestId));
    assert(read?.admissionEventId);
    await f.t.run((ctx) =>
        ctx.db.patch(requestId, { admissionEventId: read.admissionEventId }),
    );
    await f.t.action(internal.sourceCaptureActions.acquireDocument, {
        requestId,
        expectedGeneration: 4,
        epoch: 1,
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "unavailable", code: "operation_execution_failed" },
    });
    expect(await incidentEvents(f)).toEqual([
        expect.objectContaining({
            requestId,
            code: "operation_execution_failed",
            protectedDiagnostic: expect.objectContaining({
                phase: "before_callback",
            }),
        }),
    ]);
});

test("an uncoded pin failure before a scheduled acquisition begins settles unavailable with an incident", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(f, "uncoded-pin-before-begin");
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.execution.operations.beginScheduledExecution,
        () =>
            f.t.run(async (ctx) => {
                const run = await ctx.db.get(f.runId);
                assert(run?.companyId);
                await ctx.db.patch(run.companyId, {
                    websiteUrl: "http://example.org",
                });
            }),
    );
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "operation_execution_failed",
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "unavailable", code: "operation_execution_failed" },
    });
    expect(await incidentEvents(f)).toEqual([
        expect.objectContaining({
            requestId,
            code: "operation_execution_failed",
            protectedDiagnostic: expect.objectContaining({
                phase: "before_callback",
            }),
        }),
    ]);
});

test("a source rejected during retention stays uncertain instead of refused", async () => {
    const f = await seedCapturedSources();
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            canonicalUrl: "https://example.org/issuer-publication",
            origin: "analyst_url",
            category: "analyst_supplied",
        }),
    );
    simulatePublisher(
        () =>
            new Response(
                "<html><body>The issuer adopted the policy.</body></html>",
                { headers: { "content-type": "text/html" } },
            ),
    );
    const requestId = await enqueueAcquisition(f, "rejected-during-retention");
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.sourcesMission.retainCapture,
        () => rejectFixtureSource(f, "rejected-during-retention-fixture"),
    );
    await expectAcquisitionUncertain(f, requestId, outcome);
});

test("a lost reserve response after commit stays uncertain and consumes the acquisition exactly once", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(f, "lost-reserve-response");
    const before = (await f.t.run((ctx) => ctx.db.get(f.preparationId)))
        ?.sourcesMission;
    assert(before);
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.sourcesMission.reserve,
        async () => {
            throw new Error("Function execution timed out");
        },
        "after",
    );
    await expectAcquisitionUncertain(f, requestId, outcome);
    const after = (await f.t.run((ctx) => ctx.db.get(f.preparationId)))
        ?.sourcesMission;
    expect(after?.acquisitions).toBe(before.acquisitions + 1);
});

test("a version conflict at reserve stays uncertain", async () => {
    const f = await seedCapturedSources();
    const requestId = await enqueueAcquisition(
        f,
        "version-conflict-reserve-failure",
    );
    const outcome = await runAcquisitionWithMutationHook(
        f,
        requestId,
        internal.sourcesMission.reserve,
        () =>
            f.t.run((ctx) =>
                ctx.db.patch(f.sourceId, {
                    canonicalUrl: "https://example.org/changed-after-admission",
                }),
            ),
    );
    await expectAcquisitionUncertain(f, requestId, outcome);
});

test("a rejected source refuses a documentary check on the Sources operation path", async () => {
    const f = await seedCapturedSources();
    await rejectFixtureSource(f, "rejected-check-fixture");
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "rejected-documentary-check",
            input: {
                kind: "request_documentary_check",
                sourceId: f.sourceId,
                needId: "common-context",
                proposition: "The document describes the workflow.",
                evidence: [
                    {
                        readRequestId: f.readRequestId,
                        passageOrder: f.passage.order,
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "source_rejected" });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        outcome: { kind: "refused", code: "source_rejected" },
    });
});

test("a source rejected after reservation refuses examination of a documentary check", async () => {
    const f = await seedCapturedSources();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    try {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause: "rejected-during-examination",
                input: {
                    kind: "request_documentary_check",
                    sourceId: f.sourceId,
                    needId: "common-context",
                    proposition: "The document describes the workflow.",
                    evidence: [
                        {
                            readRequestId: f.readRequestId,
                            passageOrder: f.passage.order,
                        },
                    ],
                },
            },
        );
        expect(
            await dispatchFixtureOperation(f.t, {
                requestId,
                expectedGeneration: 4,
            }),
        ).toMatchObject({ kind: "waiting" });
        const readName = getFunctionName(
            internal.sourceRetrievalActions.readApprovedMaterialForMission,
        );
        let hooked = false;
        const outcome = await f.t.action((ctx) =>
            registeredSourcesExecute._handler(
                {
                    ...ctx,
                    runAction: (async (reference: unknown, args: unknown) => {
                        if (
                            !hooked &&
                            getFunctionName(reference as never) === readName
                        ) {
                            hooked = true;
                            await rejectFixtureSource(
                                f,
                                "rejected-during-examination-fixture",
                            );
                        }
                        return (
                            ctx.runAction as (
                                ref: unknown,
                                a: unknown,
                            ) => Promise<unknown>
                        )(reference, args);
                    }) as typeof ctx.runAction,
                },
                { requestId, expectedGeneration: 4, epoch: 1 },
            ),
        );
        expect(outcome).toEqual({ kind: "refused", code: "source_rejected" });
        expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
            outcome: { kind: "refused", code: "source_rejected" },
        });
    } finally {
        vi.unstubAllEnvs();
    }
});

test("discovery on a completed preparation is refused on the Sources operation path", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                result: {
                    version: 1,
                    needListRevision: 1,
                    outcome: "complete",
                    documents: [],
                    needs: [],
                    retentionAuthority: "system_mandate",
                    policyVersion: SOURCES_PROTOCOL,
                },
            },
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "completed-preparation-discovery",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "another independent source",
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "preparation_completed" });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        outcome: { kind: "refused", code: "preparation_completed" },
    });
});

test("the preparation work capacity has a distinct refusal without consuming discovery", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                work: Array.from({ length: 160 }, () => ({
                    kind: "discover_sources_for_need" as const,
                    requestId: f.readRequestId,
                    needIds: ["common-context"],
                })),
            },
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "preparation-work-capacity",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "a useful new source",
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "sources_work_limit" });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission,
    ).toMatchObject({ searches: 0 });
});

test("seven saved-material searches do not consume the external discovery allowance", async () => {
    const f = await seedCapturedSources();
    for (let i = 0; i < 6; i++) {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause: `saved-material-search-${i}`,
                input: {
                    kind: "search_available_material",
                    reference: documentaryReference({
                        issuer: "capture",
                        captureId: f.captureId,
                    }),
                    query: `workflow ${i}`,
                },
            },
        );
        expect(
            await dispatchSourcesOperation(f.t, {
                requestId,
                expectedGeneration: 4,
            }),
        ).toMatchObject({ kind: "success" });
    }
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission,
    ).toMatchObject({ searches: 0 });
});

test("a limited passage page remains continuable without consuming discovery", async () => {
    const f = await seedCapturedSources({
        text: Array.from(
            { length: 80 },
            (_, i) =>
                `# Workflow ${i}\n\nWorkflow ${i}: ${"documentary description ".repeat(100)}`,
        ).join("\n\n"),
    });
    const first = await f.t.run((ctx) => ctx.db.get(f.readRequestId));
    assert(first?.outcome?.kind === "success");
    const page = JSON.parse(first.outcome.valueJson);
    expect(page.limitReached).toBe(true);
    expect(page.continuation).toEqual(expect.any(String));
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "next-passage-page",
            input: {
                kind: "search_available_material",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: f.captureId,
                }),
                query: "workflow",
                continuation: page.continuation,
            },
        },
    );
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    assert(outcome.kind === "success");
    const next = JSON.parse(outcome.valueJson);
    expect(next.passages.length).toBeGreaterThan(0);
    expect(next.passages[0].passageOrder).not.toBe(
        page.passages[0].passageOrder,
    );
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission,
    ).toMatchObject({ searches: 0 });
});
