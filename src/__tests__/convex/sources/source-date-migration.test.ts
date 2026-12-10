import { register } from "@convex-dev/migrations/test";
import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import { type DateEvidence, documentDates } from "@convex/domain/documentDates";
import { sha256Hex } from "@convex/domain/hashing";
import { assert, expect, test } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

const secUrl =
    "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/annual.htm";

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
const reportDate: DateEvidence = {
    kind: "event",
    precision: "day",
    value: "2026-05-01",
    origin: { kind: "sec_field", label: "Date of Report", raw: "May 1, 2026" },
};

async function legacySource() {
    const f = await seedSourcePreparation();
    register(f.t);
    const source = await f.t.run(async (ctx) => {
        const row = await ctx.db.get(f.sourceId);
        assert(row);
        await ctx.db.patch(f.sourceId, { dateEvidence: undefined });
        return row;
    });
    const readEvidence = async () =>
        (await f.t.run((ctx) => ctx.db.get(f.sourceId)))?.dateEvidence;
    const run = (
        fn: "sourceLegacyDateEvidence" | "captureDateEvidence",
        restart = false,
    ) =>
        f.t.mutation(internal.migrations.run, {
            fn: `migrations:${fn}`,
            reset: restart,
            batchSize: 1,
            oneBatchOnly: true,
        });
    const seedCapture = (fields: Partial<Doc<"sourceCaptures">> = {}) =>
        f.t.run((ctx) =>
            ctx.db.insert("sourceCaptures", {
                runId: f.runId,
                sourceId: f.sourceId,
                corpusRevisionId: f.corpusRevisionId,
                executionGeneration: 3,
                captureKey: "legacy-date-test",
                requestInputHash: "legacy-date-test",
                normalizerVersion: "test-v1",
                status: "committed",
                requestedUrl: source.canonicalUrl,
                createdAt: 1,
                updatedAt: 1,
                ...fields,
            }),
        );
    return { ...f, source, readEvidence, run, seedCapture };
}

function legacyDocument(evidence: readonly DateEvidence[]) {
    return {
        title: "Historical document",
        form: null,
        dates: documentDates(evidence),
        publishedAt: null,
        date: null,
        dateKind: null,
    };
}

test.each([
    [
        "exa",
        "analysis",
        [{ kind: "publication", value: "2026-05-07", precision: "day" }],
    ],
    ["sec", "public_context", []],
] as const)("normalizes legacy numeric dates for %s %s", async (origin, category, evidence) => {
    const f = await legacySource();
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            origin,
            category,
            publishedAt: Date.UTC(2026, 4, 7),
        }),
    );
    await f.run("sourceLegacyDateEvidence");
    expect(await f.readEvidence()).toMatchObject(evidence);
});

test("unions source evidence across migration retries and a concurrent writer", async () => {
    const f = await legacySource();
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, { publishedAt: Date.UTC(2026, 4, 7) }),
    );
    await f.run("sourceLegacyDateEvidence");
    const initial = await f.readEvidence();
    assert(initial?.length === 1);
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, { dateEvidence: [...initial, readDate] }),
    );
    await f.run("sourceLegacyDateEvidence", true);
    expect(await f.readEvidence()).toEqual([...initial, readDate]);
});

test("sanitizes third-party SEC date fields and skips failed or pending captures", async () => {
    const f = await legacySource();
    await f.seedCapture({ document: legacyDocument([reportDate]) });
    await f.seedCapture({
        captureKey: "orphaned",
        status: "orphaned",
        document: legacyDocument([readDate]),
    });
    await f.seedCapture({
        captureKey: "pending",
        status: "reserved",
        document: legacyDocument([readDate]),
    });
    await f.run("sourceLegacyDateEvidence");
    await f.run("captureDateEvidence");
    await f.run("captureDateEvidence");
    await f.run("captureDateEvidence");
    expect(await f.readEvidence()).toEqual([]);
});

