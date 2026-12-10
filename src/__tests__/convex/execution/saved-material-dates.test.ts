import type { Id } from "@convex/_generated/dataModel";
import type { DateEvidence } from "@convex/domain/documentDates";
import { documentaryInventory } from "@convex/domain/savedMaterial";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => vi.unstubAllEnvs());

test("the model inventory retains distinct date indications and statuses after hiding capture provenance", async () => {
    const { t, sourceId, captureId, missionId, preparationId } =
        await seedCapturedSources();
    const observations = [
        {
            kind: "publication",
            value: "2026-10-28",
            precision: "day",
            origin: {
                kind: "metadata",
                label: "article:published_time",
                raw: "2026-10-28",
            },
        },
        {
            kind: "publication",
            value: "2026-10-28",
            precision: "day",
            origin: { kind: "metadata", label: "DC.issued", raw: "2026-10-28" },
        },
        {
            kind: "publication",
            value: "2026-10-29",
            precision: "day",
            origin: {
                kind: "dateline",
                label: "GLOBE NEWSWIRE",
                raw: "Oct. 29, 2026",
            },
        },
        {
            kind: "event",
            value: "2026-10-27",
            precision: "day",
            origin: {
                kind: "sec_field",
                label: "reportDate",
                raw: "2026-10-27",
            },
        },
    ] satisfies DateEvidence[];

    await t.run(async (ctx) => {
        const source = await ctx.db.get(sourceId);
        const capture = await ctx.db.get(captureId);
        const preparation = await ctx.db.get(preparationId);
        assert(source && capture && preparation?.sourcesMission);
        const {
            _id: _sourceId,
            _creationTime: _sourceTime,
            ...sourceFields
        } = source;
        const {
            _id: _captureId,
            _creationTime: _captureTime,
            ...captureFields
        } = capture;
        const captureIds: Id<"sourceCaptures">[] = [];
        const sourceCount = process.env.DATE_INVENTORY_MEASUREMENT ? 40 : 1;
        for (let index = 0; index < sourceCount; index++) {
            const row =
                index === 0
                    ? sourceId
                    : await ctx.db.insert("sources", {
                          ...sourceFields,
                          canonicalUrl: `https://example.com/date-inventory/${index}`,
                          dateEvidence: [],
                      });
            const captures = [
                index === 0
                    ? captureId
                    : await ctx.db.insert("sourceCaptures", {
                          ...captureFields,
                          sourceId: row,
                          captureKey: `date-inventory:${index}:0`,
                      }),
            ];
            for (let version = 1; version < 3; version++) {
                captures.push(
                    await ctx.db.insert("sourceCaptures", {
                        ...captureFields,
                        sourceId: row,
                        captureKey: `date-inventory:${index}:${version}`,
                    }),
                );
            }
            captureIds.push(...captures);
            await ctx.db.patch(row, {
                dateEvidence: captures.flatMap((id) =>
                    observations.map((item) => ({ ...item, captureId: id })),
                ),
            });
        }
        await ctx.db.patch(preparationId, {
            sourcesMission: { ...preparation.sourcesMission, captureIds },
        });
    });

    const inventory = await t.run(async (ctx) => {
        const mission = await ctx.db.get(missionId);
        assert(mission);
        return documentaryInventory(ctx, mission);
    });
    if (process.env.DATE_INVENTORY_MEASUREMENT)
        console.log(
            `Model inventory (${inventory.materials.length} captures): ${new TextEncoder().encode(JSON.stringify(inventory)).length} bytes`,
        );
    expect(inventory.materials.length).toBe(
        process.env.DATE_INVENTORY_MEASUREMENT ? 120 : 3,
    );
    for (const { document } of inventory.materials) {
        expect(document.dates).toEqual({
            publication: {
                status: "conflict",
                evidence: [observations[1], observations[0], observations[2]],
            },
            event: { status: "known", evidence: [observations[3]] },
            filing: { status: "unknown", evidence: [] },
        });
    }
    const source = await t.run((ctx) => ctx.db.get(sourceId));
    expect(source?.dateEvidence).toHaveLength(12);
});
