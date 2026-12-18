import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { upsertSourceReviewItem } from "@convex/domain/sourceReviewProjection";
import {
    getAgentDefinition,
    registeredAgentDefinitions,
} from "@convex/execution/agentCatalog";
import { modelOperationOutcome } from "@convex/execution/agentDefinition";
import { commonOperations } from "@convex/execution/commonOperations";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import { persistOperationRequest } from "@convex/execution/operations";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedHistoryMission } from "@/__tests__/setup/execution-history";
import {
    seedFramingDateCapture,
    shownPublicationDate,
} from "@/__tests__/setup/framing-date-capture";
import {
    beginFixtureInvocation,
    claimFixtureOperation,
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { renderedRequestId } from "@/__tests__/setup/rendered-request";
import {
    seedInspectedEvidence,
    startRetainedInspection,
} from "@/__tests__/setup/source-preparation";
import { seedWorkbench } from "@/__tests__/setup/workbench";

type InspectedEvidence = Awaited<ReturnType<typeof seedInspectedEvidence>>;

async function rejectInspectedSource(
    t: InspectedEvidence["t"],
    corpusRevisionId: InspectedEvidence["args"]["corpusRevisionId"],
    sourceId: InspectedEvidence["sourceId"],
) {
    await t.run(async (ctx) => {
        const decision = await ctx.db
            .query("sourceReviewItems")
            .withIndex("by_revision_and_source", (q) =>
                q
                    .eq("corpusRevisionId", corpusRevisionId)
                    .eq("sourceId", sourceId),
            )
            .unique();
        if (!decision) throw new Error("Missing decision");
        await ctx.db.patch(decision._id, { decision: "rejected" });
        await ctx.db.patch(decision.latestDecisionId, { decision: "rejected" });
    });
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

test("a pure read failure is retained as an incident without stranding the request", async () => {
    const f = await seedHistoryMission();
    const operation = commonOperations.consult_run_state;
    const original = { ...operation };
    vi.spyOn(operation, "execute").mockImplementation((ctx, args) =>
        original.execute(
            {
                ...ctx,
                runQuery: async () => {
                    throw new Error("storage detail must stay private");
                },
            },
            args,
        ),
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "read-incident",
            input: { kind: "consult_run_state" },
        },
    );
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "operation_execution_failed",
    });
    expect(JSON.stringify(outcome)).not.toContain("storage detail");
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        progressKeys: [],
    });
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("agentExecutionEvents")
                .withIndex("by_mission_and_kind", (q) =>
                    q
                        .eq("missionId", f.missionId)
                        .eq("kind", "operation_execution_incident"),
                )
                .collect(),
        ),
    ).toEqual([
        expect.objectContaining({
            requestId,
            code: "operation_execution_failed",
            protectedDiagnostic: {
                phase: "read_callback",
                name: "Error",
                message: "storage detail must stay private",
                causeHash: expect.any(String),
            },
        }),
    ]);
});

test("a confirmed framing effect survives a lost action acknowledgement without repeating the write", async () => {
    const f = await seedWorkbench(true);
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const mission = await f.t.run((ctx) => ctx.db.get(active.missionId));
    assert(mission);
    const operation = getAgentDefinition(
        "workbench_v1",
        mission.definitionVersion,
    ).operations.adjust_framing;
    assert(operation?.effectKind === "atomic_effect");
    const original = { ...operation };
    vi.spyOn(operation, "execute").mockImplementation((ctx, args) =>
        original.execute(
            {
                ...ctx,
                runMutation: async (reference, ...mutationArgs) => {
                    await ctx.runMutation(reference, ...mutationArgs);
                    throw new Error("acknowledgement lost");
                },
            },
            args,
        ),
    );
    const message = await f.t.run(async (ctx) =>
        (
            await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
                .take(64)
        ).find((row) => row.role === "user"),
    );
    assert(message);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "lost-ack",
            input: {
                kind: "adjust_framing",
                messageId: message._id,
                expectedRevision: 1,
                content: { scope: "Payments workflow", questions: [] },
                eventBasis: { kind: "none" },
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "success" });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 2, content: { scope: "Payments workflow" } });
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "success" });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 2 });
    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(request).toMatchObject({
        status: "completed",
        effect: { outcome: { kind: "success" } },
    });
});

