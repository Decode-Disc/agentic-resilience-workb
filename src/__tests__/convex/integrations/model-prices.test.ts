import { api } from "@convex/_generated/api";
import { offerPriceApproval } from "@convex/integrations/modelOffers";
import { readModelPrices } from "@convex/integrations/openRouterAccounting";
import { configuredNativeModel } from "@convex/integrations/piModelProfiles";
import {
    approvedModelPrices,
    highestModelPrices,
    modelCost,
    modelWireSettings,
    qualificationModelReservationUsd,
} from "@convex/modelRequestPolicy";
import schema from "@convex/schema";
import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import {
    admittedModelAdmin,
    fixtureModelDescriptor,
} from "@/__tests__/setup/model-configuration";

const HAIKU = "anthropic/claude-haiku-5.5";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

async function setup() {
    vi.stubEnv("OPENROUTER_API_KEY", "operator-key");
    const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
    return { t, admin: await admittedModelAdmin(t) };
}

async function currentDescriptor(t: Awaited<ReturnType<typeof setup>>["t"]) {
    return t.run(async (ctx) => {
        const catalog = await ctx.db.query("modelCatalog").first();
        return catalog?.currentRevisionId
            ? (await ctx.db.get(catalog.currentRevisionId))?.descriptor
            : undefined;
    });
}

const haiku = readModelPrices({
    prompt: "0.0000001",
    completion: "0.0000005",
    input_cache_read: "0.00000001",
    input_cache_write: "0.000000125",
    overrides: [
        {
            min_prompt_tokens: 100000,
            prompt: "0.0000005",
            completion: "0.0000025",
            input_cache_read: "0.00000005",
            input_cache_write: "0.000000625",
        },
    ],
});
const descriptor = {
    ...fixtureModelDescriptor,
    ...haiku,
    contextWindow: 1_000_000,
    maxTokens: 128_000,
};

test("listed prices convert to exact dollars per million", () => {
    expect(haiku).toEqual({
        inputPrice: 0.1,
        outputPrice: 0.5,
        cacheReadPrice: 0.01,
        cacheWritePrice: 0.125,
        longRequestPrices: [
            {
                inputTokensAbove: 99_999,
                inputPrice: 0.5,
                outputPrice: 2.5,
                cacheReadPrice: 0.05,
                cacheWritePrice: 0.625,
            },
        ],
    });
});

test("a request of exactly 100,000 tokens is priced as a long request", () => {
    const model = configuredNativeModel("example/haiku", descriptor);
    const usage = (input: number): Usage => ({
        input,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    });
    expect(calculateCost(model, usage(99_999)).input).toBeCloseTo(0.0099999, 9);
    expect(calculateCost(model, usage(100_000)).input).toBeCloseTo(0.05, 9);
});

test("a long-request tier listing only prompt inherits the base output and cache-read prices", () => {
    expect(
        readModelPrices({
            prompt: "0.0000001",
            completion: "0.0000005",
            input_cache_read: "0.00000001",
            overrides: [{ min_prompt_tokens: 100000, prompt: "0.0000005" }],
        }),
    ).toMatchObject({
        longRequestPrices: [
            {
                inputTokensAbove: 99_999,
                inputPrice: 0.5,
                outputPrice: 0.5,
                cacheReadPrice: 0.01,
            },
        ],
    });
});

test("the highest price covers cache writes and long requests", () => {
    expect(highestModelPrices(modelCost(descriptor))).toEqual({
        input: 0.625,
        output: 2.5,
    });
});

test("qualificationModelReservationUsd computes full-capacity cost from hand-written approved prices", () => {
    const capacity = { contextWindow: 1_000_000, maxTokens: 128_000 };
    expect(
        qualificationModelReservationUsd({
            ...capacity,
            prices: { input: 0.625, output: 2.5 },
        }),
    ).toBeCloseTo(0.945, 9);
    expect(
        qualificationModelReservationUsd({
            ...capacity,
            prices: { input: 2.5, output: 10 },
        }),
    ).toBeCloseTo(3.78, 9);
});

