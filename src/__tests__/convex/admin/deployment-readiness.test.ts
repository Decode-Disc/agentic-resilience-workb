import { internal } from "@convex/_generated/api";
import schema from "@convex/schema";
import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { seedAdmittedVisitor } from "@/__tests__/setup/admitted-visitor";

const modules = import.meta.glob("/convex/**/*.ts");
type ReadinessEntry = {
    capability: string;
    status: string;
    cause: string | null;
    variables: Array<string>;
    missingVariables: Array<string>;
};
const adminReadiness = makeFunctionReference<
    "query",
    Record<string, never>,
    Array<ReadinessEntry>
>("deploymentReadiness:admin");
const analystReadiness = makeFunctionReference<
    "query",
    Record<string, never>,
    Array<{ capability: string; status: string }>
>("deploymentReadiness:analyst");
const internalReadiness = makeFunctionReference<
    "query",
    Record<string, never>,
    Array<ReadinessEntry>
>("deploymentReadiness:internal");

const CAPABILITIES = [
    "workbench_agent",
    "public_context_search",
    "sources_mission",
    "documentary_qualification",
    "source_previews",
] as const;
type Capability = (typeof CAPABILITIES)[number];
type Expected = Record<Capability, { status: string; cause: string | null }>;

const ready: Expected = Object.fromEntries(
    CAPABILITIES.map((capability) => [
        capability,
        { status: "ready", cause: null },
    ]),
) as Expected;

function expectTable(entries: Array<ReadinessEntry>, expected: Expected) {
    const byCapability = new Map(entries.map((e) => [e.capability, e]));
    expect([...byCapability.keys()]).toEqual([...CAPABILITIES]);
    for (const capability of CAPABILITIES) {
        expect(byCapability.get(capability), capability).toMatchObject(
            expected[capability],
        );
    }
    return byCapability;
}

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

async function setupAdmin() {
    const t = convexTest(schema, modules);
    const { adminUserId } = await createVisitors(t);
    return {
        t,
        admin: t.withIdentity({
            subject: `${adminUserId}|readiness-admin`,
        }),
    };
}

const blocked = (cause: string) => ({ status: "blocked", cause });

// Every capability × cause cell. Public search needs only the search key;
// documentary qualification needs only the model key; previews ignore paid work.
const SCENARIOS: Array<{
    name: string;
    secrets?: Parameters<typeof configureSecrets>[0];
    paidWorkOff?: boolean;
    expected: Expected;
}> = [
    {
        name: "ready when paid work is on (absent row) and every secret is present",
        expected: ready,
    },
    {
        name: "paid work off blocks paid capabilities but not previews",
        paidWorkOff: true,
        expected: {
            workbench_agent: blocked("paid_work_off"),
            public_context_search: blocked("paid_work_off"),
            sources_mission: blocked("paid_work_off"),
            documentary_qualification: blocked("paid_work_off"),
            source_previews: { status: "ready", cause: null },
        },
    },
    {
        name: "missing model key",
        secrets: { model: "" },
        expected: {
            ...ready,
            workbench_agent: blocked("missing_model_key"),
            sources_mission: blocked("missing_model_key"),
            documentary_qualification: blocked("missing_model_key"),
        },
    },
    {
        name: "missing search key",
        secrets: { search: "" },
        expected: {
            ...ready,
            public_context_search: blocked("missing_search_key"),
            sources_mission: blocked("missing_search_key"),
        },
    },
    {
        name: "missing SEC identity blocks only the Sources mission",
        secrets: { sec: "" },
        expected: {
            ...ready,
            sources_mission: blocked("missing_sec_identity"),
        },
    },
    {
        name: "missing preview service",
        secrets: { previewSecret: "" },
        expected: {
            ...ready,
            source_previews: blocked("missing_preview_service"),
        },
    },
];

for (const scenario of SCENARIOS) {
    test(`readiness table: ${scenario.name}`, async () => {
        configureSecrets(scenario.secrets);
        const { t, admin } = await setupAdmin();
        if (scenario.paidWorkOff) {
            await t.run(async (ctx) => {
                await ctx.db.insert("paidWorkControls", {
                    key: "global",
                    enabled: false,
                    reason: "Provider spend must stop now.",
                    updatedAt: 2,
                });
            });
        }
        expectTable(await admin.query(adminReadiness, {}), scenario.expected);
    });
}

