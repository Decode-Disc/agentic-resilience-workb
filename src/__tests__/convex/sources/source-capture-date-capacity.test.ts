import { internal } from "@convex/_generated/api";
import type { DateEvidence } from "@convex/domain/documentDates";
import { preparationFailureCode } from "@convex/domain/sourcePreparationAuthority";
import {
    CONVEX_MAX_ARRAY_VALUES,
    CONVEX_MAX_DOCUMENT_BYTES,
    MAX_OPERATION_RESULT_BYTES,
} from "@convex/resourcePolicy";
import { getDocumentSize } from "convex/values";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

function publicationIndication(label: string, padding = 0): DateEvidence {
    return {
        kind: "publication",
        value: "2026-05-07",
        precision: "day",
        origin: {
            kind: "metadata",
            label,
            raw: `${" ".repeat(padding)}2026-05-07`,
        },
    };
}

const largeItem = publicationIndication(
    "article:published_time",
    CONVEX_MAX_DOCUMENT_BYTES / 64,
);

test.each([
    {
        capacity: "submitted metadata bytes",
        prior: [],
        added: Array.from({ length: 64 }, () => largeItem),
        code: "capture_invalid",
    },
    {
        capacity: "accumulated source document bytes",
        prior: Array.from({ length: 63 }, (_, index) =>
            publicationIndication(
                `prior-${index}`,
                CONVEX_MAX_DOCUMENT_BYTES / 64,
            ),
        ),
        added: [largeItem],
        code: "capture_invalid",
    },
    {
        capacity: "submitted array values",
        prior: [],
        added: Array.from({ length: CONVEX_MAX_ARRAY_VALUES + 1 }, (_, index) =>
            publicationIndication(String(index)),
        ),
        code: "capture_invalid",
    },
    {
        capacity: "accumulated source array values",
        prior: Array.from({ length: CONVEX_MAX_ARRAY_VALUES }, (_, index) =>
            publicationIndication(String(index)),
        ),
        added: [publicationIndication("article:published_time")],
        code: "capture_invalid",
    },
    {
        capacity: "operation result bytes",
        prior: [],
        added: Array.from({ length: 4 }, (_, index) =>
            publicationIndication(
                String(index),
                MAX_OPERATION_RESULT_BYTES / 4,
            ),
        ),
        code: "operation_result_capacity",
    },
])("finalize refuses oversized date evidence at the $capacity boundary before committing", async ({
    capacity,
    prior,
    added,
    code,
}) => {
    const { t, preparationId, sourceId, captureId } =
        await seedCapturedSources();
    const original = await t.run(async (ctx) => {
        const capture = await ctx.db.get(captureId);
        assert(capture?.status === "committed");
        await ctx.db.patch(captureId, { status: "uploaded" });
        await ctx.db.patch(sourceId, { dateEvidence: prior });
        return capture;
    });
    assert(original.contentHash && original.byteCount && original.resolvedUrl);
    const before = await t.run((ctx) => ctx.db.get(sourceId));
    assert(before);
    expect(getDocumentSize(before)).toBeLessThan(CONVEX_MAX_DOCUMENT_BYTES);
    if (capacity === "accumulated source array values")
        expect(
            getDocumentSize({
                ...before,
                dateEvidence: [
                    ...prior,
                    {
                        ...publicationIndication("article:published_time"),
                        captureId,
                    },
                ],
            }),
        ).toBeLessThan(CONVEX_MAX_DOCUMENT_BYTES);

    const failure = await t
        .mutation(internal.sourceCaptures.finalize, {
            preparationId,
            captureId,
            dateEvidence: added,
            contentHash: original.contentHash,
            byteCount: original.byteCount,
            resolvedUrl: original.resolvedUrl,
            retrievalVersion: original.retrievalVersion,
            normalizerVersion: original.normalizerVersion,
            retrievedAt: original.retrievedAt,
            readingCompleteness: "complete",
            omittedPassageCount: 0,
        })
        .then(() => undefined, preparationFailureCode);
    expect(failure).toBe(code);
    expect(await t.run((ctx) => ctx.db.get(sourceId))).toEqual(before);
    expect(await t.run((ctx) => ctx.db.get(captureId))).toMatchObject({
        status: "uploaded",
    });
});

test("finalize commits a source at exactly the document byte and date array limits", async () => {
    const { t, preparationId, sourceId, captureId } =
        await seedCapturedSources();
    const added = publicationIndication("article:published_time");
    // Seed repeated historical evidence to exercise storage capacity independently
    // of the smaller, deduplicated model-facing projection.
    const prior = Array.from({ length: CONVEX_MAX_ARRAY_VALUES - 1 }, () =>
        publicationIndication("historical"),
    );
    const { capture, expectedSize } = await t.run(async ({ db }) => {
        const capture = await db.get(captureId);
        const source = await db.get(sourceId);
        assert(capture?.status === "committed" && source);
        const dateEvidence = [...prior, { ...added, captureId }];
        const padded = { ...source, providerReference: "", dateEvidence };
        const providerReference = "x".repeat(
            CONVEX_MAX_DOCUMENT_BYTES - getDocumentSize(padded),
        );
        await db.patch(captureId, { status: "uploaded" });
        await db.patch(sourceId, { dateEvidence: prior, providerReference });
        return {
            capture,
            expectedSize: getDocumentSize({ ...padded, providerReference }),
        };
    });
    expect(expectedSize).toBe(CONVEX_MAX_DOCUMENT_BYTES);
    assert(capture.contentHash && capture.byteCount && capture.resolvedUrl);
    const document = await t.mutation(internal.sourceCaptures.finalize, {
        preparationId,
        captureId,
        dateEvidence: [added],
        contentHash: capture.contentHash,
        byteCount: capture.byteCount,
        resolvedUrl: capture.resolvedUrl,
        retrievalVersion: capture.retrievalVersion,
        normalizerVersion: capture.normalizerVersion,
        retrievedAt: capture.retrievedAt,
        readingCompleteness: "complete",
        omittedPassageCount: 0,
    });
    expect(document).toMatchObject({
        date: "2026-05-07T00:00:00.000Z",
        dateKind: "publication",
    });
    const saved = await t.run((ctx) => ctx.db.get(sourceId));
    assert(saved);
    expect(saved.dateEvidence).toHaveLength(CONVEX_MAX_ARRAY_VALUES);
    expect(saved.dateEvidence.at(-1)).toEqual({ ...added, captureId });
    expect(getDocumentSize(saved)).toBe(CONVEX_MAX_DOCUMENT_BYTES);
    expect(await t.run((ctx) => ctx.db.get(captureId))).toMatchObject({
        status: "committed",
        contentHash: capture.contentHash,
    });
});
