import { api, internal } from "@convex/_generated/api";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import {
    piMissionStateText,
    requiredAnalystInput,
} from "@convex/integrations/modelInput";
import {
    piRequiredContextTokens,
    piToolMetadata,
} from "@convex/integrations/piModelAdapter";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    seedPausedWorkbench,
    startWorkbenchTurn,
} from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

async function admissionCase(
    stage: "start" | "append",
    contextWindow?: number,
) {
    const f = await seedPausedWorkbench(contextWindow);
    vi.stubGlobal("fetch", () => {
        throw new Error("Capacity admission must not dispatch inference");
    });
    for (const message of await f.t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "queued"),
            )
            .collect(),
    ))
        await f.client.mutation(api.execution.conversations.removeQueued, {
            runId: f.runId,
            messageId: message._id,
        });
    let active: Awaited<ReturnType<typeof startWorkbenchTurn>> | undefined;
    if (stage === "append") {
        await f.client.mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "short",
            text: "Review the current status.",
            delivery: "queue",
        });
        active = await startWorkbenchTurn(f);
    }
    const messageId = await f.client.mutation(
        api.execution.conversations.submit,
        {
            runId: f.runId,
            requestKey: "capacity-boundary",
            text: "Check validation rights. " + '"'.repeat(60000),
            delivery: "queue",
        },
    );
    return { ...f, active, messageId };
}

test.each([
    "start",
    "append",
] as const)("v21 %s admission uses the frozen modern schema at its real capacity boundary", async (stage) => {
    const probe = await admissionCase(stage);
    const active = probe.active ?? (await startWorkbenchTurn(probe));
    if (stage === "append")
        expect(
            await probe.t.mutation(
                internal.execution.conversations.appendQueuedToTurn,
                { missionId: active.missionId, expectedGeneration: 1 },
            ),
        ).toBe(true);
    const context = await probe.t.query(internal.execution.context.build, {
        missionId: active.missionId,
        expectedGeneration: 1,
    });
    assert(context.kind === "ready");
    const definition = getAgentDefinition("workbench_v1", 21);
    const measure = async (admission: unknown) =>
        piRequiredContextTokens(
            definition.instructions,
            piMissionStateText(
                definition.instructions,
                context.inputJson,
                definition.nativeConversation,
                definition.contextRendering,
            ),
            await Promise.all(
                Object.entries(agentToolSchemas(definition, admission)).map(
                    ([name, operation]) => piToolMetadata(name, operation),
                ),
            ),
            requiredAnalystInput(context.inputJson),
        );
    const correct = await measure(context.workbenchOperationAdmission);
    const incorrect = await measure(JSON.parse(context.inputJson));
    expect(incorrect).toBeGreaterThan(correct + 1);
    const boundary = Math.floor((correct + incorrect) / 2);
    expect(boundary).toBeGreaterThan(correct);
    expect(boundary).toBeLessThan(incorrect);
    const f = await admissionCase(stage, boundary);
    const admitted = f.active ?? (await startWorkbenchTurn(f));
    if (stage === "append")
        expect(
            await f.t.mutation(
                internal.execution.conversations.appendQueuedToTurn,
                { missionId: admitted.missionId, expectedGeneration: 1 },
            ),
        ).toBe(true);
    expect(await f.t.run((ctx) => ctx.db.get(f.messageId))).toMatchObject({
        status: "active",
        turnId: admitted.turnId,
    });
    expect(
        await f.client.query(api.execution.conversations.get, {
            runId: f.runId,
        }),
    ).toMatchObject({ queuedCount: 0, activeTurn: { _id: admitted.turnId } });
    if (stage === "append") {
        const oversized = await f.client.mutation(
            api.execution.conversations.submit,
            {
                runId: f.runId,
                requestKey: "oversized-next",
                text: "x".repeat(12000),
                delivery: "queue",
            },
        );
        const before = await f.t.run(async (ctx) => ({
            turn: await ctx.db.get(admitted.turnId),
            message: await ctx.db.get(oversized),
            run: await ctx.db.get(f.runId),
        }));
        await expect(
            f.t.mutation(internal.execution.conversations.appendQueuedToTurn, {
                missionId: admitted.missionId,
                expectedGeneration: 1,
            }),
        ).rejects.toThrow("context_capacity");
        expect(
            await f.t.run(async (ctx) => ({
                turn: await ctx.db.get(admitted.turnId),
                message: await ctx.db.get(oversized),
                run: await ctx.db.get(f.runId),
            })),
        ).toEqual(before);
        expect(
            await f.client.query(api.execution.conversations.get, {
                runId: f.runId,
            }),
        ).toMatchObject({
            queuedCount: 1,
            activeTurn: { _id: admitted.turnId },
        });
    }
});
