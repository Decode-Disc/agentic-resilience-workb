import { api, internal } from "@convex/_generated/api";
import { initializeSources } from "@convex/domain/sources";
import { readPreparationLimits } from "@convex/domain/sourcePreparationAuthority";
import {
    currentVersions,
    registeredAuthorityKeys,
} from "@convex/execution/agentAuthorityCatalog";
import { RESOURCE_POLICY_VERSION } from "@convex/resourcePolicy";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";
import { seedWorkbench } from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test("the registry binds exactly one version per definition", () => {
    expect(registeredAuthorityKeys().size).toBe(
        Object.keys(currentVersions).length,
    );
});

test("material status stays readable for a retired Sources mission pin", async () => {
    const { t, args, captureId } = await seedInspectedEvidence();
    const preparationId = await t.run(async (ctx) => {
        const run = await ctx.db.get(args.runId);
        assert(run?.sourcePreparationId);
        assert(run.activeCorpusRevisionId);
        await ctx.db.patch(args.runId, {
            sourcesProtocol: "sources_mission_v1",
            lifecycleState: "discovering_sources",
        });
        await ctx.db.patch(run.activeCorpusRevisionId, { status: "draft" });
        await ctx.db.patch(run.sourcePreparationId, {
            status: "started",
            executionGeneration: 4,
            deadlineAt: Date.now() + 60_000,
            leaseExpiresAt: Date.now() + 60_000,
        });
        const data = await initializeSources(ctx, run.sourcePreparationId, {
            version: 1,
            maxNeeds: 12,
            initialSearches: 4,
            complementSearches: 3,
            acquisitions: 10,
            controls: 20,
        });
        await ctx.db.patch(run.sourcePreparationId, {
            sourcesMission: { ...data, captureIds: [captureId] },
        });
        return run.sourcePreparationId;
    });
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        expectedGeneration: 4,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: "retired-material-status",
    });
    await t.run((ctx) => ctx.db.patch(missionId, { definitionVersion: 5 }));
    const status = await t.query(internal.sourcesMission.materialStatus, {
        missionId,
        expectedGeneration: 4,
        sourceId: args.sourceId,
    });
    expect(status).not.toBeNull();
    expect(status).not.toHaveProperty("observedDestinations");
});

test("confirmation and the first turn use the named current Workbench binding", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        null,
    );
    const conversation = await t.run((ctx) =>
        ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .unique(),
    );
    expect(conversation).toMatchObject({
        definitionId: "workbench_v1",
        definitionVersion: currentVersions.workbench_v1,
    });
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "current-binding",
        delivery: "queue",
        text: "Scope the research question.",
    });
    const turnId = await t.mutation(
        internal.execution.conversations.claimTurn,
        { runId },
    );
    assert(turnId);
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId,
        requestKey: "current-binding",
        expectedGeneration: 1,
        conversationTurnId: turnId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
    });
    expect(await t.run((ctx) => ctx.db.get(missionId))).toMatchObject({
        definitionId: "workbench_v1",
        definitionVersion: currentVersions.workbench_v1,
        objectiveKey: `workbench:${turnId}`,
    });
});