test("the request carries the approved price, and an entry without one keeps the earlier ceiling", () => {
    const approved = {
        ...descriptor,
        approvedPrices: { input: 0.625, output: 2.5 },
    };
    expect(approvedModelPrices(approved)).toEqual({
        input: 0.625,
        output: 2.5,
    });
    expect(
        modelWireSettings({ model: "example/haiku", descriptor: approved })
            .request.provider.max_price,
    ).toEqual({
        prompt: 0.625,
        completion: 2.5,
    });
    expect(approvedModelPrices(descriptor)).toEqual({
        input: 0.15,
        output: 0.6,
    });
    expect(
        modelWireSettings({ model: "example/haiku", descriptor }).request
            .provider.max_price,
    ).toEqual({
        prompt: 0.15,
        completion: 0.6,
    });
});

test("prices that cannot be read are refused", () => {
    expect(() => readModelPrices({ prompt: "0.0000001" })).toThrow(
        "model_not_compatible",
    );
    expect(() =>
        readModelPrices({
            prompt: "0.0000001",
            completion: "0.0000005",
            input_cache_read: "-0.00000001",
        }),
    ).toThrow("model_not_compatible");
    expect(() =>
        readModelPrices({
            prompt: "0.0000001",
            completion: "0.0000005",
            overrides: [{ prompt: "0.0000005" }],
        }),
    ).toThrow("model_not_compatible");
});

test("time-window overrides are ignored by long-request tiers while unknown override shapes still fail", () => {
    const prices = readModelPrices({
        prompt: "0.00000015",
        completion: "0.0000006",
        input_cache_read: "0.000000003",
        overrides: [
            {
                utc_days: ["saturday", "sunday"],
                prompt: "0.0000003",
                completion: "0.0000012",
                input_cache_read: "0.000000006",
            },
            {
                utc_days: ["monday"],
                utc_start: 100,
                utc_end: 400,
                prompt: "0.0000003",
                completion: "0.0000012",
            },
            {
                min_prompt_tokens: 100000,
                prompt: "0.0000002",
                completion: "0.0000008",
            },
        ],
    });
    expect(prices).toEqual({
        inputPrice: 0.15,
        outputPrice: 0.6,
        cacheReadPrice: 0.003,
        longRequestPrices: [
            {
                inputTokensAbove: 99_999,
                inputPrice: 0.2,
                outputPrice: 0.8,
                cacheReadPrice: 0.003,
                cacheWritePrice: 0.2,
            },
        ],
    });
    expect(() =>
        readModelPrices({
            prompt: "0.00000015",
            completion: "0.0000006",
            overrides: [
                { utc_days: ["saturday"], prompt: "0.0000003", mystery: 1 },
            ],
        }),
    ).not.toThrow();
    expect(() =>
        readModelPrices({
            prompt: "0.00000015",
            completion: "0.0000006",
            overrides: [{ mystery: 1 }],
        }),
    ).toThrow("model_not_compatible");
});

const DEEPSEEK_OFFERS = [
    { prompt: "0.00000004", completion: "0.0000003" },
    { prompt: "0.000000066", completion: "0.0000005" },
    { prompt: "0.000000045", completion: "0.00000027" },
    { prompt: "0.00000005", completion: "0.0000003" },
    { prompt: "0.000000135", completion: "0.00000023" },
].map((pricing, index) => ({
    tag: `deepseek/provider-${index}`,
    status: 0,
    supported_parameters: ["tools", "max_tokens"],
    pricing,
}));

