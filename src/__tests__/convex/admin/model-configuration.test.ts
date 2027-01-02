import { api, internal } from "@convex/_generated/api";
import { browserModelMetadata } from "@convex/fixtures/browserModelMetadata";
import {
    INITIAL_MODEL_CATALOG,
    NATIVE_PROFILE_CATALOG,
} from "@convex/integrations/modelRouting";
import {
    BASE_APPROVED_MODEL_PRICES,
    MODEL_CATALOG_MAX_RESPONSE_BYTES,
} from "@convex/resourcePolicy";
import schema from "@convex/schema";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import {
    admittedModelAdmin,
    fixtureModelDescriptor,
    installModel,
} from "@/__tests__/setup/model-configuration";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

async function setup() {
    vi.stubEnv("OPENROUTER_API_KEY", "operator-key");
    const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
    return { t, admin: await admittedModelAdmin(t) };
}

test("only an admitted administrator can inspect the model catalogue", async () => {
    const { t, admin } = await setup();
    await expect(t.query(api.modelConfiguration.list, {})).rejects.toThrow(
        "Not authenticated",
    );
    expect(await admin.query(api.modelConfiguration.list, {})).toMatchObject({
        models: [],
        assignments: [],
    });
});

test("revoking the administrator invitation prevents catalogue access", async () => {
    const { t, admin } = await setup();
    await t.run(async (ctx) => {
        const invitation = await ctx.db.query("invitations").first();
        if (!invitation) throw new Error("Missing admitted administrator");
        await ctx.db.patch(invitation._id, { status: "revoked" });
    });
    await expect(admin.query(api.modelConfiguration.list, {})).rejects.toThrow(
        "Unauthorized",
    );
});

test("a prepared model can be enabled and assigned without a code-defined route", async () => {
    const { t, admin } = await setup();
    const added = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/administrable-model",
            provider: "example-provider",
            label: "Administrable model",
            requestKey: "prepare-one",
        },
    );
    const saved = await admin.mutation(
        internal.modelConfiguration.finishPreparation,
        {
            catalogId: added.catalogId,
            revision: added.revision,
            descriptor: {
                contextWindow: 131072,
                maxTokens: 8192,
                reasoning: true,
                inputPrice: 0.03,
                outputPrice: 0.1,
                cacheReadPrice: 0.01,
                structuredOutputs: true,
            },
            profileCatalog: NATIVE_PROFILE_CATALOG,
            profiles: [{ key: "profile-one", bytes: 1000 }],
        },
    );
    await admin.mutation(api.modelConfiguration.updateAvailability, {
        catalogId: added.catalogId,
        expectedRevision: saved.revision,
        enabled: true,
        workbenchSelectable: true,
        requestKey: "enable-one",
    });
    await admin.mutation(api.modelConfiguration.assign, {
        agent: "workbench",
        catalogId: added.catalogId,
        expectedRevision: 0,
        requestKey: "assign-one",
    });
    const config = await admin.query(api.modelConfiguration.list, {});
    expect(config.models).toMatchObject([
        {
            model: "example/administrable-model",
            enabled: true,
            workbenchSelectable: true,
            status: "ready",
        },
    ]);
    expect(config.assignments).toMatchObject([
        { agent: "workbench", catalogId: added.catalogId },
    ]);
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

test("a lost preparation acknowledgement can be replayed without duplicating its revision", async () => {
    const { t, admin } = await setup();
    const added = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/replay",
            provider: "example-provider",
            label: "Replay",
            requestKey: "prepare-replay",
        },
    );
    const input = {
        catalogId: added.catalogId,
        revision: added.revision,
        descriptor: {
            contextWindow: 131072,
            maxTokens: 8192,
            reasoning: true,
            inputPrice: 0.03,
            outputPrice: 0.1,
            cacheReadPrice: 0.01,
            structuredOutputs: true,
        },
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "replay-profile", bytes: 1000 }],
    };
    const first = await admin.mutation(
        internal.modelConfiguration.finishPreparation,
        input,
    );
    expect(
        await admin.mutation(
            internal.modelConfiguration.finishPreparation,
            input,
        ),
    ).toEqual(first);
    expect(
        await t.run((ctx) => ctx.db.query("modelRevisions").collect()),
    ).toHaveLength(1);
});

test.each([
    {
        maxTokens: 4096,
        endpoints: [
            { status: 0, context_length: 32768, max_completion_tokens: 2048 },
            { status: 1, context_length: 262144 },
        ],
        verified: 4096,
    },
    {
        maxTokens: 8192,
        endpoints: [
            { status: 0, context_length: 65536, max_completion_tokens: 50000 },
            { status: 0, context_length: 131072, max_completion_tokens: null },
        ],
        verified: 131072,
    },
    {
        maxTokens: 8192,
        endpoints: [
            { status: 0, context_length: 32768, max_completion_tokens: 65536 },
        ],
        verified: 32768,
    },
    {
        maxTokens: 8192,
        endpoints: [
            { status: 0, context_length: 32768, max_completion_tokens: 8192 },
            { status: 0, context_length: null },
        ],
        verified: undefined,
    },
    { maxTokens: 8192, endpoints: [], verified: undefined },
    {
        maxTokens: 8192,
        endpoints: [
            { status: 0, context_length: 65536, max_completion_tokens: 1.5 },
        ],
        verified: undefined,
    },
])("administrative import prepares a model absent from Pi's bundled catalogue with verified endpoint envelope $verified and no inference", async ({
    maxTokens,
    endpoints,
    verified,
}) => {
    const { t, admin } = await setup();
    const model = "example/new-runtime-model";
    const fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://openrouter.ai/api/v1/models/user")
            return Response.json({
                data: [
                    {
                        id: model,
                        reasoning: {
                            supported_efforts: ["max", "high", "low"],
                            default_effort: "max",
                            mandatory: true,
                        },
                        context_length: 131072,
                        pricing: {
                            prompt: "0.00000003",
                            completion: "0.0000001",
                            input_cache_read: "0.00000001",
                        },
                        top_provider: { max_completion_tokens: maxTokens },
                        supported_parameters: [
                            "tools",
                            "max_tokens",
                            "reasoning",
                            "structured_outputs",
                        ],
                    },
                ],
            });
        if (url === `https://openrouter.ai/api/v1/models/${model}/endpoints`)
            return Response.json({ data: { id: model, endpoints } });
        throw new Error(
            "Inference and unapproved metadata requests are forbidden",
        );
    });
    vi.stubGlobal("fetch", fetch);
    const prepared = await admin.action(api.modelConfigurationActions.prepare, {
        model,
        label: "Runtime model",
        requestKey: "runtime-import",
        approvedPrices: BASE_APPROVED_MODEL_PRICES,
    });
    expect(prepared.ready).toBe(true);
    const config = await admin.query(api.modelConfiguration.list, {});
    expect(config.models).toMatchObject([
        { model, enabled: false, status: "ready" },
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(config.models[0]).not.toHaveProperty("provider");
    expect(
        await t.run((ctx) => ctx.db.query("modelRevisions").first()),
    ).toMatchObject({
        descriptor: {
            maxTokens,
            ...(verified === undefined
                ? {}
                : { verifiedRouteMaxOutputTokens: verified }),
            reasoningEfforts: ["low", "high", "max"],
            reasoningMandatory: true,
            supportedParameters: [
                "tools",
                "max_tokens",
                "reasoning",
                "structured_outputs",
            ],
        },
        reasoningEffort: "high",
    });
    const revision = await t.run((ctx) =>
        ctx.db.query("modelRevisions").first(),
    );
    expect(revision?.descriptor.verifiedRouteMaxOutputTokens).toBe(verified);
});

test.each([
    0, 1,
])("a pinned provider is prepared from its exact available endpoint (status=%s)", async (status) => {
    const { t, admin } = await setup();
    const model = "example/provider-capabilities";
    const supported = [
        "tools",
        "max_tokens",
        "structured_outputs",
        "response_format",
    ];
    const pricing = { prompt: "0.00000003", completion: "0.0000001" };
    const fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://openrouter.ai/api/v1/models/user")
            return Response.json({
                data: [
                    {
                        id: model,
                        context_length: 131072,
                        top_provider: { max_completion_tokens: 32768 },
                        pricing,
                        supported_parameters: [
                            ...supported,
                            "reasoning",
                            "temperature",
                        ],
                    },
                ],
            });
        if (url === `https://openrouter.ai/api/v1/models/${model}/endpoints`)
            return Response.json({
                data: {
                    id: model,
                    endpoints: [
                        {
                            tag: "selected/fp8",
                            status,
                            context_length: 65536,
                            max_completion_tokens: 8192,
                            pricing,
                            supported_parameters: supported,
                        },
                    ],
                },
            });
        throw Error("Inference and unrelated metadata are forbidden");
    });
    vi.stubGlobal("fetch", fetch);
    const input = {
        model,
        provider: "selected/fp8",
        label: "Provider capabilities",
        requestKey: "provider-capabilities",
        approvedPrices: BASE_APPROVED_MODEL_PRICES,
    };
    const prepared = await admin.action(
        api.modelConfigurationActions.prepare,
        input,
    );
    expect(prepared.ready).toBe(status === 0);
    if (status === 0) {
        const revision = await t.run((ctx) =>
            ctx.db.query("modelRevisions").first(),
        );
        expect(revision).toMatchObject({
            provider: "selected/fp8",
            descriptor: {
                contextWindow: 65536,
                maxTokens: 8192,
                reasoning: false,
                supportedParameters: supported,
                structuredOutputs: true,
            },
        });
    } else {
        expect(
            await t.run((ctx) => ctx.db.query("modelRevisions").first()),
        ).toBeNull();
        expect(
            (await admin.query(api.modelConfiguration.list, {})).models[0],
        ).toMatchObject({
            status: "failed",
            failure: "provider_unavailable",
            enabled: false,
        });
    }
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        "https://openrouter.ai/api/v1/models/user",
        `https://openrouter.ai/api/v1/models/${model}/endpoints`,
    ]);
    await admin.action(api.modelConfigurationActions.prepare, input);
    expect(fetch).toHaveBeenCalledTimes(2);
});

