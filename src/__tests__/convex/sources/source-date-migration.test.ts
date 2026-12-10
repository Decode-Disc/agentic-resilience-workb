import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import { type DateEvidence, documentDates } from "@convex/domain/documentDates";
import { register } from "@convex-dev/migrations/test";
import { assert, expect, test } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

const readDate: DateEvidence = {
    kind: "publication",
    precision: "day",
    value: "2026-05-08",
    origin: {
        kind: "dateline",
        label: "GLOBE NEWSWIRE",
        raw: "CHICAGO, May 8, 2026 (GLOBE NEWSWIRE) --",
    },
};
const legacyDate: DateEvidence = {
    kind: "publication",
    precision: "day",
    value: "2026-05-07",
    origin: { kind: "metadata", label: "publication", raw: "2026-05-07" },
};

/** A dossier as the widening deploy leaves it: evidence backfilled, legacy fields still stored. */
async function widenedDossier() {
    const f = await seedSourcePreparation();
    register(f.t);
    // One batch covers every row of this fixture, so no continuation is left scheduled.
    const run = (
        fn: "removeSourceLegacyDates" | "removeCaptureDates",
        restart = false,
    ) =>
        f.t.mutation(internal.migrations.run, {
            fn: `migrations:${fn}`,
            reset: restart,
            batchSize: 100,
        });
    const seedCapture = (
        captureKey: string,
        fields: Partial<Doc<"sourceCaptures">> = {},
    ) =>
        f.t.run(async (ctx) => {
            const source = await ctx.db.get(f.sourceId);
            assert(source);
            return ctx.db.insert("sourceCaptures", {
                runId: f.runId,
                sourceId: f.sourceId,
                corpusRevisionId: f.corpusRevisionId,
                executionGeneration: 3,
                captureKey,
                requestInputHash: captureKey,
                normalizerVersion: "test-v1",
                status: "committed",
                requestedUrl: source.canonicalUrl,
                createdAt: 1,
                updatedAt: 1,
                ...fields,
            });
        });
    const report = () =>
        f.t.action(internal.migrations.dateMigrationReport, {});
    return { ...f, run, seedCapture, report };
}

const legacyDocument = (evidence: readonly DateEvidence[]) => ({
    title: "Historical document",
    form: null,
    dates: documentDates(evidence),
    publishedAt: null,
    date: null,
    dateKind: null,
});

test("removes legacy source dates after keeping them as evidence, and a rerun changes nothing", async () => {
    const f = await widenedDossier();
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            dateEvidence: [readDate],
            publishedAt: Date.UTC(2026, 4, 7),
            publishedDate: legacyDate,
        }),
    );
    expect(await f.report()).toMatchObject({ sourcesWithLegacyDates: 1 });
    await f.run("removeSourceLegacyDates");
    const cleaned = await f.t.run((ctx) => ctx.db.get(f.sourceId));
    expect(cleaned).not.toHaveProperty("publishedAt");
    expect(cleaned).not.toHaveProperty("publishedDate");
    expect(cleaned?.dateEvidence).toEqual([readDate, legacyDate]);
    await f.run("removeSourceLegacyDates", true);
    expect(await f.t.run((ctx) => ctx.db.get(f.sourceId))).toEqual(cleaned);
    expect(await f.report()).toMatchObject({ sourcesWithLegacyDates: 0 });
});

test("removes stored capture dates after copying committed ones to the source row", async () => {
    const f = await widenedDossier();
    await f.t.run((ctx) => ctx.db.patch(f.sourceId, { dateEvidence: [] }));
    const committed = await f.seedCapture("committed-legacy", {
        document: legacyDocument([readDate]),
    });
    const unavailable = await f.seedCapture("unavailable-legacy", {
        status: "unavailable",
        document: legacyDocument([legacyDate]),
    });
    expect(await f.report()).toMatchObject({ capturesWithLegacyDates: 2 });
    await f.run("removeCaptureDates");
    const captures = await f.t.run(async (ctx) => [
        await ctx.db.get(committed),
        await ctx.db.get(unavailable),
    ]);
    for (const capture of captures)
        expect(capture?.document).toEqual({
            title: "Historical document",
            form: null,
        });
    // Only the committed capture is a read of the document; the unavailable one adds no date.
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.sourceId)))?.dateEvidence,
    ).toEqual([{ ...readDate, captureId: committed }]);
    await f.run("removeCaptureDates", true);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.sourceId)))?.dateEvidence,
    ).toEqual([{ ...readDate, captureId: committed }]);
    expect(await f.report()).toMatchObject({ capturesWithLegacyDates: 0 });
});
