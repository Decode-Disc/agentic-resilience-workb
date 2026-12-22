import { api, internal } from "@convex/_generated/api";
import schema from "@convex/schema";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { seedAdmittedVisitor } from "@/__tests__/setup/admitted-visitor";
import { createAdmittedPreflight } from "@/__tests__/setup/research-launch";

const modules = import.meta.glob("/convex/**/*.ts");

const defaultEnvelope = {
    version: 1 as const,
    maxNeeds: 4,
    initialSearches: 2,
    complementSearches: 1,
    acquisitions: 6,
    controls: 8,
};

async function createAdminAndAnalyst(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
        const adminUserId = await ctx.db.insert("users", {
            isAnonymous: true,
        });
        const analystUserId = await ctx.db.insert("users", {
            isAnonymous: true,
        });
        const adminInvitationId = await ctx.db.insert("invitations", {
            slotKey: "admin",
            role: "admin",
            codeDigest: "deployment-settings-admin",
            status: "claimed",
            createdAt: 1,
        });
        const analystInvitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst",
            role: "analyst",
            codeDigest: "deployment-settings-analyst",
            status: "claimed",
            createdAt: 1,
        });
        const adminVisitorId = await ctx.db.insert("visitors", {
            authUserId: adminUserId,
            invitationId: adminInvitationId,
            role: "admin",
            status: "active",
            analysesReserved: 0,
            admittedAt: 1,
        });
        await ctx.db.patch(adminInvitationId, {
            claimedByVisitorId: adminVisitorId,
        });
        await seedAdmittedVisitor(ctx, {
            authUserId: analystUserId,
            invitationId: analystInvitationId,
            role: "analyst",
            analysesReserved: 0,
            admittedAt: 1,
        });
        return { adminUserId, analystUserId, adminVisitorId };
    });
}

test("returns the code defaults when no settings row exists", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    expect(await admin.query(api.deploymentSettings.get, {})).toEqual({
        publicContextBudget: { searches: 5, readings: 5 },
        sourcesEnvelope: defaultEnvelope,
        sourcesPreparationWindowMinutes: 15,
        webPageReader: { fallback: "exa", firecrawlAccess: "automatic" },
        defaults: {
            publicContextBudget: { searches: 5, readings: 5 },
            sourcesEnvelope: defaultEnvelope,
            sourcesPreparationWindowMinutes: 15,
            webPageReader: { fallback: "exa", firecrawlAccess: "automatic" },
        },
        revision: 0,
    });
});

test("writes, validates and audits the web page reader settings", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    const written = await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 0,
        settings: {
            webPageReader: { fallback: "firecrawl", firecrawlAccess: "basic" },
        },
        reason: "Use Firecrawl as the fallback page reader.",
    });
    expect(written).toMatchObject({
        revision: 1,
        webPageReader: { fallback: "firecrawl", firecrawlAccess: "basic" },
    });
    expect(
        (await admin.query(api.deploymentSettings.get, {})).webPageReader,
    ).toEqual({ fallback: "firecrawl", firecrawlAccess: "basic" });
    const audit = await t.run(({ db }) => db.query("auditEvents").unique());
    expect(audit?.reason).toContain("webPageReader");
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 1,
            settings: {
                // An untyped client can still send a value the validator rejects.
                webPageReader: {
                    fallback: "other",
                    firecrawlAccess: "basic",
                } as never,
            },
            reason: "Invalid reader choice.",
        }),
    ).rejects.toThrow();
});

test("applies an administrator value over the code defaults", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 0,
        settings: {
            publicContextBudget: { searches: 7, readings: 9 },
            sourcesPreparationWindowMinutes: 30,
        },
        reason: "Analysts need a larger initial context budget.",
    });
    expect(await admin.query(api.deploymentSettings.get, {})).toMatchObject({
        publicContextBudget: { searches: 7, readings: 9 },
        sourcesEnvelope: defaultEnvelope,
        sourcesPreparationWindowMinutes: 30,
        revision: 1,
        reason: "Analysts need a larger initial context budget.",
    });
});