test("an oversized provider catalogue fails preparation as capacity", async () => {
    const { admin } = await setup();
    vi.stubGlobal(
        "fetch",
        vi.fn(
            async () =>
                new Response(
                    new Uint8Array(MODEL_CATALOG_MAX_RESPONSE_BYTES + 1),
                ),
        ),
    );
    await admin
        .action(api.modelConfigurationActions.prepare, {
            model: "example/model",
            provider: "test",
            label: "Model",
            requestKey: "oversized-catalogue",
            approvedPrices: BASE_APPROVED_MODEL_PRICES,
        })
        .catch(() => undefined);
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0],
    ).toMatchObject({ status: "failed", failure: "catalog_capacity" });
});

test("unauthenticated model preparation performs no metadata I/O or writes", async () => {
    const { t } = await setup();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
        t.action(api.modelConfigurationActions.prepare, {
            model: "example/model",
            provider: "test",
            label: "Model",
            requestKey: "unauthenticated",
            approvedPrices: BASE_APPROVED_MODEL_PRICES,
        }),
    ).rejects.toThrow("Not authenticated");
    expect(fetch).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("modelCatalog").collect()),
    ).toEqual([]);
});

test("a failed metadata request is retained and replayed without repeating I/O", async () => {
    const { admin } = await setup();
    const fetch = vi.fn(
        async () => new Response("Unavailable", { status: 503 }),
    );
    vi.stubGlobal("fetch", fetch);
    const input = {
        model: "example/failed",
        provider: "test",
        label: "Failed import",
        requestKey: "failed-import",
        approvedPrices: BASE_APPROVED_MODEL_PRICES,
    };
    const first = await admin.action(
        api.modelConfigurationActions.prepare,
        input,
    );
    expect(first.ready).toBe(false);
    expect(
        await admin.action(api.modelConfigurationActions.prepare, input),
    ).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models,
    ).toMatchObject([
        { enabled: false, status: "failed", failure: "catalog_unavailable" },
    ]);
});

test("availability cannot invalidate an in-progress preparation", async () => {
    const { admin } = await setup();
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/pending",
            provider: "test",
            label: "Pending",
            requestKey: "pending",
        },
    );
    await expect(
        admin.mutation(api.modelConfiguration.updateAvailability, {
            catalogId: pending.catalogId,
            expectedRevision: pending.revision,
            enabled: false,
            workbenchSelectable: false,
            requestKey: "disable-pending",
        }),
    ).rejects.toThrow("model_preparation_pending");
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0],
    ).toMatchObject({ revision: pending.revision, status: "preparing" });
});

test("missing model prices cannot be accepted as free inference", async () => {
    const { admin } = await setup();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) =>
            String(input).endsWith("/endpoints")
                ? Response.json({
                      data: {
                          id: "example/no-price",
                          endpoints: [
                              {
                                  tag: "test",
                                  status: 0,
                                  context_length: 131072,
                                  max_completion_tokens: 8192,
                                  supported_parameters: ["tools", "max_tokens"],
                                  pricing: { prompt: null, completion: null },
                              },
                          ],
                      },
                  })
                : Response.json({
                      data: [
                          {
                              id: "example/no-price",
                              context_length: 131072,
                              top_provider: { max_completion_tokens: 8192 },
                              supported_parameters: ["tools", "max_tokens"],
                              pricing: { prompt: null, completion: null },
                          },
                      ],
                  }),
        ),
    );
    expect(
        await admin.action(api.modelConfigurationActions.prepare, {
            model: "example/no-price",
            provider: "test",
            label: "Missing prices",
            requestKey: "no-price",
            approvedPrices: BASE_APPROVED_MODEL_PRICES,
        }),
    ).toMatchObject({ ready: false });
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0],
    ).toMatchObject({
        enabled: false,
        status: "failed",
        failure: "model_not_compatible",
    });
});

test("default initialization refuses a model that cannot satisfy structured agent contracts", async () => {
    const { admin } = await setup();
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/text-only",
            provider: "test",
            label: "Text only",
            requestKey: "text-only",
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: pending.catalogId,
        revision: pending.revision,
        descriptor: {
            contextWindow: 131072,
            maxTokens: 8192,
            reasoning: false,
            inputPrice: 0.03,
            outputPrice: 0.1,
            cacheReadPrice: 0.03,
            structuredOutputs: false,
        },
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "text-only", bytes: 1000 }],
    });
    await expect(
        admin.mutation(internal.modelConfiguration.initializePrepared, {
            catalogId: pending.catalogId,
            primary: true,
        }),
    ).rejects.toThrow("model_not_compatible");
    expect(
        (await admin.query(api.modelConfiguration.list, {})).assignments,
    ).toEqual([]);
});

test("a deliberate new preparation supersedes an interrupted one and fences its late result", async () => {
    const { admin } = await setup();
    const input = {
        model: "example/superseded",
        provider: "test",
        label: "Original",
        requestKey: "original",
    };
    const first = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        input,
    );
    const second = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            ...input,
            label: "Replacement",
            requestKey: "replacement",
            expectedRevision: first.revision,
        },
    );
    const result = {
        descriptor: {
            contextWindow: 131072,
            maxTokens: 8192,
            reasoning: false,
            inputPrice: 0.03,
            outputPrice: 0.1,
            cacheReadPrice: 0.03,
            structuredOutputs: true,
        },
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "supersession", bytes: 1000 }],
    };
    await expect(
        admin.mutation(internal.modelConfiguration.finishPreparation, {
            catalogId: first.catalogId,
            revision: first.revision,
            ...result,
        }),
    ).rejects.toThrow("model_configuration_conflict");
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: second.catalogId,
        revision: second.revision,
        ...result,
    });
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0],
    ).toMatchObject({ label: "Replacement", status: "ready", enabled: false });
});

test("revisionSystem returns a superseded revision sharing the current calibration signature and null after deletion", async () => {
    const { t, admin } = await setup();
    const descriptor = {
        contextWindow: 131072,
        maxTokens: 8192,
        reasoning: false,
        inputPrice: 0.03,
        outputPrice: 0.1,
        cacheReadPrice: 0.01,
        structuredOutputs: true,
    };
    const finish = {
        descriptor,
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "retained-revision-profile", bytes: 1000 }],
    };
    const first = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/retained-revision",
            provider: "example-provider",
            label: "Retained revision",
            requestKey: "prepare-retained-first",
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: first.catalogId,
        revision: first.revision,
        ...finish,
    });
    const retainedId = (await admin.query(api.modelConfiguration.list, {}))
        .models[0]?.currentRevisionId;
    if (!retainedId) throw new Error("Retained revision unavailable");
    const second = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/retained-revision",
            provider: "example-provider",
            label: "Retained revision",
            requestKey: "prepare-retained-second",
            expectedRevision: first.revision,
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: second.catalogId,
        revision: second.revision,
        ...finish,
    });
    const currentId = (await admin.query(api.modelConfiguration.list, {}))
        .models[0]?.currentRevisionId;
    expect(currentId).not.toBe(retainedId);
    const grouped = await t.query(
        internal.modelConfiguration.profileRevisionsSystem,
        { catalogId: first.catalogId, cursor: null },
    );
    expect(grouped.page.map((revision) => revision._id)).toEqual([currentId]);
    expect(
        await t.query(internal.modelConfiguration.revisionSystem, {
            revisionId: retainedId,
        }),
    ).toMatchObject({
        revisionId: retainedId,
        catalogId: first.catalogId,
        model: "example/retained-revision",
        provider: "example-provider",
        descriptor,
    });
    await t.run(async (ctx) => {
        await ctx.db.delete(retainedId);
    });
    expect(
        await t.query(internal.modelConfiguration.revisionSystem, {
            revisionId: retainedId,
        }),
    ).toBeNull();
});

test("a lost assignment acknowledgement replays its result even after catalogue disablement", async () => {
    const { admin } = await setup();
    const prepared = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/assignment-replay",
            provider: "test",
            label: "Replay",
            requestKey: "assignment-prepare",
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: prepared.catalogId,
        revision: prepared.revision,
        descriptor: {
            contextWindow: 131072,
            maxTokens: 8192,
            reasoning: false,
            inputPrice: 0.03,
            outputPrice: 0.1,
            cacheReadPrice: 0.03,
            structuredOutputs: true,
        },
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "assignment-profile", bytes: 1000 }],
    });
    const enabled = await admin.mutation(
        api.modelConfiguration.updateAvailability,
        {
            catalogId: prepared.catalogId,
            expectedRevision: prepared.revision,
            enabled: true,
            workbenchSelectable: true,
            requestKey: "assignment-enable",
        },
    );
    const assignment = {
        agent: "workbench" as const,
        catalogId: prepared.catalogId,
        expectedRevision: 0,
        requestKey: "assignment-save",
    };
    const saved = await admin.mutation(
        api.modelConfiguration.assign,
        assignment,
    );
    await admin.mutation(api.modelConfiguration.updateAvailability, {
        catalogId: prepared.catalogId,
        expectedRevision: enabled.revision,
        enabled: false,
        workbenchSelectable: false,
        requestKey: "assignment-disable",
    });
    expect(
        await admin.mutation(api.modelConfiguration.assign, assignment),
    ).toEqual(saved);
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0]?.enabled,
    ).toBe(false);
});

