import type { ModelRoute } from "@convex/integrations/modelRouting";
import {
    MODEL_MAX_INPUT_PRICE_PER_MILLION,
    MODEL_MAX_OUTPUT_PRICE_PER_MILLION,
} from "./resourcePolicy.ts";

/** Canonical provider preferences shared by Convex transport and the standalone qualification relay. */
export function modelWireSettings(route: ModelRoute) {
    const descriptor = route.descriptor;
    const reasoningEnabled = descriptor?.reasoning ?? route.reasoningEnabled;
    const request = {
        provider: {
            ...(route.provider
                ? { only: [route.provider], allow_fallbacks: false }
                : {}),
            require_parameters: true,
            max_price: {
                prompt: MODEL_MAX_INPUT_PRICE_PER_MILLION,
                completion: MODEL_MAX_OUTPUT_PRICE_PER_MILLION,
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
}) {
    return (
        (capacity.contextWindow * MODEL_MAX_INPUT_PRICE_PER_MILLION +
            capacity.maxTokens * MODEL_MAX_OUTPUT_PRICE_PER_MILLION) /
        1_000_000
    );
}