test("an unconfirmed durable action is unknown immediately and is never blindly retried", async () => {
    const { t, args, captureId } = await seedInspectedEvidence();
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "uncertain",
        expectedGeneration: 4,
    });
    const piLease = await claimFixturePiLease(t, missionId, 4);
    const operation = getAgentDefinition("saved_material_inspection_v1")
        .operations.read_in_context;
    assert(operation?.effectKind === "durable_effect" && operation.execute);
    const original = { ...operation };
    vi.spyOn(operation, "execute").mockImplementation((ctx, input) =>
        original.execute(
            {
                ...ctx,
                runAction: async () => {
                    throw new Error("transport outcome unknown");
                },
            },
            input,
        ),
    );
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 4,
        cause: "uncertain",
        input: {
            kind: "read_in_context",
            reference: documentaryReference({ issuer: "capture", captureId }),
        },
    });
    expect(
        await dispatchFixtureOperation(t, {
            piLease,
            requestId,
            expectedGeneration: 4,
        }),
    ).toEqual({ kind: "unavailable", code: "operation_outcome_unknown" });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "unknown",
    });
    expect(await t.run((ctx) => ctx.db.get(missionId))).toMatchObject({
        status: "blocked",
        blockCode: "operation_outcome_unknown",
        progressKeys: [],
    });
    expect(
        await dispatchFixtureOperation(t, {
            piLease,
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ code: "operation_outcome_unknown" });
});

test("authority lost during a read refuses adoption and preserves a recorded observation", async () => {
    const f = await seedHistoryMission();
    const operation = commonOperations.consult_run_state;
    const original = { ...operation };
    vi.spyOn(operation, "execute").mockImplementation(async (ctx, args) => {
        await f.t.run((dbCtx) =>
            dbCtx.db.patch(f.turnId, { status: "cancelled" }),
        );
        return original.execute(ctx, args);
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "lost-authority",
            input: { kind: "consult_run_state" },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "active_turn_required" });
    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(request?.outcome).toMatchObject({
        kind: "refused",
        code: "active_turn_required",
    });
    expect(request?.adoptedAt).toBeUndefined();
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        progressKeys: [],
    });
});

test("expiry still recovers an unacknowledged settlement and retains a late observation without adoption", async () => {
    const f = await seedHistoryMission();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "crash-before-settlement",
            input: { kind: "consult_run_state" },
        },
    );
    expect(
        await claimFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "execute" });
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { deadlineAt: Date.now() - 1 }),
    );
    await f.t.mutation(internal.execution.operations.expire, {
        requestId,
        expectedGeneration: 1,
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "unknown",
    });
    const args = {
        requestId,
        expectedGeneration: 1,
        outcome: { kind: "success" as const, valueJson: "{}" },
    };
    expect(
        await f.t.mutation(internal.execution.operations.recordResult, args),
    ).toMatchObject({ kind: "refused", code: "execution_deadline" });
    expect(
        await f.t.mutation(internal.execution.operations.recordResult, args),
    ).toMatchObject({ kind: "refused", code: "execution_deadline" });
    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(request?.outcome).toEqual(args.outcome);
    expect(request?.adoptedAt).toBeUndefined();
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "blocked",
        blockCode: "operation_outcome_unknown",
        progressKeys: [],
    });
});

test("unknown effect diagnostics never claim non-execution or authorize repetition", () => {
    const reply = modelOperationOutcome(
        getAgentDefinition("workbench_v1"),
        renderedRequestId,
        {
            kind: "unavailable",
            code: "operation_outcome_unknown",
        },
    );
    expect(reply).toContain("unconfirmed");
    expect(reply).toContain("Do not repeat");
    expect(reply).not.toContain("not performed");
});

