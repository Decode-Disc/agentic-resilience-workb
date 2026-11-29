import { api, internal } from "@convex/_generated/api";
import { recordContextObservation } from "@convex/execution/journal";
import { suspendInterruptedResearch } from "@convex/execution/researchControl";
import { workflow } from "@convex/workflow";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import workflowTest from "@/__tests__/convex/workflows/workflow-test-register.js";
import {
    observations,
    program,
    response,
} from "@/__tests__/setup/native-state-observations";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";
import {
    activateSourcesMission,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";
import { seedWorkbench } from "@/__tests__/setup/workbench";

// Research starts run through the Sources mission; there is no corpus-approval fallback.
beforeEach(() => activateSourcesMission());

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

test.each([
    "started",
    "research_pause_requested",
    "research_pause_cancelled",
])("public research transition records its ordered observation: %s", async (event) => {
    const { t, client, runId } = await seedWorkbench(true);
    await client.mutation(api.framing.save, {
        runId,
        expectedRevision: 1,
        requestKey: "saved-program",
        content: program(2),
    });
    await client.mutation(api.framing.startResearch, {
        runId,
        expectedRevision: 2,
        requestKey: "explicit-start",
    });
    if (event !== "started")
        await client.mutation(api.execution.researchControl.pause, {
            runId,
            expectedGeneration: 1,
        });
    if (event === "research_pause_cancelled")
        await client.mutation(api.execution.researchControl.resume, {
            runId,
            expectedGeneration: 1,
        });
    const events = await observations(t, runId);
    expect(events.find((row) => row.value?.event === event)).toMatchObject({
        contextObservation: { topic: "research" },
        actor: { type: "visitor" },
    });
    expect(events.map((row) => row.nativeInputSequence)).toEqual(
        [...new Set(events.map((row) => row.nativeInputSequence))].sort(
            (a, b) => (a ?? 0) - (b ?? 0),
        ),
    );
});

test("a source exclusion retains the decision as an internal documentary observation", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    await f.t.withIdentity({ subject: f.userId }).mutation(api.sources.decide, {
        runId: f.runId,
        corpusRevisionId: f.corpusRevisionId,
        sourceId: f.sourceId,
        decision: "rejected",
        decisionKey: "exclude-from-analysis",
    });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.decision === "rejected",
        ),
    ).toMatchObject({
        contextObservation: { topic: "documentary" },
        value: { sourceId: f.sourceId, corpusRevisionId: f.corpusRevisionId },
    });
});

test("an incomplete Sources handoff retains its outcome and unfinished obligations as an observation", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    await f.t.run((ctx) => ctx.db.patch(f.missionId, { status: "blocked" }));
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.deadlineAt);
    vi.setSystemTime(preparation.deadlineAt + 1);
    await f.t.mutation(internal.sourcesMission.finish, {
        preparationId: f.preparationId,
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.event === "sources_prepared",
        ),
    ).toMatchObject({
        contextObservation: { topic: "documentary" },
        value: {
            outcome: "blocked",
            material: {
                outcome: "blocked",
                needs: expect.arrayContaining([
                    expect.objectContaining({
                        unfinished: expect.arrayContaining([
                            expect.any(String),
                        ]),
                    }),
                ]),
            },
        },
    });
});

test("a research interruption retains its system origin and reason for the next conversation", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
        });
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        await suspendInterruptedResearch(ctx, mission);
    });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.event === "research_interrupted",
        ),
    ).toMatchObject({
        actor: { type: "system" },
        contextObservation: { topic: "research" },
        value: { pauseReason: "execution_interrupted" },
    });
});

test("a deferred request records transmission and adds the same need to current Sources state", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    const client = f.t.withIdentity({ subject: f.userId });
    const framingId = await f.t.run(async (ctx) => {
        const id = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: program(2),
            contentHash: "fixture",
            requestKey: "fixed-program",
            origin: "analyst",
            createdAt: Date.now(),
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            fixedFramingRevisionId: id,
            currentFramingRevisionId: id,
        });
        return id;
    });
    const messageId = await client.mutation(
        api.execution.conversations.submit,
        {
            runId: f.runId,
            requestKey: "documentary-request",
            text: "Inspect contractual termination rights.",
            delivery: "queue",
        },
    );
    await f.t.run(async (ctx) => {
        const requestId = await ctx.db.insert("agentOperationRequests", {
            runId: f.runId,
            actor: "agent",
            cause: "retained-transmission",
            input: {
                kind: "transmit_source_request",
                messageId,
                interpretedNeed: "Inspect contractual termination rights.",
            },
            operationVersion: 1,
            expectedGeneration: 4,
            logicalKey: "retained-transmission",
            status: "completed",
            createdAt: Date.now(),
        });
        await ctx.db.insert("workbenchInstructions", {
            runId: f.runId,
            framingRevisionId: framingId,
            requestId,
            messageId,
            interpretedNeed: "Inspect contractual termination rights.",
            status: "waiting",
            outcome: "Waiting for transmission",
            createdAt: Date.now(),
        });
    });
    await f.t.mutation(internal.workbench.processInstructions, {
        runId: f.runId,
    });
    const state = await f.t.query(internal.execution.context.build, {
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    assert(state.kind === "ready");
    expect(
        JSON.parse(state.inputJson).activeWork.needs.some(
            (need: { information: string }) =>
                need.information === "Inspect contractual termination rights.",
        ),
    ).toBe(true);
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.status === "transmitted",
        ),
    ).toMatchObject({
        contextObservation: { topic: "analyst_request" },
        value: {
            messageId,
            interpretedNeed: "Inspect contractual termination rights.",
        },
    });
});

