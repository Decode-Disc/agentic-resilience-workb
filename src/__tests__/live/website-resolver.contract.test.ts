import { createExaWebsiteAdapter } from "@convex/integrations/exa";
import { classifyIrAsWebsite } from "@convex/integrations/sec";
import { resolveWebsiteUrl } from "@convex/integrations/websiteResolver";
import { observedExaSearch } from "./exa-search";
import { expect, test } from "vitest";

test("website resolver performs one bounded metadata-only Exa lookup", async () => {
    const client = observedExaSearch();
    const adapter = createExaWebsiteAdapter(client);

    const startedAt = Date.now();
    const result = await resolveWebsiteUrl(
        {
            legalName: "ServiceNow, Inc.",
            ticker: "NOW",
            investorRelationsUrl: "https://investor.servicenow.com",
        },
        {
            exaSearch: async (query) =>
                (await adapter.search(query)).searchResults,
            classifyIr: classifyIrAsWebsite,
        },
    );
    const latencyMs = Date.now() - startedAt;

    const { requests, reportedCost, providerSearchTime } = client.observation;
    expect(requests).toBe(1);
    expect(result, "no website resolved for ServiceNow, Inc.").not.toBeNull();
    const hostname = new URL(result?.url ?? "").hostname
        .toLowerCase()
        .replace(/^www\./, "");
    expect(
        hostname === "servicenow.com" || hostname.endsWith(".servicenow.com"),
    ).toBe(true);
    expect(result?.source).toBe("exa");
    console.info(
        "LIVE_PROVIDER_EVIDENCE",
        JSON.stringify({
            provider: "exa_website",
            requests,
            latencyMs,
            providerSearchTime,
            resolvedHostname: hostname,
            cost: reportedCost ?? "not_reported",
        }),
    );
});
