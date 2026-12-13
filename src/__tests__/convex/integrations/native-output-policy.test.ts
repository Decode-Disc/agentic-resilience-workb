import { preparePiModelPayload } from "@convex/integrations/modelInput";
import {
    type ModelRoute,
    preparationModelOutputLimit,
} from "@convex/integrations/modelRouting";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { assert, expect, test } from "vitest";
import {
    nativePiFixtureModel,
    nativePiFixtureProvider,
    nativeTextReply,
} from "@/__tests__/setup/pi-native";

test("verified unpinned native preparation omits the installed SDK context cap and reserves the verified bound", async () => {
    assert(nativePiFixtureModel);
    const model = {
        ...nativePiFixtureModel,
        contextWindow: 12000,
        maxTokens: 8192,
    };
    let original: number | undefined;
    let effective: number | undefined;
    let wire: Record<string, unknown> | undefined;
    const stream = nativePiFixtureProvider.streamSimple(
        model,
        normalizeContext({
            messages: [
                {
                    role: "user",
                    content: "near context capacity ".repeat(1500),
                    timestamp: 0,
                },
            ],
        }),
        {
            apiKey: "fixture-only",
            fetch: async (_url, init) => {
                wire = JSON.parse(String(init?.body));
                return nativeTextReply("Done.");
            },
            onPayload(payload) {
                const native = payload as {
                    max_tokens?: number;
                    max_completion_tokens?: number;
                };
                original = native.max_tokens ?? native.max_completion_tokens;
                const prepared = preparePiModelPayload(native, {
                    ...route,
                    model: model.id,
                    descriptor: {
                        ...route.descriptor,
                        contextWindow: 12000,
                        verifiedRouteMaxOutputTokens: 12000,
                    },
                });
                effective = prepared.effectiveMaxOutputTokens;
                return prepared.payload;
            },
        },
    );
    for await (const _event of stream) {
        /* drain the actual installed provider */
    }
    expect(original).toBe(1);
    expect(wire).not.toHaveProperty("max_tokens");
    expect(wire).not.toHaveProperty("max_completion_tokens");
    expect(effective).toBe(12000);
});

const route = {
    model: "fixture/route-envelope",
    descriptor: {
        contextWindow: 131072,
        maxTokens: 8192,
        verifiedRouteMaxOutputTokens: 65536,
        reasoning: true,
        inputPrice: 0.03,
        outputPrice: 0.1,
        cacheReadPrice: 0.01,
        structuredOutputs: true,
        supportedParameters: ["max_tokens", "temperature", "reasoning"],
    },
} satisfies ModelRoute;

test("a verified unpinned native route reserves its envelope without filtering endpoints or overriding reasoning sampling", () => {
    const prepared = preparePiModelPayload(
        { max_completion_tokens: 8192, max_tokens: 8192, temperature: 0.8 },
        route,
    );
    expect(prepared.payload).not.toHaveProperty("max_tokens");
    expect(prepared.payload).not.toHaveProperty("max_completion_tokens");
    expect(prepared.payload).not.toHaveProperty("temperature");
    expect(prepared.effectiveMaxOutputTokens).toBe(65536);
    expect(JSON.parse(prepared.json).input.provider).toEqual({
        require_parameters: true,
        max_price: { prompt: 0.15, completion: 0.6 },
    });
    expect(preparationModelOutputLimit(route)).toBe(8192);
});

test.each([
    { provider: undefined, explicit: 1024, expected: 1024 },
    { provider: undefined, explicit: 8193, expected: 8192 },
    { provider: "pinned-endpoint", explicit: undefined, expected: 8192 },
])("explicit and pinned requests keep a clamped supported wire cap: %j", ({
    provider,
    explicit,
    expected,
}) => {
    const prepared = preparePiModelPayload(
        { max_completion_tokens: 12000 },
        { ...route, provider },
        { explicitMaxTokens: explicit },
    );
    expect(prepared.payload).toHaveProperty("max_tokens", expected);
    expect(prepared.payload).not.toHaveProperty("max_completion_tokens");
    expect(prepared.effectiveMaxOutputTokens).toBe(expected);
});

test("unverified historical revisions stay capped and capability-free fixtures preserve their native spelling", () => {
    const historical = {
        ...route,
        descriptor: {
            ...route.descriptor,
            verifiedRouteMaxOutputTokens: undefined,
        },
    };
    expect(
        preparePiModelPayload({ max_completion_tokens: 12000 }, historical),
    ).toMatchObject({
        payload: { max_tokens: 8192 },
        effectiveMaxOutputTokens: 8192,
    });
    const fixture = preparePiModelPayload(
        { max_tokens: 17 },
        { model: "fixture/unprepared" },
    );
    expect(fixture).toMatchObject({
        payload: { max_tokens: 17 },
        effectiveMaxOutputTokens: 17,
    });
    expect(fixture.payload).not.toHaveProperty("max_completion_tokens");
});

test("a verified million-token route omits the SDK clamp while explicit compaction retains it", () => {
    const millionTokenRoute = {
        ...route,
        descriptor: {
            ...route.descriptor,
            contextWindow: 1048576,
            maxTokens: 943718,
            verifiedRouteMaxOutputTokens: 943718,
            supportedParameters: ["max_completion_tokens", "reasoning"],
        },
    };
    const native = { max_completion_tokens: 942000 };
    const ordinary = preparePiModelPayload(native, millionTokenRoute);
    expect(ordinary.payload).not.toHaveProperty("max_tokens");
    expect(ordinary.payload).not.toHaveProperty("max_completion_tokens");
    expect(ordinary.effectiveMaxOutputTokens).toBe(943718);
    const compaction = preparePiModelPayload(native, millionTokenRoute, {
        explicitMaxTokens: 943000,
    });
    expect(compaction.payload).toHaveProperty("max_completion_tokens", 942000);
    expect(compaction.effectiveMaxOutputTokens).toBe(942000);
});