test("a missing atomic receipt forbids repeating a known callback success", () => {
    const reply = modelOperationOutcome(
        getAgentDefinition("workbench_v1"),
        renderedRequestId,
        {
            kind: "refused",
            code: "operation_effect_receipt_missing",
        },
    );
    expect(reply).toContain("observed result was retained");
    expect(reply).toContain("Do not repeat");
    expect(reply).not.toContain("not performed");
});

test("expiry retains a confirmed effect after a crash instead of labelling its outcome unknown", async () => {
    const f = await seedWorkbench(true);
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const message = await f.t.run(async (ctx) =>
        (
            await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
                .take(64)
        ).find((row) => row.role === "user"),
    );
    assert(message);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "effect-before-crash",
            input: {
                kind: "adjust_framing",
                messageId: message._id,
                expectedRevision: 1,
                content: { scope: "Retained payments framing", questions: [] },
                eventBasis: { kind: "none" },
            },
        },
    );
    await claimFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    await f.t.mutation(internal.framing.applyFromWorkbench, {
        requestId,
        expectedGeneration: 1,
    });
    await f.t.run((ctx) =>
        ctx.db.patch(active.missionId, { deadlineAt: Date.now() - 1 }),
    );
    await f.t.mutation(internal.execution.operations.expire, {
        requestId,
        expectedGeneration: 1,
    });
    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(request?.status).toBe("observed");
    expect(request?.outcome).toEqual(request?.effect?.outcome);
    expect(request?.outcome).toMatchObject({ kind: "success" });
    expect(request?.adoptedAt).toBeUndefined();
    expect(await f.t.run((ctx) => ctx.db.get(active.missionId))).toMatchObject({
        status: "blocked",
        blockCode: "execution_deadline",
        progressKeys: [],
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({
        revision: 2,
        content: { scope: "Retained payments framing" },
    });
});

test("native dispatch persists exact retained reading once and continuation receives the result", async () => {
    const { t, args, captureId, text } = await seedInspectedEvidence();
    vi.stubGlobal(
        "fetch",
        vi.fn(() => {
            throw new Error("Unexpected external I/O");
        }),
    );
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "native-read",
        expectedGeneration: 4,
    });
    const request = {
        missionId,
        expectedGeneration: 4,
        cause: "native-inspection",
        input: {
            kind: "read_in_context" as const,
            reference: documentaryReference({ issuer: "capture", captureId }),
        },
    };
    const requestId = await t.mutation(
        internal.execution.operations.enqueue,
        request,
    );
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "pending",
        actor: "system",
    });
    const outcome = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(outcome.kind).toBe("success");
    if (outcome.kind !== "success")
        throw new Error("Expected retained reading");
    expect(outcome).toMatchObject({ captureId });
    expect(outcome.valueJson).toContain(
        "ServiceNow provides workflow software through its platform.",
    );
    expect(
        await t.mutation(internal.execution.operations.enqueue, request),
    ).toBe(requestId);
    expect(
        await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toEqual(outcome);
    const next = await beginFixtureInvocation(t, {
        missionId,
        expectedGeneration: 4,
        taskKey: "after-reading",
        provenance: "simulation",
    });
    if (next.kind !== "ready") throw new Error("Expected continuation");
    const observed = JSON.parse(next.inputJson).triggeringRequestsAndResults;
    expect(observed).toEqual([
        expect.objectContaining({
            requestId,
            outcome: { kind: "success", captureId },
            historyReference: expect.any(String),
        }),
    ]);
    const { projectMissionHistoryEvent } = await import(
        "@convex/execution/journal"
    );
    const retained = await t.run(async (ctx) => {
        const id = ctx.db.normalizeId(
            "agentExecutionEvents",
            observed[0].historyReference,
        );
        const event = id ? await ctx.db.get(id) : null;
        if (!event) throw new Error("Retained reading observation required");
        return projectMissionHistoryEvent(ctx, event);
    });
    expect(JSON.parse(retained.json).observation.value.outcome).toEqual(
        outcome,
    );
    expect(await t.run((ctx) => ctx.db.get(missionId))).toMatchObject({
        state: {
            kind: "saved_material_inspection_v1",
            inspectedCaptureIds: [captureId],
        },
        obligations: [],
    });
    expect(text).toContain("ServiceNow provides");
});