test("the price to approve covers active tool-capable offers and their time windows", () => {
    expect(offerPriceApproval(DEEPSEEK_OFFERS)).toEqual({
        approval: { input: 0.135, output: 0.5 },
        offerCount: 5,
    });
    expect(
        offerPriceApproval([
            ...DEEPSEEK_OFFERS,
            {
                tag: "inactive",
                status: 1,
                supported_parameters: ["tools"],
                pricing: { prompt: "0.000001", completion: "0.000001" },
            },
            {
                tag: "text-only",
                status: 0,
                supported_parameters: ["max_tokens"],
                pricing: { prompt: "0.000001", completion: "0.000001" },
            },
            {
                tag: "unreadable",
                status: 0,
                supported_parameters: ["tools"],
                pricing: { prompt: "-1", completion: "0.000001" },
            },
        ]),
    ).toEqual({ approval: { input: 0.135, output: 0.5 }, offerCount: 5 });
    expect(
        offerPriceApproval([
            {
                tag: "windowed",
                status: 0,
                supported_parameters: ["tools"],
                pricing: {
                    prompt: "0.00000001",
                    completion: "0.00000002",
                    overrides: [
                        {
                            utc_days: ["saturday", "sunday"],
                            prompt: "0.00000002",
                            completion: "0.00000004",
                            input_cache_read: "0.000000005",
                        },
                    ],
                },
            },
        ]),
    ).toEqual({ approval: { input: 0.02, output: 0.04 }, offerCount: 1 });
    expect(() =>
        offerPriceApproval([
            {
                tag: "inactive",
                status: 1,
                pricing: { prompt: "0.00000001", completion: "0.00000002" },
            },
            {
                tag: "unreadable",
                status: 0,
                pricing: { prompt: "-1", completion: "0.00000002" },
            },
        ]),
    ).toThrow("provider_unavailable");
});
test("metadata requests carry the operator key on the filtered list; without a key nothing is requested", async () => {
    const { t, admin } = await setup();
    const model = "example/keyed";
    const fetch = vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            expect(new Headers(init?.headers).get("Authorization")).toBe(
                "Bearer operator-key",
            );
            if (url === "https://openrouter.ai/api/v1/models/user")
                return Response.json({
                    data: [
                        {
                            id: model,
                            name: "Example: Keyed",
                            context_length: 131072,
                            top_provider: { max_completion_tokens: 8192 },
                            pricing: {
                                prompt: "0.00000003",
                                completion: "0.0000001",
                            },
                            supported_parameters: ["tools", "max_tokens"],
                        },
                    ],
                });
            if (
                url === `https://openrouter.ai/api/v1/models/${model}/endpoints`
            )
                return Response.json({
                    data: {
                        id: model,
                        endpoints: [
                            {
                                tag: "example",
                                status: 0,
                                supported_parameters: ["tools", "max_tokens"],
                                pricing: {
                                    prompt: "0.00000003",
                                    completion: "0.0000001",
                                },
                            },
                        ],
                    },
                });
            throw new Error("Unapproved metadata request");
        },
    );
    vi.stubGlobal("fetch", fetch);
    expect(
        await admin.action(api.modelConfigurationActions.quote, { model }),
    ).toMatchObject({
        approvalRequired: true,
        approval: { input: 0.03, output: 0.1 },
        offerCount: 1,
    });
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        "https://openrouter.ai/api/v1/models/user",
        `https://openrouter.ai/api/v1/models/${model}/endpoints`,
    ]);

    vi.stubEnv("OPENROUTER_API_KEY", "   ");
    const noKeyFetch = vi.fn();
    vi.stubGlobal("fetch", noKeyFetch);
    expect(
        await admin.action(api.modelConfigurationActions.prepare, {
            model,
            label: "Keyed",
            requestKey: "no-key-prepare",
        }),
    ).toMatchObject({ ready: false, failure: "missing_configuration" });
    await expect(
        admin.action(api.modelConfigurationActions.quote, { model }),
    ).rejects.toThrow("missing_configuration");
    await expect(
        admin.action(api.modelConfigurationActions.available, {}),
    ).rejects.toThrow("missing_configuration");
    expect(noKeyFetch).not.toHaveBeenCalled();
    expect(
        await t.run((ctx) => ctx.db.query("modelCatalog").first()),
    ).toMatchObject({
        model,
        status: "failed",
        failure: "missing_configuration",
    });
});

