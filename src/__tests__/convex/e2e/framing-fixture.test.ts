import { api, internal } from "@convex/_generated/api";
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
                .withIndex("by_run_and_url", (q) => q.eq("runId", seeded.runId))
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

test("revealWorkbenchSources records plan and transition events for History", async () => {
    const f = await seedWorkbench(true);
    const fixtureKey = "reveal-history";
    const runId = await f.t.action(internal.execution.fixtures.startWorkbench, {
        fixtureKey,
        slotKey: "analyst-4",
    });
    const framing = await f.client.query(api.framing.get, { runId });
    expect(framing).not.toBeNull();
    await f.client.mutation(api.framing.save, {
        runId,
        expectedRevision: framing?.revision ?? 1,
        requestKey: "reveal-history-framing",
        content: {
            scope: "Claims coordination",
            questions: [
                {
                    id: "control",
                    shortLabel: "Control",
                    text: "Who controls validation?",
                    rationale: "Inspect the documented workflow.",
                },
            ],
        },
    });
    const runBefore = await f.t.run((ctx) => ctx.db.get(runId));

    await f.t.mutation(internal.execution.fixtures.revealWorkbenchSources, {
        runId,
        fixtureKey,
    });

    const events = await f.t.run((ctx) =>
        ctx.db
            .query("runEvents")
            .withIndex("by_run_and_sequence", (q) => q.eq("runId", runId))
            .collect(),
    );
    const sequences = events.map((event) => event.sequence);
    expect([...sequences]).toEqual([...sequences].sort((a, b) => a - b));
    const planIndex = events.findIndex(
        (event) => event.type === "research_plan_created",
    );
    expect(planIndex).toBeGreaterThanOrEqual(0);
    const reviewTransitionIndex =
        events.length -
        1 -
        [...events]
            .reverse()
            .findIndex(
                (event) =>
                    event.type === "run_transitioned" &&
                    event.lifecycleState === "awaiting_source_review" &&
                    event.executionStatus === "paused",
            );
    expect(reviewTransitionIndex).toBeGreaterThan(planIndex);
    const run = await f.t.run((ctx) => ctx.db.get(runId));
    expect(run).toMatchObject({
        lifecycleState: "awaiting_source_review",
        executionStatus: "paused",
        pauseReason: "source_review",
    });
    expect(run?.fixedFramingRevisionId).toBe(
        runBefore?.currentFramingRevisionId,
    );
    expect(run?.workflowId).toBeDefined();
});
