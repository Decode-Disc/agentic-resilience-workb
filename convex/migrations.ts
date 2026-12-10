import { Migrations } from "@convex-dev/migrations";
import type { FunctionReturnType } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { DataModel, Doc } from "./_generated/dataModel";
import { internalAction, internalQuery } from "./_generated/server";
import {
    type DateEvidence,
    dateEvidenceKey,
    documentDatesAtUrl,
    flattenDateEvidence,
    recordedDocumentDate,
    unionDateEvidence,
} from "./domain/documentDates";
import {
    CONVEX_MAX_DOCUMENT_BYTES,
    PERSISTENCE_PAGE_SIZE,
} from "./resourcePolicy";

/**
 * Cleanup deploy between the widening and the narrowing of document dates. The widening deploy
 * backfilled sources.dateEvidence; this deploy no longer writes the legacy fields, so these
 * migrations can delete them before the schema forbids them.
 */
export const migrations = new Migrations<DataModel>(components.migrations);
export const run = migrations.runner();

/** Converts legacy numeric and explicit date fields to their original evidence. */
function legacySourceDateEvidence(
    source: Pick<
        Doc<"sources">,
        "origin" | "category" | "publishedDate" | "publishedAt"
    >,
): DateEvidence[] {
    if (source.publishedDate) return [source.publishedDate];
    const legacySec = source.origin === "sec";
    if (
        source.publishedAt === undefined ||
        (legacySec && source.category === "public_context")
    )
        return [];
    return [
        recordedDocumentDate(
            legacySec ? "filing" : "publication",
            source.publishedAt,
            {
                kind: legacySec ? "sec_field" : "metadata",
                label: legacySec ? "filingDate" : "publishedAt",
                raw: String(source.publishedAt),
            },
        ),
    ];
}

function hasLegacyCaptureDates(document: Doc<"sourceCaptures">["document"]) {
    return (
        !!document &&
        (document.dates !== undefined ||
            document.publishedAt !== undefined ||
            document.date !== undefined ||
            document.dateKind !== undefined)
    );
}

/** Keeps any remaining legacy date as evidence, then deletes the legacy fields. */
export const removeSourceLegacyDates = migrations.define({
    table: "sources",
    batchSize: 1,
    migrateOne: (_ctx, source) => {
        if (
            source.publishedAt === undefined &&
            source.publishedDate === undefined
        )
            return;
        return {
            dateEvidence: unionDateEvidence(
                source.dateEvidence,
                legacySourceDateEvidence(source),
            ),
            publishedAt: undefined,
            publishedDate: undefined,
        };
    },
});

/** Copies a committed capture's stored dates to its source row, then keeps only title and form. */
export const removeCaptureDates = migrations.define({
    table: "sourceCaptures",
    // A batch needs space to read one capture and read and write its full source row.
    batchSize: 1,
    migrateOne: async (ctx, capture) => {
        const document = capture.document;
        if (!document || !hasLegacyCaptureDates(document)) return;
        if (capture.status === "committed" && document.dates) {
            const source = await ctx.db.get(capture.sourceId);
            if (!source || source.runId !== capture.runId)
                throw new Error(
                    "Capture date migration requires its source row",
                );
            const untagged = new Set(
                source.dateEvidence
                    .filter((item) => !item.captureId)
                    .map(dateEvidenceKey),
            );
            const observed = flattenDateEvidence(
                documentDatesAtUrl(
                    document.dates,
                    capture.resolvedUrl ?? capture.requestedUrl,
                ),
            )
                .filter(
                    ({ captureId: _captureId, ...item }) =>
                        !untagged.has(dateEvidenceKey(item)),
                )
                .map((item) => ({ ...item, captureId: capture._id }));
            const dateEvidence = unionDateEvidence(
                source.dateEvidence,
                observed,
            );
            if (dateEvidence.length !== source.dateEvidence.length)
                await ctx.db.patch(source._id, { dateEvidence });
        }
        return { document: { title: document.title, form: document.form } };
    },
});

const cursorArgs = { cursor: v.union(v.string(), v.null()) };
const pageFields = { cursor: v.string(), isDone: v.boolean() };
const pageOptions = (cursor: string | null) => ({
    cursor,
    numItems: PERSISTENCE_PAGE_SIZE.dateMigrationReport,
    maximumBytesRead: 2 * CONVEX_MAX_DOCUMENT_BYTES,
});

export const sourceDateMigrationPage = internalQuery({
    args: cursorArgs,
    returns: v.object({ ...pageFields, legacyDates: v.number() }),
    async handler(ctx, { cursor }) {
        const { page, continueCursor, isDone } = await ctx.db
            .query("sources")
            .paginate(pageOptions(cursor));
        return {
            cursor: continueCursor,
            isDone,
            legacyDates: page.filter(
                (source) =>
                    source.publishedAt !== undefined ||
                    source.publishedDate !== undefined,
            ).length,
        };
    },
});

export const captureDateMigrationPage = internalQuery({
    args: cursorArgs,
    returns: v.object({ ...pageFields, legacyDates: v.number() }),
    async handler(ctx, { cursor }) {
        const { page, continueCursor, isDone } = await ctx.db
            .query("sourceCaptures")
            .paginate(pageOptions(cursor));
        return {
            cursor: continueCursor,
            isDone,
            legacyDates: page.filter((capture) =>
                hasLegacyCaptureDates(capture.document),
            ).length,
        };
    },
});

/** Both counts must be zero before the narrowing deploy; Convex refuses a schema existing rows violate. */
export const dateMigrationReport = internalAction({
    args: {},
    returns: v.object({
        sourcesWithLegacyDates: v.number(),
        capturesWithLegacyDates: v.number(),
    }),
    async handler(ctx): Promise<{
        sourcesWithLegacyDates: number;
        capturesWithLegacyDates: number;
    }> {
        let sourcesWithLegacyDates = 0;
        let capturesWithLegacyDates = 0;
        let cursor: string | null = null;
        for (;;) {
            const page: FunctionReturnType<
                typeof internal.migrations.sourceDateMigrationPage
            > = await ctx.runQuery(
                internal.migrations.sourceDateMigrationPage,
                { cursor },
            );
            sourcesWithLegacyDates += page.legacyDates;
            if (page.isDone) break;
            cursor = page.cursor;
        }
        cursor = null;
        for (;;) {
            const page: FunctionReturnType<
                typeof internal.migrations.captureDateMigrationPage
            > = await ctx.runQuery(
                internal.migrations.captureDateMigrationPage,
                { cursor },
            );
            capturesWithLegacyDates += page.legacyDates;
            if (page.isDone) break;
            cursor = page.cursor;
        }
        return { sourcesWithLegacyDates, capturesWithLegacyDates };
    },
});
