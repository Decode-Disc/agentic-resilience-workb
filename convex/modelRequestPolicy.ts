import type { ModelRoute } from "@convex/integrations/modelRouting";
import type { ModelCost } from "@earendil-works/pi-ai";
import type { Infer } from "convex/values";
import type {
    ModelPriceCeiling,
    modelDescriptor,
} from "./modelConfigurationSchema.ts";
import { BASE_APPROVED_MODEL_PRICES } from "./resourcePolicy.ts";

type ModelPriceFields = Pick<
    Infer<typeof modelDescriptor>,
    | "inputPrice"
    | "outputPrice"
    | "cacheReadPrice"
    | "cacheWritePrice"
    | "longRequestPrices"
>;

/** Pi's per-million-token cost shape, including long-request tiers. */
export function modelCost(descriptor: ModelPriceFields): ModelCost {
    const cost: ModelCost = {
        input: descriptor.inputPrice,
        output: descriptor.outputPrice,
        cacheRead: descriptor.cacheReadPrice,
        cacheWrite: descriptor.cacheWritePrice ?? 0,
    };
    if (descriptor.longRequestPrices?.length)
        cost.tiers = descriptor.longRequestPrices.map((tier) => ({
            inputTokensAbove: tier.inputTokensAbove,
            input: tier.inputPrice,
            output: tier.outputPrice,
            cacheRead: tier.cacheReadPrice,
            cacheWrite: tier.cacheWritePrice,
        }));
    return cost;
}

/** Conservative highest input/output rate across the base and every long-request tier. */
export function highestModelPrices(cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    tiers?: {
        inputTokensAbove: number;
        input?: number;
        output?: number;
        cacheRead?: number;
        cacheWrite?: number;
    }[];
}): ModelPriceCeiling {
    let input = Math.max(cost.input, cost.cacheRead, cost.cacheWrite);
    let output = cost.output;
    for (const tier of cost.tiers ?? []) {
        input = Math.max(
            input,
            tier.input ?? 0,
            tier.cacheRead ?? 0,
            tier.cacheWrite ?? 0,
        );
        output = Math.max(output, tier.output ?? 0);
    }
    return { input, output };
}

export function approvedModelPrices(
    descriptor?: Infer<typeof modelDescriptor>,
): ModelPriceCeiling {
    return descriptor?.approvedPrices ?? BASE_APPROVED_MODEL_PRICES;
}

/** Whether no listed price, long requests included, exceeds the approval in force. */
export function pricesApproved(
    prices: ModelPriceFields,
    approval: ModelPriceCeiling | undefined,
): boolean {
    const highest = highestModelPrices(modelCost(prices));
    return (
        approval !== undefined &&
        highest.input <= approval.input &&
        highest.output <= approval.output
    );
}

/** Canonical provider preferences shared by Convex transport and the standalone qualification relay. */
export function modelWireSettings(route: ModelRoute) {
    const descriptor = route.descriptor;
    const reasoningEnabled = descriptor?.reasoning ?? route.reasoningEnabled;
    const approved = approvedModelPrices(descriptor);
    const request = {
        provider: {
            ...(route.provider
                ? { only: [route.provider], allow_fallbacks: false }
                : {}),
            require_parameters: true,
            max_price: {
                prompt: approved.input,
                completion: approved.output,
            },
        },
        reasoning:
            reasoningEnabled === false
                ? undefined
                : route.reasoningEffort
                  ? {
                        enabled: route.reasoningEffort !== "none",
                        effort: route.reasoningEffort,
                        exclude: false,
                    }
                  : reasoningEnabled
                    ? { enabled: true, exclude: false }
                    : {
                          enabled: false,
                          effort: "none" as const,
                          exclude: false,
                      },
        usage: { include: true },
    };
    const supportsTemperature =
        !descriptor?.supportedParameters ||
        descriptor.supportedParameters.includes("temperature");
    const generation = {
        maxOutputTokens: descriptor?.maxTokens,
        temperature:
            !request.reasoning?.enabled && supportsTemperature ? 0 : undefined,
        maxRetries: 0,
    };
    return { request, generation };
}

/** Derives wire limits and the accounting ceiling while preserving verified unpinned routing. */
export function nativeOutputPolicy(
    route: ModelRoute,
    native: { max_tokens?: number; max_completion_tokens?: number },
    options?: { explicitMaxTokens?: number },
) {
    const descriptor = route.descriptor;
    const nativeLimit = native.max_completion_tokens ?? native.max_tokens;
    if (
        route.provider === undefined &&
        options?.explicitMaxTokens === undefined &&
        descriptor?.verifiedRouteMaxOutputTokens !== undefined
    )
        return {
            wire: "omit" as const,
            effectiveMaxOutputTokens: descriptor.verifiedRouteMaxOutputTokens,
        };
    if (!descriptor)
        return {
            wire: "native" as const,
            effectiveMaxOutputTokens: nativeLimit,
        };
    const ceiling = Math.min(descriptor.maxTokens, descriptor.contextWindow);
    const completionSpelling =
        descriptor.supportedParameters !== undefined
            ? descriptor.supportedParameters.includes("max_completion_tokens")
            : !(
                  native.max_tokens !== undefined &&
                  native.max_completion_tokens === undefined
              );
    return {
        wire: completionSpelling
            ? ("max_completion_tokens" as const)
            : ("max_tokens" as const),
        effectiveMaxOutputTokens: Math.min(
            options?.explicitMaxTokens ?? ceiling,
            nativeLimit ?? ceiling,
            ceiling,
        ),
    };
}

/** Reserves full input capacity and the selected output accounting ceiling at approved unit prices. */
export function qualificationModelReservationUsd(capacity: {
    contextWindow: number;
    maxTokens: number;
    prices: ModelPriceCeiling;
}) {
    return (
        (capacity.contextWindow * capacity.prices.input +
            capacity.maxTokens * capacity.prices.output) /
        1_000_000
    );
}