test("a Workbench default must be eligible for dossier selection", async () => {
    const { admin } = await setup();
    const prepared = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/hidden-default",
            provider: "test",
            label: "Hidden",
            requestKey: "hidden-prepare",
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: prepared.catalogId,
        revision: prepared.revision,
        descriptor: {
            contextWindow: 131072,
            maxTokens: 8192,
            reasoning: false,
            inputPrice: 0.03,
            outputPrice: 0.1,
            cacheReadPrice: 0.03,
            structuredOutputs: true,
        },
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "hidden-profile", bytes: 1000 }],
    });
    await admin.mutation(api.modelConfiguration.updateAvailability, {
        catalogId: prepared.catalogId,
        expectedRevision: prepared.revision,
        enabled: true,
        workbenchSelectable: false,
        requestKey: "hidden-enable",
    });
    await expect(
        admin.mutation(api.modelConfiguration.assign, {
            agent: "workbench",
            catalogId: prepared.catalogId,
            expectedRevision: 0,
            requestKey: "hidden-default",
        }),
    ).rejects.toThrow("model_unavailable");
    expect(
        (await admin.query(api.modelConfiguration.list, {})).assignments,
    ).toEqual([]);
});

test("initialization retries a confirmed metadata failure with a new attempt", async () => {
    const { t, admin } = await setup();
    const transport = vi.fn(
        async () => new Response("Unavailable", { status: 503 }),
    );
    vi.stubGlobal("fetch", transport);
    expect(
        await admin.action(api.modelConfigurationActions.initialize, {}),
    ).toEqual({ ready: false });
    expect(
        await admin.action(api.modelConfigurationActions.initialize, {}),
    ).toEqual({ ready: false });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(
        await t.run((ctx) => ctx.db.query("modelCatalog").first()),
    ).toMatchObject({ status: "failed", revision: 2 });
});

test("initialization leaves an engaged metadata preparation untouched", async () => {
    const { t, admin } = await setup();
    const model = INITIAL_MODEL_CATALOG[0];
    const claimed = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        { ...model, requestKey: "engaged-initial-preparation" },
    );
    const transport = vi.fn(
        async () => new Response("Unavailable", { status: 503 }),
    );
    vi.stubGlobal("fetch", transport);
    expect(
        await admin.action(api.modelConfigurationActions.initialize, {}),
    ).toEqual({ ready: false });
    expect(transport).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.get(claimed.catalogId))).toMatchObject({
        status: "preparing",
        revision: claimed.revision,
    });
});

test("repreparing a legacy entry keeps its identity and historical revision while removing its provider pin", async () => {
    const { t, admin } = await setup();
    const first = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "example/legacy",
            provider: "historical-provider",
            label: "Legacy",
            requestKey: "legacy-first",
        },
    );
    const descriptor = {
        contextWindow: 131072,
        maxTokens: 8192,
        reasoning: false,
        inputPrice: 0.03,
        outputPrice: 0.1,
        cacheReadPrice: 0.03,
        structuredOutputs: true,
    };
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: first.catalogId,
        revision: first.revision,
        descriptor,
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "legacy-profile", bytes: 1000 }],
    });
    const second = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            catalogId: first.catalogId,
            model: "example/legacy",
            label: "Legacy",
            requestKey: "legacy-second",
            expectedRevision: first.revision,
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: second.catalogId,
        revision: second.revision,
        descriptor,
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "openrouter-profile", bytes: 990 }],
    });
    expect(second.catalogId).toBe(first.catalogId);
    const revisions = await t.run((ctx) =>
        ctx.db
            .query("modelRevisions")
            .withIndex("by_catalog_and_revision", (q) =>
                q.eq("catalogId", first.catalogId),
            )
            .collect(),
    );
    expect(revisions).toHaveLength(2);
    expect(revisions[0]?.provider).toBe("historical-provider");
    expect(revisions[1]).not.toHaveProperty("provider");
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models,
    ).toHaveLength(1);
});

test("response coherence policy has central defaults and administrator-versioned thresholds", async () => {
    const { t, admin } = await setup();
    const before = await admin.query(api.modelConfiguration.list, {});
    expect(before.responseControl).toMatchObject({
        revision: 0,
        enabled: false,
        model: "typesafe/jev-1.14",
        contradictionThreshold: 0.9,
        supportThreshold: 0.8,
    });
    await expect(
        t.mutation(api.modelConfiguration.setResponseControl, {
            expectedRevision: 0,
            enabled: true,
            model: "typesafe/jev-1.14",
            contradictionThreshold: 0.95,
            supportThreshold: 0.7,
        }),
    ).rejects.toThrow("Not authenticated");
    await admin.mutation(api.modelConfiguration.setResponseControl, {
        expectedRevision: 0,
        enabled: true,
        model: "typesafe/jev-1.14",
        contradictionThreshold: 0.95,
        supportThreshold: 0.7,
    });
    expect(
        (await admin.query(api.modelConfiguration.list, {})).responseControl,
    ).toMatchObject({
        revision: 1,
        enabled: true,
        contradictionThreshold: 0.95,
        supportThreshold: 0.7,
    });
    await expect(
        admin.mutation(api.modelConfiguration.setResponseControl, {
            expectedRevision: 0,
            enabled: false,
            model: "typesafe/jev-1.14",
            contradictionThreshold: 0.9,
            supportThreshold: 0.8,
        }),
    ).rejects.toThrow("version_conflict");
    await expect(
        admin.mutation(api.modelConfiguration.setResponseControl, {
            expectedRevision: 1,
            enabled: true,
            model: "typesafe/jev-1.14",
            contradictionThreshold: 1.1,
            supportThreshold: 0.8,
        }),
    ).rejects.toThrow("response_control_policy_invalid");
});

import type { ModelRoute } from "@convex/integrations/modelRouting";
import { assert } from "vitest";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";

async function setupReasoningPreference(
    reasoningEfforts: NonNullable<ModelRoute["reasoningEffort"]>[],
) {
    const { t, admin } = await setup();
    const { catalogId, revision } = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: nativePiFixtureRoute.model,
            label: "Reasoning preference",
            requestKey: "prepare-preference",
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId,
        revision,
        descriptor: {
            ...fixtureModelDescriptor,
            reasoning: true,
            reasoningEfforts,
        },
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "preference-profile", bytes: 1000 }],
    });
    return { t, admin, catalogId };
}

test("an administrator changes reasoning through immutable revisions while explicit low remains selectable", async () => {
    const { t, admin, catalogId } = await setupReasoningPreference([
        "none",
        "low",
        "medium",
        "high",
    ]);
    const before = await admin.query(api.modelConfiguration.list, {});
    const catalog = before.models.find((m) => m._id === catalogId);
    assert(catalog?.currentRevisionId);
    expect(catalog.reasoning).toMatchObject({
        preference: "recommended",
        recommended: "medium",
        effective: "medium",
    });
    const originalRevisionId = catalog.currentRevisionId;
    const original = await t.run((ctx) => ctx.db.get(originalRevisionId));
    const args = {
        catalogId,
        expectedRevision: catalog.revision,
        preference: "low" as const,
        requestKey: "choose-low",
    };
    const changed = await admin.mutation(
        api.modelConfiguration.setReasoningPreference,
        args,
    );
    expect(
        await admin.mutation(
            api.modelConfiguration.setReasoningPreference,
            args,
        ),
    ).toEqual(changed);
    expect(await t.run((ctx) => ctx.db.get(originalRevisionId))).toEqual(
        original,
    );
    const after = await admin.query(api.modelConfiguration.list, {});
    expect(
        after.models.find((m) => m._id === catalogId)?.reasoning,
    ).toMatchObject({
        preference: "low",
        effective: "low",
        recommended: "medium",
    });
    await expect(
        admin.mutation(api.modelConfiguration.setReasoningPreference, {
            ...args,
            expectedRevision: changed.revision,
            preference: "max",
            requestKey: "unsupported",
        }),
    ).rejects.toThrow("model_effort_unavailable");
});

test("a failed preparation can change its preference before reprepare without enabling inference", async () => {
    const { t, admin, catalogId } = await setupReasoningPreference([
        "low",
        "medium",
    ]);
    const before = (
        await admin.query(api.modelConfiguration.list, {})
    ).models.find((model) => model._id === catalogId);
    assert(before);
    await t.run((ctx) =>
        ctx.db.patch(catalogId, { status: "failed", enabled: false }),
    );
    await admin.mutation(api.modelConfiguration.setReasoningPreference, {
        catalogId,
        expectedRevision: before.revision,
        requestKey: "recover-preference",
        preference: "recommended",
    });
    const after = (
        await admin.query(api.modelConfiguration.list, {})
    ).models.find((model) => model._id === catalogId);
    expect(after).toMatchObject({
        status: "failed",
        enabled: false,
        compatible: false,
        reasoning: { preference: "recommended", effective: "medium" },
    });
});

