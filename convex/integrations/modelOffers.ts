import type { ModelPriceCeiling } from "@convex/modelConfigurationSchema";
import { highestModelPrices, modelCost } from "@convex/modelRequestPolicy";
import { readOfferPrices } from "./openRouterAccounting";

/** Highest approval ceiling and count of active, tool-capable offers with readable pricing. */
export function offerPriceApproval(endpoints: Record<string, unknown>[]): {
    approval: ModelPriceCeiling;
    offerCount: number;
} {
    let approval: ModelPriceCeiling = { input: 0, output: 0 };
    let offerCount = 0;
    for (const endpoint of endpoints) {
        if (endpoint.status !== 0) continue;
        const parameters = endpoint.supported_parameters;
        if (Array.isArray(parameters) && !parameters.includes("tools"))
            continue;
        try {
            const ceiling = highestModelPrices(
                modelCost(readOfferPrices(endpoint)),
            );
            approval = {
                input: Math.max(approval.input, ceiling.input),
                output: Math.max(approval.output, ceiling.output),
            };
            offerCount += 1;
        } catch {}
    }
    if (offerCount === 0) throw new Error("provider_unavailable");
    return { approval, offerCount };
}
