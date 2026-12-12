import { internal } from "@convex/_generated/api";
import { INITIAL_FRAMING_MESSAGE_KEY } from "@convex/domain/workbenchContracts";
import { expect, test } from "vitest";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";

restoreTestGlobalsAfterEach();

test("seedFramingScenario creates a minimal framed dossier that activateWorkbench initializes", async () => {
    const f = await seedWorkbench(true);
    const seeded = await f.t.mutation(
        internal.e2eFixtures.seedFramingScenario,
        {
            slotKey: "analyst-4",
            fixtureKey: "framing-fixture",
            company: {
                name: "Example Corp",
                cik: "1234567",
                ticker: "EXMP",
                websiteUrl: "https://example.com/",
            },
            researchAngle: "Check workflow control",
        },
    );
    const replay = await f.t.mutation(
        internal.e2eFixtures.seedFramingScenario,
        {
            slotKey: "analyst-4",
            fixtureKey: "framing-fixture",
            company: {
                name: "Example Corp",
                cik: "1234567",
                ticker: "EXMP",
                websiteUrl: "https://example.com/",
            },
            researchAngle: "Check workflow control",
        },
    );
    expect(replay).toEqual(seeded);

    const run = await f.t.run((ctx) => ctx.db.get(seeded.runId));
    expect(run).toMatchObject({
        purpose: "browser_test",
        lifecycleState: "framing",
        executionStatus: "idle",
        coveragePreset: "balanced",
        researchAngle: "Check workflow control",
        companySnapshot: { cik: "1234567", legalName: "Example Corp" },
    });
    expect(run?.startMode).toBeUndefined();
    expect(
        await f.t.run((ctx) => ctx.db.get(seeded.corpusRevisionId)),
    ).toMatchObject({
        runId: seeded.runId,
        revision: 1,
        status: "draft",
    });
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q.eq("runId", seeded.runId),
                )
                .collect(),
        ),
    ).toEqual([]);
    expect(
        await f.t.run((ctx) =>
            ctx.db.query("sourceSelectionProposals").collect(),
        ),
    ).toEqual([]);

    await f.t.mutation(internal.execution.fixtures.activateWorkbench, {
        runId: seeded.runId,
        fixtureKey: "framing-fixture",
    });

    const activated = await f.t.run((ctx) => ctx.db.get(seeded.runId));
    expect(activated).toMatchObject({
        startMode: "framed",
        lifecycleState: "framing",
        executionStatus: "idle",
    });
    const conversation = await f.t.run((ctx) =>
        ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", seeded.runId))
            .unique(),
    );
    expect(conversation).not.toBeNull();
    const delivery = await f.t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_key", (q) =>
                q
                    .eq("runId", seeded.runId)
                    .eq("requestKey", INITIAL_FRAMING_MESSAGE_KEY),
            )
            .unique(),
    );
    expect(delivery).not.toBeNull();
    expect(delivery?.requestKey).toBe(INITIAL_FRAMING_MESSAGE_KEY);
});