test("a retained conversation receives one truthful current-state anchor without fabricated historical actions", async () => {
    const requests: Array<{
        messages: Array<{ role: string; content: string }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return response("The current scope remains a research question.");
        }),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await client.mutation(api.framing.save, {
        runId,
        expectedRevision: 1,
        requestKey: "program",
        content: program(2),
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    await t.run(async (ctx) => {
        const session = await ctx.db.query("piSessions").first();
        assert(session);
        await ctx.db.patch(session._id, {
            observationSequence: undefined,
            observationEntry: undefined,
        });
    });
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "after-upgrade",
        text: "Explain what is saved now.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(requests).toHaveLength(2);
    const anchors = requests[1]?.messages.filter(
        (message) =>
            message.content.startsWith("Application observation") &&
            message.content.includes('"topic":"current_state"'),
    );
    expect(anchors).toHaveLength(1);
    expect(anchors?.[0]?.content).toContain('"historicalSequenceUnknown":true');
    expect(anchors?.[0]?.content).toContain('"revision":2');
});

test("an analyst sufficiency decision retains its actual decision and reason", async () => {
    const f = await seedWorkbench(true);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "program",
        content: program(2),
    });
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "start",
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            lifecycleState: "awaiting_evidence_sufficiency_review",
            executionStatus: "paused",
            pauseReason: "evidence_sufficiency_review",
        }),
    );
    await f.client.mutation(api.evidenceSufficiency.decide, {
        runId: f.runId,
        decision: {
            kind: "complete_insufficient",
            decisionKey: "insufficient-decision",
            reason: "The available documents do not establish this claim.",
        },
    });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.decision === "complete_insufficient",
        ),
    ).toMatchObject({
        actor: { type: "visitor" },
        contextObservation: { topic: "analyst_decision" },
        value: {
            reason: "The available documents do not establish this claim.",
        },
    });
});

test("corpus approval retains a decision observation and its frozen revision", async () => {
    vi.useFakeTimers();
    const f = await seedInspectedEvidence();
    workflowTest.register(f.t);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.corpusRevisionId, {
            status: "draft",
            approvedAt: undefined,
            approvedByVisitorId: undefined,
        });
        const run = await ctx.db.get(f.runId);
        assert(run?.sourcePreparationId);
        await ctx.db.patch(run.sourcePreparationId, {
            status: "complete",
            completedAt: Date.now(),
            leaseExpiresAt: 0,
        });
        await ctx.db.patch(f.runId, {
            lifecycleState: "awaiting_source_review",
            executionStatus: "paused",
            pauseReason: "source_review",
        });
    });
    const proposal = await f.t.run(async (ctx) => {
        const rev = await ctx.db.get(f.corpusRevisionId);
        assert(rev?.sourceSelectionProposalId);
        return ctx.db.get(rev.sourceSelectionProposalId);
    });
    assert(proposal);
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.sourceSelectionProposals.approveProposedCorpus, {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            proposalId: proposal._id,
            proposalVersion: proposal.version,
            decisionKey: "approve-documented-corpus",
        });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.event === "corpus_approved",
        ),
    ).toMatchObject({
        actor: { type: "visitor" },
        contextObservation: { topic: "analyst_decision" },
        value: { corpusRevisionId: f.corpusRevisionId, decision: "approved" },
    });
});

test("a native agent can recover an exact application observation by its immutable history reference", async () => {
    const f = await seedWorkbench(true);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "changed-program",
        content: program(2),
    });
    const event = (await observations(f.t, f.runId)).find(
        (row) => row.contextObservation?.topic === "framing",
    );
    assert(event);
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(active);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "recover-saved-change",
            input: { kind: "consult_mission_state", reference: event._id },
        },
    );
    const result = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(result.kind).toBe("success");
    assert(result.kind === "success");
    const restored = JSON.parse(result.valueJson)
        .history.entries.map((entry: { content: string }) => entry.content)
        .join("");
    expect(JSON.parse(restored)).toMatchObject({
        observation: {
            state: "complete",
            value: { revision: 2, origin: "analyst", content: program(2) },
        },
    });
});