test("a source refusal after admission is retained and prevents cached result reuse or completion", async () => {
    const { t, args, sourceId, captureId } = await seedInspectedEvidence();
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "revoked-read",
        expectedGeneration: 4,
    });
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 4,
        cause: "inspection",
        input: {
            kind: "read_in_context",
            reference: documentaryReference({ issuer: "capture", captureId }),
        },
    });
    const retained = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(retained).toMatchObject({ kind: "success" });
    const expectRetainedUnchanged = async () => {
        const row = await t.run((ctx) => ctx.db.get(requestId));
        expect(row?.status).toBe("completed");
        expect(row?.outcome).toEqual(retained);
        expect(row?.adoptionRefusalCode).toBeUndefined();
    };
    let storedBytes: Blob | undefined;
    await t.run(async (ctx) => {
        const capture = await ctx.db.get(captureId);
        if (!capture?.storageId) throw new Error("Missing fixture capture");
        storedBytes = (await ctx.storage.get(capture.storageId)) ?? undefined;
        if (!storedBytes) throw new Error("Missing fixture capture bytes");
        await ctx.storage.delete(capture.storageId);
    });
    expect(
        await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "capture_identity_conflict" });
    await expectRetainedUnchanged();
    await t.run(async (ctx) => {
        if (!storedBytes) throw new Error("Missing fixture capture bytes");
        const storageId = await ctx.storage.store(storedBytes);
        await ctx.db.patch(captureId, { storageId });
    });
    await rejectInspectedSource(t, args.corpusRevisionId, sourceId);
    expect(
        await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "source_not_approved" });
    await expectRetainedUnchanged();
    const invocation = await beginFixtureInvocation(t, {
        missionId,
        expectedGeneration: 4,
        taskKey: "complete-revoked",
        provenance: "simulation",
    });
    if (invocation.kind !== "ready") throw new Error("Expected invocation");
    expect(
        await t.mutation(internal.execution.invocations.finish, {
            invocationId: invocation.invocationId,
            expectedGeneration: 4,
            response: { kind: "complete", captureIds: [captureId] },
        }),
    ).toMatchObject({ kind: "blocked", code: "source_not_approved" });
});

test("an observed passage reference distinguishes a changed capture from a rejected source at dispatch", async () => {
    const { t, args, sourceId, captureId } = await seedInspectedEvidence();
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "observed-identity",
        expectedGeneration: 4,
    });
    const searchRequestId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "search-identity",
            input: {
                kind: "search_available_material",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId,
                }),
                query: "workflow",
            },
        },
    );
    const searchOutcome = await dispatchFixtureOperation(t, {
        requestId: searchRequestId,
        expectedGeneration: 4,
    });
    expect(searchOutcome.kind).toBe("success");
    if (searchOutcome.kind !== "success")
        throw new Error("Expected search passage");
    const searchValue = JSON.parse(searchOutcome.valueJson);
    const passageReference: string = searchValue.passages[0].reference;
    const originalContentHash: string = searchValue.contentHash;
    const replaceCaptureHash = async (contentHash: string) => {
        await t.run(async (ctx) => {
            await ctx.db.patch(captureId, { contentHash });
            for (const state of await ctx.db
                .query("sourceSearchCaptures")
                .collect())
                if (state.captureId === captureId)
                    await ctx.db.patch(state._id, { contentHash });
        });
    };
    const changedReadId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "read-changed-identity",
            input: { kind: "read_in_context", reference: passageReference },
        },
    );
    await replaceCaptureHash("changed-capture-hash");
    expect(
        await dispatchFixtureOperation(t, {
            requestId: changedReadId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "capture_identity_conflict" });
    await replaceCaptureHash(originalContentHash);
    const rejectedSearchId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "search-rejected",
            input: {
                kind: "search_available_material",
                reference: passageReference,
                query: "workflow",
            },
        },
    );
    await rejectInspectedSource(t, args.corpusRevisionId, sourceId);
    await replaceCaptureHash("rejected-and-changed-hash");
    expect(
        await dispatchFixtureOperation(t, {
            requestId: rejectedSearchId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "source_not_approved" });
});