test("refuses a non-administrator", async () => {
    const t = convexTest(schema, modules);
    const { analystUserId } = await createAdminAndAnalyst(t);
    const analyst = t.withIdentity({ subject: analystUserId });
    await expect(analyst.query(api.deploymentSettings.get, {})).rejects.toThrow(
        "Unauthorized",
    );
    await expect(
        analyst.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: { sourcesPreparationWindowMinutes: 20 },
            reason: "Analysts must not change deployment budgets.",
        }),
    ).rejects.toThrow("Unauthorized");
});

test("refuses a reason that is too short", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: { sourcesPreparationWindowMinutes: 20 },
            reason: "short",
        }),
    ).rejects.toThrow(/reason/);
});

test("refuses an envelope with 61 acquisitions", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: {
                sourcesEnvelope: { ...defaultEnvelope, acquisitions: 61 },
            },
            reason: "The envelope ceiling must stay at sixty.",
        }),
    ).rejects.toThrow(/acquisitions|deployment settings/i);
});

test("refuses a zero preparation window", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: { sourcesPreparationWindowMinutes: 0 },
            reason: "A zero window would strand every preparation.",
        }),
    ).rejects.toThrow(/window|deployment settings/i);
});

test("refuses a stale revision", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 0,
        settings: { sourcesPreparationWindowMinutes: 20 },
        reason: "First change moves the window to twenty minutes.",
    });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: { sourcesPreparationWindowMinutes: 25 },
            reason: "A stale revision must not overwrite this change.",
        }),
    ).rejects.toThrow("version_conflict");
});

test("writes an audit event for an administrator change", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId, adminVisitorId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 0,
        settings: { publicContextBudget: { searches: 6, readings: 6 } },
        reason: "Audit this budget change for later review.",
    });
    const events = await t.run((ctx) =>
        ctx.db
            .query("auditEvents")
            .filter((builder) =>
                builder.eq(
                    builder.field("action"),
                    "deployment_settings_changed",
                ),
            )
            .collect(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
        actor: { type: "visitor", visitorId: adminVisitorId },
        targetType: "deployment_settings",
        targetId: "global",
        reason: "Audit this budget change for later review. (changed: publicContextBudget)",
    });
});

test("a new run freezes the default public context allowance 5/5", async () => {
    const t = convexTest(schema, modules);
    const { userId, preflightId } = await createAdmittedPreflight(t);
    const analyst = t.withIdentity({ subject: userId });
    const { runId } = await analyst.mutation(api.framing.confirmCompany, {
        preflightId,
        idempotencyKey: "deployment-settings-default",
        coveragePreset: "balanced",
    });
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        publicContextAllowance: { searches: 5, readings: 5 },
    });
});

test("an administrator change leaves a framed run unchanged but applies to the next run", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    const first = await createAdmittedPreflight(t);
    const firstAnalyst = t.withIdentity({ subject: first.userId });
    const { runId: firstRunId } = await firstAnalyst.mutation(
        api.framing.confirmCompany,
        {
            preflightId: first.preflightId,
            idempotencyKey: "deployment-settings-first",
            coveragePreset: "balanced",
        },
    );
    await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 0,
        settings: { publicContextBudget: { searches: 3, readings: 4 } },
        reason: "Reduce the framing allowance for new dossiers only.",
    });
    expect(await t.run((ctx) => ctx.db.get(firstRunId))).toMatchObject({
        publicContextAllowance: { searches: 5, readings: 5 },
    });
    const second = await createAdmittedPreflight(t);
    const secondAnalyst = t.withIdentity({ subject: second.userId });
    const { runId: secondRunId } = await secondAnalyst.mutation(
        api.framing.confirmCompany,
        {
            preflightId: second.preflightId,
            idempotencyKey: "deployment-settings-second",
            coveragePreset: "balanced",
        },
    );
    expect(await t.run((ctx) => ctx.db.get(secondRunId))).toMatchObject({
        publicContextAllowance: { searches: 3, readings: 4 },
    });
});

