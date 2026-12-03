import { createExaDiscoveryAdapter } from "@convex/integrations/exa";
import { observedExaSearch } from "./exa-search";
import { expect, test } from "vitest";

test("Exa metadata-only search remains bounded to two results", async () => {
    const client = observedExaSearch();
    const adapter = createExaDiscoveryAdapter(client);

    const startedAt = Date.now();
    const batch = await adapter.search(
        "CCC Intelligent Solutions investor relations",
        2,
    );
    const latencyMs = Date.now() - startedAt;

    const { requests, reportedCost, providerSearchTime } = client.observation;
    expect(requests).toBe(1);
    expect(batch.candidates.length).toBeLessThanOrEqual(2);
    expect(
        batch.candidates.every(({ canonicalUrl }) =>
            canonicalUrl.startsWith("https://"),
        ),
    ).toBe(true);
    console.info(
        "LIVE_PROVIDER_EVIDENCE",
        JSON.stringify({
            provider: "exa",
            requests,
            latencyMs,
            providerSearchTime,
            resultCount: batch.candidates.length,
            metadataShape:
                batch.candidates.length === 0
                    ? []
                    : Object.keys(batch.candidates[0] ?? {}).sort(),
            rejectedCount: batch.rejected,
            cost: reportedCost ?? "not_reported",
        }),
    );
});