test("a refused control is in the actual native request after the older admitted message before provider I/O", async () => {
    const requests: Array<{
        messages: Array<{ role: string; content: string }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return response("Research has not started.");
        }),
    );
    const f = await seedWorkbench(false, nativePiFixtureRoute);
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
    const receipt = await f.client.mutation(api.workbench.command, {
        runId: f.runId,
        requestKey: "pause-before-first-request",
        command: "/pause",
        expectedGeneration: 1,
    });
    expect(receipt.outcome).toBe("refused");
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        turnId: active.turnId,
        requestKey: "steer-after-control",
        text: "Explain why this control was refused.",
        delivery: "steer",
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(requests).toHaveLength(1);
    const messages = requests[0]?.messages ?? [];
    const analyst = messages.findIndex(
        (message) => message.role === "user" && message.content !== "/pause",
    );
    const command = messages.findIndex(
        (message) => message.role === "user" && message.content === "/pause",
    );
    expect(command).toBeGreaterThan(analyst);
    expect(
        messages.findIndex(
            (message) =>
                message.role === "user" &&
                message.content === "Explain why this control was refused.",
        ),
    ).toBeGreaterThan(command);
    expect(
        messages.some(
            (message) =>
                message.role === "assistant" &&
                message.content === receipt.text,
        ),
    ).toBe(true);
});

test("public cancellation retains a confirmed terminal observation", async () => {
    const f = await seedWorkbench(true);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "program",
        content: program(2),
    });
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "start",
    });
    await f.client.mutation(api.workflowControls.cancel, { runId: f.runId });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.event === "research_cancelled",
        ),
    ).toMatchObject({
        contextObservation: { topic: "research" },
        value: { status: "cancelled" },
    });
});

test("the retained source-review checkpoint records its analyst decision", async () => {
    const f = await seedWorkbench(true);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "program",
        content: program(2),
    });
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "start",
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            lifecycleState: "awaiting_source_review",
            executionStatus: "paused",
            pauseReason: "source_review",
        }),
    );
    await f.client.mutation(api.workflowControls.approveCheckpoint, {
        runId: f.runId,
        checkpoint: "source_review",
        decisionKey: "approve-retained-checkpoint",
    });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.event === "checkpoint_approved",
        ),
    ).toMatchObject({
        actor: { type: "visitor" },
        contextObservation: { topic: "analyst_decision" },
        value: { checkpoint: "source_review", decision: "approved" },
    });
});

test("a dossier observation reference cannot expose another dossier through mission consultation", async () => {
    const f = await seedWorkbench(true);
    const foreign = await f.t.run(async (ctx) => {
        const current = await ctx.db.get(f.runId);
        assert(current);
        const { _id, _creationTime, ...fields } = current;
        const runId = await ctx.db.insert("researchRuns", fields);
        return recordContextObservation(ctx, runId, {
            key: "private-change",
            topic: "framing",
            actor: { type: "system" },
            value: { private: "Another dossier's saved state" },
        });
    });
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(active);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "foreign-reference",
            input: { kind: "consult_mission_state", reference: foreign },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "history_reference_unavailable" });
});

test("a retained checkpoint retry records the confirmed recovery state", async () => {
    vi.spyOn(workflow, "restart").mockResolvedValue(undefined);
    const f = await seedWorkbench(true);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "program",
        content: program(2),
    });
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "start",
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            executionStatus: "failed",
            pauseReason: "source_review",
            lifecycleState: "awaiting_source_review",
        }),
    );
    await f.client.mutation(api.workflowControls.retry, { runId: f.runId });
    expect(
        (await observations(f.t, f.runId)).find(
            (row) => row.value?.event === "research_retried",
        ),
    ).toMatchObject({
        contextObservation: { topic: "research" },
        actor: { type: "visitor" },
        value: { status: "paused", pauseReason: "source_review" },
    });
});

test("new research observations retain structured stop facts without changing historical observations", async () => {
    const { seedResearchStateScenario } = await import(
        "@/__tests__/setup/research-state"
    );
    const { recordResearchObservation } = await import(
        "@convex/execution/researchControl"
    );
    const f = await seedResearchStateScenario({
        outcome: "partial",
        blockCode: "invalid_output",
        historicalTimeLimitNote: true,
        retainedDocumentCount: 1,
        capturedDocumentCount: 1,
    });
    const before = await f.t.run((ctx) => ctx.db.get(f.observationId));
    await f.t.run((ctx) =>
        recordResearchObservation(ctx, f.runId, "state_inspected"),
    );
    const observed = (await observations(f.t, f.runId)).find(
        (row) => row.value?.event === "state_inspected",
    );
    expect(observed).toMatchObject({
        value: {
            status: "idle",
            sources: {
                outcome: "partial",
                executionStop: { blockCode: "invalid_output" },
            },
            summary: expect.stringContaining(
                "model response could not be used",
            ),
        },
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.observationId))).toEqual(before);
});