test("required variables per capability", async () => {
    configureSecrets();
    const { admin } = await setupAdmin();
    const byCapability = expectTable(
        await admin.query(adminReadiness, {}),
        ready,
    );
    expect(byCapability.get("workbench_agent")?.variables).toEqual([
        "OPENROUTER_API_KEY",
    ]);
    expect(byCapability.get("public_context_search")?.variables).toEqual([
        "EXA_API_KEY",
    ]);
    expect(byCapability.get("sources_mission")?.variables).toEqual([
        "OPENROUTER_API_KEY",
        "EXA_API_KEY",
        "SEC_USER_AGENT",
    ]);
    expect(byCapability.get("documentary_qualification")?.variables).toEqual([
        "OPENROUTER_API_KEY",
    ]);
    expect(byCapability.get("source_previews")?.variables).toEqual([
        "PREVIEW_SERVICE_URL",
        "PREVIEW_SERVICE_SECRET",
    ]);
});

test("missing variables name only the absent secrets", async () => {
    configureSecrets({ model: "", sec: "", previewUrl: "" });
    const { admin } = await setupAdmin();
    const byCapability = new Map(
        (await admin.query(adminReadiness, {})).map((e) => [e.capability, e]),
    );
    expect(byCapability.get("sources_mission")?.missingVariables).toEqual([
        "OPENROUTER_API_KEY",
        "SEC_USER_AGENT",
    ]);
    expect(byCapability.get("public_context_search")?.missingVariables).toEqual(
        [],
    );
    expect(byCapability.get("source_previews")?.missingVariables).toEqual([
        "PREVIEW_SERVICE_URL",
    ]);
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
        expect(Object.keys(entry).sort()).toEqual(["capability", "status"]);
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

const firecrawlSelected = {
    webPageReader: {
        fallback: "firecrawl" as const,
        firecrawlAccess: "automatic" as const,
    },
};

async function selectFirecrawl(t: ReturnType<typeof convexTest>) {
    await t.mutation(internal.deploymentSettings.setForTest, {
        settings: firecrawlSelected,
    });
}

test.each([
    {
        label: "a missing key skips it",
        key: "",
        paidWorkOff: false,
        entry: {
            status: "skipped",
            cause: "missing_reader_key",
            missingVariables: ["FIRECRAWL_API_KEY"],
        },
    },
    {
        label: "a configured key makes it ready",
        key: "fixture-firecrawl-key",
        paidWorkOff: false,
        entry: { status: "ready", cause: null, missingVariables: [] },
    },
    {
        label: "paid work off blocks it",
        key: "fixture-firecrawl-key",
        paidWorkOff: true,
        entry: {
            status: "blocked",
            cause: "paid_work_off",
            missingVariables: [],
        },
    },
])("a selected Firecrawl reader is reported: $label", async (scenario) => {
    configureSecrets();
    vi.stubEnv("FIRECRAWL_API_KEY", scenario.key);
    const { t, admin } = await setupAdmin();
    await selectFirecrawl(t);
    if (scenario.paidWorkOff)
        await t.run(({ db }) =>
            db.insert("paidWorkControls", {
                key: "global",
                enabled: false,
                updatedAt: 2,
            }),
        );
    const entries = await admin.query(adminReadiness, {});
    expect(entries.map((e) => e.capability)).toEqual([
        ...CAPABILITIES,
        "firecrawl_reader",
    ]);
    expect(entries.at(-1)).toMatchObject({
        ...scenario.entry,
        variables: ["FIRECRAWL_API_KEY"],
    });
    if (!scenario.paidWorkOff)
        expect(entries.slice(0, -1).map((e) => e.status)).toEqual(
            CAPABILITIES.map(() => "ready"),
        );
});

test("analysts never see the Firecrawl reader", async () => {
    configureSecrets();
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    const t = convexTest(schema, modules);
    const { analystUserId } = await createVisitors(t);
    await selectFirecrawl(t);
    const readiness = await t
        .withIdentity({ subject: `${analystUserId}|readiness-analyst` })
        .query(analystReadiness, {});
    expect(readiness.map((e) => e.capability)).toEqual([...CAPABILITIES]);
    expect(JSON.stringify(readiness)).not.toMatch(/firecrawl|FIRECRAWL/);
});