test.each([
    false,
    true,
])("backfills only new capture observations when already written by finalize = %s", async (alreadyWritten) => {
    const f = await legacySource();
    const [fetchId, readFetchId] = await f.t.run(async (ctx) => {
        const fields = {
            cik: "1373715",
            url: "https://data.sec.gov/submissions/CIK0001373715.json",
            source: "recent" as const,
            rowCount: 1,
            settledAt: 1,
        };
        return [
            await ctx.db.insert("secFilingIndexFetches", fields),
            await ctx.db.insert("secFilingIndexFetches", fields),
        ];
    });
    const discoveryDate: DateEvidence = {
        kind: "filing",
        precision: "day",
        value: "2026-05-07",
        origin: {
            kind: "sec_field",
            raw: "2026-05-07",
            label: "filingDate",
            fetchId,
        },
    };
    const sameDateFromRead: DateEvidence = {
        ...discoveryDate,
        origin: {
            kind: "sec_field",
            raw: "2026-05-07",
            label: "filingDate",
            fetchId: readFetchId,
        },
    };
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            origin: "sec",
            canonicalUrl: secUrl,
            publishedDate: discoveryDate,
        }),
    );
    const captureId = await f.seedCapture({
        requestedUrl: secUrl,
        document: legacyDocument([discoveryDate, sameDateFromRead, reportDate]),
    });
    const expected = [
        discoveryDate,
        { ...reportDate, captureId },
        { ...sameDateFromRead, captureId },
    ];
    if (alreadyWritten)
        await f.t.run((ctx) =>
            ctx.db.patch(f.sourceId, { dateEvidence: expected }),
        );
    await f.run("sourceLegacyDateEvidence");
    await f.run("captureDateEvidence");
    expect(await f.readEvidence()).toEqual(expected);
    await f.run("captureDateEvidence", true);
    expect(await f.readEvidence()).toEqual(expected);
});

test("backfills verified text dates and reports a corrupt capture", async () => {
    const f = await legacySource();
    const text = `${readDate.origin.raw} Example announcement.`;
    const storageId = await f.t.run((ctx) =>
        ctx.storage.store(new Blob([text])),
    );
    const captureId = await f.seedCapture({
        storageId,
        contentHash: sha256Hex(text),
        byteCount: text.length,
    });
    const corrupt = await f.seedCapture({
        captureKey: "corrupt",
        storageId,
        contentHash: sha256Hex("different text"),
        byteCount: text.length,
    });
    await f.run("sourceLegacyDateEvidence");
    const runText = () =>
        f.t.action(internal.migrations.legacyCaptureTextDates, {
            cursor: null,
        });
    expect(await runText()).toMatchObject({
        isDone: true,
        unreadable: [corrupt],
    });
    expect(await runText()).toMatchObject({
        isDone: true,
        unreadable: [corrupt],
    });
    expect(await f.readEvidence()).toEqual([{ ...readDate, captureId }]);
});

test("capture migration advances without loading the other captures of the source", async () => {
    const f = await legacySource();
    const captureIds = await Promise.all(
        Array.from({ length: 16 }, (_, index) =>
            f.seedCapture({
                captureKey: `capture-page-${index}`,
                document: legacyDocument([readDate]),
            }),
        ),
    );
    await f.run("sourceLegacyDateEvidence");
    for (const [index, captureId] of captureIds.entries()) {
        await f.run("captureDateEvidence");
        const evidence = await f.readEvidence();
        expect(evidence).toHaveLength(index + 1);
        expect(evidence).toContainEqual({ ...readDate, captureId });
    }
});

test("reports evidence missing beyond the first page", async () => {
    const f = await legacySource();
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.sourceId, { dateEvidence: [] });
        const { _id, _creationTime, ...fields } = f.source;
        for (let index = 0; index < 110; index++)
            await ctx.db.insert("sources", {
                ...fields,
                canonicalUrl: `https://example.com/page-${index}`,
                dateEvidence: [],
            });
        await ctx.db.insert("sources", {
            ...fields,
            canonicalUrl: "https://example.com/missing-evidence",
            dateEvidence: undefined,
        });
    });
    expect(
        await f.t.action(internal.migrations.dateMigrationReport, {}),
    ).toEqual({
        sourcesWithoutDateEvidence: 1,
        sourcesWithLegacyDates: 0,
        committedCapturesWithDates: 0,
    });
});