test("a model excluded by the operator's rules cannot be prepared or quoted", async () => {
    const { admin } = await setup();
    const fetch = vi.fn(async (input: string | URL | Request) => {
        expect(String(input)).toBe("https://openrouter.ai/api/v1/models/user");
        return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", fetch);
    expect(
        await admin.action(api.modelConfigurationActions.prepare, {
            model: "example/excluded",
            label: "Excluded",
            requestKey: "excluded",
            approvedPrices: { input: 0.15, output: 0.6 },
        }),
    ).toMatchObject({ ready: false, failure: "model_unavailable" });
    await expect(
        admin.action(api.modelConfigurationActions.quote, {
            model: "example/excluded",
        }),
    ).rejects.toThrow("model_unavailable");
    expect(fetch).toHaveBeenCalledTimes(2);
});

test("a quote keeps provider_unavailable when the required host is inactive", async () => {
    const { admin } = await setup();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === "https://openrouter.ai/api/v1/models/user")
                return Response.json({
                    data: [
                        {
                            id: HAIKU,
                            name: "Anthropic: Claude Haiku 5.5",
                            context_length: 1_000_000,
                            top_provider: { max_completion_tokens: 128_000 },
                            pricing: {
                                prompt: "0.0000001",
                                completion: "0.0000005",
                            },
                            supported_parameters: ["tools", "max_tokens"],
                        },
                    ],
                });
            if (
                url === `https://openrouter.ai/api/v1/models/${HAIKU}/endpoints`
            )
                return Response.json({
                    data: {
                        id: HAIKU,
                        endpoints: [{ tag: "anthropic", status: 1 }],
                    },
                });
            throw new Error("Unapproved metadata request");
        }),
    );
    await expect(
        admin.action(api.modelConfigurationActions.quote, { model: HAIKU }),
    ).rejects.toThrow("provider_unavailable");
});

test("time-window pricing overrides do not make a model incompatible while unknown overrides still do", async () => {
    const { admin } = await setup();
    const model = "example/windowed-prices";
    let overrides: Record<string, unknown>[] = [
        {
            utc_days: ["saturday", "sunday"],
            prompt: "0.0000003",
            completion: "0.0000012",
            input_cache_read: "0.000000006",
        },
        { min_prompt_tokens: 100000, prompt: "0.0000002" },
    ];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === "https://openrouter.ai/api/v1/models/user")
                return Response.json({
                    data: [
                        {
                            id: model,
                            context_length: 131072,
                            top_provider: { max_completion_tokens: 8192 },
                            pricing: {
                                prompt: "0.00000015",
                                completion: "0.0000006",
                                input_cache_read: "0.000000003",
                                overrides,
                            },
                            supported_parameters: ["tools", "max_tokens"],
                        },
                    ],
                });
            if (
                url === `https://openrouter.ai/api/v1/models/${model}/endpoints`
            )
                return Response.json({ data: { id: model, endpoints: [] } });
            throw new Error("Unapproved metadata request");
        }),
    );
    const first = await admin.action(api.modelConfigurationActions.prepare, {
        model,
        label: "Windowed",
        requestKey: "windowed-prices",
        approvedPrices: { input: 0.3, output: 1.2 },
    });
    expect(first).toMatchObject({ ready: true });
    overrides = [{ mystery: 1 }];
    expect(
        await admin.action(api.modelConfigurationActions.prepare, {
            model,
            label: "Windowed",
            catalogId: first.catalogId,
            expectedRevision: first.revision,
            requestKey: "windowed-unknown-override",
            approvedPrices: { input: 0.3, output: 1.2 },
        }),
    ).toMatchObject({ ready: false, failure: "model_not_compatible" });
});

