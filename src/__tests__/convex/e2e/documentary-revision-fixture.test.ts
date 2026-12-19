import { internal } from "@convex/_generated/api";
import "@convex/e2eFixtures";
import { recordContextObservation } from "@convex/execution/journal";
import schema from "@convex/schema";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { insertAgentMission } from "@/__tests__/setup/agent-mission";
import { activateSourcesMission } from "@/__tests__/setup/sources-mission";
import rateLimiterTest from "../integrations/rate-limiter-test-register.js";
import workflowTest from "../workflows/workflow-test-register.js";

const modules = import.meta.glob("/convex/**/*.ts");
void rateLimiterTest;
void workflowTest;

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

async function minimalIds(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-4",
            role: "analyst",
            codeDigest: "gate-digest",
            status: "claimed",
            createdAt: 1,
        });
        const visitorId = await ctx.db.insert("visitors", {
            authUserId: userId,
            invitationId,
            role: "analyst",
            status: "active",
            analysesReserved: 0,
            admittedAt: 1,
        });
        await ctx.db.patch(invitationId, {
            claimedByVisitorId: visitorId,
            claimedAt: 1,
        });
        const runId = await ctx.db.insert("researchRuns", {
            ownerVisitorId: visitorId,
            purpose: "browser_test",
            reservationKey: "documentary-gate",
            lifecycleState: "framing",
            executionStatus: "idle",
            executionGeneration: 1,
            nextEventSequence: 1,
            workflowVersion: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/e2e/gate",
            title: "Gate fixture",
            origin: "analyst_url",
            category: "analyst_supplied",
            createdAt: 1,
        });
        return { runId, sourceId };
    });
}

test("documentary fixtures refuse a non-loopback deployment", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "https://example.com");
    await expect(
        t.mutation(internal.e2eFixtures.seedDocumentaryRevisionScenario, {
            slotKey: "analyst-4",
            fixtureKey: "gate-remote",
        }),
    ).rejects.toThrow("disabled");
    await expect(
        t.query(internal.e2eFixtures.inspectDocumentaryRevisionScenario, {
            slotKey: "analyst-4",
            ...(await minimalIds(t)),
        }),
    ).rejects.toThrow("disabled");
});

test("documentary fixtures refuse a disabled flag on loopback", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("E2E_FIXTURES_ENABLED", "false");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3232");
    await expect(
        t.mutation(internal.e2eFixtures.seedDocumentaryRevisionScenario, {
            slotKey: "analyst-4",
            fixtureKey: "gate-disabled",
        }),
    ).rejects.toThrow("disabled");
    await expect(
        t.query(internal.e2eFixtures.inspectDocumentaryRevisionScenario, {
            slotKey: "analyst-4",
            ...(await minimalIds(t)),
        }),
    ).rejects.toThrow("disabled");
});

test("a fixture receipt refuses an invalid payload and a foreign run owner", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3232");
    const ids = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-4",
            role: "analyst",
            codeDigest: "e2e-digest",
            status: "claimed",
            createdAt: 1,
        });
        const visitorId = await ctx.db.insert("visitors", {
            authUserId: userId,
            invitationId,
            role: "analyst",
            status: "active",
            analysesReserved: 0,
            admittedAt: 1,
        });
        await ctx.db.patch(invitationId, {
            claimedByVisitorId: visitorId,
            claimedAt: 1,
        });
        await ctx.db.insert("browserTestContexts", {
            ownerVisitorId: visitorId,
            authUserId: userId,
            contextKey: "documentary-gate",
            status: "active",
            createdAt: 1,
            expiresAt: Date.now() + 60_000,
        });
        const runId = await ctx.db.insert("researchRuns", {
            ownerVisitorId: visitorId,
            purpose: "browser_test",
            reservationKey: "documentary-gate",
            lifecycleState: "framing",
            executionStatus: "idle",
            executionGeneration: 1,
            nextEventSequence: 1,
            workflowVersion: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/e2e/gate",
            title: "Gate fixture",
            origin: "analyst_url",
            category: "analyst_supplied",
            createdAt: 1,
        });
        const captureId = await ctx.db.insert("sourceCaptures", {
            runId,
            corpusRevisionId,
            sourceId,
            executionGeneration: 1,
            captureKey: "e2e:documentary-gate",
            requestInputHash: "gate",
            status: "committed",
            requestedUrl: "https://example.com/e2e/gate",
            normalizerVersion: "test-v1",
            createdAt: 1,
            updatedAt: 1,
        });
        return { runId, sourceId, captureId };
    });
    await expect(
        t.mutation(internal.execution.operations.seedFixtureReceipt, {
            ...ids,
            slotKey: "analyst-4",
            expectedTaskId: null,
            logicalKey: "gate-invalid",
            valueJson: "not-json",
        }),
    ).rejects.toThrow("Invalid retained receipt payload");
    await expect(
        t.mutation(internal.execution.operations.seedFixtureReceipt, {
            ...ids,
            slotKey: "analyst-1",
            expectedTaskId: null,
            logicalKey: "gate-foreign-slot",
            valueJson: "{}",
        }),
    ).rejects.toThrow();
});

