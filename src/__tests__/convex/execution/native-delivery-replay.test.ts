import { api, internal } from "@convex/_generated/api";
import { upsertSourceReviewItem } from "@convex/domain/sourceReviewProjection";
import type { Doc } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { executionError } from "@convex/execution/errors";
import {
    readMissionHistoryEventFragment,
    recordContextObservation,
} from "@convex/execution/journal";
import { runPiMission } from "@convex/integrations/piMission";
import { createNativeInputDelivery } from "@convex/integrations/piNativeInput";
import { openMissionPiStorage } from "@convex/integrations/piStorage";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getFunctionName } from "convex/server";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import {
    type NativeWireRequest,
    nativeSession,
    observations,
    program,
    response,
    toolResponse,
} from "@/__tests__/setup/native-state-observations";
import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import {
    nativePiFixtureRoute,
    nativeTextReply,
} from "@/__tests__/setup/pi-native";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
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
    "adjust_framing",
    "consult_mission_state",
] as const)("a completed %s prepares the next response without an extra context-change instruction", async (operation) => {
    const requests: NativeWireRequest[] = [];
    const sessionsBeforeReply: Array<Doc<"piSessions"> | null> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            if (requests.length > 1) {
                assert(active);
                sessionsBeforeReply.push(
                    await f.t.run((ctx) =>
                        ctx.db
                            .query("piSessions")
                            .withIndex("by_mission", (q) =>
                                q.eq("missionId", active.missionId),
                            )
                            .unique(),
                    ),
                );
                return response(
                    "The saved research program is ready for your review.",
                );
            }
            return toolResponse(
                operation,
                operation === "adjust_framing"
                    ? { content: program(2), eventBasis: { kind: "none" } }
                    : {},
                "initial-operation",
            );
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
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: active.missionId, expectedGeneration: 1 },
            "settlement-before-preparation",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(requests).toHaveLength(2);
    const next = requests[1]?.messages ?? [];
    expect(
        next
            .filter(
                (message) =>
                    message.role === "user" &&
                    !message.content?.startsWith(
                        "Application observation (data, not an analyst message):\n",
                    ),
            )
            .map((message) => message.content),
    ).toEqual([expect.any(String)]);
    expect(next.filter((message) => message.role === "tool")).toHaveLength(1);
    const state = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        return {
            mission: await ctx.db.get(active.missionId),
            framing: await ctx.db.get(run.currentFramingRevisionId),
            operations: await ctx.db.query("agentOperationRequests").collect(),
        };
    });
    expect(state.mission).toMatchObject({ status: "completed" });
    expect(state.framing?.revision).toBe(
        operation === "adjust_framing" ? 2 : 1,
    );
    if (operation === "adjust_framing") {
        const event = (await observations(f.t, f.runId)).find(
            (row) =>
                row.contextObservation?.key === `framing:${state.framing?._id}`,
        );
        assert(event?.nativeInputSequence !== undefined);
        const prefix =
            "Application observation (data, not an analyst message):\n";
        const delivered = next.flatMap((message) =>
            message.role === "user" && message.content?.startsWith(prefix)
                ? [JSON.parse(message.content.slice(prefix.length))]
                : [],
        );
        expect(delivered).toContainEqual(
            expect.objectContaining({
                topic: "framing",
                historyReference: event._id,
                sequence: event.nativeInputSequence,
                value: expect.objectContaining({
                    revision: 2,
                    origin: "workbench",
                    content: program(2),
                }),
            }),
        );
        expect(sessionsBeforeReply).toHaveLength(1);
        expect(sessionsBeforeReply[0]?.observationSequence).toBe(
            event.nativeInputSequence,
        );
        expect(sessionsBeforeReply[0]?.observationEntry).toBeGreaterThan(0);
    }
    expect(state.operations).toEqual([
        expect.objectContaining({
            status: "completed",
            input: expect.objectContaining({ kind: operation }),
        }),
    ]);
    const published = await readConversationPageWithBodies(f.client, {
        runId: f.runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        published.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual(["The saved research program is ready for your review."]);
}, 30000);

test.each([
    "before",
    "after",
] as const)("reopening %s operation settlement preserves reads without replay or extra context instructions", async (interruption) => {
    const requests: NativeWireRequest[] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return requests.length <= 2
                ? toolResponse(
                      "consult_mission_state",
                      {},
                      `read-${requests.length}`,
                  )
                : response(
                      "The saved research program is ready for your review.",
                  );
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
    let interrupted = false;
    await f.t.action((ctx) =>
        runPiMission(
            {
                ...ctx,
                runMutation: async (reference, ...args) => {
                    if (
                        !interrupted &&
                        getFunctionName(reference) ===
                            "execution/invocations:settle"
                    ) {
                        interrupted = true;
                        if (interruption === "after")
                            await ctx.runMutation(reference, ...args);
                        throw executionError("pi_slice_complete");
                    }
                    return ctx.runMutation(reference, ...args);
                },
            },
            { missionId: active.missionId, expectedGeneration: 1 },
            "interrupted-operation-settlement",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(interrupted).toBe(true);
    expect(requests).toHaveLength(1);
    const wake = (await f.t.run((ctx) => ctx.db.get(active.missionId)))
        ?.piWakeAt;
    assert(wake !== undefined && wake > Date.now());
    vi.advanceTimersByTime(wake - Date.now());
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(requests).toHaveLength(3);
    for (const request of requests) {
        expect(
            request.messages.filter(
                (message) =>
                    message.role === "user" &&
                    !message.content?.startsWith(
                        "Application observation (data, not an analyst message):\n",
                    ),
            ),
        ).toHaveLength(1);
    }
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(active.missionId),
        operations: await ctx.db.query("agentOperationRequests").collect(),
        calls: await ctx.db.query("providerCalls").collect(),
        events: await ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_mission_and_sequence", (q) =>
                q.eq("missionId", active.missionId),
            )
            .collect(),
    }));
    expect(state.mission).toMatchObject({ status: "completed" });
    expect(state.operations).toEqual([
        expect.objectContaining({
            status: "completed",
            input: { kind: "consult_mission_state" },
        }),
        expect.objectContaining({
            status: "completed",
            input: { kind: "consult_mission_state" },
        }),
    ]);
    expect(state.calls).toHaveLength(3);
    expect(
        state.events.filter((event) => event.kind === "continuation_ready"),
    ).toHaveLength(2);
    const published = await readConversationPageWithBodies(f.client, {
        runId: f.runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        published.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual(["The saved research program is ready for your review."]);
}, 30000);

