import { setTimeout as wait } from "node:timers/promises";
import { api, internal } from "@convex/_generated/api";
import { runPiMission } from "@convex/integrations/piMission";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { getFunctionName } from "convex/server";
import { expect, test, vi } from "vitest";
import {
    nativePiFixtureRoute,
    nativeTextReply,
    nativeToolReply,
} from "@/__tests__/setup/pi-native";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";

restoreTestGlobalsAfterEach();

test.each([
    false,
    true,
])("native Pi retains a draft across an unavailable response check and respects cancellation=%s", async (cancelled) => {
    expect.hasAssertions();
    const angle = "Investigate estimate review.";
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        angle,
    );
    await t.run((ctx) =>
        ctx.db.insert("responseControlSettings", {
            key: "global",
            revision: 1,
            updatedAt: Date.now(),
            enabled: true,
            model: "typesafe/jev-1.14",
            contradictionThreshold: 0.9,
            supportThreshold: 0.8,
        }),
    );
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const draft =
        `The provisional program is saved. ${"Research has not started. ".repeat(40)}`.trim();
    let generations = 0;
    let previewStored!: () => void;
    const preview = new Promise<void>((resolve) => {
        previewStored = resolve;
    });
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: unknown) => {
            if (String(url).includes("output_modalities=decisions"))
                return Response.json({ data: [] });
            generations++;
            if (generations === 1)
                return nativeToolReply("adjust_framing", {
                    eventBasis: { kind: "none" },
                    content: {
                        scope: angle,
                        questions: [
                            {
                                id: "authority",
                                shortLabel: "Authority",
                                text: "Who controls estimate approval?",
                                rationale: "Locate workflow authority.",
                            },
                        ],
                    },
                });
            if (generations === 2) {
                const original = nativeTextReply(draft);
                const bytes = await original.text();
                const split = bytes.indexOf("\n\n") + 2;
                return new Response(
                    new ReadableStream({
                        async start(controller) {
                            const encoder = new TextEncoder();
                            controller.enqueue(
                                encoder.encode(bytes.slice(0, split)),
                            );
                            await preview;
                            controller.enqueue(
                                encoder.encode(bytes.slice(split)),
                            );
                            controller.close();
                        },
                    }),
                    { headers: original.headers },
                );
            }
            throw new Error("Unexpected generation after the retained draft");
        }),
    );
    const active = await t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    if (!active) throw new Error("Expected active turn");
    // Keep the real native partial-write timer and delay its RPC acknowledgement
    // past generation completion, reproducing the production shutdown race.
    vi.useRealTimers();
    let unacknowledgedPreviews = 0;
    let unacknowledgedAtClose: number | undefined;
    await t.action((ctx) =>
        runPiMission(
            {
                ...ctx,
                runMutation: async (reference, ...args) => {
                    const name = getFunctionName(reference);
                    if (name === "execution/piControl:closeWorker")
                        unacknowledgedAtClose = unacknowledgedPreviews;
                    const preview = name === "execution/piStore:publishPreview";
                    if (preview) unacknowledgedPreviews++;
                    const result = await ctx.runMutation(reference, ...args);
                    if (preview) {
                        previewStored();
                        await wait(1000);
                        unacknowledgedPreviews--;
                    }
                    return result;
                },
            },
            { missionId: active.missionId, expectedGeneration: 1 },
            "streaming-slice",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    vi.useFakeTimers();
    // The worker waits for its preview writes before it closes.
    expect(unacknowledgedAtClose).toBe(0);
    if (cancelled)
        await client.mutation(api.execution.conversations.stopResponse, {
            runId,
            turnId: active.turnId,
        });
    const pending = await t.run((ctx) => ctx.db.query("agentMissions").first());
    if (!pending?.piWakeToken || !pending.piWakeAt)
        throw new Error("Expected native continuation");
    vi.setSystemTime(Math.max(Date.now(), pending.piWakeAt) + 1);
    await t.action(internal.execution.piWorker.run, {
        missionId: pending._id,
        expectedGeneration: pending.generation,
        token: pending.piWakeToken,
    });
    const history = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(history.page.filter((m) => m.role === "assistant")).toEqual(
        cancelled
            ? []
            : [
                  expect.objectContaining({
                      text: `${draft}\n\nFraming saved. No public citation was recorded.`,
                      responseControl: { status: "unavailable" },
                  }),
              ],
    );
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
    });
    const retained = await t.run(async (ctx) => ({
        missions: await ctx.db.query("agentMissions").collect(),
        operations: await ctx.db.query("agentOperationRequests").collect(),
        calls: await ctx.db.query("providerCalls").collect(),
    }));
    expect(retained.missions).toEqual([
        expect.objectContaining({
            status: cancelled ? "cancelled" : "completed",
        }),
    ]);
    if (!cancelled)
        expect(
            retained.operations.filter(
                (o) => o.input.kind === "check_response_coherence",
            ),
        ).toEqual([
            expect.objectContaining({
                status: "completed",
                outcome: {
                    kind: "unavailable",
                    code: "configuration_unavailable",
                },
            }),
        ]);
    expect(retained.calls).toHaveLength(2);
    expect(generations).toBe(2);
}, 30000);
