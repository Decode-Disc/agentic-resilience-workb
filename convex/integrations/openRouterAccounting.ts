import type { SpendingLimit } from "@convex/domain/spendingLimit";
import type { modelDescriptor } from "@convex/modelConfigurationSchema";
import type { Usage } from "@earendil-works/pi-ai";
import {
    applyOpenRouterReportedCost,
    type OpenRouterUsageAccounting,
} from "@earendil-works/pi-ai/utils/openrouter-cost";
import type { Infer } from "convex/values";

type ModelPrices = Pick<
    Infer<typeof modelDescriptor>,
    | "inputPrice"
    | "outputPrice"
    | "cacheReadPrice"
    | "cacheWritePrice"
    | "longRequestPrices"
>;

function pricePerMillion(value: unknown): number | undefined {
    if (value === undefined) return undefined;
    if (
        (typeof value !== "string" && typeof value !== "number") ||
        String(value).trim() === ""
    )
        throw new Error("model_not_compatible");
    // Binary multiplication can land just below the listed price, which would become a ceiling the model itself exceeds.
    const perMillion = Math.round(Number(value) * 1e15) / 1e9;
    if (!Number.isFinite(perMillion) || perMillion < 0)
        throw new Error("model_not_compatible");
    return perMillion;
}

function requiredPricePerMillion(value: unknown): number {
    const price = pricePerMillion(value);
    if (price === undefined) throw new Error("model_not_compatible");
    return price;
}

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("model_not_compatible");
    return value as Record<string, unknown>;
}

function isTimeWindow(override: Record<string, unknown>): boolean {
    return (
        "utc_days" in override ||
        "utc_start" in override ||
        "utc_end" in override
    );
}

/** Hosts that must stay on their own provider route even when an administrator edits the label or pin. */
export function requiredHost(model: string): string | undefined {
    return model.startsWith("anthropic/") ? "anthropic" : undefined;
}

/** Reads OpenRouter's dollars-per-token pricing into Pi's dollars-per-million cost fields. */
export function readModelPrices(pricing: Record<string, unknown>): ModelPrices {
    const inputPrice = requiredPricePerMillion(pricing.prompt);
    const outputPrice = requiredPricePerMillion(pricing.completion);
    const cacheReadPrice =
        pricePerMillion(pricing.input_cache_read) ?? inputPrice;
    const cacheWritePrice = pricePerMillion(pricing.input_cache_write);
    const result: ModelPrices = {
        inputPrice,
        outputPrice,
        cacheReadPrice,
        ...(cacheWritePrice !== undefined ? { cacheWritePrice } : {}),
    };
    if (pricing.overrides !== undefined) {
        if (!Array.isArray(pricing.overrides))
            throw new Error("model_not_compatible");
        const longRequestPrices = pricing.overrides.flatMap((entry) => {
            const override = record(entry);
            if (isTimeWindow(override)) return [];
            if (
                typeof override.min_prompt_tokens !== "number" ||
                !Number.isSafeInteger(override.min_prompt_tokens) ||
                override.min_prompt_tokens < 1
            )
                throw new Error("model_not_compatible");
            const tierInput = pricePerMillion(override.prompt) ?? inputPrice;
            return [
                {
                    inputTokensAbove: override.min_prompt_tokens - 1,
                    inputPrice: tierInput,
                    outputPrice:
                        pricePerMillion(override.completion) ?? outputPrice,
                    cacheReadPrice:
                        pricePerMillion(override.input_cache_read) ??
                        cacheReadPrice,
                    cacheWritePrice:
                        pricePerMillion(override.input_cache_write) ??
                        cacheWritePrice ??
                        tierInput,
                },
            ];
        });
        if (longRequestPrices.length)
            result.longRequestPrices = longRequestPrices;
    }
    return result;
}

/** Prices of one provider offer, its time-of-day prices listed like the other tiers. */
export function readOfferPrices(
    endpoint: Record<string, unknown>,
): ModelPrices {
    const pricing = record(endpoint.pricing);
    if (!Array.isArray(pricing.overrides)) return readModelPrices(pricing);
    const overrides = pricing.overrides.map((entry) => {
        const override = record(entry);
        if (!isTimeWindow(override)) return override;
        return {
            prompt: override.prompt,
            completion: override.completion,
            input_cache_read: override.input_cache_read,
            input_cache_write: override.input_cache_write,
            min_prompt_tokens: 1,
        };
    });
    return readModelPrices({ ...pricing, overrides });
}

/** Reads what a call really cost, including the amount billed to the operator's own provider key. An incomplete report is unknown, never free. */
export function readReportedCost(usage: unknown): number | undefined {
    if (!usage || typeof usage !== "object" || !("cost" in usage))
        return undefined;
    if (!("is_byok" in usage) || usage.is_byok !== true)
        return typeof usage.cost === "number" &&
            Number.isFinite(usage.cost) &&
            usage.cost >= 0
            ? usage.cost
            : undefined;
    const priced: Usage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    // Pi checks every amount it reads and leaves the total untouched when one is missing or invalid.
    applyOpenRouterReportedCost(priced, usage as OpenRouterUsageAccounting);
    return priced.cost.totalFromProvider ? priced.cost.total : undefined;
}

/** Reads the same cost from the lookup of an interrupted call, which names its fields differently. */
export function readGenerationCost(data: unknown): number | undefined {
    if (!data || typeof data !== "object" || !("total_cost" in data))
        return undefined;
    return readReportedCost({
        cost: data.total_cost,
        is_byok: "is_byok" in data ? data.is_byok : undefined,
        cost_details: {
            upstream_inference_cost:
                "upstream_inference_cost" in data
                    ? data.upstream_inference_cost
                    : undefined,
        },
    });
}

function spendingLimitSource(
    source: unknown,
): SpendingLimit["limit"] | undefined {
    if (source === "openrouter_workspace_budget") return "workspace";
    if (source === "openrouter_guardrail_budget") return "guardrail";
    if (source === "openrouter_key_limit") return "key";
    return undefined;
}

function nonNegativeFinite(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : undefined;
}

function resetsAtMs(value: unknown): number | undefined {
    if (typeof value !== "string") return undefined;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
}

/** Reads a spending refusal only from its limit source, never from its message wording. */
export function readSpendingLimit(body: string): SpendingLimit | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return undefined;
    }
    if (!parsed || typeof parsed !== "object" || !("error" in parsed))
        return undefined;
    const error = parsed.error;
    if (!error || typeof error !== "object" || !("metadata" in error))
        return undefined;
    const metadata = error.metadata;
    if (!metadata || typeof metadata !== "object") return undefined;
    const limit = spendingLimitSource(
        "limit_source" in metadata ? metadata.limit_source : undefined,
    );
    if (!limit) return undefined;
    const limitUsd =
        "limit_usd" in metadata
            ? nonNegativeFinite(metadata.limit_usd)
            : undefined;
    const spentUsd =
        "spend_usd" in metadata
            ? nonNegativeFinite(metadata.spend_usd)
            : undefined;
    const resetsAt =
        "resets_at" in metadata ? resetsAtMs(metadata.resets_at) : undefined;
    return {
        limit,
        ...(limitUsd === undefined ? {} : { limitUsd }),
        ...(spentUsd === undefined ? {} : { spentUsd }),
        ...(resetsAt === undefined ? {} : { resetsAt }),
    };
}