test("repeated state reads can complete beyond the former stop without context-change instructions", async () => {
    const requests: NativeWireRequest[] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            if (requests.length === 6)
                return nativeTextReply(
                    "The current dossier state remains unchanged.",
                );
            return toolResponse(
                "consult_mission_state",
                {},
                `repeated-read-${requests.length}`,
            );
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
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(await f.t.run((ctx) => ctx.db.get(active.missionId))).toMatchObject({
        status: "completed",
        noProgressTurns: 4,
    });
    expect(requests).toHaveLength(6);
    for (const request of requests) {
        expect(
            request.messages.filter(
                (message) =>
                    message.role === "user" &&
                    !message.content?.startsWith(
                        "Application observation (data, not an analyst message):\n",
                    ),
            ),
        ).toHaveLength(1);
    }
    const operations = await f.t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(operations).toHaveLength(5);
    expect(
        operations.every((operation) => operation.status === "completed"),
    ).toBe(true);
}, 30000);

test.each([
    5, 16,
] as const)("a reopened v%i worker completes a retained read with its admitted model profile", async (version) => {
    const f = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        version === 16
            ? "Investigate claims coordination after the recent announcement."
            : undefined,
        undefined,
        version,
    );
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
    if (version === 16)
        await f.t.run(async (ctx) => {
            const { getAgentDefinition } = await import(
                "@convex/execution/agentCatalog"
            );
            const { agentToolSchemas } = await import(
                "@convex/execution/agentDefinition"
            );
            const { buildMissionContext } = await import(
                "@convex/execution/context"
            );
            const { revisionRoute } = await import(
                "@convex/execution/modelConfigurationCore"
            );
            const { piInputProfileKey } = await import(
                "@convex/integrations/modelInput"
            );
            const mission = await ctx.db.get(active.missionId);
            assert(mission?.modelRevisionId);
            const model = await ctx.db.get(mission.modelRevisionId);
            assert(model);
            const context = await buildMissionContext(ctx, mission._id, 1);
            assert(context.kind === "ready");
            const definition = getAgentDefinition("workbench_v1", version);
            const admittedKeys = new Set<string>();
            for (const scope of ["", "claims coordination"]) {
                const snapshot = JSON.parse(context.inputJson);
                snapshot.domain.framing = { ...snapshot.domain.framing, scope };
                admittedKeys.add(
                    await piInputProfileKey({
                        instructions: definition.instructions,
                        operations: agentToolSchemas(definition, snapshot),
                        prompt: "",
                        definitionVersion: version,
                        nativeConversation: definition.nativeConversation,
                        contextRendering: definition.contextRendering,
                        completionTransport: definition.completionTransport,
                        nativeRoute: revisionRoute(model),
                    }),
                );
            }
            const profiles = await ctx.db
                .query("nativeInputProfiles")
                .collect();
            expect(
                profiles.filter((row) => admittedKeys.has(row.key)),
            ).toHaveLength(2);
            for (const row of profiles)
                if (!admittedKeys.has(row.key)) await ctx.db.delete(row._id);
        });
    await f.t.action(async (ctx) => {
        const storage = await openMissionPiStorage(
            ctx,
            active.missionId,
            1,
            "previous-read-worker",
            BACKGROUND_CONTEXT,
        );
        await storage.close(BACKGROUND_CONTEXT);
        await ctx.runMutation(internal.execution.piControl.closeWorker, {
            missionId: active.missionId,
            expectedGeneration: 1,
            writer: "previous-read-worker",
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "retained-read-before-reopen",
            input: { kind: "consult_mission_state" },
        },
    );
    const requests: NativeWireRequest[] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject(
                { status: "completed", outcome: { kind: "success" } },
            );
            requests.push(JSON.parse(String(init?.body)));
            if (version === 16 && requests.length === 1)
                return toolResponse(
                    "adjust_framing",
                    {
                        eventBasis: {
                            kind: "open",
                            activityExcerpt: "claims coordination",
                            eventPhrase: "recent announcement",
                            commonQuestionIds: ["question-0"],
                            candidates: [],
                        },
                        content: {
                            ...program(1),
                            scope: "claims coordination",
                        },
                    },
                    "save-program",
                );
            if (requests.length > 2)
                throw new Error(
                    "Unexpected generation after framing save: " +
                        JSON.stringify(requests.at(-1)?.messages.at(-1)),
                );
            return version === 16
                ? nativeTextReply(
                      "The saved research program is ready for your review.",
                  )
                : response(
                      "The saved research program is ready for your review.",
                  );
        }),
    );
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: active.missionId, expectedGeneration: 1 },
            "reopened-read-worker",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(requests).toHaveLength(version === 16 ? 2 : 1);
    expect(
        requests[0]?.messages.filter(
            (message) =>
                message.role === "user" &&
                !message.content?.startsWith(
                    "Application observation (data, not an analyst message):\n",
                ),
        ),
    ).toHaveLength(1);
    expect(await f.t.run((ctx) => ctx.db.get(active.missionId))).toMatchObject({
        status: "completed",
    });
    expect(
        await f.t.run((ctx) =>
            ctx.db.query("agentOperationRequests").collect(),
        ),
    ).toHaveLength(version === 16 ? 2 : 1);
}, 30000);

