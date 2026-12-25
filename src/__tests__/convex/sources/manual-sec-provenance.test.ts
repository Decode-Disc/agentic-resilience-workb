import { api } from "@convex/_generated/api";
import { insertPendingManualSource } from "@convex/domain/pendingManualSource";
import { afterEach, expect, test, vi } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => vi.unstubAllEnvs());

test("projects analyst provenance and regulator authority to the Sources matrix and reader", async () => {
    const { t, runId, corpusRevisionId, userId, visitorId } =
        await seedCapturedSources();
    const sourceId = await t.run((ctx) =>
        insertPendingManualSource(ctx, {
            runId,
            corpusRevisionId,
            reviewerVisitorId: visitorId,
            canonicalUrl:
                "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/annual.htm",
            title: "Annual report",
            providerReference: "manual-sec-provenance-test",
            now: Date.now(),
        }),
    );
    const owner = t.withIdentity({ subject: userId });
    const projected = {
        sourceId,
        origin: "sec",
        analystSupplied: true,
        producer: { state: "official", owner: "regulator" },
    };
    const rows = await owner.query(api.sourcesWorkspace.listSources, { runId });
    expect(rows?.find((row) => row.sourceId === sourceId)).toMatchObject(
        projected,
    );
    await expect(
        owner.query(api.sourcesWorkspace.getSource, { runId, sourceId }),
    ).resolves.toMatchObject({ source: projected });
});
