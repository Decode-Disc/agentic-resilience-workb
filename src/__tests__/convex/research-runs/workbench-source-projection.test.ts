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

test("source cards give the publication date and offer passages only while the document library can show them", async () => {
    const { seedCapturedSources } = await import(
        "@/__tests__/setup/sources-mission"
    );
    const { t, runId, userId, preparationId, sourceId, captureId } =
        await seedCapturedSources();
    const card = async () =>
        (
            await t
                .withIdentity({ subject: userId })
                .query(api.workbench.snapshot, { runId })
        ).sources.find((source) => source.id === sourceId);
    await t.run((ctx) =>
        ctx.db.patch(sourceId, {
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
        }),
    );
    expect(await card()).toMatchObject({
        state: "captured",
        passagesAvailable: true,
        publishedAt: Date.UTC(2026, 4, 7),
    });
    const mission = await t.run(async (ctx) => {
        const preparation = await ctx.db.get(preparationId);
        await ctx.db.patch(preparationId, { sourcesMission: undefined });
        return preparation?.sourcesMission;
    });
    expect(await card()).toMatchObject({ passagesAvailable: false });
    await t.run(async (ctx) => {
        await ctx.db.patch(preparationId, { sourcesMission: mission });
        // A saved document that no agent has searched or read yet.
        for (const table of [
            "sourceSearchCaptures",
            "sourceSearchPassages",
        ] as const)
            for (const row of await ctx.db.query(table).collect())
                await ctx.db.delete(row._id);
    });
    expect(await card()).toMatchObject({
        state: "captured",
        passagesAvailable: false,
    });
    const reader = await t
        .withIdentity({ subject: userId })
        .query(api.sourcesWorkspace.getSource, { runId, sourceId });
    expect(reader?.excerpts).toBe("none");
});