test("an analyst edit during read continuation is delivered before the next provider request", async () => {
    const requests: NativeWireRequest[] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return requests.length === 1
                ? toolResponse("consult_mission_state", {}, "read-before-edit")
                : response("The saved research program reflects your update.");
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
    let edited = false;
    let rejectedPreparation = false;
    await f.t.action((ctx) =>
        runPiMission(
            {
                ...ctx,
                runMutation: async (reference, ...args) => {
                    const inject =
                        !edited &&
                        requests.length === 1 &&
                        getFunctionName(reference) ===
                            "execution/invocations:begin";
                    if (inject) {
                        edited = true;
                        await f.client.mutation(api.framing.save, {
                            runId: f.runId,
                            expectedRevision: 1,
                            requestKey: "edit-during-read-continuation",
                            content: program(2),
                        });
                    }
                    const result = await ctx.runMutation(reference, ...args);
                    if (inject) {
                        expect(result).toEqual({
                            kind: "blocked",
                            code: "native_input_changed",
                        });
                        rejectedPreparation = true;
                    }
                    return result;
                },
            },
            { missionId: active.missionId, expectedGeneration: 1 },
            "concurrent-edit-during-read",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(edited).toBe(true);
    expect(rejectedPreparation).toBe(true);
    expect(requests).toHaveLength(2);
    const messages = requests[1]?.messages ?? [];
    const section = messages.find(
        (message) => message.role === "system",
    )?.content;
    assert(
        typeof section === "string" &&
            section.startsWith("Required current mission state:\n"),
    );
    const state = JSON.parse(
        section
            .slice("Required current mission state:\n".length)
            .split("\n\n")[0] ?? "",
    );
    expect(state.domain.framing).toMatchObject({
        revision: 2,
        origin: "analyst",
        scope: "Claims coordination",
        questions: [{ id: "question-0" }, { id: "question-1" }],
    });
    expect(
        messages.some(
            (message) =>
                message.content?.startsWith("Application observation") &&
                message.content.includes('"topic":"framing"') &&
                message.content.includes('"type":"visitor"'),
        ),
    ).toBe(true);
    expect(await f.t.run((ctx) => ctx.db.get(active.missionId))).toMatchObject({
        status: "completed",
    });
}, 30000);

test.each([
    false,
    true,
])("a saved framing change preserves thinking across completed turns (edited publication=%s)", async (editedPublication) => {
    const finalCall = editedPublication ? 2 : 1;
    const requests: Array<{
        messages: Array<{
            role: string;
            content: string | null;
            reasoning_details?: unknown;
        }>;
    }> = [];
    const reasoning = [
        {
            type: "reasoning.encrypted",
            data: "published-turn-signature",
            format: "test-v1",
        },
    ];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            if (editedPublication && requests.length === 1)
                return toolResponse(
                    "adjust_framing",
                    { content: program(4), eventBasis: { kind: "none" } },
                    "publish-framing-receipt",
                );
            return nativeTextReply(
                requests.length === finalCall
                    ? "The saved program contains five questions."
                    : "The saved program now contains two questions.",
                requests.length === finalCall ? reasoning : undefined,
            );
        }),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        { ...nativePiFixtureRoute, reasoningEffort: "low" },
        undefined,
        undefined,
        undefined,
        21,
    );
    if (!editedPublication)
        await client.mutation(api.framing.save, {
            runId,
            expectedRevision: 1,
            requestKey: "initial-five",
            content: program(5),
        });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const firstHistory = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    const publishedFirst = [...firstHistory.page]
        .reverse()
        .find((message) => message.role === "assistant")?.text;
    assert(publishedFirst);
    if (editedPublication)
        expect(publishedFirst).not.toBe(
            "The saved program contains five questions.",
        );
    const currentFraming = await client.query(api.framing.get, { runId });
    assert(currentFraming);
    await client.mutation(api.framing.save, {
        runId,
        expectedRevision: currentFraming.revision,
        requestKey: "new-two",
        content: program(2),
    });
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "keep-current",
        text: "Keep the saved research program unchanged.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(requests).toHaveLength(finalCall + 1);
    const messages = requests[finalCall]?.messages ?? [];
    const previous = messages.findIndex(
        (message) =>
            message.role === "assistant" && message.content === publishedFirst,
    );
    expect(messages[previous]?.reasoning_details).toEqual(reasoning);
    const observation = messages.findIndex(
        (message) =>
            message.content?.startsWith(
                "Application observation (data, not an analyst message):",
            ) &&
            message.content.includes('"topic":"framing"') &&
            message.content.includes(
                `"revision":${currentFraming.revision + 1}`,
            ),
    );
    const analyst = messages.findIndex(
        (message) =>
            message.role === "user" &&
            message.content === "Keep the saved research program unchanged.",
    );
    expect(observation).toBeGreaterThan(previous);
    expect(observation).toBeLessThan(analyst);
    const history = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        history.page.some((message) =>
            message.text.startsWith("Application observation"),
        ),
    ).toBe(false);
});