test("a framing capture reference still resolves after its source is rejected", async () => {
    const f = await seedFramingDateCapture();
    expect(await f.settle(shownPublicationDate())).toMatchObject({
        kind: "success",
    });
    await f.t.run(async (ctx) => {
        const corpusRevisionId = f.capture.corpusRevisionId;
        const decisionId = await ctx.db.insert("sourceDecisions", {
            runId: f.runId,
            corpusRevisionId,
            sourceId: f.source._id,
            decisionKey: "framing-rejected-source",
            decision: "rejected",
            occurredAt: Date.now(),
        });
        await upsertSourceReviewItem(ctx, {
            runId: f.runId,
            corpusRevisionId,
            sourceId: f.source._id,
            decision: "rejected",
            sourceCreatedAt: f.source._creationTime,
            latestDecisionId: decisionId,
            decisionOccurredAt: Date.now(),
        });
    });
    const turn = await f.t.run((ctx) => ctx.db.get(f.active.turnId));
    assert(turn);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.active.missionId,
            expectedGeneration: 1,
            cause: "framing-read-rejected-source",
            input: {
                kind: "read_in_context",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: f.capture._id,
                    conversationCause: {
                        messageId: f.message._id,
                        instructionVersion: turn.instructionVersion,
                    },
                }),
            },
        },
    );
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toMatchObject({ kind: "success" });
    if (outcome.kind !== "success")
        throw new Error("Expected framing capture read");
    expect(outcome.valueJson).toContain("independent oversight");
});

test("every mixed batch request has a persisted outcome and later dispatch rechecks generation", async () => {
    const { t, args, sourceId, captureId } = await seedInspectedEvidence();
    const reference = documentaryReference({ issuer: "capture", captureId });
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "mixed-batch",
        expectedGeneration: 4,
    });
    const piLease = await claimFixturePiLease(t, missionId, 4);
    const invocation = await beginFixtureInvocation(t, {
        missionId,
        expectedGeneration: 4,
        taskKey: "batch",
        provenance: "simulation",
    });
    if (invocation.kind !== "ready") throw new Error("Expected invocation");
    const result = await t.mutation(internal.execution.invocations.finish, {
        invocationId: invocation.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "read",
                    name: "read_in_context",
                    inputJson: JSON.stringify({ reference }),
                },
                {
                    callId: "shadowed-discriminator",
                    name: "read_in_context",
                    inputJson: JSON.stringify({
                        kind: "consult_mission_state",
                        sourceId,
                        passageOrder: 0,
                    }),
                },
                {
                    callId: "consult",
                    name: "consult_mission_state",
                    inputJson: "{}",
                },
            ],
        },
    });
    const [readId, invalidId, consultId] = result.requestIds;
    if (!readId || !invalidId || !consultId)
        throw new Error("Expected all persisted batch requests");
    expect(await t.run((ctx) => ctx.db.get(invalidId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "invalid_operation_input" },
    });
    expect(
        await dispatchFixtureOperation(t, {
            piLease,
            requestId: readId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    await t.run((ctx) => ctx.db.patch(args.runId, { executionGeneration: 5 }));
    expect(
        await dispatchFixtureOperation(t, {
            piLease,
            requestId: consultId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "stale_execution" });
    expect(await t.run((ctx) => ctx.db.get(readId))).toMatchObject({
        status: "completed",
        outcome: { kind: "success" },
    });
    expect(await t.run((ctx) => ctx.db.get(consultId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "stale_execution" },
    });
});

test("an adoption incident never claims its retained operation was not performed", () => {
    const reply = modelOperationOutcome(
        getAgentDefinition("workbench_v1"),
        renderedRequestId,
        {
            kind: "refused",
            code: "operation_adoption_failed",
        },
    );
    expect(reply).toContain("retained");
    expect(reply).toContain("Do not repeat");
    expect(reply).not.toContain("not performed");
});

test.each(
    registeredAgentDefinitions().map((definition) => ({
        name: `${definition.id}@${definition.version}`,
        definition,
    })),
)("$name does not turn an authority refusal into an assertion of non-execution", ({
    definition,
}) => {
    const diagnostic = modelOperationOutcome(definition, renderedRequestId, {
        kind: "refused",
        code: "stale_execution",
    });
    expect(diagnostic).not.toContain("not performed");
    expect(diagnostic).toContain("recorded state");
    expect(JSON.parse(diagnostic)).toMatchObject({
        kind: "refused",
        code: "stale_execution",
    });
});

test("transactional consultation records its result without scheduling a separate settlement", async () => {
    const { t, missionId } = await seedHistoryMission();
    const expectedGeneration = 1;
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration,
        cause: "local-consult",
        input: { kind: "consult_run_state" },
    });
    const args = {
        requestId,
        expectedGeneration,
        piLease: await claimFixturePiLease(t, missionId, expectedGeneration),
    };
    const result = await t.mutation(
        internal.execution.operations.executeLocal,
        args,
    );
    expect(result).toMatchObject({ kind: "success" });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        outcome: result,
    });
    const retained = await t.run((ctx) => ctx.db.get(requestId));
    expect(retained?.expiryJobId).toBeUndefined();
    expect(retained?.waitEventId).toBeUndefined();
    expect(
        await t.mutation(internal.execution.operations.executeLocal, args),
    ).toEqual(result);
});