test("loopback browser metadata initializes real model settings without external requests", async () => {
    const { admin } = await setup();
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("E2E_MODEL_METADATA_FIXTURE", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    const external = vi.fn(() => {
        throw new Error("External requests forbidden");
    });
    vi.stubGlobal("fetch", external);
    try {
        expect(
            await admin.action(api.modelConfigurationActions.initialize, {}),
        ).toEqual({ ready: true });
        const view = await admin.query(api.modelConfiguration.list, {});
        expect(
            view.models.map((model) => ({
                label: model.label,
                enabled: model.enabled,
                compatible: model.compatible,
            })),
        ).toEqual([
            { label: "GLM-5.3-Flash", enabled: true, compatible: true },
            {
                label: "DeepSeek V4.1 Flash 1017",
                enabled: true,
                compatible: true,
            },
        ]);
        expect(
            view.assignments.some(
                (assignment) => assignment.agent === "workbench",
            ),
        ).toBe(true);
        expect(external).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllEnvs();
    }
    // A cold catalogue is initialized in full here (measured ~17 s), so this case
    // cannot share the suite default; the assertions are unchanged.
}, 60_000);

test.each([
    { fixtures: "false", origin: "http://127.0.0.1:3210" },
    { fixtures: "true", origin: "https://example.convex.cloud" },
])("browser metadata refuses fixture configuration outside enabled loopback: $fixtures $origin", async ({
    fixtures,
    origin,
}) => {
    const { admin } = await setup();
    vi.stubEnv("E2E_FIXTURES_ENABLED", fixtures);
    vi.stubEnv("E2E_MODEL_METADATA_FIXTURE", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", origin);
    const external = vi.fn(() => {
        throw new Error("External requests forbidden");
    });
    vi.stubGlobal("fetch", external);
    try {
        expect(
            await admin.action(api.modelConfigurationActions.initialize, {}),
        ).toEqual({ ready: false });
        const view = await admin.query(api.modelConfiguration.list, {});
        expect(view.assignments).toEqual([]);
        expect(
            view.models.every((model) => !model.enabled && !model.compatible),
        ).toBe(true);
        expect(external).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllEnvs();
    }
});

test.each([
    { mode: "unchanged_additive_catalog" as const },
    { mode: "changed_catalog_revision" as const },
])("configured route refuses missing DB profile before refresh and succeeds after refresh without altering model, effort or admitted pins ($mode)", async ({
    mode,
}) => {
    const { getAgentDefinition } = await import(
        "@convex/execution/agentCatalog"
    );
    const { agentToolSchemas } = await import(
        "@convex/execution/agentDefinition"
    );
    const { piInputProfileKey } = await import(
        "@convex/integrations/modelInput"
    );
    const { revisionRoute } = await import("@convex/modelConfiguration");
    const { seedInspectedEvidence } = await import(
        "@/__tests__/setup/source-preparation"
    );

    const f = await seedInspectedEvidence();
    const { admin, catalogId } = await installModel(
        f.t,
        { ...nativePiFixtureRoute, reasoningEffort: "low" },
        "saved_material_inspection",
        { reasoningEfforts: ["low", "medium"], reasoningDefault: "medium" },
    );

    const beforeCatalog = await f.t.run((ctx) => ctx.db.get(catalogId));
    const revisionId = beforeCatalog?.currentRevisionId;
    assert(revisionId);
    const revisionBefore = await f.t.run((ctx) => ctx.db.get(revisionId));
    assert(revisionBefore);
    const route = revisionRoute(revisionBefore);

    // Start an already-admitted mission on another effort pin and a mission whose profile is missing.
    const admittedMissionId = await f.t.mutation(
        internal.execution.missions.start,
        {
            runId: f.args.runId,
            corpusRevisionId: f.args.corpusRevisionId,
            definitionId: "saved_material_inspection_v1",
            requestKey: `profile-refresh-retained-${mode}`,
            expectedGeneration: 4,
        },
    );
    await f.t.run((ctx) =>
        ctx.db.patch(admittedMissionId, {
            objectiveKey: `saved-material-historical:${f.args.corpusRevisionId}`,
            modelRevisionId: revisionBefore._id,
            reasoningEffort: "medium",
        }),
    );
    const missingProfileMissionId = await f.t.mutation(
        internal.execution.missions.start,
        {
            runId: f.args.runId,
            corpusRevisionId: f.args.corpusRevisionId,
            definitionId: "saved_material_inspection_v1",
            requestKey: `profile-refresh-missing-${mode}`,
            expectedGeneration: 4,
        },
    );
    expect(missingProfileMissionId).not.toBe(admittedMissionId);
    await f.t.run((ctx) =>
        ctx.db.patch(missingProfileMissionId, {
            modelRevisionId: revisionBefore._id,
            reasoningEffort: "low",
        }),
    );

    // Simulate a database provisioned before the current inspection definition existed: remove its profile key from DB.
    const inspectionDefinition = getAgentDefinition(
        "saved_material_inspection_v1",
    );
    const profileKey = await piInputProfileKey({
        instructions: inspectionDefinition.instructions,
        operations: agentToolSchemas(inspectionDefinition),
        prompt: "",
        nativeConversation: inspectionDefinition.nativeConversation,
        contextRendering: inspectionDefinition.contextRendering,
        completionTransport: inspectionDefinition.completionTransport,
        nativeRoute: { ...route, reasoningEffort: "low" },
    });
    await f.t.run(async (ctx) => {
        const row = await ctx.db
            .query("nativeInputProfiles")
            .withIndex("by_key", (q) => q.eq("key", profileKey))
            .unique();
        if (row) await ctx.db.delete(row._id);
        if (mode === "changed_catalog_revision") {
            await ctx.db.patch(catalogId, {
                preparedProfileCatalog: "stale-previous-catalog-revision",
            });
        }
    });

    const { modelPrepared } = await import("@convex/modelConfiguration");
    const catalogBeforeRefresh = await f.t.run((ctx) => ctx.db.get(catalogId));
    assert(catalogBeforeRefresh);
    expect(modelPrepared(catalogBeforeRefresh)).toBe(
        mode === "unchanged_additive_catalog",
    );
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models.find(
            (model) => model._id === catalogId,
        )?.compatible,
    ).toBe(mode === "unchanged_additive_catalog");

    // The retained-profile mission continues working, while the mission whose profile was removed explicitly blocks before refresh.
    const retainedBefore = await f.t.query(internal.execution.context.build, {
        missionId: admittedMissionId,
        expectedGeneration: 4,
    });
    expect(retainedBefore.kind).toBe("ready");
    await expect(
        f.t.query(internal.execution.context.build, {
            missionId: missingProfileMissionId,
            expectedGeneration: 4,
        }),
    ).rejects.toThrow("model_input_profile_unavailable");

    // Explicit offline refresh supplies the missing DB profile without network I/O or changing model/effort/pins.
    const external = vi.fn(() => {
        throw new Error("External network forbidden during profile refresh");
    });
    vi.stubGlobal("fetch", external);
    let cursor: string | null = null;
    do {
        const page: { isDone: boolean; continueCursor: string | null } =
            await admin.action(api.modelConfigurationActions.refreshProfiles, {
                catalogId,
                cursor,
            });
        cursor = page.isDone ? null : page.continueCursor;
    } while (cursor !== null);
    expect(external).not.toHaveBeenCalled();

    const afterCatalog = await f.t.run((ctx) => ctx.db.get(catalogId));
    expect(afterCatalog?.currentRevisionId).toBe(
        beforeCatalog.currentRevisionId,
    );
    expect(afterCatalog?.model).toBe(beforeCatalog.model);
    expect(afterCatalog?.provider).toBe(beforeCatalog.provider);
    assert(afterCatalog);
    expect(modelPrepared(afterCatalog)).toBe(true);
    const afterRevision = await f.t.run((ctx) => ctx.db.get(revisionId));
    expect(afterRevision?.reasoningPreference).toBe(
        revisionBefore.reasoningPreference,
    );
    expect(afterRevision?.reasoningEffort).toBe(revisionBefore.reasoningEffort);
    expect(
        (await f.t.run((ctx) => ctx.db.get(admittedMissionId)))
            ?.modelRevisionId,
    ).toBe(revisionBefore._id);

    // After refresh, both missions resolve their DB profiles cleanly.
    const retainedAfter = await f.t.query(internal.execution.context.build, {
        missionId: admittedMissionId,
        expectedGeneration: 4,
    });
    const missingProfileAfter = await f.t.query(
        internal.execution.context.build,
        {
            missionId: missingProfileMissionId,
            expectedGeneration: 4,
        },
    );
    expect(retainedAfter.kind).toBe("ready");
    expect(missingProfileAfter.kind).toBe("ready");
}, 30000);

test("automatic stale-profile refresh repairs a stale catalog without an administrator identity", async () => {
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    const { modelPrepared } = await import("@convex/modelConfiguration");
    const { t } = await setup();
    const { catalogId } = await installModel(
        t,
        { ...nativePiFixtureRoute, reasoningEffort: "low" },
        "saved_material_inspection",
        { reasoningEfforts: ["low", "medium"], reasoningDefault: "medium" },
    );
    const deleted = await t.run(async (ctx) => {
        const row = await ctx.db.query("nativeInputProfiles").first();
        assert(row);
        await ctx.db.delete(row._id);
        await ctx.db.patch(catalogId, {
            preparedProfileCatalog: "stale-previous-catalog-revision",
        });
        return row;
    });
    const stale = await t.run((ctx) => ctx.db.get(catalogId));
    assert(stale);
    expect(modelPrepared(stale)).toBe(false);
    const external = vi.fn(() => {
        throw new Error("External network forbidden during profile refresh");
    });
    vi.stubGlobal("fetch", external);
    const outcome = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(external).not.toHaveBeenCalled();
    expect(outcome.failed).toEqual([]);
    expect(outcome.refreshed).toContain(catalogId);
    const repaired = await t.run((ctx) => ctx.db.get(catalogId));
    assert(repaired);
    expect(modelPrepared(repaired)).toBe(true);
    expect(repaired.autoProfileRefreshFailure).toBeUndefined();
    const restored = await t.run((ctx) =>
        ctx.db
            .query("nativeInputProfiles")
            .withIndex("by_key", (q) => q.eq("key", deleted.key))
            .unique(),
    );
    expect(restored?.bytes).toBe(deleted.bytes);
});

test("automatic stale-profile refresh leaves a current catalog untouched", async () => {
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    const { t } = await setup();
    const { catalogId } = await installModel(
        t,
        { ...nativePiFixtureRoute, reasoningEffort: "low" },
        "saved_material_inspection",
        { reasoningEfforts: ["low", "medium"], reasoningDefault: "medium" },
    );
    const before = await t.run(async (ctx) => ({
        catalog: await ctx.db.get(catalogId),
        profiles: await ctx.db.query("nativeInputProfiles").collect(),
    }));
    const outcome = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(outcome).toEqual({ refreshed: [], failed: [] });
    const after = await t.run(async (ctx) => ({
        catalog: await ctx.db.get(catalogId),
        profiles: await ctx.db.query("nativeInputProfiles").collect(),
    }));
    expect(after.catalog).toEqual(before.catalog);
    expect(after.profiles).toEqual(before.profiles);
});

test("automatic stale-profile refresh records an explicit failure without marking the catalog prepared, and manual refresh still repairs it", async () => {
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    const { modelPrepared } = await import("@convex/modelConfiguration");
    const { t, admin, catalogId } = await (async () => {
        const { t, admin } = await setup();
        const installed = await installModel(
            t,
            { ...nativePiFixtureRoute, reasoningEffort: "low" },
            "saved_material_inspection",
            {
                reasoningEfforts: ["low", "medium"],
                reasoningDefault: "medium",
            },
        );
        return { t, admin, catalogId: installed.catalogId };
    })();
    const corrupted = await t.run(async (ctx) => {
        const row = await ctx.db.query("nativeInputProfiles").first();
        assert(row);
        await ctx.db.patch(row._id, { bytes: 0 });
        await ctx.db.patch(catalogId, {
            preparedProfileCatalog: "stale-previous-catalog-revision",
        });
        return row;
    });
    const outcome = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(outcome.failed).toEqual([catalogId]);
    const failedCatalog = await t.run((ctx) => ctx.db.get(catalogId));
    assert(failedCatalog);
    expect(modelPrepared(failedCatalog)).toBe(false);
    expect(failedCatalog.preparedProfileCatalog).toBe(
        "stale-previous-catalog-revision",
    );
    expect(failedCatalog.autoProfileRefreshFailure).toBeTruthy();
    await t.run((ctx) =>
        ctx.db.patch(corrupted._id, { bytes: corrupted.bytes }),
    );
    let cursor: string | null = null;
    do {
        const page: { isDone: boolean; continueCursor: string | null } =
            await admin.action(api.modelConfigurationActions.refreshProfiles, {
                catalogId,
                cursor,
            });
        cursor = page.isDone ? null : page.continueCursor;
    } while (cursor !== null);
    const repaired = await t.run((ctx) => ctx.db.get(catalogId));
    assert(repaired);
    expect(modelPrepared(repaired)).toBe(true);
    expect(repaired.autoProfileRefreshFailure).toBeUndefined();
}, 30000);

async function installStaleCatalog() {
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    const { t, admin } = await setup();
    const { catalogId } = await installModel(
        t,
        { ...nativePiFixtureRoute, reasoningEffort: "low" },
        "saved_material_inspection",
        { reasoningEfforts: ["low", "medium"], reasoningDefault: "medium" },
    );
    const deleted = await t.run(async (ctx) => {
        const row = await ctx.db.query("nativeInputProfiles").first();
        assert(row);
        await ctx.db.delete(row._id);
        await ctx.db.patch(catalogId, {
            preparedProfileCatalog: "stale-previous-catalog-revision",
        });
        return row;
    });
    const stale = await t.run((ctx) => ctx.db.get(catalogId));
    assert(stale?.currentRevisionId);
    return {
        t,
        admin,
        catalogId,
        deleted,
        revisionId: stale.currentRevisionId,
    };
}

test("automatic refresh does not process a catalog under a live claim and reclaims it after expiry", async () => {
    const { modelPrepared } = await import("@convex/modelConfiguration");
    const { t, catalogId, deleted } = await installStaleCatalog();
    const claimedUntil = Date.now() + 60_000;
    await t.run((ctx) =>
        ctx.db.patch(catalogId, {
            autoProfileRefreshClaimedUntil: claimedUntil,
            autoProfileRefreshClaim: "other-claim",
        }),
    );
    const before = await t.run((ctx) => ctx.db.get(catalogId));
    expect(
        await t.query(internal.modelConfiguration.staleProfileCatalogs, {
            now: Date.now(),
        }),
    ).not.toContain(catalogId);
    const blocked = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(blocked).toEqual({ refreshed: [], failed: [] });
    expect(await t.run((ctx) => ctx.db.get(catalogId))).toEqual(before);
    expect(
        await t.run((ctx) =>
            ctx.db
                .query("nativeInputProfiles")
                .withIndex("by_key", (q) => q.eq("key", deleted.key))
                .unique(),
        ),
    ).toBeNull();
    await t.run((ctx) =>
        ctx.db.patch(catalogId, {
            autoProfileRefreshClaimedUntil: Date.now() - 1,
        }),
    );
    const reclaimed = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(reclaimed.failed).toEqual([]);
    expect(reclaimed.refreshed).toContain(catalogId);
    const repaired = await t.run((ctx) => ctx.db.get(catalogId));
    assert(repaired);
    expect(modelPrepared(repaired)).toBe(true);
    expect(
        await t.run((ctx) =>
            ctx.db
                .query("nativeInputProfiles")
                .withIndex("by_key", (q) => q.eq("key", deleted.key))
                .unique(),
        ),
    ).toMatchObject({ bytes: deleted.bytes });
}, 30000);

test("automatic refresh does not process a catalog in failure backoff and retries after expiry", async () => {
    const { modelPrepared } = await import("@convex/modelConfiguration");
    const { t, catalogId } = await installStaleCatalog();
    await t.run((ctx) =>
        ctx.db.patch(catalogId, {
            autoProfileRefreshFailure: "profile_refresh_failed",
            autoProfileRefreshClaimedUntil: Date.now() + 60_000,
        }),
    );
    const before = await t.run((ctx) => ctx.db.get(catalogId));
    expect(
        await t.query(internal.modelConfiguration.staleProfileCatalogs, {
            now: Date.now(),
        }),
    ).not.toContain(catalogId);
    const blocked = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(blocked).toEqual({ refreshed: [], failed: [] });
    expect(await t.run((ctx) => ctx.db.get(catalogId))).toEqual(before);
    await t.run((ctx) =>
        ctx.db.patch(catalogId, {
            autoProfileRefreshClaimedUntil: Date.now() - 1,
        }),
    );
    const retried = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(retried.failed).toEqual([]);
    expect(retried.refreshed).toContain(catalogId);
    const repaired = await t.run((ctx) => ctx.db.get(catalogId));
    assert(repaired);
    expect(modelPrepared(repaired)).toBe(true);
    expect(repaired.autoProfileRefreshFailure).toBeUndefined();
}, 30000);

test("a stale automatic finisher cannot overwrite a newer claim or its recorded failure", async () => {
    const { t, catalogId } = await installStaleCatalog();
    const now = Date.now();
    const claimA = await t.mutation(
        internal.modelConfiguration.claimAutoProfileRefresh,
        {
            catalogId,
            now,
            claimedUntil: now + 60_000,
            claimToken: "claim-a",
        },
    );
    expect(claimA).toBe("claim-a");
    const renewedWrong = await t.mutation(
        internal.modelConfiguration.renewAutoProfileRefresh,
        { catalogId, claimToken: "claim-x", claimedUntil: now + 120_000 },
    );
    expect(renewedWrong).toBe(false);
    expect(
        (await t.run((ctx) => ctx.db.get(catalogId)))
            ?.autoProfileRefreshClaimedUntil,
    ).toBe(now + 60_000);
    const renewedUntil = now + 180_000;
    expect(
        await t.mutation(internal.modelConfiguration.renewAutoProfileRefresh, {
            catalogId,
            claimToken: "claim-a",
            claimedUntil: renewedUntil,
        }),
    ).toBe(true);
    expect(
        (await t.run((ctx) => ctx.db.get(catalogId)))
            ?.autoProfileRefreshClaimedUntil,
    ).toBe(renewedUntil);
    await t.run((ctx) =>
        ctx.db.patch(catalogId, {
            autoProfileRefreshClaimedUntil: Date.now() - 1,
        }),
    );
    const later = Date.now();
    const claimBUntil = later + 60_000;
    expect(
        await t.mutation(internal.modelConfiguration.claimAutoProfileRefresh, {
            catalogId,
            now: later,
            claimedUntil: claimBUntil,
            claimToken: "claim-b",
        }),
    ).toBe("claim-b");
    const staleFinish = await t.mutation(
        internal.modelConfiguration.finishAutoProfileRefresh,
        {
            catalogId,
            claimToken: "claim-a",
            failure: "stale_failure",
            blockedUntil: later + 900_000,
        },
    );
    expect(staleFinish).toEqual({ applied: false, recordedFailure: false });
    const afterStale = await t.run((ctx) => ctx.db.get(catalogId));
    assert(afterStale);
    expect(afterStale.autoProfileRefreshFailure).toBeUndefined();
    expect(afterStale.autoProfileRefreshClaim).toBe("claim-b");
    expect(afterStale.autoProfileRefreshClaimedUntil).toBe(claimBUntil);
    const blockedUntil = later + 900_000;
    const finishB = await t.mutation(
        internal.modelConfiguration.finishAutoProfileRefresh,
        {
            catalogId,
            claimToken: "claim-b",
            failure: "real_failure",
            blockedUntil,
        },
    );
    expect(finishB).toEqual({ applied: true, recordedFailure: true });
    const staleSuccess = await t.mutation(
        internal.modelConfiguration.finishAutoProfileRefresh,
        { catalogId, claimToken: "claim-a", blockedUntil: later + 1_800_000 },
    );
    expect(staleSuccess).toEqual({ applied: false, recordedFailure: false });
    const afterB = await t.run((ctx) => ctx.db.get(catalogId));
    assert(afterB);
    expect(afterB.autoProfileRefreshFailure).toBe("real_failure");
    expect(afterB.autoProfileRefreshClaim).toBeUndefined();
    expect(afterB.autoProfileRefreshClaimedUntil).toBe(blockedUntil);
}, 30000);

test("a manual admin stamp transfers the claim so a stale automatic finisher is a no-op", async () => {
    const { t, admin, catalogId, revisionId } = await installStaleCatalog();
    const now = Date.now();
    expect(
        await t.mutation(internal.modelConfiguration.claimAutoProfileRefresh, {
            catalogId,
            now,
            claimedUntil: now + 60_000,
            claimToken: "claim-a",
        }),
    ).toBe("claim-a");
    await admin.mutation(internal.modelConfiguration.retainRefreshedProfiles, {
        revisionId,
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [],
    });
    const stamped = await t.run((ctx) => ctx.db.get(catalogId));
    assert(stamped);
    expect(stamped.autoProfileRefreshClaim).toBeUndefined();
    expect(stamped.autoProfileRefreshClaimedUntil).toBeUndefined();
    const staleFinish = await t.mutation(
        internal.modelConfiguration.finishAutoProfileRefresh,
        {
            catalogId,
            claimToken: "claim-a",
            failure: "stale_failure",
            blockedUntil: now + 900_000,
        },
    );
    expect(staleFinish).toEqual({ applied: false, recordedFailure: false });
    expect(await t.run((ctx) => ctx.db.get(catalogId))).toEqual(stamped);
}, 30000);

test("automatic refresh records a failure when pagination completes without preparing the catalog", async () => {
    const { nativePiFixtureRoute } = await import(
        "@/__tests__/setup/pi-native"
    );
    const { modelPrepared } = await import("@convex/modelConfiguration");
    const { t } = await setup();
    const { catalogId } = await installModel(
        t,
        { ...nativePiFixtureRoute, reasoningEffort: "low" },
        "saved_material_inspection",
        { reasoningEfforts: ["low", "medium"], reasoningDefault: "medium" },
    );
    await t.run(async (ctx) => {
        for (const revision of await ctx.db
            .query("modelRevisions")
            .withIndex("by_catalog_and_revision", (q) =>
                q.eq("catalogId", catalogId),
            )
            .collect())
            await ctx.db.delete(revision._id);
        await ctx.db.patch(catalogId, {
            preparedProfileCatalog: "stale-previous-catalog-revision",
        });
    });
    const outcome = await t.action(
        internal.modelConfigurationActions.refreshStaleProfiles,
        {},
    );
    expect(outcome.refreshed).toEqual([]);
    expect(outcome.failed).toEqual([catalogId]);
    const failedCatalog = await t.run((ctx) => ctx.db.get(catalogId));
    assert(failedCatalog);
    expect(modelPrepared(failedCatalog)).toBe(false);
    expect(failedCatalog.autoProfileRefreshFailure).toBe(
        "profile_refresh_unprepared",
    );
    expect(failedCatalog.autoProfileRefreshClaimedUntil).toBeGreaterThan(
        Date.now(),
    );
}, 30000);

test("profile reads reject a transaction exceeding 256 keys", async () => {
    const { admin } = await setup();
    await expect(
        admin.query(internal.modelConfiguration.profiles, {
            keys: Array.from({ length: 257 }, (_, i) => `missing:${i}`),
        }),
    ).rejects.toThrow("model_not_compatible");
});

test("staged profile chunks do not publish preparation readiness before the final batch", async () => {
    const { admin, t } = await setup();
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "fixture/batched",
            label: "Batched",
            requestKey: "batched",
        },
    );
    const profiles = Array.from({ length: 256 }, (_, i) => ({
        key: `batch:${i}`,
        bytes: 100,
    }));
    await admin.mutation(internal.modelConfiguration.retainNativeProfileBatch, {
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles,
    });
    const staged = await t.run((ctx) => ctx.db.get(pending.catalogId));
    expect(staged?.status).toBe("preparing");
    expect(staged?.preparedProfileCatalog).toBeUndefined();
    expect(
        await admin.query(internal.modelConfiguration.profiles, {
            keys: ["batch:0", "batch:255"],
        }),
    ).toEqual([profiles[0], profiles[255]]);
    await expect(
        admin.mutation(internal.modelConfiguration.retainNativeProfileBatch, {
            profileCatalog: NATIVE_PROFILE_CATALOG,
            profiles: [...profiles, { key: "overflow", bytes: 100 }],
        }),
    ).rejects.toThrow("model_not_compatible");
    expect(
        await admin.query(internal.modelConfiguration.profiles, {
            keys: ["overflow"],
        }),
    ).toEqual([]);
    await expect(
        admin.mutation(internal.modelConfiguration.retainNativeProfileBatch, {
            profileCatalog: "stale",
            profiles: [{ key: "stale", bytes: 100 }],
        }),
    ).rejects.toThrow("model_profile_version_conflict");
});