test.each([
    "request",
    "objective",
] as const)("%s replay returns the completed mission with its retained pin", async (replay) => {
    const { t, args, visitorId } = await seedInspectedEvidence();
    const input = {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1" as const,
        requestKey: "inspect-material",
        expectedGeneration: args.executionGeneration,
    };
    const missionId = await t.run((ctx) =>
        ctx.db.insert("agentMissions", {
            runId: args.runId,
            ownerVisitorId: visitorId,
            definitionId: input.definitionId,
            definitionVersion: currentVersions.saved_material_inspection_v1,
            protocolVersion: 3,
            executionScope: "research",
            executionRuntime: "pi-durable",
            generationBackend: { id: "pi-durable", version: 1 },
            resourcePolicy: RESOURCE_POLICY_VERSION,
            scope: {
                kind: input.definitionId,
                corpusRevisionId: args.corpusRevisionId,
            },
            state: { kind: input.definitionId, inspectedCaptureIds: [] },
            requestKey: input.requestKey,
            objectiveKey: `saved-material:${args.corpusRevisionId}`,
            generation: args.executionGeneration,
            status: "completed",
            deadlineAt: Date.now() - 1,
            modelLimits: readPreparationLimits(undefined),
            noProgressTurns: 0,
            progressKeys: [],
            workingNotes: "",
            obligations: [],
            nextEventSequence: 1,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        }),
    );
    const snapshot = () =>
        t.run(async (ctx) => ({
            missions: await ctx.db.query("agentMissions").collect(),
            events: await ctx.db.query("agentExecutionEvents").collect(),
            run: await ctx.db.get(args.runId),
            calls: await ctx.db.query("providerCalls").collect(),
            scheduled: await ctx.db.system
                .query("_scheduled_functions")
                .collect(),
        }));
    const before = await snapshot();
    expect(before.missions).toEqual([
        expect.objectContaining({
            _id: missionId,
            definitionVersion: currentVersions.saved_material_inspection_v1,
            status: "completed",
        }),
    ]);
    const requestKey =
        replay === "request" ? input.requestKey : "reuse-material";
    await expect(
        t.mutation(internal.execution.missions.start, { ...input, requestKey }),
    ).resolves.toBe(missionId);
    expect(await snapshot()).toEqual(before);
});

test.each([
    {
        defect: "missing",
        definitionId: "workbench_v1",
        definitionVersion: undefined,
    },
    {
        defect: "mismatched",
        definitionId: "conversation_validation_v1",
        definitionVersion: currentVersions.saved_material_inspection_v1,
    },
    { defect: "unknown", definitionId: "workbench_v1", definitionVersion: 999 },
] as const)("a $defect Workbench pin refuses both direct and queued turn admission", async (pin) => {
    const { t, client, runId } = await seedWorkbench();
    const messageId = await client.mutation(
        api.execution.conversations.submit,
        {
            runId,
            requestKey: "keep-queued",
            delivery: "queue",
            text: "Preserve the analyst's question.",
        },
    );
    const { conversationId, queuedCount, firstMessageId } = await t.run(
        async (ctx) => {
            const conversation = await ctx.db
                .query("agentConversations")
                .withIndex("by_run", (q) => q.eq("runId", runId))
                .unique();
            assert(conversation);
            await ctx.db.patch(conversation._id, {
                definitionId: pin.definitionId,
                definitionVersion: pin.definitionVersion,
            });
            const first = await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_run_and_status", (q) =>
                    q.eq("runId", runId).eq("status", "queued"),
                )
                .first();
            assert(first);
            return {
                conversationId: conversation._id,
                queuedCount: conversation.queuedCount,
                firstMessageId: first._id,
            };
        },
    );
    await expect(
        t.mutation(internal.execution.conversations.startTurn, {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        }),
    ).rejects.toThrow("definition_version_conflict");
    await t.mutation(internal.execution.conversations.pumpWorkbench, { runId });
    const state = await t.run(async (ctx) => ({
        conversation: await ctx.db.get(conversationId),
        message: await ctx.db.get(messageId),
        turns: await ctx.db.query("agentConversationTurns").collect(),
        missions: await ctx.db.query("agentMissions").collect(),
        receipts: await ctx.db.query("providerCalls").collect(),
    }));
    expect(state).toMatchObject({
        conversation: {
            queuedCount,
            queuePaused: true,
            admissionFailure: {
                code: "definition_version_conflict",
                messageId: firstMessageId,
            },
        },
        message: { status: "queued" },
        turns: [],
        missions: [],
        receipts: [],
    });
});

test("a Workbench conversation pinned to retired version 13 refuses to resume", async () => {
    const { t, runId } = await seedWorkbench(
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        14,
    );
    await t.run(async (ctx) => {
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .unique();
        assert(conversation);
        await ctx.db.patch(conversation._id, { definitionVersion: 13 });
        for (const mission of await ctx.db
            .query("agentMissions")
            .filter((q) => q.eq(q.field("runId"), runId))
            .collect())
            if (mission.definitionId === "workbench_v1")
                await ctx.db.patch(mission._id, { definitionVersion: 13 });
    });
    await expect(
        t.mutation(internal.execution.conversations.startTurn, {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        }),
    ).rejects.toThrow("definition_version_conflict");
});