test("a fixture receipt binds to the run's owning sources mission, not a stray sources mission", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3232");
    const ids = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-4",
            role: "analyst",
            codeDigest: "owning-digest",
            status: "claimed",
            createdAt: 1,
        });
        const visitorId = await ctx.db.insert("visitors", {
            authUserId: userId,
            invitationId,
            role: "analyst",
            status: "active",
            analysesReserved: 0,
            admittedAt: 1,
        });
        await ctx.db.patch(invitationId, {
            claimedByVisitorId: visitorId,
            claimedAt: 1,
        });
        await ctx.db.insert("browserTestContexts", {
            ownerVisitorId: visitorId,
            authUserId: userId,
            contextKey: "documentary-owning",
            status: "active",
            createdAt: 1,
            expiresAt: Date.now() + 60_000,
        });
        const runId = await ctx.db.insert("researchRuns", {
            ownerVisitorId: visitorId,
            purpose: "browser_test",
            reservationKey: "documentary-owning",
            sourcesProtocol: "sources_mission_v1",
            lifecycleState: "sources_prepared",
            executionStatus: "idle",
            executionGeneration: 1,
            nextEventSequence: 1,
            workflowVersion: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "draft",
            createdAt: 1,
        });
        const preparation = async (operationKey: string) =>
            ctx.db.insert("sourceSelectionProposalRebuilds", {
                runId,
                corpusRevisionId,
                operationKey,
                executionGeneration: 1,
                policyVersion: "documentary-fixture-v1",
                status: "started",
                leaseExpiresAt: Date.now() + 60_000,
                createdAt: 1,
            });
        const preparationId = await preparation("owning-preparation");
        const strayPreparationId = await preparation("stray-preparation");
        await ctx.db.patch(runId, { sourcePreparationId: preparationId });
        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/e2e/owning",
            title: "Owning fixture",
            origin: "analyst_url",
            category: "analyst_supplied",
            createdAt: 1,
        });
        const captureId = await ctx.db.insert("sourceCaptures", {
            runId,
            corpusRevisionId,
            sourceId,
            preparationId,
            executionGeneration: 1,
            captureKey: "e2e:documentary-owning",
            requestInputHash: "owning",
            status: "committed",
            requestedUrl: "https://example.com/e2e/owning",
            normalizerVersion: "test-v1",
            createdAt: 1,
            updatedAt: 1,
        });
        const reference = await recordContextObservation(ctx, runId, {
            key: "documentary-owning-fixture",
            topic: "documentary",
            actor: { type: "system" },
            value: { event: "contributions_qualified" },
        });
        const controlTaskId = await ctx.db.insert("aiTaskResults", {
            runId,
            corpusRevisionId,
            sourceId,
            sourceCaptureId: captureId,
            taskType: "documentary_control",
            executionMode: "showcase",
            schemaVersion: "documentary-control-v3",
            adapterVersion: "fixture",
            inputHash: "owning-control",
            output: {
                kind: "documentary_control",
                preparationId,
                evidence: [],
                inputHash: "owning-control",
                examination: {
                    state: "not_examined",
                    originalReference: reference,
                    recordedUses: [],
                },
            },
            createdAt: 1,
        });
        const taskId = await ctx.db.insert("aiTaskResults", {
            runId,
            corpusRevisionId,
            sourceId,
            sourceCaptureId: captureId,
            taskType: "documentary_qualification",
            executionMode: "showcase",
            schemaVersion: "documentary-qualification-v1",
            adapterVersion: "fixture",
            inputHash: "owning-qualification",
            output: {
                kind: "documentary_qualification",
                preparationId,
                captureId,
                contentHash: "owning",
                version: 1,
                contributions: [],
                controlTaskId,
            },
            createdAt: 1,
        });
        const strayMissionId = await insertAgentMission(ctx, {
            runId,
            ownerVisitorId: visitorId,
            definitionId: "sources_v1",
            scope: { kind: "sources_v1", preparationId: strayPreparationId },
            state: { kind: "sources_v1" },
            requestKey: "stray-sources-mission",
            objectiveKey: `sources:${strayPreparationId}`,
            generation: 1,
            status: "ready",
        });
        const owningMissionId = await insertAgentMission(ctx, {
            runId,
            ownerVisitorId: visitorId,
            definitionId: "sources_v1",
            scope: { kind: "sources_v1", preparationId },
            state: { kind: "sources_v1" },
            requestKey: "owning-sources-mission",
            objectiveKey: `sources:${preparationId}`,
            generation: 1,
        });
        return {
            runId,
            sourceId,
            captureId,
            taskId,
            reference,
            strayMissionId,
            owningMissionId,
        };
    });
    const requestId = await t.mutation(
        internal.execution.operations.seedFixtureReceipt,
        {
            runId: ids.runId,
            sourceId: ids.sourceId,
            captureId: ids.captureId,
            slotKey: "analyst-4",
            expectedTaskId: null,
            logicalKey: "owning-receipt",
            valueJson: JSON.stringify({
                taskId: ids.taskId,
                controlVersion: 3,
                reference: ids.reference,
                restrictionCount: 0,
                needOrder: ["common-context"],
                effectiveContributions: [
                    {
                        id: "contribution-1",
                        version: 1,
                        permittedUse: "documentary",
                        usesByNeed: [null],
                    },
                ],
            }),
        },
    );
    const stored = await t.run((ctx) => ctx.db.get(requestId));
    expect(stored?.missionId).toBe(ids.owningMissionId);
    expect(stored?.missionId).not.toBe(ids.strayMissionId);
});

