import { readModelPrices } from "@convex/integrations/openRouterAccounting";
import { configuredNativeModel } from "@convex/integrations/piModelProfiles";
import {
    approvedModelPrices,
    highestModelPrices,
    modelCost,
    modelWireSettings,
    qualificationModelReservationUsd,
} from "@convex/modelRequestPolicy";
import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import { expect, test } from "vitest";
import { fixtureModelDescriptor } from "@/__tests__/setup/model-configuration";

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
