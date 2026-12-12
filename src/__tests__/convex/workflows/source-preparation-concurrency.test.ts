import { internal } from "@convex/_generated/api";
import { afterEach, expect, test, vi } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

afterEach(() => vi.unstubAllEnvs());

test.each([
    undefined,
    "",
    "  ",
])("defaults an unset or empty concurrency to two", async (value) => {
    vi.stubEnv("SOURCE_PREPARATION_MAX_CONCURRENCY", value);
    const { t, runId, corpusRevisionId } = await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    expect(await t.run((ctx) => ctx.db.get(preparationId))).toMatchObject({
        maxConcurrentSources: 2,
        executionPlanVersion: "source_actions_v4",
    });
});

test.each([
    "0",
    "-1",
    "1.5",
    "NaN",
    "9007199254740992",
])("rejects invalid concurrency %s before claiming a preparation", async (value) => {
    vi.stubEnv("SOURCE_PREPARATION_MAX_CONCURRENCY", value);
    const { t, runId, corpusRevisionId } = await seedSourcePreparation();
    await expect(
        t.mutation(internal.sourcePreparation.claimForDiscovery, {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        }),
    ).rejects.toThrow("preparation_configuration_invalid");
    expect(
        await t.run((ctx) =>
            ctx.db.query("sourceSelectionProposalRebuilds").take(1),
        ),
    ).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("providerCalls").take(1))).toEqual(
        [],
    );
});