test("local history reads settle both a cursor refusal and a corrupt retained pin", async () => {
    const { t, missionId } = await seedHistoryMission();
    const expectedGeneration = 1;
    const piLease = await claimFixturePiLease(t, missionId, expectedGeneration);
    const enqueue = (cursor?: string) =>
        t.mutation(internal.execution.operations.enqueue, {
            missionId,
            expectedGeneration,
            cause: cursor ?? "retained-history",
            input: { kind: "consult_mission_state", cursor },
        });
    const refusedId = await enqueue("invalid-cursor");
    const refusal = await t.mutation(
        internal.execution.operations.executeLocal,
        {
            requestId: refusedId,
            expectedGeneration,
            piLease,
        },
    );
    expect(refusal).toEqual({
        kind: "refused",
        code: "history_cursor_invalid",
    });
    expect(await t.run((ctx) => ctx.db.get(refusedId))).toMatchObject({
        status: "completed",
        outcome: refusal,
    });

    const corruptId = await enqueue();
    await t.run(async (ctx) => {
        const request = await ctx.db.get(corruptId);
        assert(request?.pin?.kind === "history_read" && request.pin.frontier);
        await ctx.db.patch(corruptId, {
            pin: { ...request.pin, frontier: undefined },
        });
    });
    const outcome = await t.mutation(
        internal.execution.operations.executeLocal,
        {
            requestId: corruptId,
            expectedGeneration,
            piLease,
        },
    );
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "operation_execution_failed",
    });
    expect(await t.run((ctx) => ctx.db.get(corruptId))).toMatchObject({
        status: "completed",
        outcome,
    });
    const incidents = await t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_mission_and_kind", (q) =>
                q
                    .eq("missionId", missionId)
                    .eq("kind", "operation_execution_incident"),
            )
            .collect(),
    );
    expect(incidents).toMatchObject([
        {
            requestId: corruptId,
            protectedDiagnostic: { phase: "read_callback" },
        },
    ]);
});

test("local rollback recovery preserves a known failure without marking the operation unknown", async () => {
    const { t, missionId } = await seedHistoryMission();
    const expectedGeneration = 1;
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration,
        cause: "local-rollback",
        input: { kind: "consult_run_state" },
    });
    const args = {
        requestId,
        expectedGeneration,
        piLease: await claimFixturePiLease(t, missionId, expectedGeneration),
    };
    const outcome = await t.mutation(
        internal.execution.operations.settleLocalRollback,
        args,
    );
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "operation_execution_failed",
    });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "completed",
        knownNotDispatched: true,
        outcome,
    });
    expect(
        await t.mutation(
            internal.execution.operations.settleLocalRollback,
            args,
        ),
    ).toEqual(outcome);
});

