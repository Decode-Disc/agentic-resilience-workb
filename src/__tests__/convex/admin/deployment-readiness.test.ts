import schema from "@convex/schema";
import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { seedAdmittedVisitor } from "@/__tests__/setup/admitted-visitor";

const modules = import.meta.glob("/convex/**/*.ts");
const adminReadiness = makeFunctionReference<
    "query",
    Record<string, never>,
    Array<{
        capability: string;
        status: string;
        cause: string | null;
        variables: Array<string>;
        missingVariables: Array<string>;
    }>
>("deploymentReadiness:admin");
const analystReadiness = makeFunctionReference<
    "query",
    Record<string, never>,
    Array<{ capability: string; status: string }>
>("deploymentReadiness:analyst");
const internalReadiness = makeFunctionReference<
    "query",
    Record<string, never>,
    Array<{
        capability: string;
        status: string;
        cause: string | null;
        variables: Array<string>;
        missingVariables: Array<string>;
    }>
>("deploymentReadiness:internal");

function configureSecrets({
    model = "test-model-key",
    search = "test-search-key",
    sec = "Workbench test fixture sec-test@example.test",
    previewUrl = "http://127.0.0.1:9",
    previewSecret = "test-preview-secret",
} = {}) {
    vi.stubEnv("OPENROUTER_API_KEY", model);
    vi.stubEnv("EXA_API_KEY", search);
    vi.stubEnv("SEC_USER_AGENT", sec);
    vi.stubEnv("PREVIEW_SERVICE_URL", previewUrl);
    vi.stubEnv("PREVIEW_SERVICE_SECRET", previewSecret);
}

afterEach(() => {
    vi.unstubAllEnvs();
    // The global setup declares a SEC identity; restore it for later files.
    process.env.SEC_USER_AGENT = "Workbench test fixture sec-test@example.test";
});

async function createVisitors(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
        const adminUserId = await ctx.db.insert("users", {
            isAnonymous: true,
        });
        const analystUserId = await ctx.db.insert("users", {
            isAnonymous: true,
        });
        const adminInvitationId = await ctx.db.insert("invitations", {
            slotKey: "readiness-admin",
            role: "admin",
            codeDigest: "readiness-admin",
            status: "claimed",
            createdAt: 1,
        });
        const analystInvitationId = await ctx.db.insert("invitations", {
            slotKey: "readiness-analyst",
            role: "analyst",
            codeDigest: "readiness-analyst",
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
        const analystVisitorId = await seedAdmittedVisitor(ctx, {
            authUserId: analystUserId,
            invitationId: analystInvitationId,
            role: "analyst",
            analysesReserved: 1,
            admittedAt: 1,
        });
        return { adminUserId, analystUserId, analystVisitorId };
    });
}

test("every capability is ready when paid work is on (absent row) and each secret is present", async () => {
    configureSecrets();
    const t = convexTest(schema, modules);
    const { adminUserId } = await createVisitors(t);
    const admin = t.withIdentity({
        subject: `${adminUserId}|readiness-admin`,
    });
    const readiness = await admin.query(adminReadiness, {});
    expect(readiness).toEqual([
        expect.objectContaining({
            capability: "workbench_agent",
            status: "ready",
            cause: null,
            variables: ["OPENROUTER_API_KEY"],
            missingVariables: [],
        }),
        expect.objectContaining({
            capability: "public_context_search",
            status: "ready",
            cause: null,
            variables: ["EXA_API_KEY", "SEC_USER_AGENT"],
            missingVariables: [],
        }),
        expect.objectContaining({
            capability: "sources_mission",
            status: "ready",
            cause: null,
            variables: ["OPENROUTER_API_KEY", "EXA_API_KEY", "SEC_USER_AGENT"],
            missingVariables: [],
        }),
        expect.objectContaining({
            capability: "documentary_qualification",
            status: "ready",
            cause: null,
            variables: ["OPENROUTER_API_KEY", "EXA_API_KEY", "SEC_USER_AGENT"],
            missingVariables: [],
        }),
        expect.objectContaining({
            capability: "source_previews",
            status: "ready",
            cause: null,
            variables: ["PREVIEW_SERVICE_URL", "PREVIEW_SERVICE_SECRET"],
            missingVariables: [],
        }),
    ]);
});