test.each([
    { provider: undefined, bound: 0 },
    { provider: undefined, bound: 1.5 },
    { provider: "pinned", bound: 8192 },
])("preparation refuses an invalid verified route envelope at persistence: %j", async ({
    provider,
    bound,
}) => {
    const { t, admin } = await setup();
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: "fixture/invalid-envelope",
            provider,
            label: "Invalid envelope",
            requestKey: "invalid-envelope",
        },
    );
    await expect(
        admin.mutation(internal.modelConfiguration.finishPreparation, {
            catalogId: pending.catalogId,
            revision: pending.revision,
            descriptor: {
                ...fixtureModelDescriptor,
                verifiedRouteMaxOutputTokens: bound,
            },
            profileCatalog: NATIVE_PROFILE_CATALOG,
            profiles: [],
        }),
    ).rejects.toThrow("model_not_compatible");
    expect(
        await t.run((ctx) => ctx.db.query("modelRevisions").collect()),
    ).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(pending.catalogId))).toMatchObject({
        status: "preparing",
    });
});

test("failed endpoint metadata settles preparation without publishing a partial verified revision", async () => {
    const { t, admin } = await setup();
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url) => {
            if (String(url).endsWith("/endpoints"))
                throw new Error("metadata unavailable");
            return Response.json({
                data: [
                    {
                        id: "fixture/failed-envelope",
                        context_length: 131072,
                        top_provider: { max_completion_tokens: 8192 },
                        supported_parameters: ["tools", "max_tokens"],
                        pricing: {
                            prompt: "0.00000003",
                            completion: "0.0000001",
                        },
                    },
                ],
            });
        }),
    );
    const prepared = await admin.action(api.modelConfigurationActions.prepare, {
        model: "fixture/failed-envelope",
        label: "Failed envelope",
        requestKey: "failed-envelope",
        approvedPrices: BASE_APPROVED_MODEL_PRICES,
    });
    expect(prepared.ready).toBe(false);
    expect(
        await t.run((ctx) => ctx.db.query("modelRevisions").collect()),
    ).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(prepared.catalogId))).toMatchObject({
        status: "failed",
    });
});