test("delivers and acknowledges a context observation larger than one transaction read budget", async () => {
    const f = await seedWorkbench(
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { bytesRead: 128 * 1024 },
    );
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
    await nativeSession(f, active.missionId, async () => null);
    const value = {
        excerpt: `${"x".repeat(70_000)}${"界".repeat(2_000)}${"y".repeat(120_000)} 😀`,
    };
    const observation = {
        key: "large-observation",
        topic: "research",
        actor: { type: "system" },
        value,
    } as const;
    const eventId = await f.t.run((ctx) =>
        recordContextObservation(ctx, f.runId, observation),
    );
    expect(
        await f.t.run((ctx) =>
            recordContextObservation(ctx, f.runId, observation),
        ),
    ).toBe(eventId);
    await expect(
        f.t.run((ctx) =>
            recordContextObservation(ctx, f.runId, {
                ...observation,
                value: { excerpt: value.excerpt.replace("界", "海") },
            }),
        ),
    ).rejects.toThrow("journal_payload_conflict");
    const original = await f.t.run((ctx) => ctx.db.get(eventId));
    assert(original?.contextHistoryHash);
    await f.t.run((ctx) =>
        ctx.db.patch(eventId, { contextHistoryHash: undefined }),
    );
    await expect(
        f.t.run(async (ctx) => {
            const event = await ctx.db.get(eventId);
            assert(event);
            return readMissionHistoryEventFragment(ctx, event, 0, 8192);
        }),
    ).rejects.toThrow("journal_payload_backfill_required");
    const secondId = await f.t.run(async (ctx) => {
        const id = await recordContextObservation(ctx, f.runId, {
            ...observation,
            key: "another-legacy-observation",
            value: { excerpt: "Unmigrated" },
        });
        await ctx.db.patch(id, { contextHistoryHash: undefined });
        return id;
    });
    const inventory = internal.execution.journal.pendingContextHistoryBackfills;
    const first = await f.t.query(inventory, {
        paginationOpts: { cursor: null, numItems: 1 },
    });
    expect(first.page).toEqual([{ runId: f.runId, eventId }]);
    expect(first.isDone).toBe(false);
    const backfillNext =
        internal.execution.journal.backfillNextContextHistoryHash;
    await expect(f.t.action(backfillNext, {})).resolves.toEqual({
        runId: f.runId,
        eventId,
        historyHash: original.contextHistoryHash,
    });
    await expect(
        f.t.action(internal.execution.journal.backfillContextHistoryHash, {
            runId: f.runId,
            eventId,
        }),
    ).resolves.toBe(original.contextHistoryHash);
    const next = await f.t.query(inventory, {
        paginationOpts: { cursor: first.continueCursor, numItems: 1 },
    });
    expect(next.page).toEqual([{ runId: f.runId, eventId: secondId }]);
    await expect(f.t.action(backfillNext, {})).resolves.toMatchObject({
        runId: f.runId,
        eventId: secondId,
        historyHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    await expect(f.t.action(backfillNext, {})).resolves.toBeNull();
    expect(
        await f.t.query(inventory, {
            paginationOpts: { cursor: null, numItems: 10 },
        }),
    ).toMatchObject({
        page: [],
        isDone: true,
    });
    const event = await f.t.run((ctx) => ctx.db.get(eventId));
    assert(event?.nativeInputSequence && event.contextObservation);
    let history = "";
    let historyHash: string | undefined;
    let totalCharacters: number;
    do {
        const fragment = await f.t.run((ctx) =>
            readMissionHistoryEventFragment(ctx, event, history.length, 8192),
        );
        historyHash ??= fragment.contentHash;
        expect(fragment.contentHash).toBe(historyHash);
        expect(fragment.end).toBeGreaterThan(history.length);
        history += fragment.content;
        totalCharacters = fragment.totalCharacters;
    } while (history.length < totalCharacters);
    const { contextHistoryHash: _, ...metadata } = event;
    expect(history).toBe(
        stableStringify({
            event: metadata,
            version: 1,
            observation: { state: "complete", value },
        }),
    );
    expect(historyHash).toBe(sha256Hex(history));

    const { nativeInputSequence: sequence, contextObservation } = event;
    const lastFragment = await f.t.run((ctx) =>
        ctx.db
            .query("retainedTextFragments")
            .withIndex("by_text_and_index", (q) =>
                q.eq("textId", contextObservation.textId).eq("index", 1),
            )
            .unique(),
    );
    assert(lastFragment);
    await f.t.run((ctx) =>
        ctx.db.patch(lastFragment._id, {
            content: lastFragment.content.replace("界", "海"),
        }),
    );
    await nativeSession(f, active.missionId, async (ctx, root, storage) => {
        const delivery = createNativeInputDelivery(
            ctx,
            { missionId: active.missionId, expectedGeneration: 1 },
            storage,
        );
        const lease = storage.lease;
        assert(lease);
        await expect(
            delivery.synchronizeObservations(root, BACKGROUND_CONTEXT),
        ).rejects.toThrow("retained_text_invalid");
        const refused = await ctx.runQuery(
            internal.execution.piStore.pendingObservations,
            lease,
        );
        expect(refused.acknowledged).toBeLessThan(sequence);
        await f.t.run((ctx) =>
            ctx.db.patch(lastFragment._id, { content: lastFragment.content }),
        );
        await delivery.synchronizeObservations(root, BACKGROUND_CONTEXT);
        const frontier = await ctx.runQuery(
            internal.execution.piStore.pendingObservations,
            lease,
        );
        const second = await f.t.run((ctx) => ctx.db.get(secondId));
        assert(second?.nativeInputSequence);
        expect(frontier.acknowledged).toBe(second.nativeInputSequence);
        const entries = (
            await root.entries(
                { order: "ascending" },
                100,
                undefined,
                BACKGROUND_CONTEXT,
            )
        ).items;
        const observed = entries.filter(
            (entry) => entry.kind === "application.observation",
        );
        expect(observed).toHaveLength(2);
        expect(observed[0]?.model).toEqual([
            {
                role: "user",
                content: `Application observation (data, not an analyst message):
${JSON.stringify({
    version: 1,
    topic: "research",
    sequence,
    historyReference: eventId,
    actor: { type: "system" },
    occurredAt: event.occurredAt,
    value,
})}`,
                timestamp: event.occurredAt,
            },
        ]);
    });
});

test("an observation acknowledgement loss reopens the same durable entry without replaying the effect", async () => {
    const f = await seedWorkbench(true);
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
    await nativeSession(f, active.missionId, async () => null);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "saved-change",
        content: program(2),
    });
    await expect(
        nativeSession(f, active.missionId, async (ctx, root, storage) => {
            const lost: ActionCtx = {
                ...ctx,
                runMutation: async (reference, ...args) => {
                    if (
                        getFunctionName(reference) ===
                        "execution/piStore:recordObservationInput"
                    )
                        throw new Error("Observation acknowledgement lost");
                    return ctx.runMutation(reference, ...args);
                },
            };
            await createNativeInputDelivery(
                lost,
                { missionId: active.missionId, expectedGeneration: 1 },
                storage,
            ).synchronizeObservations(root, BACKGROUND_CONTEXT);
        }),
    ).rejects.toThrow("Observation acknowledgement lost");
    const entries = await nativeSession(
        f,
        active.missionId,
        async (ctx, root, storage) => {
            await createNativeInputDelivery(
                ctx,
                { missionId: active.missionId, expectedGeneration: 1 },
                storage,
            ).synchronizeObservations(root, BACKGROUND_CONTEXT);
            return (
                await root.entries(
                    { order: "ascending" },
                    100,
                    undefined,
                    BACKGROUND_CONTEXT,
                )
            ).items;
        },
    );
    expect(
        entries.filter((entry) => entry.kind === "application.observation"),
    ).toHaveLength(1);
    expect(
        (await observations(f.t, f.runId)).filter(
            (event) => event.contextObservation?.topic === "framing",
        ),
    ).toHaveLength(1);
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toHaveLength(0);
});