test("a framing write and its receipt roll back together before failure settlement", async () => {
    const f = await seedWorkbench(true);
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const message = await f.t.run(async (ctx) =>
        (
            await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
                .take(64)
        ).find((row) => row.role === "user"),
    );
    assert(message);
    const piLease = await claimFixturePiLease(f.t, active.missionId, 1);
    const enqueue = (
        cause: string,
        eventBasis: { kind: "analyst"; excerpt: string } | { kind: "none" } = {
            kind: "none",
        },
    ) =>
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause,
            input: {
                kind: "adjust_framing",
                messageId: message._id,
                expectedRevision: 1,
                content: { scope: "Payments workflow", questions: [] },
                eventBasis,
            },
        });
    const refusedId = await enqueue("invalid-framing-excerpt", {
        kind: "analyst",
        excerpt: "This text was never in the active instruction.",
    });
    const refusal = await f.t.mutation(
        internal.execution.operations.executeLocal,
        {
            requestId: refusedId,
            expectedGeneration: 1,
            piLease,
        },
    );
    expect(refusal).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
    });
    expect(await f.t.run((ctx) => ctx.db.get(refusedId))).toMatchObject({
        status: "completed",
        outcome: refusal,
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
    const requestId = await enqueue("rolled-back-framing");
    const args = { requestId, expectedGeneration: 1, piLease };
    await expect(
        f.t.run(async (ctx) => {
            const outcome = await ctx.runMutation(
                internal.execution.operations.executeLocal,
                args,
            );
            expect(outcome).toMatchObject({ kind: "success" });
            expect(await ctx.db.get(requestId)).toMatchObject({
                status: "completed",
                effect: { outcome },
                outcome,
            });
            throw new Error("abort after effect and receipt");
        }),
    ).rejects.toThrow("abort after effect and receipt");
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
    const rolledBack = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(rolledBack?.status).toBe("pending");
    expect(rolledBack?.effect).toBeUndefined();
    expect(
        await f.t.mutation(
            internal.execution.operations.settleLocalRollback,
            args,
        ),
    ).toEqual({
        kind: "unavailable",
        code: "operation_execution_failed",
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
});

test("rejects internal and cross-domain error codes at operation admission and pin revalidation boundaries", async () => {
    const f = await seedHistoryMission();
    const operation = commonOperations.consult_run_state;
    const countRequests = () =>
        f.t.run((ctx) =>
            ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .collect()
                .then((rows) => rows.length),
        );
    const initialCount = await countRequests();

    // 1. Internal code thrown during operation.pin at admission must rethrow with its code and persist no request.
    vi.spyOn(operation, "pin").mockRejectedValueOnce(
        executionError("mission_unavailable"),
    );
    const internalErr = await f.t
        .mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "internal-pin-failure",
            input: { kind: "consult_run_state" },
        })
        .catch((error: unknown) => error);
    expect(executionFailureCode(internalErr)).toBe("mission_unavailable");
    expect(await countRequests()).toBe(initialCount);

    // 2. Cross-domain refusal code thrown OR returned by operation.pin must not be admitted as a model refusal.
    vi.spyOn(operation, "pin").mockRejectedValueOnce(
        executionError("framing_read_only"),
    );
    const crossDomainThrow = await f.t
        .mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "cross-domain-pin-throw",
            input: { kind: "consult_run_state" },
        })
        .catch((error: unknown) => error);
    expect(executionFailureCode(crossDomainThrow)).toBe("framing_read_only");
    expect(await countRequests()).toBe(initialCount);

    vi.spyOn(operation, "pin").mockResolvedValueOnce({
        kind: "unavailable",
        code: "framing_read_only",
    });
    const crossDomainReturn = await f.t
        .mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "cross-domain-pin-return",
            input: { kind: "consult_run_state" },
        })
        .catch((error: unknown) => error);
    expect(executionFailureCode(crossDomainReturn)).toBe(
        "mission_contract_invalid",
    );
    expect(await countRequests()).toBe(initialCount);

    // 3. Internal code thrown during pin revalidation at dispatch claim must rethrow, never persist as an authority refusal.
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "revalidation-internal-failure",
            input: { kind: "consult_run_state" },
        },
    );
    vi.spyOn(operation, "pin").mockRejectedValueOnce(
        executionError("mission_unavailable"),
    );
    const revalErr = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    }).catch((error: unknown) => error);
    expect(executionFailureCode(revalErr)).toBe("mission_unavailable");
    const retained = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(retained?.status).toBe("pending");
    expect(retained?.outcome).toBeUndefined();

    // 4. Invalid input with a non-admitted refusalCode normalizes consistently across admission and dispatch, preserving issues.
    const invalidRequestId = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        return persistOperationRequest(ctx, mission, {
            actor: "agent",
            cause: "invalid-non-admitted-code",
            input: {
                kind: "invalid",
                name: "consult_run_state",
                inputJson: "{}",
                refusalCode: "framing_read_only",
                issues: [{ path: "x", expected: "Provide valid x." }],
            },
        });
    });
    const invalidOutcome = await dispatchFixtureOperation(f.t, {
        requestId: invalidRequestId,
        expectedGeneration: 1,
    });
    expect(invalidOutcome).toEqual({
        kind: "refused",
        code: "invalid_operation_input",
        issues: [{ path: "x", expected: "Provide valid x." }],
    });

    // 5. Blocked mission with a non-admitted legacy blockCode refuses late settlement as mission_blocked without rolling back observation.
    await claimFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, {
            status: "blocked",
            blockCode: "legacy_unadmitted_block_code",
        }),
    );
    const lateOutcome = await f.t.mutation(
        internal.execution.operations.recordResult,
        {
            requestId,
            expectedGeneration: 1,
            outcome: { kind: "success", valueJson: "{}" },
        },
    );
    expect(lateOutcome).toEqual({
        kind: "refused",
        code: "mission_blocked",
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "observed",
    });
});