function declaredWindowMetadata(model: string) {
    return vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://openrouter.ai/api/v1/models/user")
            return Response.json({
                data: [
                    {
                        id: model,
                        context_length: 1048576,
                        pricing: {
                            prompt: "0.00000003",
                            completion: "0.0000001",
                        },
                        top_provider: { max_completion_tokens: 131072 },
                        supported_parameters: ["tools", "max_tokens"],
                    },
                ],
            });
        if (url === `https://openrouter.ai/api/v1/models/${model}/endpoints`)
            return Response.json({
                data: {
                    id: model,
                    endpoints: [
                        {
                            status: 0,
                            context_length: 1048576,
                            max_completion_tokens: 131072,
                            pricing: {
                                prompt: "0.00000003",
                                completion: "0.0000001",
                                input_cache_read: "0.00000001",
                            },
                            supported_parameters: ["tools", "max_tokens"],
                        },
                    ],
                },
            });
        throw new Error(
            "Inference and unapproved metadata requests are forbidden",
        );
    });
}

/** Prepares the declared-window fixture model with an administrator-declared context window. */
async function prepareDeclaredWindow(declaredContextWindow: number) {
    const { t, admin } = await setup();
    const model = "example/declared-window";
    vi.stubGlobal("fetch", declaredWindowMetadata(model));
    const preparing = admin.action(api.modelConfigurationActions.prepare, {
        model,
        label: "Declared window",
        requestKey: `declared-window-${declaredContextWindow}`,
        declaredContextWindow,
        approvedPrices: BASE_APPROVED_MODEL_PRICES,
    });
    return { t, preparing };
}

