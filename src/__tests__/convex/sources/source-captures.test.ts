import { internal } from "@convex/_generated/api";
import { afterEach, expect, test, vi } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.useRealTimers();
});

test("source rows require date evidence even when it is empty", async () => {
    const { t, sourceId } = await seedSourcePreparation();
    await expect(
        t.run((ctx) => ctx.db.patch(sourceId, { dateEvidence: undefined })),
    ).rejects.toThrow("Missing required field `dateEvidence`");
});

test("source rows reject legacy publication fields", async () => {
    const { t, sourceId } = await seedSourcePreparation();
    await expect(
        t.run((ctx) => {
            const legacy = { publishedAt: Date.UTC(2026, 4, 7) };
            return ctx.db.patch(sourceId, { dateEvidence: [], ...legacy });
        }),
    ).rejects.toThrow("Unexpected field `publishedAt`");
});

test("claims one preparation for active discovery without accepting the corpus", async () => {
    const { t, runId, corpusRevisionId } = await seedSourcePreparation();
    const args = { runId, corpusRevisionId, expectedExecutionGeneration: 3 };
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        args,
    );
    expect(
        await t.mutation(internal.sourcePreparation.claimForDiscovery, args),
    ).toBe(preparationId);
    const state = await t.run(async (ctx) => ({
        preparation: await ctx.db.get(preparationId),
        revision: await ctx.db.get(corpusRevisionId),
        sourceVersions: await ctx.db
            .query("sourceVersions")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .take(2),
    }));
    expect(state.preparation).toMatchObject({
        kind: "preparation",
        status: "started",
        executionGeneration: 3,
    });
    expect(state.revision?.status).toBe("draft");
    expect(state.sourceVersions).toHaveLength(0);
});
