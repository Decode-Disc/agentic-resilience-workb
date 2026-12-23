import "@/__tests__/setup/public-dns";
import { internal } from "@convex/_generated/api";
import { pinMissionModel } from "@convex/modelConfiguration";
import { assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import {
    dispatchSourcesOperation,
    seedLargeDocumentarySubmission,
} from "@/__tests__/setup/sources-mission";

test("genuine model-context overflow is refused as documentary_examination_capacity before dispatch", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "offline-only");
    const f = await seedLargeDocumentarySubmission(4);
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
        { contextWindow: 32768 },
    );
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        await pinMissionModel(ctx, mission);
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.preparationId, {
            executionPlanVersion: "source_actions_v4",
        }),
    );
    const fetchCalls: unknown[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (...args: unknown[]) => {
            fetchCalls.push(args);
            throw new Error("Provider must not be called");
        }),
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "token-overflow",
            input: f.input,
        },
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject({
        kind: "unavailable",
        code: "documentary_examination_capacity",
    });
    expect(fetchCalls).toHaveLength(0);
    const state = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        controls: (
            await ctx.db
                .query("aiTaskResults")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect()
        ).filter((row) => row.taskType === "documentary_control"),
    }));
    expect(state.controls).toHaveLength(0);
    expect(state.preparation?.sourcesMission?.qualifications).toEqual([]);
});