test("a declared context window reduces the prepared model capacity that every consumer reads", async () => {
    const { t, preparing } = await prepareDeclaredWindow(65536);
    expect((await preparing).ready).toBe(true);
    const revision = await t.run((ctx) =>
        ctx.db.query("modelRevisions").first(),
    );
    expect(revision?.descriptor).toMatchObject({
        contextWindow: 65536,
        maxTokens: 131072,
        verifiedRouteMaxOutputTokens: 65536,
    });
    const profiles = await t.run((ctx) =>
        ctx.db.query("nativeInputProfiles").collect(),
    );
    expect(profiles.length).toBeGreaterThan(0);
    for (const profile of profiles)
        expect(profile.effectiveMaxOutputTokens).toBeLessThanOrEqual(65536);
});

test.each([
    { declaredContextWindow: 32767, failure: "invalid_model_configuration" },
    { declaredContextWindow: 1048577, failure: "model_not_compatible" },
])("a declared context window outside the model's real capacity is refused: $declaredContextWindow", async ({
    declaredContextWindow,
    failure,
}) => {
    const { t, preparing } = await prepareDeclaredWindow(declaredContextWindow);
    if (failure === "invalid_model_configuration")
        await expect(preparing).rejects.toThrow(failure);
    else {
        expect((await preparing).ready).toBe(false);
        expect(
            await t.run((ctx) => ctx.db.query("modelCatalog").first()),
        ).toMatchObject({ status: "failed", failure });
    }
    expect(
        await t.run((ctx) => ctx.db.query("modelRevisions").collect()),
    ).toEqual([]);
});

const HAIKU = "anthropic/claude-haiku-5.5";

/** Serves the loopback fixture metadata through fetch; optional override prices simulate a listed price rise. */
function stubHaikuMetadata(override?: {
    prompt?: string;
    completion?: string;
}) {
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("E2E_MODEL_METADATA_FIXTURE", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    const catalog = structuredClone(
        browserModelMetadata("https://openrouter.ai/api/v1/models/user"),
    ) as {
        data: Array<{
            id?: string;
            pricing?: {
                overrides?: Array<{ prompt: string; completion: string }>;
            };
        }>;
    };
    const endpoints = browserModelMetadata(
        `https://openrouter.ai/api/v1/models/${HAIKU}/endpoints`,
    ) as {
        data: {
            endpoints: Array<{
                pricing?: {
                    overrides?: Array<{ prompt: string; completion: string }>;
                };
            }>;
        };
    };
    vi.stubEnv("E2E_MODEL_METADATA_FIXTURE", "false");
    const entries = [
        catalog.data.find((row) => row.id === HAIKU)?.pricing?.overrides?.[0],
        endpoints.data.endpoints[0]?.pricing?.overrides?.[0],
    ];
    for (const entry of entries) {
        if (entry && override?.prompt !== undefined)
            entry.prompt = override.prompt;
        if (entry && override?.completion !== undefined)
            entry.completion = override.completion;
    }
    const metadataFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://openrouter.ai/api/v1/models/user")
            return Response.json(catalog);
        if (url === `https://openrouter.ai/api/v1/models/${HAIKU}/endpoints`)
            return Response.json(endpoints);
        throw new Error("Unapproved metadata request");
    });
    vi.stubGlobal("fetch", metadataFetch);
    return metadataFetch;
}

async function currentDescriptor(t: Awaited<ReturnType<typeof setup>>["t"]) {
    return t.run(async (ctx) => {
        const catalog = await ctx.db.query("modelCatalog").first();
        return catalog?.currentRevisionId
            ? (await ctx.db.get(catalog.currentRevisionId))?.descriptor
            : undefined;
    });
}

test("a new model is not prepared until its prices are approved", async () => {
    const { t, admin } = await setup();
    stubHaikuMetadata();
    const input = {
        model: HAIKU,
        label: "Claude Haiku 5.5",
        requestKey: "haiku-unapproved",
    };
    expect(
        await admin.action(api.modelConfigurationActions.prepare, input),
    ).toMatchObject({ ready: false, failure: "price_approval_required" });
    const before = (await admin.query(api.modelConfiguration.list, {})).models;
    expect(before).toMatchObject([
        {
            model: HAIKU,
            provider: "anthropic",
            status: "failed",
            failure: "price_approval_required",
        },
    ]);
    const approved = await admin.action(api.modelConfigurationActions.prepare, {
        ...input,
        catalogId: before[0]?._id,
        expectedRevision: before[0]?.revision,
        requestKey: "haiku-approved",
        approvedPrices: { input: 0.625, output: 2.5 },
    });
    expect(approved.ready).toBe(true);
    expect((await currentDescriptor(t))?.approvedPrices).toEqual({
        input: 0.625,
        output: 2.5,
    });
});

test("a new model under the base ceiling still requires approval, including on retry", async () => {
    const { admin } = await setup();
    const model = "example/cheap-unapproved";
    vi.stubGlobal("fetch", declaredWindowMetadata(model));
    const input = {
        model,
        label: "Cheap unapproved model",
        requestKey: "cheap-unapproved",
    };
    const first = await admin.action(
        api.modelConfigurationActions.prepare,
        input,
    );
    expect(first).toMatchObject({
        ready: false,
        failure: "price_approval_required",
    });
    const retry = await admin.action(api.modelConfigurationActions.prepare, {
        ...input,
        catalogId: first.catalogId,
        expectedRevision: first.revision,
        requestKey: "cheap-unapproved-retry",
    });
    expect(retry).toMatchObject({
        ready: false,
        failure: "price_approval_required",
        catalogId: first.catalogId,
    });
});

test("a price increase above the approval is refused until approved again", async () => {
    const { t, admin } = await setup();
    stubHaikuMetadata();
    const input = {
        model: HAIKU,
        label: "Claude Haiku 5.5",
        requestKey: "haiku-approval",
        approvedPrices: { input: 0.625, output: 2.5 },
    };
    const first = await admin.action(
        api.modelConfigurationActions.prepare,
        input,
    );
    expect(first.ready).toBe(true);
    const currentRevisionId = (
        await admin.query(api.modelConfiguration.list, {})
    ).models[0]?.currentRevisionId;
    expect(currentRevisionId).toBeTruthy();

    stubHaikuMetadata({ prompt: "0.0000007" });
    const refusedInput = await admin.action(
        api.modelConfigurationActions.prepare,
        {
            model: input.model,
            label: input.label,
            requestKey: "haiku-input-price-rise",
            catalogId: first.catalogId,
            expectedRevision: first.revision,
        },
    );
    expect(refusedInput).toMatchObject({
        ready: false,
        failure: "price_approval_required",
    });
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0]
            ?.currentRevisionId,
    ).toBe(currentRevisionId);

    stubHaikuMetadata({ completion: "0.000003" });
    const refused = await admin.action(api.modelConfigurationActions.prepare, {
        model: input.model,
        label: input.label,
        requestKey: "haiku-price-rise",
        catalogId: first.catalogId,
        expectedRevision: refusedInput.revision,
    });
    expect(refused).toMatchObject({
        ready: false,
        failure: "price_approval_required",
    });
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0]
            ?.currentRevisionId,
    ).toBe(currentRevisionId);

    const approved = await admin.action(api.modelConfigurationActions.prepare, {
        model: input.model,
        label: input.label,
        requestKey: "haiku-price-rise-approved",
        catalogId: first.catalogId,
        expectedRevision: refused.revision,
        approvedPrices: { input: 0.625, output: 3 },
    });
    expect(approved.ready).toBe(true);
    expect((await currentDescriptor(t))?.approvedPrices).toEqual({
        input: 0.625,
        output: 3,
    });
});

