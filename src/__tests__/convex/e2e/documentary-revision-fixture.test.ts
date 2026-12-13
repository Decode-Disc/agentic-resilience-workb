import { internal } from "@convex/_generated/api";
import "@convex/e2eFixtures";
import schema from "@convex/schema";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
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