test("the documentary revision scenario seeds its receipts under the run's sources mission and replays idempotently", async () => {
    const t = convexTest(schema, modules);
    await activateSourcesMission(t);
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3232");
    await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-4",
            role: "analyst",
            codeDigest: "seed-digest",
            status: "claimed",
            createdAt: 1,
        });
        const visitorId = await ctx.db.insert("visitors", {
            authUserId: userId,
            invitationId,
            role: "analyst",
            status: "active",
            analysesReserved: 0,
            admittedAt: 1,
        });
        await ctx.db.patch(invitationId, {
            claimedByVisitorId: visitorId,
            claimedAt: 1,
        });
        await ctx.db.insert("browserTestContexts", {
            ownerVisitorId: visitorId,
            authUserId: userId,
            contextKey: "documentary-seed",
            status: "active",
            createdAt: 1,
            expiresAt: Date.now() + 60_000,
        });
    });
    const args = { slotKey: "analyst-4", fixtureKey: "seed" };
    const seeded = await t.mutation(
        internal.e2eFixtures.seedDocumentaryRevisionScenario,
        args,
    );
    expect(seeded.qualificationIds).toHaveLength(3);
    const stored = await t.run(async (ctx) => {
        const missions = await ctx.db
            .query("agentMissions")
            .withIndex("by_run_and_status", (q) => q.eq("runId", seeded.runId))
            .collect();
        const requests = await ctx.db
            .query("agentOperationRequests")
            .filter((q) => q.eq(q.field("runId"), seeded.runId))
            .collect();
        return { missions, requests };
    });
    expect(stored.missions.map((m) => m.definitionId)).toEqual(["sources_v1"]);
    expect(stored.requests).toHaveLength(3);
    const mission = stored.missions[0];
    if (!mission) throw new Error("Documentary fixture mission is missing");
    for (const request of stored.requests)
        expect(request.missionId).toBe(mission._id);
    await expect(
        t.mutation(internal.e2eFixtures.seedDocumentaryRevisionScenario, args),
    ).resolves.toEqual(seeded);
    const inspected = await t.query(
        internal.e2eFixtures.inspectDocumentaryRevisionScenario,
        {
            slotKey: "analyst-4",
            runId: seeded.runId,
            sourceId: seeded.sourceId,
        },
    );
    if (!inspected)
        throw new Error("Documentary fixture inspection returned null");
    expect(inspected.source.sourceId).toBe(seeded.sourceId);
    expect(inspected.capture?.captureId).toBe(seeded.captureId);
    expect(inspected.excerpts).toBe("cited");
    expect(inspected.contributions.map((c) => c.id)).toEqual([
        "speed",
        "finance",
    ]);
    const [speed, finance] = inspected.contributions;
    expect(speed?.permittedUse).toBe("attributed_argument_only");
    expect(speed?.needs).toEqual({
        "customer-outcomes": "attributed_argument_only",
    });
    expect(finance?.version).toBe(2);
    expect(finance?.permittedUse).toBe("context_only");
    expect(finance?.needs).toEqual({ "common-context": "context_only" });
});