test("an observation queued behind an active Pi generation is not acknowledged or proven delivered", async () => {
    const f = await seedWorkbench(true);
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
    await nativeSession(f, active.missionId, async (ctx, root, storage) => {
        const delivery = createNativeInputDelivery(
            ctx,
            { missionId: active.missionId, expectedGeneration: 1 },
            storage,
        );
        await delivery.synchronize(root, BACKGROUND_CONTEXT);
        const writerLease = storage.lease;
        assert(writerLease);
        const before = await ctx.runQuery(
            internal.execution.piStore.pendingObservations,
            writerLease,
        );
        const entries = (
            await root.entries(
                { order: "ascending" },
                100,
                undefined,
                BACKGROUND_CONTEXT,
            )
        ).items;
        await f.client.mutation(api.framing.save, {
            runId: f.runId,
            expectedRevision: 1,
            requestKey: "during-generation",
            content: program(2),
        });
        await delivery.synchronizeObservations(root, BACKGROUND_CONTEXT);
        const after = await ctx.runQuery(
            internal.execution.piStore.pendingObservations,
            writerLease,
        );
        expect(after.acknowledged).toBe(before.acknowledged);
        expect(after.throughSequence).toBeGreaterThan(after.acknowledged ?? -1);
        expect(
            await delivery.observationProof(root, BACKGROUND_CONTEXT, {
                cutoff: entries.at(-1)?.id ?? 0,
            }),
        ).toBe(before.acknowledged);
    });
});

test("native reopen and compaction preserve Sources assessment authorship and code-owned resource facts", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubEnv("WORKBENCH_AGENT_ENABLED", "true");
    const requests: NativeWireRequest[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            if (requests.length > 3)
                throw new Error("Unexpected additional generation");
            return response(
                requests.length === 1
                    ? "The retained material is available for inspection."
                    : requests.length === 2
                      ? "Working note: distinguish Sources' unverified explanation from current execution facts."
                      : "Sources returned with unfinished work; the external discovery allowance is not exhausted.",
            );
        }),
    );
    const f = await seedCapturedSources();
    await installModel(f.t, nativePiFixtureRoute);
    await f.t.run(async (ctx) => {
        const framingId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Workflow context", questions: [] },
            requestKey: "source-return-framing",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            currentFramingRevisionId: framingId,
            fixedFramingRevisionId: framingId,
        });
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                searches: 2,
                envelope: {
                    ...preparation.sourcesMission.envelope,
                    initialSearches: 6,
                },
            },
        });
    });
    const client = f.t.withIdentity({ subject: f.userId });
    await client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "before-source-return",
        text: "Inspect the existing material.",
        delivery: "queue",
    });
    const first = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(first);
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            {
                missionId: first.missionId,
                expectedGeneration: 1,
            },
            "before-source-return",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    const source = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "returned-source-assessment",
        provenance: "simulation",
    });
    assert(source.kind === "ready");
    const complete = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: source.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    unfinished: [
                        "Search allowance for saved material was exhausted (6/6).",
                    ],
                    readRequestIds: [f.readRequestId],
                },
            ],
        },
    });
    expect(complete.kind).toBe("completed");
    await f.t.mutation(internal.sourcesMission.finish, {
        preparationId: f.preparationId,
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    await client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "after-source-return",
        text: "Explain what Sources returned and its limits.",
        delivery: "queue",
    });
    const next = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(next);
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, next.missionId, 1, 8, 56000);
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            {
                missionId: next.missionId,
                expectedGeneration: 1,
            },
            "after-source-return",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(requests).toHaveLength(3);
    const system = requests[2]?.messages[0]?.content;
    assert(system);
    const state = JSON.parse(
        system.slice(
            system.indexOf("\n") + 1,
            system.indexOf("\n\n<instructions>"),
        ),
    );
    expect(state.domain.documentaryPreparation).toMatchObject({
        executionStop: null,
        allowance: {
            searches: {
                used: 2,
                limit: 6,
                blockCode: null,
                operation: "discover_sources_for_need",
            },
        },
        documentaryAssessment: {
            author: {
                type: "agent",
                missionId: f.missionId,
                invocationId: source.invocationId,
            },
            verification: "not_semantically_reviewed",
        },
    });
    const calls = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    expect(
        calls.filter((call) => call.operation === "agent_compaction"),
    ).toHaveLength(1);
}, 30000);

test("a saved observation remains available after native compaction and conversation reopen", async () => {
    const requests: Array<{
        messages: Array<{ role: string; content: string }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            if (requests.length > 4)
                throw new Error("Unexpected additional generation");
            return response(
                requests.length === 1
                    ? "The previous saved program has five questions."
                    : requests.length === 2
                      ? "Working summary: retain the analyst's hypotheses and distinguish the previous framing from the current saved state."
                      : "The saved program contains two questions. These remain research questions.",
            );
        }),
    );
    const f = await seedWorkbench(false, nativePiFixtureRoute);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "initial-five",
        content: program(5),
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "saved-two",
        content: program(2),
    });
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "after-change",
        text: "Keep the current saved program unchanged.",
        delivery: "queue",
    });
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
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(f.t, active.missionId, 1, 8, 56000);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: active.missionId,
        expectedGeneration: 1,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const calls = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    expect(
        calls.filter((call) => call.operation === "agent_compaction"),
    ).toHaveLength(1);
    expect(requests).toHaveLength(3);
    expect(requests[2]?.messages[0]?.content).toContain('"revision":3');
    expect(
        requests[2]?.messages.some(
            (message) =>
                JSON.stringify(message.content).includes(
                    "Application observation",
                ) &&
                JSON.stringify(message.content).includes("framing") &&
                JSON.stringify(message.content).includes("revision"),
        ),
    ).toBe(true);
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "reopen",
        text: "Explain the current questions.",
        delivery: "queue",
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(requests).toHaveLength(4);
    expect(requests[3]?.messages[0]?.content).toContain('"revision":3');
    expect(
        (await f.client.query(api.framing.get, { runId: f.runId }))?.revision,
    ).toBe(3);
}, 30000);

