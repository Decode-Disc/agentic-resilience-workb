import { internal } from "@convex/_generated/api";
import { afterEach, expect, test, vi } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

afterEach(() => vi.useRealTimers());
test.each([
    "Discarded recruitment workflow",
    undefined,
])("discovery uses committed framing with original angle %s", async (original) => {
    vi.useFakeTimers();
    const { t, runId } = await seedSourcePreparation();
    await t.run(async (ctx) => {
        const id = await ctx.db.insert("framingRevisions", {
            runId,
            revision: 1,
            content: {
                scope: "Accepted payment workflow",
                questions: [
                    {
                        id: "q",
                        text: "Who controls payment fees?",
                        shortLabel: "Fees",
                        rationale: "Economic control.",
                    },
                ],
            },
            contentHash: "fixture",
            requestKey: "fixed",
            origin: "analyst",
            createdAt: Date.now(),
        });
        await ctx.db.patch(runId, {
            startMode: "framed",
            fixedFramingRevisionId: id,
            currentFramingRevisionId: id,
            researchAngle: original,
        });
    });
    await t.mutation(internal.researchPlanning.createForRun, {
        runId,
        expectedExecutionGeneration: 3,
    });
    const context = await t.query(
        internal.researchPlanning.getDiscoveryContext,
        { runId },
    );
    expect(context.researchAngle).toContain("Accepted payment workflow");
    expect(context.researchAngle).toContain("Who controls payment fees?");
    expect(context.researchAngle).not.toContain(
        "Discarded recruitment workflow",
    );
});