test("an existing model keeps the earlier ceiling as approved", async () => {
    const { t, admin } = await setup();
    const model = "example/legacy-ceiling";
    const descriptor = {
        contextWindow: 131072,
        maxTokens: 8192,
        reasoning: false,
        inputPrice: 0.03,
        outputPrice: 0.1,
        cacheReadPrice: 0.01,
        structuredOutputs: true,
    };
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model,
            label: "Legacy ceiling",
            requestKey: "legacy-ceiling-first",
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: pending.catalogId,
        revision: pending.revision,
        descriptor,
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "legacy-ceiling-profile", bytes: 1000 }],
    });
    let listedCompletion = "0.0000001";
    const fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://openrouter.ai/api/v1/models/user")
            return Response.json({
                data: [
                    {
                        id: model,
                        context_length: descriptor.contextWindow,
                        top_provider: {
                            max_completion_tokens: descriptor.maxTokens,
                        },
                        pricing: {
                            prompt: "0.00000003",
                            completion: listedCompletion,
                            input_cache_read: "0.00000001",
                        },
                        supported_parameters: ["tools", "max_tokens"],
                    },
                ],
            });
        if (url === `https://openrouter.ai/api/v1/models/${model}/endpoints`)
            return Response.json({
                data: { id: model, endpoints: [] },
            });
        throw new Error("Unapproved metadata request");
    });
    vi.stubGlobal("fetch", fetch);
    const prepared = await admin.action(api.modelConfigurationActions.prepare, {
        model,
        label: "Legacy ceiling",
        requestKey: "legacy-ceiling-second",
        catalogId: pending.catalogId,
        expectedRevision: pending.revision,
    });
    expect(prepared.ready).toBe(true);
    const currentRevisionId = (
        await admin.query(api.modelConfiguration.list, {})
    ).models[0]?.currentRevisionId;
    expect((await currentDescriptor(t))?.approvedPrices).toBeUndefined();

    listedCompletion = "0.0000007";
    const refused = await admin.action(api.modelConfigurationActions.prepare, {
        model,
        label: "Legacy ceiling",
        requestKey: "legacy-ceiling-above-base",
        catalogId: pending.catalogId,
        expectedRevision: prepared.revision,
    });
    expect(refused).toMatchObject({
        ready: false,
        failure: "price_approval_required",
    });
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0]
            ?.currentRevisionId,
    ).toBe(currentRevisionId);

    const next = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model,
            label: "Legacy ceiling",
            requestKey: "legacy-ceiling-direct",
            catalogId: pending.catalogId,
            expectedRevision: refused.revision,
        },
    );
    await expect(
        admin.mutation(internal.modelConfiguration.finishPreparation, {
            catalogId: next.catalogId,
            revision: next.revision,
            descriptor: {
                ...descriptor,
                inputPrice: 0.2,
                outputPrice: 0.7,
            },
            profileCatalog: NATIVE_PROFILE_CATALOG,
            profiles: [{ key: "legacy-ceiling-profile", bytes: 1000 }],
        }),
    ).rejects.toThrow("price_approval_required");
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0]
            ?.currentRevisionId,
    ).toBe(currentRevisionId);
});

test("a Claude model stays on Anthropic when only its name is edited", async () => {
    const { t, admin } = await setup();
    stubHaikuMetadata();
    const first = await admin.action(api.modelConfigurationActions.prepare, {
        model: HAIKU,
        label: "Claude Haiku 5.5",
        requestKey: "claude-rename-first",
        approvedPrices: { input: 0.625, output: 2.5 },
    });
    expect(first.ready).toBe(true);
    const renamed = await admin.action(api.modelConfigurationActions.prepare, {
        model: HAIKU,
        label: "Claude Haiku 5.5 renamed",
        catalogId: first.catalogId,
        expectedRevision: first.revision,
        requestKey: "claude-rename-second",
    });
    expect(renamed.ready).toBe(true);
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models,
    ).toHaveLength(1);
    const revisions = await t.run((ctx) =>
        ctx.db
            .query("modelRevisions")
            .withIndex("by_catalog_and_revision", (q) =>
                q.eq("catalogId", first.catalogId),
            )
            .collect(),
    );
    expect(revisions).toHaveLength(2);
    expect(revisions.map((revision) => revision.provider)).toEqual([
        "anthropic",
        "anthropic",
    ]);
    expect(
        revisions.map((revision) => revision.descriptor.approvedPrices),
    ).toEqual([
        { input: 0.625, output: 2.5 },
        { input: 0.625, output: 2.5 },
    ]);
});

test("only an administrator can read a quote, and it changes nothing", async () => {
    const { t, admin } = await setup();
    const fetch = stubHaikuMetadata();
    await expect(
        t.action(api.modelConfigurationActions.quote, { model: HAIKU }),
    ).rejects.toThrow("Not authenticated");
    expect(fetch).not.toHaveBeenCalled();
    expect(
        await admin.action(api.modelConfigurationActions.quote, {
            model: HAIKU,
        }),
    ).toMatchObject({
        provider: "anthropic",
        approvalRequired: true,
        inputPrice: 0.1,
        outputPrice: 0.5,
        cacheReadPrice: 0.01,
        cacheWritePrice: 0.125,
        approval: { input: 0.625, output: 2.5 },
    });
    expect(
        await t.run((ctx) => ctx.db.query("modelCatalog").collect()),
    ).toEqual([]);
});

test("a quote reflects the approval in force for the existing revision", async () => {
    const { admin } = await setup();
    stubHaikuMetadata();
    const first = await admin.action(api.modelConfigurationActions.prepare, {
        model: HAIKU,
        label: "Claude Haiku 5.5",
        requestKey: "quote-approved",
        approvedPrices: { input: 0.625, output: 2.5 },
    });
    expect(first.ready).toBe(true);
    expect(
        await admin.action(api.modelConfigurationActions.quote, {
            model: HAIKU,
        }),
    ).toMatchObject({ approvalRequired: false });

    stubHaikuMetadata({ completion: "0.000003" });
    expect(
        await admin.action(api.modelConfigurationActions.quote, {
            model: HAIKU,
        }),
    ).toMatchObject({ approvalRequired: true });

    const legacy = "example/legacy-quote";
    const pending = await admin.mutation(
        internal.modelConfiguration.beginPreparation,
        {
            model: legacy,
            label: "Legacy quote",
            requestKey: "quote-legacy-first",
        },
    );
    await admin.mutation(internal.modelConfiguration.finishPreparation, {
        catalogId: pending.catalogId,
        revision: pending.revision,
        descriptor: fixtureModelDescriptor,
        profileCatalog: NATIVE_PROFILE_CATALOG,
        profiles: [{ key: "legacy-quote-profile", bytes: 1000 }],
    });
    vi.stubGlobal("fetch", declaredWindowMetadata(legacy));
    expect(
        await admin.action(api.modelConfigurationActions.quote, {
            model: legacy,
        }),
    ).toMatchObject({ approvalRequired: false });
});

test("an anthropic model ignores a supplied provider and stays on Anthropic", async () => {
    const { t, admin } = await setup();
    stubHaikuMetadata();
    const prepared = await admin.action(api.modelConfigurationActions.prepare, {
        model: HAIKU,
        provider: "another-provider",
        label: "Claude Haiku 5.5",
        requestKey: "anthropic-provider-pin",
        approvedPrices: { input: 0.625, output: 2.5 },
    });
    expect(prepared.ready).toBe(true);
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models,
    ).toMatchObject([{ model: HAIKU, provider: "anthropic" }]);
    expect(
        (await t.run((ctx) => ctx.db.query("modelRevisions").first()))
            ?.provider,
    ).toBe("anthropic");
});

test("a replayed refusal names the same missing approval", async () => {
    const { admin } = await setup();
    const fetch = stubHaikuMetadata();
    const input = {
        model: HAIKU,
        label: "Claude Haiku 5.5",
        requestKey: "haiku-replayed-refusal",
    };
    const first = await admin.action(
        api.modelConfigurationActions.prepare,
        input,
    );
    expect(first).toMatchObject({
        ready: false,
        failure: "price_approval_required",
    });
    expect(
        await admin.action(api.modelConfigurationActions.prepare, input),
    ).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(2);
});

test("an invalid approval is refused before any metadata request", async () => {
    for (const [index, approvedPrices] of [
        { input: Number.NaN, output: 1 },
        { input: -1, output: 1 },
    ].entries()) {
        const { admin } = await setup();
        const fetch = stubHaikuMetadata();
        await expect(
            admin.action(api.modelConfigurationActions.prepare, {
                model: HAIKU,
                label: "Claude Haiku 5.5",
                requestKey: `invalid-approval-${index}`,
                approvedPrices,
            }),
        ).rejects.toThrow("invalid_model_configuration");
        expect(fetch).not.toHaveBeenCalled();
    }
});

const summaryBase = {
    model: HAIKU,
    label: "Claude Haiku 5.5",
    approvedPrices: { input: 0.625, output: 2.5 },
};
const prepareSummary = (
    admin: Awaited<ReturnType<typeof setup>>["admin"],
    input: {
        requestKey: string;
        summarizeHistoryAbove?: number | null;
        catalogId?: import("@convex/_generated/dataModel").Id<"modelCatalog">;
        expectedRevision?: number;
    },
) =>
    admin.action(api.modelConfigurationActions.prepare, {
        ...summaryBase,
        ...input,
    });

test("a history summary threshold is stored, carried over, cleared by null and absent when unset", async () => {
    const { t, admin } = await setup();
    stubHaikuMetadata();
    const first = await prepareSummary(admin, {
        requestKey: "set",
        summarizeHistoryAbove: 80_000,
    });
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0]?.history,
    ).toEqual({
        summarizeAbove: 80_000,
        maximum: 983_615,
        longRequestsAbove: 99_999,
    });
    const carried = await prepareSummary(admin, {
        requestKey: "carried",
        catalogId: first.catalogId,
        expectedRevision: first.revision,
    });
    const cleared = await prepareSummary(admin, {
        requestKey: "cleared",
        catalogId: first.catalogId,
        expectedRevision: carried.revision,
        summarizeHistoryAbove: null,
    });
    expect([first.ready, carried.ready, cleared.ready].every(Boolean)).toBe(
        true,
    );
    const descriptors = await t.run(async (ctx) =>
        (await ctx.db.query("modelRevisions").collect()).map(
            (r) => r.descriptor,
        ),
    );
    const thresholds = descriptors.map((d) => d.summarizeHistoryAbove);
    expect(thresholds).toEqual([80_000, 80_000, undefined]);
    expect(
        descriptors[2] !== undefined &&
            "summarizeHistoryAbove" in descriptors[2],
    ).toBe(false);
    expect(
        (await admin.query(api.modelConfiguration.list, {})).models[0]?.history,
    ).toEqual({
        summarizeAbove: null,
        maximum: 983_615,
        longRequestsAbove: 99_999,
    });
});
