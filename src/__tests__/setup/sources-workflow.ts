// Loaded before the simulated clock starts: a mission module still loading uses up the Sources window without running.
import "@convex/sourcesMission";
import { internal } from "@convex/_generated/api";
import { workflow } from "@convex/workflow";
import { expect, vi } from "vitest";
import workflowTest from "@/__tests__/convex/workflows/workflow-test-register.js";
import { installModel } from "./model-configuration";
import { nativePiFixtureRoute } from "./pi-native";
import { seedCapturedSources } from "./sources-mission";
import { frameSourcesRun } from "./sources-time-limit";

/** A framed Sources mission owned by the real research workflow, with only the model network replaced. */
export async function seedWorkflowOwnedSources(
    windowMs: number,
    prepared?: Awaited<ReturnType<typeof seedCapturedSources>>,
) {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = prepared ?? (await seedCapturedSources());
    if (!prepared) await installModel(f.t, nativePiFixtureRoute, "sources");
    await frameSourcesRun(f);
    workflowTest.register(f.t);
    await f.t.run(async (ctx) => {
        const deadlineAt = Date.now() + windowMs;
        await ctx.db.patch(f.preparationId, {
            deadlineAt,
            leaseExpiresAt: deadlineAt,
        });
        await ctx.db.patch(f.missionId, { deadlineAt });
        const workflowId = await workflow.start(
            ctx,
            internal.researchWorkflow.run,
            {
                runId: f.runId,
                executionGeneration: 4,
                controlled: true,
                reattachSources: { preparationId: f.preparationId },
            },
            {
                onComplete: internal.researchWorkflow.onComplete,
                context: { runId: f.runId },
            },
        );
        await ctx.db.patch(f.runId, {
            executionHarnessDeadlineAt: deadlineAt,
            workflowId,
        });
    });
    /** Time also passes while a job runs: the worker sleeps until the document it waits for is read. */
    const settle = async (steps: number) => {
        for (let step = 0; step < steps; step++) {
            vi.advanceTimersByTime(50);
            let running = true;
            const jobs = f.t
                .finishInProgressScheduledFunctions()
                .finally(() => {
                    running = false;
                });
            while (running)
                await f.t.action(async () => {
                    await vi.advanceTimersByTimeAsync(10);
                });
            await jobs;
        }
    };
    await settle(60);
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        completionEventId: expect.any(String),
    });
    const read = () =>
        f.t.run(async (ctx) => ({
            run: await ctx.db.get(f.runId),
            mission: await ctx.db.get(f.missionId),
            calls: (await ctx.db.query("providerCalls").collect()).filter(
                (call) => call.invocationId,
            ),
        }));
    return { ...f, settle, read };
}