test("paid work turned off blocks paid capabilities but not previews", async () => {
    configureSecrets();
    const t = convexTest(schema, modules);
    const { adminUserId } = await createVisitors(t);
    await t.run(async (ctx) => {
        await ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            reason: "Provider spend must stop now.",
            updatedAt: 2,
        });
    });
    const admin = t.withIdentity({
        subject: `${adminUserId}|readiness-admin`,
    });
    const readiness = await admin.query(adminReadiness, {});
    const byCapability = new Map(readiness.map((e) => [e.capability, e]));
    expect(byCapability.get("workbench_agent")).toMatchObject({
        status: "blocked",
        cause: "paid_work_off",
    });
    expect(byCapability.get("public_context_search")).toMatchObject({
        status: "blocked",
        cause: "paid_work_off",
    });
    expect(byCapability.get("sources_mission")).toMatchObject({
        status: "blocked",
        cause: "paid_work_off",
    });
    expect(byCapability.get("documentary_qualification")).toMatchObject({
        status: "blocked",
        cause: "paid_work_off",
    });
    expect(byCapability.get("source_previews")).toMatchObject({
        status: "ready",
        cause: null,
    });
});

test("each missing secret blocks the capabilities that need it with a stable cause", async () => {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createVisitors(t);
    const admin = t.withIdentity({
        subject: `${adminUserId}|readiness-admin`,
    });
    type ReadinessEntry = {
        capability: string;
        status: string;
        cause: string | null;
        variables: Array<string>;
        missingVariables: Array<string>;
    };
    const byCapability = (entries: Array<ReadinessEntry>) =>
        new Map(entries.map((e) => [e.capability, e]));

    configureSecrets({ model: "" });
    let readiness = await admin.query(adminReadiness, {});
    let map = byCapability(readiness);
    expect(map.get("workbench_agent")).toMatchObject({
        status: "blocked",
        cause: "missing_model_key",
        missingVariables: ["OPENROUTER_API_KEY"],
    });
    expect(map.get("sources_mission")).toMatchObject({
        status: "blocked",
        cause: "missing_model_key",
    });
    expect(map.get("public_context_search")).toMatchObject({
        status: "ready",
    });

    configureSecrets({ search: "" });
    readiness = await admin.query(adminReadiness, {});
    map = byCapability(readiness);
    expect(map.get("public_context_search")).toMatchObject({
        status: "blocked",
        cause: "missing_search_key",
        missingVariables: ["EXA_API_KEY"],
    });
    expect(map.get("sources_mission")).toMatchObject({
        status: "blocked",
        cause: "missing_search_key",
    });
    expect(map.get("workbench_agent")).toMatchObject({ status: "ready" });

    configureSecrets({ sec: "" });
    readiness = await admin.query(adminReadiness, {});
    map = byCapability(readiness);
    expect(map.get("public_context_search")).toMatchObject({
        status: "blocked",
        cause: "missing_sec_identity",
        missingVariables: ["SEC_USER_AGENT"],
    });
    expect(map.get("documentary_qualification")).toMatchObject({
        status: "blocked",
        cause: "missing_sec_identity",
    });
    expect(map.get("workbench_agent")).toMatchObject({ status: "ready" });

    configureSecrets({ previewSecret: "" });
    readiness = await admin.query(adminReadiness, {});
    map = byCapability(readiness);
    expect(map.get("source_previews")).toMatchObject({
        status: "blocked",
        cause: "missing_preview_service",
        missingVariables: ["PREVIEW_SERVICE_SECRET"],
    });
});

test("non-admins are refused the admin query and unauthenticated visitors get no analyst state", async () => {
    configureSecrets();
    const t = convexTest(schema, modules);
    const { analystUserId } = await createVisitors(t);
    const analyst = t.withIdentity({
        subject: `${analystUserId}|readiness-analyst`,
    });
    await expect(analyst.query(adminReadiness, {})).rejects.toThrow(
        "Unauthorized",
    );
    await expect(t.query(analystReadiness, {})).resolves.toEqual([]);
});

test("the analyst query exposes statuses only, with no causes or variable names", async () => {
    configureSecrets({ model: "", search: "" });
    const t = convexTest(schema, modules);
    const { analystUserId } = await createVisitors(t);
    const analyst = t.withIdentity({
        subject: `${analystUserId}|readiness-analyst`,
    });
    const readiness = await analyst.query(analystReadiness, {});
    expect(readiness).toHaveLength(5);
    for (const entry of readiness) {
        expect(Object.keys(entry).toSorted()).toEqual(["capability", "status"]);
    }
    const serialized = JSON.stringify(readiness);
    expect(serialized).not.toContain("OPENROUTER_API_KEY");
    expect(serialized).not.toContain("EXA_API_KEY");
    expect(serialized).not.toContain("missing_model_key");
    expect(serialized).not.toContain("missing_search_key");
});

test("the internal query returns the full detail for the terminal summary", async () => {
    configureSecrets({ previewUrl: "", previewSecret: "" });
    const t = convexTest(schema, modules);
    await createVisitors(t);
    const readiness = await t.query(internalReadiness, {});
    expect(readiness).toContainEqual(
        expect.objectContaining({
            capability: "source_previews",
            status: "blocked",
            cause: "missing_preview_service",
            missingVariables: ["PREVIEW_SERVICE_URL", "PREVIEW_SERVICE_SECRET"],
        }),
    );
});