test("recordResult rejects uncatalogued, internal and cross-domain refusal codes without persisting them", async () => {
    for (const [index, code] of [
        "definitely_not_a_code",
        "mission_unavailable",
        "framing_read_only",
    ].entries()) {
        const f = await seedHistoryMission();
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 1,
                cause: `bad-code-${index}-${code}`,
                input: { kind: "consult_run_state" },
            },
        );
        await claimFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        });
        const error = await f.t
            .mutation(internal.execution.operations.recordResult, {
                requestId,
                expectedGeneration: 1,
                outcome: { kind: "refused", code },
            })
            .catch((caught: unknown) => caught);
        expect(executionFailureCode(error), code).toBe(
            "operation_contract_invalid",
        );
        const retained = await f.t.run((ctx) => ctx.db.get(requestId));
        expect(retained?.outcome, code).toBeUndefined();
        expect(retained?.adoptionRefusalCode, code).toBeUndefined();
        expect(retained?.status, code).toBe("running");
    }
});

test("validateOutcome returning a non-admitted code becomes operation_adoption_failed instead of leaking the raw code", async () => {
    const f = await seedHistoryMission();
    const operation = commonOperations.consult_run_state;
    vi.spyOn(operation, "validateOutcome").mockImplementation(async () => ({
        kind: "refused",
        code: "framing_read_only",
    }));
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "validate-outcome-bad-code",
            input: { kind: "consult_run_state" },
        },
    );
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toEqual({
        kind: "refused",
        code: "operation_adoption_failed",
    });
    const retained = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(retained?.adoptionRefusalCode).toBe("operation_adoption_failed");
    expect(retained?.status).toBe("completed");
    expect(JSON.stringify(retained)).not.toContain("framing_read_only");
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        blockCode: "operation_adoption_failed",
    });
});