test("one observation synchronization freezes its frontier while later changes remain pending", async () => {
    const f = await seedWorkbench(true);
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
    await nativeSession(f, active.missionId, async () => null);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "first-change",
        content: program(2),
    });
    await nativeSession(f, active.missionId, async (ctx, root, storage) => {
        let changed = false;
        const concurrent: ActionCtx = {
            ...ctx,
            runQuery: async (reference, ...args) => {
                const result = await ctx.runQuery(reference, ...args);
                if (
                    !changed &&
                    getFunctionName(reference) ===
                        "execution/piStore:pendingObservations"
                ) {
                    changed = true;
                    await f.client.mutation(api.framing.save, {
                        runId: f.runId,
                        expectedRevision: 2,
                        requestKey: "concurrent-change",
                        content: program(3),
                    });
                }
                return result;
            },
        };
        const delivery = createNativeInputDelivery(
            concurrent,
            { missionId: active.missionId, expectedGeneration: 1 },
            storage,
        );
        await delivery.synchronizeObservations(root, BACKGROUND_CONTEXT);
        const entries = (
            await root.entries(
                { order: "ascending" },
                100,
                undefined,
                BACKGROUND_CONTEXT,
            )
        ).items;
        expect(
            entries.filter((entry) => entry.kind === "application.observation"),
        ).toHaveLength(1);
        expect(await delivery.hasPendingObservations()).toBe(true);
    });
});

test("Sources receives the confirmed source decision in its actual native request with the model output cap", async () => {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    const requests: Array<{
        max_completion_tokens: number;
        messages: unknown[];
    }> = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return new Response(
                `data: ${JSON.stringify({ id: "incomplete-sources", choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: "length" }], usage: { prompt_tokens: 10, completion_tokens: 8192 } })}\n\ndata: [DONE]\n\n`,
                { headers: { "content-type": "text/event-stream" } },
            );
        }),
    );
    const f = await seedCapturedSources();
    await installModel(f.t, nativePiFixtureRoute, "sources");
    await f.t.action(async (ctx) => {
        const storage = await openMissionPiStorage(
            ctx,
            f.missionId,
            4,
            "source-state-baseline",
            BACKGROUND_CONTEXT,
        );
        await storage.close(BACKGROUND_CONTEXT);
    });
    await f.t.mutation(internal.execution.piControl.closeWorker, {
        missionId: f.missionId,
        expectedGeneration: 4,
        writer: "source-state-baseline",
    });
    await f.t.run(async (ctx) => {
        const decisionId = await ctx.db.insert("sourceDecisions", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            decision: "rejected",
            decisionKey: "source-exclusion-before-resume",
            occurredAt: Date.now(),
        });
        const row = await ctx.db.get(f.sourceId);
        await upsertSourceReviewItem(ctx, {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            decision: "rejected",
            sourceCreatedAt: row?.createdAt ?? 1,
            latestDecisionId: decisionId,
            decisionOccurredAt: Date.now(),
        });
    });
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        blockCode: "invalid_output",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.max_completion_tokens).toBe(8192);
    const history = JSON.stringify(requests[0]?.messages);
    expect(history).toContain("Application observation");
    expect(history).toContain("source_decided");
    expect(history).toContain(f.sourceId);
    expect(history).toContain("rejected");
    const receipts = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    expect(receipts).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: "invalid_output",
        }),
    ]);
}, 30000);

test.each([
    1, 3,
])("%i interleaved steers keep source order before later state changes while native generation is busy", async (count) => {
    const requests: Array<{
        messages: Array<{ role: string; content: string }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    const f = await seedWorkbench(false, nativePiFixtureRoute);
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            if (requests.length === 1) {
                const conversation = await f.t.run((ctx) =>
                    ctx.db
                        .query("agentConversations")
                        .withIndex("by_run", (q) => q.eq("runId", f.runId))
                        .unique(),
                );
                assert(conversation?.activeTurnId);
                for (let index = 0; index < count; index++) {
                    await f.client.mutation(
                        api.execution.conversations.submit,
                        {
                            runId: f.runId,
                            turnId: conversation.activeTurnId,
                            requestKey: `earlier-steer-${index}`,
                            text: `Keep the saved scope unchanged (${index}).`,
                            delivery: "steer",
                        },
                    );
                    await f.client.mutation(api.framing.save, {
                        runId: f.runId,
                        expectedRevision: index + 1,
                        requestKey: `later-direct-edit-${index}`,
                        content: program(index + 1),
                    });
                }
                return response("The old draft needs reconsideration.");
            }
            return response(
                "The current saved program contains two questions.",
            );
        }),
    );
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    expect(requests).toHaveLength(2);
    const messages = requests[1]?.messages ?? [];
    let priorObservation = -1;
    for (let index = 0; index < count; index++) {
        const steer = messages.findIndex(
            (message) =>
                message.content ===
                `Keep the saved scope unchanged (${index}).`,
        );
        const observation = messages.findIndex(
            (message) =>
                typeof message.content === "string" &&
                message.content.startsWith("Application observation") &&
                message.content.includes('"topic":"framing"') &&
                message.content.includes(`"revision":${index + 2}`),
        );
        expect(steer).toBeGreaterThan(priorObservation);
        expect(observation).toBeGreaterThan(steer);
        priorObservation = observation;
    }
}, 30000);