test("a quote covers every usable offer; approving it admits the model up to that ceiling", async () => {
    const { t, admin } = await setup();
    const model = "deepseek/deepseek-v4.1-flash-1017";
    const offers = [
        { tag: "deepseek/one", prompt: "0.00000004", completion: "0.0000003" },
        { tag: "deepseek/two", prompt: "0.000000066", completion: "0.0000005" },
        {
            tag: "deepseek/three",
            prompt: "0.000000045",
            completion: "0.00000027",
        },
        { tag: "deepseek/four", prompt: "0.00000005", completion: "0.0000003" },
        {
            tag: "deepseek/five",
            prompt: "0.000000135",
            completion: "0.00000023",
        },
    ];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === "https://openrouter.ai/api/v1/models/user")
                return Response.json({
                    data: [
                        {
                            id: model,
                            name: "DeepSeek: DeepSeek V4.1 Flash 1017",
                            context_length: 1048576,
                            top_provider: { max_completion_tokens: 131072 },
                            pricing: {
                                prompt: "0.00000003",
                                completion: "0.0000001",
                                input_cache_read: "0.00000001",
                            },
                            supported_parameters: ["tools", "max_tokens"],
                        },
                    ],
                });
            if (
                url === `https://openrouter.ai/api/v1/models/${model}/endpoints`
            )
                return Response.json({
                    data: {
                        id: model,
                        endpoints: offers.map((offer) => ({
                            tag: offer.tag,
                            status: 0,
                            context_length: 1048576,
                            max_completion_tokens: 131072,
                            supported_parameters: ["tools", "max_tokens"],
                            pricing: {
                                prompt: offer.prompt,
                                completion: offer.completion,
                                input_cache_read: "0.00000001",
                            },
                        })),
                    },
                });
            throw new Error("Unapproved metadata request");
        }),
    );
    const quoted = await admin.action(api.modelConfigurationActions.quote, {
        model,
    });
    expect(quoted).toEqual({
        inputPrice: 0.03,
        outputPrice: 0.1,
        cacheReadPrice: 0.01,
        approvalRequired: true,
        approval: { input: 0.135, output: 0.5 },
        offerCount: 5,
    });
    const prepared = await admin.action(api.modelConfigurationActions.prepare, {
        model,
        label: "DeepSeek V4.1 Flash 1017",
        requestKey: "deepseek-approved",
        approvedPrices: quoted.approval,
    });
    expect(prepared).toMatchObject({ ready: true });
    const descriptor = await currentDescriptor(t);
    expect(descriptor?.approvedPrices).toEqual({ input: 0.135, output: 0.5 });
    expect(
        modelWireSettings({ model, descriptor }).request.provider.max_price,
    ).toEqual({ prompt: 0.135, completion: 0.5 });
});

test("a quote never approves below the row's own long-request prices", async () => {
    const { admin } = await setup();
    const model = "example/cheap-offers-long-row";
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === "https://openrouter.ai/api/v1/models/user")
                return Response.json({
                    data: [
                        {
                            id: model,
                            context_length: 131072,
                            top_provider: { max_completion_tokens: 8192 },
                            pricing: {
                                prompt: "0.00000003",
                                completion: "0.0000001",
                                overrides: [
                                    {
                                        min_prompt_tokens: 100000,
                                        prompt: "0.0000005",
                                        completion: "0.0000025",
                                    },
                                ],
                            },
                            supported_parameters: ["tools", "max_tokens"],
                        },
                    ],
                });
            if (
                url === `https://openrouter.ai/api/v1/models/${model}/endpoints`
            )
                return Response.json({
                    data: {
                        id: model,
                        endpoints: [
                            {
                                tag: "example/cheap",
                                status: 0,
                                supported_parameters: ["tools", "max_tokens"],
                                pricing: {
                                    prompt: "0.00000001",
                                    completion: "0.00000002",
                                },
                            },
                        ],
                    },
                });
            throw new Error("Unapproved metadata request");
        }),
    );
    expect(
        await admin.action(api.modelConfigurationActions.quote, { model }),
    ).toMatchObject({
        approval: { input: 0.5, output: 2.5 },
        offerCount: 1,
    });
});

