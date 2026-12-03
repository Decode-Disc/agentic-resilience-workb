import type {
    ExaCompanySearchClient,
    ExaSearchClient,
} from "@convex/integrations/exa";
import Exa from "exa-js";

/** Measures the provider response before the adapter projects it into candidates. */
export function observedExaSearch() {
    const apiKey = process.env.EXA_API_KEY?.trim();
    if (!apiKey)
        throw new Error("EXA_API_KEY is required for live provider tests");
    const client = new Exa(apiKey);
    const observation: {
        requests: number;
        reportedCost?: Awaited<
            ReturnType<ExaSearchClient["search"]>
        >["costDollars"];
        providerSearchTime?: number;
    } = { requests: 0 };
    return {
        observation,
        async search(
            query: string,
            options: Parameters<
                ExaSearchClient["search"] | ExaCompanySearchClient["search"]
            >[1],
        ) {
            observation.requests++;
            const response = await client.search(query, options);
            observation.reportedCost = response.costDollars;
            observation.providerSearchTime = response.searchTime;
            return response;
        },
    };
}