test("a second partial update preserves the prior admin value and leaves untouched fields to the code default", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 0,
        settings: { sourcesPreparationWindowMinutes: 30 },
        reason: "First change moves only the preparation window.",
    });
    await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 1,
        settings: { publicContextBudget: { searches: 7, readings: 9 } },
        reason: "Second change moves only the public context budget.",
    });
    expect(await admin.query(api.deploymentSettings.get, {})).toMatchObject({
        publicContextBudget: { searches: 7, readings: 9 },
        sourcesEnvelope: defaultEnvelope,
        sourcesPreparationWindowMinutes: 30,
        revision: 2,
    });
    const row = await t.run((ctx) =>
        ctx.db
            .query("deploymentSettings")
            .withIndex("by_key", (builder) => builder.eq("key", "global"))
            .unique(),
    );
    expect(row).toMatchObject({
        publicContextBudget: { searches: 7, readings: 9 },
        sourcesPreparationWindowMinutes: 30,
        revision: 2,
    });
    expect(row).not.toHaveProperty("sourcesEnvelope");
});

test("refuses an empty settings patch without a revision bump or audit row", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await admin.mutation(api.deploymentSettings.update, {
        expectedRevision: 0,
        settings: { sourcesPreparationWindowMinutes: 20 },
        reason: "First change moves the window to twenty minutes.",
    });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 1,
            settings: {},
            reason: "An empty patch must not change anything here.",
        }),
    ).rejects.toThrow(/at least one setting/);
    expect(await admin.query(api.deploymentSettings.get, {})).toMatchObject({
        sourcesPreparationWindowMinutes: 20,
        revision: 1,
    });
    const events = await t.run((ctx) =>
        ctx.db
            .query("auditEvents")
            .filter((builder) =>
                builder.eq(
                    builder.field("action"),
                    "deployment_settings_changed",
                ),
            )
            .collect(),
    );
    expect(events).toHaveLength(1);
});

test("refuses a public context count out of bounds", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: { publicContextBudget: { searches: 161, readings: 5 } },
            reason: "Searches above the ceiling must be refused.",
        }),
    ).rejects.toThrow(/searches|deployment settings/i);
});

test("refuses a fractional envelope count", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: {
                sourcesEnvelope: { ...defaultEnvelope, initialSearches: 1.5 },
            },
            reason: "Fractional envelope counts must be refused.",
        }),
    ).rejects.toThrow(/envelope|deployment settings/i);
});

test("refuses a preparation window whose milliseconds overflow", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: {
                sourcesPreparationWindowMinutes: Number.MAX_SAFE_INTEGER,
            },
            reason: "An overflowing window must be refused here.",
        }),
    ).rejects.toThrow(/window|deployment settings/i);
});

test("refuses a reason over 500 characters", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: 0,
            settings: { sourcesPreparationWindowMinutes: 20 },
            reason: "x".repeat(501),
        }),
    ).rejects.toThrow(/reason/);
});

test("refuses a negative expected revision", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createAdminAndAnalyst(t);
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        admin.mutation(api.deploymentSettings.update, {
            expectedRevision: -1,
            settings: { sourcesPreparationWindowMinutes: 20 },
            reason: "A negative revision can never match the row.",
        }),
    ).rejects.toThrow("version_conflict");
});

test("refuses an invalid settings write through the internal test mutation", async () => {
    const t = convexTest(schema, modules);
    await expect(
        t.mutation(internal.deploymentSettings.setForTest, {
            settings: {
                sourcesEnvelope: { ...defaultEnvelope, acquisitions: 61 },
            },
        }),
    ).rejects.toThrow(/acquisitions|deployment settings/i);
    expect(
        await t.run((ctx) => ctx.db.query("deploymentSettings").collect()),
    ).toEqual([]);
});