test("a pinned-host quote only counts its reachable offer and still covers the row's own prices", async () => {
    const { admin } = await setup();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === "https://openrouter.ai/api/v1/models/user")
                return Response.json({
                    data: [
                        {
                            id: HAIKU,
                            name: "Anthropic: Claude Haiku 5.5",
                            context_length: 1_000_000,
                            top_provider: { max_completion_tokens: 128_000 },
                            pricing: {
                                prompt: "0.0000001",
                                completion: "0.0000005",
                                input_cache_read: "0.00000001",
                                input_cache_write: "0.000000125",
                                overrides: [
                                    {
                                        min_prompt_tokens: 100000,
                                        prompt: "0.0000005",
                                        completion: "0.0000025",
                                    },
                                ],
                            },
                            supported_parameters: ["tools", "max_tokens"],
                        },
                    ],
                });
            if (
                url === `https://openrouter.ai/api/v1/models/${HAIKU}/endpoints`
            )
                return Response.json({
                    data: {
                        id: HAIKU,
                        endpoints: [
                            {
                                tag: "anthropic",
                                status: 0,
                                pricing: {
                                    prompt: "0.00000002",
                                    completion: "0.00000008",
                                    overrides: [
                                        {
                                            min_prompt_tokens: 100000,
                                            prompt: "0.0000005",
                                            completion: "0.0000025",
                                        },
                                    ],
                                },
                                supported_parameters: ["tools", "max_tokens"],
                            },
                            {
                                tag: "other",
                                status: 0,
                                pricing: {
                                    prompt: "0.0001",
                                    completion: "0.0001",
                                },
                                supported_parameters: ["tools", "max_tokens"],
                            },
                        ],
                    },
                });
            throw new Error("Unapproved metadata request");
        }),
    );
    expect(
        await admin.action(api.modelConfigurationActions.quote, {
            model: HAIKU,
        }),
    ).toMatchObject({
        provider: "anthropic",
        approval: { input: 0.5, output: 2.5 },
        offerCount: 1,
    });
});

test("available lists only addable operator-allowed models with stripped author prefixes", async () => {
    const { t, admin } = await setup();
    const addablePricing = {
        prompt: "0.00000003",
        completion: "0.0000001",
    };
    const fetch = vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
            expect(String(input)).toBe(
                "https://openrouter.ai/api/v1/models/user",
            );
            expect(new Headers(init?.headers).get("Authorization")).toBe(
                "Bearer operator-key",
            );
            return Response.json({
                data: [
                    {
                        id: "deepseek/deepseek-v4.1-flash-1017",
                        name: "DeepSeek: DeepSeek V4.1 Flash 1017",
                        supported_parameters: ["tools", "max_tokens"],
                        pricing: addablePricing,
                    },
                    {
                        id: "anthropic/claude-haiku-5.5",
                        name: "Anthropic: Claude Haiku 5.5",
                        supported_parameters: ["tools", "max_tokens"],
                        pricing: addablePricing,
                    },
                    {
                        id: "openrouter/router",
                        name: "OpenRouter: Router",
                        supported_parameters: ["tools", "max_tokens"],
                        pricing: { prompt: "-1", completion: "-1" },
                    },
                    {
                        id: "example/no-tools",
                        name: "Example: No Tools",
                        supported_parameters: ["max_tokens"],
                        pricing: addablePricing,
                    },
                    {
                        id: "invalid-id",
                        name: "Bad: Invalid",
                        supported_parameters: ["tools", "max_tokens"],
                        pricing: addablePricing,
                    },
                    {
                        id: "example/unnamed:free",
                        supported_parameters: ["tools", "max_tokens"],
                        pricing: addablePricing,
                    },
                ],
            });
        },
    );
    vi.stubGlobal("fetch", fetch);
    await expect(
        t.action(api.modelConfigurationActions.available, {}),
    ).rejects.toThrow("Not authenticated");
    expect(fetch).not.toHaveBeenCalled();
    expect(
        await admin.action(api.modelConfigurationActions.available, {}),
    ).toEqual([
        {
            model: "anthropic/claude-haiku-5.5",
            name: "Claude Haiku 5.5",
        },
        {
            model: "deepseek/deepseek-v4.1-flash-1017",
            name: "DeepSeek V4.1 Flash 1017",
        },
        { model: "example/unnamed:free", name: "example/unnamed:free" },
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
        await t.run((ctx) => ctx.db.query("modelCatalog").collect()),
    ).toEqual([]);
});
