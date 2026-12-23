import { api } from "@convex/_generated/api";
import { expect, test } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

test("source cards describe a public reference without exposing an internal intake key", async () => {
    const { t, runId, sourceId, userId } = await seedSourcePreparation();
    await t.run((ctx) => ctx.db.patch(sourceId, { origin: "analyst_url" }));
    const snapshot = await t
        .withIdentity({ subject: userId })
        .query(api.workbench.snapshot, { runId });
    expect(snapshot.sources[0]?.format).toBe("URL");
    expect(snapshot.sources[0]?.format).not.toContain("ANALYST_URL");
});

test("a retained committed capture takes priority over newer failed and orphaned attempts", async () => {
    const { seedInspectedEvidence } = await import(
        "@/__tests__/setup/source-preparation"
    );
    const { t, runId, userId, captureId } = await seedInspectedEvidence();
    await t.run(async (ctx) => {
        const retained = await ctx.db.get(captureId);
        if (!retained) throw new Error("Expected capture");
        const { _id, _creationTime, ...fields } = retained;
        for (const [i, status] of (
            ["unavailable", "orphaned"] as const
        ).entries())
            await ctx.db.insert("sourceCaptures", {
                ...fields,
                captureKey: `new-${status}`,
                status,
                mediaType: undefined,
                updatedAt: retained.updatedAt + i + 1,
            });
    });
    const result = await t
        .withIdentity({ subject: userId })
        .query(api.workbench.snapshot, { runId });
    expect(result.sources[0]).toMatchObject({
        state: "captured",
        format: "Text",
        unavailable: false,
    });
});

test("source cards say how much of each document is saved, who supplied it and when it was published", async () => {
    const { seedInspectedEvidence } = await import(
        "@/__tests__/setup/source-preparation"
    );
    const { t, runId, userId, sourceId, captureId } =
        await seedInspectedEvidence();
    await t.run(async (ctx) => {
        await ctx.db.patch(captureId, { readingCompleteness: "partial" });
        await ctx.db.patch(sourceId, {
            dateEvidence: [
                {
                    kind: "publication",
                    value: "2026-05-07",
                    precision: "day",
                    origin: {
                        kind: "sec_field",
                        label: "filingDate",
                        raw: "2026-05-07",
                    },
                    captureId,
                },
            ],
        });
        await ctx.db.insert("sources", {
            runId,
            canonicalUrl: "https://example.com/analyst-reference",
            title: "Analyst reference",
            origin: "analyst_url",
            category: "analyst_supplied",
            dateEvidence: [],
            createdAt: 2,
        });
    });
    const snapshot = await t
        .withIdentity({ subject: userId })
        .query(api.workbench.snapshot, { runId });
    const byTitle = new Map(snapshot.sources.map((s) => [s.title, s]));
    expect(byTitle.get("Workflow products")).toMatchObject({
        reading: "partial",
        analystSupplied: false,
        publishedAt: Date.UTC(2026, 4, 7),
    });
    const supplied = byTitle.get("Analyst reference");
    expect(supplied).toMatchObject({
        reading: "not_captured",
        analystSupplied: true,
        state: "found",
    });
    expect(supplied).not.toHaveProperty("publishedAt");
});

test("the dossier announces a document library only once Source preparation owns one", async () => {
    const { seedCapturedSources } = await import(
        "@/__tests__/setup/sources-mission"
    );
    const { t, runId, userId, preparationId } = await seedCapturedSources();
    const available = async () =>
        (
            await t
                .withIdentity({ subject: userId })
                .query(api.workbench.snapshot, { runId })
        ).documentsAvailable;
    expect(await available()).toBe(true);
    await t.run((ctx) =>
        ctx.db.patch(preparationId, { sourcesMission: undefined }),
    );
    expect(await available()).toBe(false);
});
