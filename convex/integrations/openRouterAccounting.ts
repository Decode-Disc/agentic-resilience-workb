import type { Usage } from "@earendil-works/pi-ai";
import {
    applyOpenRouterReportedCost,
    type OpenRouterUsageAccounting,
} from "@earendil-works/pi-ai/utils/openrouter-cost";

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