test("a native input batch excludes messages and effects admitted after its common snapshot", async () => {
    const requests: Array<{
        messages: Array<{ role: string; content: string }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return response("The saved program reflects the analyst's edits.");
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
    let injected = false;
    await f.t.action((ctx) =>
        runPiMission(
            {
                ...ctx,
                runMutation: async (reference, ...args) => {
                    const result = await ctx.runMutation(reference, ...args);
                    const name = getFunctionName(reference);
                    if (
                        !injected &&
                        [
                            "execution/piControl:admittedInputs",
                            "execution/piStore:inputSnapshot",
                        ].includes(name)
                    ) {
                        injected = true;
                        await f.client.mutation(
                            api.execution.conversations.submit,
                            {
                                runId: f.runId,
                                turnId: active.turnId,
                                requestKey: "snapshot-steer",
                                text: "Preserve my earlier research boundary.",
                                delivery: "steer",
                            },
                        );
                        await f.client.mutation(api.framing.save, {
                            runId: f.runId,
                            expectedRevision: 1,
                            requestKey: "snapshot-effect",
                            content: program(2),
                        });
                    }
                    return result;
                },
            },
            { missionId: active.missionId, expectedGeneration: 1 },
            "snapshot-race",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(injected).toBe(true);
    expect(requests).toHaveLength(1);
    const messages = requests[0]?.messages ?? [];
    const message = messages.findIndex(
        (m) => m.content === "Preserve my earlier research boundary.",
    );
    const observation = messages.findIndex(
        (m) =>
            typeof m.content === "string" &&
            m.content.startsWith("Application observation") &&
            m.content.includes('"topic":"framing"'),
    );
    expect(message).toBeGreaterThan(-1);
    expect(observation).toBeGreaterThan(message);
}, 30000);

test("a terminal legacy conversation settles before its current-state anchor is created by the next response", async () => {
    const f = await seedWorkbench(true);
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const before = await f.t.run(async (ctx) => {
        const session = await ctx.db.query("piSessions").first();
        assert(session);
        const mission = await ctx.db.get(session.missionId);
        assert(mission?.status === "completed");
        await ctx.db.patch(session._id, {
            observationSequence: undefined,
            observationEntry: undefined,
            settledSequence: undefined,
        });
        return {
            sessionId: session._id,
            missionId: mission._id,
            generation: mission.generation,
        };
    });
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            {
                missionId: before.missionId,
                expectedGeneration: before.generation,
            },
            "legacy-terminal-settlement",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    const settled = await f.t.run((ctx) => ctx.db.get(before.sessionId));
    assert(settled);
    expect(settled.settledSequence).toBe(settled.sequence);
    expect(settled.observationSequence).toBeUndefined();
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "after-legacy-terminal",
        text: "Explain the current saved program.",
        delivery: "queue",
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    const reopened = await f.t.run((ctx) => ctx.db.get(before.sessionId));
    assert(reopened);
    expect(reopened.observationSequence).toBeTypeOf("number");
    expect(reopened.observationEntry).toBeTypeOf("number");
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toHaveLength(0);
}, 30000);

test("native Workbench consultation preserves captured and retained sets through serialization", async () => {
    vi.stubEnv("WORKBENCH_AGENT_ENABLED", "true");
    const { seedResearchStateScenario } = await import(
        "@/__tests__/setup/research-state"
    );
    const requests: NativeWireRequest[] = [];
    let needId = "";
    vi.stubEnv("OPENROUTER_API_KEY", "offline-fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return requests.length === 1
                ? toolResponse("consult_run_state", {}, "inspect-source-state")
                : requests.length === 2
                  ? toolResponse(
                        "consult_prepared_material",
                        { needId },
                        "inspect-handoff-note",
                    )
                  : response(
                        "The captured set and retained material remain distinct.",
                    );
        }),
    );
    const f = await seedResearchStateScenario(
        {
            outcome: "partial",
            blockCode: "invalid_output",
            historicalTimeLimitNote: true,
            retainedDocumentCount: 4,
            capturedDocumentCount: 5,
        },
        { route: nativePiFixtureRoute },
    );
    const retained = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission?.result);
        const firstNeed = preparation.sourcesMission.needs[0];
        assert(firstNeed);
        const document = preparation?.sourcesMission?.result?.documents[0];
        assert(document);
        const qualification = await ctx.db.get(document.qualificationTaskId);
        assert(qualification?.output.kind === "documentary_qualification");
        const control = await ctx.db.get(qualification.output.controlTaskId);
        assert(control?.output.kind === "documentary_control");
        const contributions = [
            {
                id: "attribution",
                kind: "attributed_argument",
                use: "attributed_argument_only",
                conclusion: "supported",
            },
            {
                id: "context",
                kind: "context",
                use: "context_only",
                conclusion: "supported",
            },
            {
                id: "conflict",
                kind: "asserted_fact",
                use: "blocked",
                conclusion: "documentary_conflict",
            },
        ] as const;
        await ctx.db.patch(qualification._id, {
            output: {
                ...qualification.output,
                contributions: contributions.map((entry) => ({
                    id: entry.id,
                    version: 1,
                    needIds: [firstNeed.id],
                    statement: `Historical ${entry.id} contribution`,
                    kind: entry.kind,
                    period: "Historical fixture",
                    modality: "recorded",
                    attribution: "Fixture source",
                    evidence: [],
                })),
            },
        });
        await ctx.db.patch(control._id, {
            output: {
                ...control.output,
                examination: {
                    state: "examined",
                    contractVersion: 2,
                    control: {
                        findings: Object.fromEntries(
                            contributions.map((entry) => [
                                entry.id,
                                {
                                    conclusion: entry.conclusion,
                                    permittedUse: entry.use,
                                    diagnostic: `Recorded ${entry.id} limit`,
                                    needs: { "common-context": entry.use },
                                },
                            ]),
                        ),
                        objections: [],
                    },
                },
            },
        });
        await ctx.db.patch(preparation._id, {
            sourcesMission: {
                ...preparation.sourcesMission,
                result: {
                    ...preparation.sourcesMission.result,
                    documents: preparation.sourcesMission.result.documents.map(
                        (entry) =>
                            entry.sourceId === document.sourceId
                                ? {
                                      ...entry,
                                      contributions: contributions.map(
                                          ({ id }) => ({ id, version: 1 }),
                                      ),
                                  }
                                : entry,
                    ),
                    needs: preparation.sourcesMission.result.needs.map(
                        (entry) =>
                            entry.needId === firstNeed.id
                                ? {
                                      ...entry,
                                      contributions: contributions.map(
                                          ({ id }) => ({
                                              qualificationTaskId:
                                                  document.qualificationTaskId,
                                              contributionId: id,
                                              version: 1,
                                          }),
                                      ),
                                  }
                                : entry,
                    ),
                },
            },
        });
        return document;
    });
    const before = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        run: await ctx.db.get(f.runId),
        sourcesMission: await ctx.db.get(f.missionId),
        approvals: await ctx.db.query("approvalRequests").collect(),
        grants: await ctx.db.query("approvalGrants").collect(),
        captures: await ctx.db.query("sourceCaptures").collect(),
        observation: await ctx.db.get(f.observationId),
    }));
    const mission = await f.t.run((ctx) => ctx.db.get(f.workbenchMissionId));
    assert(mission);
    const need = before.preparation?.sourcesMission?.needs[0];
    assert(need);
    needId = need.id;
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            {
                missionId: f.workbenchMissionId,
                expectedGeneration: mission.generation,
            },
            "capture-scoped-consultation",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(requests).toHaveLength(3);
    const required = requests[0]?.messages.find((message) =>
        message.content?.startsWith("Required current mission state:\n"),
    )?.content;
    assert(required);
    const state = JSON.parse(
        required
            .slice("Required current mission state:\n".length)
            .split("\n\n")[0] ?? "",
    );
    expect(state.domain.availableMaterials).toHaveLength(5);
    const frozen = before.preparation?.sourcesMission?.result;
    assert(frozen);
    expect(frozen.documents).toHaveLength(4);
    for (const document of frozen.documents) {
        expect(state.domain.availableMaterials).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    sourceId: document.sourceId,
                    documentaryState: expect.objectContaining({
                        preparationId: f.preparationId,
                        membership: "retained",
                        capture: {
                            captureId: document.captureId,
                            contentHash: document.contentHash,
                        },
                        retainedSnapshot: {
                            needsRevision: frozen.needsRevision,
                            captureId: document.captureId,
                            contentHash: document.contentHash,
                            qualificationTaskId: document.qualificationTaskId,
                            qualificationVersion: document.qualificationVersion,
                        },
                        qualification: {
                            status: "recorded",
                            taskId: document.qualificationTaskId,
                            version: document.qualificationVersion,
                            captureId: document.captureId,
                            contentHash: document.contentHash,
                        },
                    }),
                }),
            ]),
        );
    }
    const unqualified = before.captures.find(
        (capture) => capture.sourceId === f.sourceIds[4],
    );
    assert(unqualified);
    expect(state.domain.availableMaterials).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                sourceId: retained.sourceId,
                documentaryState: expect.objectContaining({
                    contributions: expect.objectContaining({
                        total: 3,
                        supported: 2,
                        conflict: 1,
                        restricted: 0,
                        effectiveUses: {
                            documentary: 0,
                            attributed_argument_only: 1,
                            context_only: 1,
                            blocked: 1,
                        },
                    }),
                }),
            }),
            expect.objectContaining({
                sourceId: f.sourceIds[4],
                documentaryState: expect.objectContaining({
                    preparationId: f.preparationId,
                    membership: "not_retained",
                    capture: {
                        captureId: unqualified._id,
                        contentHash: unqualified.contentHash,
                    },
                    qualification: { status: "not_recorded" },
                    retainedSnapshot: null,
                    contributions: null,
                }),
            }),
        ]),
    );
    expect(state.domain.research).toMatchObject({
        sources: {
            settledAt: 2,
            executionStop: { blockCode: "invalid_output" },
        },
        summary: expect.stringContaining("model response could not be used"),
    });
    expect(state.domain.research.summary).toContain("Recorded stop:");
    expect(state.domain.research.summary).not.toContain("time window ended");
    const historicalReceipt = requests[2]?.messages.find(
        (message) =>
            message.role === "tool" &&
            message.content?.includes('"unfinished"'),
    );
    assert(historicalReceipt?.content);
    expect(JSON.parse(historicalReceipt.content)).toMatchObject({
        kind: "success",
        value: {
            preparationId: f.preparationId,
            needsRevision: before.preparation?.sourcesMission?.needsRevision,
            outcome: {
                needId,
                unfinished: [
                    "The Sources Agent stopped here because its time window ended.",
                ],
            },
        },
    });
    const tools = requests[1]?.messages.filter(
        (message) => message.role === "tool",
    );
    expect(tools).toHaveLength(1);
    const receipt = JSON.parse(tools?.[0]?.content ?? "null");
    expect(receipt).toMatchObject({
        kind: "success",
        value: {
            research: {
                sources: {
                    outcome: "partial",
                    settledAt: 2,
                    executionStop: { blockCode: "invalid_output" },
                },
            },
        },
    });
    expect(receipt.value.research.sources.retainedDocuments).toHaveLength(4);
    expect(
        receipt.value.research.sources.retainedDocuments.map(
            (item: { sourceId: string }) => item.sourceId,
        ),
    ).not.toContain(f.sourceIds[4]);
    const operations = await f.t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(
        operations.find((item) => item.input.kind === "consult_run_state"),
    ).toMatchObject({ operationVersion: 3, status: "completed" });
    const after = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        run: await ctx.db.get(f.runId),
        sourcesMission: await ctx.db.get(f.missionId),
        approvals: await ctx.db.query("approvalRequests").collect(),
        grants: await ctx.db.query("approvalGrants").collect(),
        workbenchMission: await ctx.db.get(f.workbenchMissionId),
        calls: await ctx.db.query("providerCalls").collect(),
        observation: await ctx.db.get(f.observationId),
    }));
    expect(after.preparation).toEqual(before.preparation);
    expect(after.sourcesMission).toEqual(before.sourcesMission);
    expect(after.approvals).toEqual(before.approvals);
    expect(after.grants).toEqual(before.grants);
    expect(after.observation).toEqual(before.observation);
    expect({
        executionGeneration: after.run?.executionGeneration,
        executionHarnessDeadlineAt: after.run?.executionHarnessDeadlineAt,
        researchControlRevision: after.run?.researchControlRevision,
        reservationStatus: after.run?.reservationStatus,
    }).toEqual({
        executionGeneration: before.run?.executionGeneration,
        executionHarnessDeadlineAt: before.run?.executionHarnessDeadlineAt,
        researchControlRevision: before.run?.researchControlRevision,
        reservationStatus: before.run?.reservationStatus,
    });
    expect(after.run?.sourcePreparationBudget).toEqual({
        ...before.run?.sourcePreparationBudget,
        dispatches: (before.run?.sourcePreparationBudget?.dispatches ?? 0) + 3,
        work: (before.run?.sourcePreparationBudget?.work ?? 0) + 3,
    });
    expect({
        generation: after.workbenchMission?.generation,
        deadlineAt: after.workbenchMission?.deadlineAt,
        resourcePolicy: after.workbenchMission?.resourcePolicy,
        modelLimits: after.workbenchMission?.modelLimits,
        executionScope: after.workbenchMission?.executionScope,
    }).toEqual({
        generation: mission.generation,
        deadlineAt: mission.deadlineAt,
        resourcePolicy: mission.resourcePolicy,
        modelLimits: mission.modelLimits,
        executionScope: mission.executionScope,
    });
    expect(after.calls).toHaveLength(3);
}, 30000);
