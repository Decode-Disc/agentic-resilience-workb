import { Migrations } from "@convex-dev/migrations";
import type { FunctionReturnType } from "convex/server";
import { type Infer, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import {
    internalAction,
    internalMutation,
    internalQuery,
    type MutationCtx,
} from "./_generated/server";
import {
    type DateEvidence,
    dateEvidenceKey,
    dateEvidenceValidator,
    flattenDateEvidence,
    unionDateEvidence,
} from "./domain/documentDates";
import {
    legacySourceDateEvidence,
    storedCaptureDocument,
} from "./domain/sourceRetrievalPolicy";
import { CONVEX_MAX_DOCUMENT_BYTES } from "./resourcePolicy";
import schema from "./schema";

export const migrations = new Migrations<DataModel>(components.migrations);
export const run = migrations.runner();

export const sourceLegacyDateEvidence = migrations.define({
    table: "sources",
    batchSize: 1,
    migrateOne: (_ctx, source) => {
        const dateEvidence = unionDateEvidence(
            source.dateEvidence ?? [],
            legacySourceDateEvidence(source),
        );
        if (dateEvidence.length !== source.dateEvidence?.length)
            return { dateEvidence };
    },
});

async function sourceForCapture(
    ctx: MutationCtx,
    capture: Doc<"sourceCaptures">,
) {
    const source = await ctx.db.get(capture.sourceId);
    if (!source || source.runId !== capture.runId)
        throw new Error("Capture date migration requires its source row");
    return source;
}

async function appendCaptureDateEvidence(
    ctx: MutationCtx,
    source: Doc<"sources">,
    captureId: Id<"sourceCaptures">,
    evidence: readonly DateEvidence[],
) {
    const dateEvidence = unionDateEvidence(
        source.dateEvidence ?? [],
        evidence.map((item) => ({ ...item, captureId })),
    );
    if (dateEvidence.length !== source.dateEvidence?.length)
        await ctx.db.patch(source._id, { dateEvidence });
}

export const captureDateEvidence = migrations.define({
    table: "sourceCaptures",
    // A batch needs space to read one capture and read and write its full source row.
    batchSize: 1,
    migrateOne: async (ctx, capture) => {
        if (capture.status !== "committed" || !capture.document?.dates) return;
        const source = await sourceForCapture(ctx, capture);
        const untagged = new Set(
            (source.dateEvidence ?? [])
                .filter((item) => !item.captureId)
                .map(dateEvidenceKey),
        );
        const observed = flattenDateEvidence(
            storedCaptureDocument(capture)?.dates,
        ).filter(
            ({ captureId: _captureId, ...item }) =>
                !untagged.has(dateEvidenceKey(item)),
        );
        await appendCaptureDateEvidence(ctx, source, capture._id, observed);
    },
});

const cursorArgs = { cursor: v.union(v.string(), v.null()) };
const pageFields = { cursor: v.string(), isDone: v.boolean() };
const captureTextInput = schema
    .doc("sourceCaptures")
    .pick(
        "_id",
        "storageId",
        "contentHash",
        "byteCount",
        "retainedImport",
        "retrievalVersion",
    );

const pageOptions = (cursor: string | null) => ({
    cursor,
    numItems: 100,
    maximumBytesRead: 2 * CONVEX_MAX_DOCUMENT_BYTES,
});

export const captureDateMigrationPage = internalQuery({
    args: cursorArgs,
    returns: v.object({
        ...pageFields,
        storedDates: v.number(),
        legacyText: v.array(captureTextInput),
    }),
    async handler(ctx, { cursor }) {
        const { page, continueCursor, isDone } = await ctx.db
            .query("sourceCaptures")
            .paginate(pageOptions(cursor));
        const legacyText: Infer<typeof captureTextInput>[] = [];
        let storedDates = 0;
        for (const capture of page) {
            if (capture.status !== "committed") continue;
            if (capture.document?.dates) storedDates += 1;
            else {
                const {
                    _id,
                    storageId,
                    contentHash,
                    byteCount,
                    retainedImport,
                    retrievalVersion,
                } = capture;
                legacyText.push({
                    _id,
                    storageId,
                    contentHash,
                    byteCount,
                    retainedImport,
                    retrievalVersion,
                });
            }
        }
        return { cursor: continueCursor, isDone, storedDates, legacyText };
    },
});

export const sourceDateMigrationPage = internalQuery({
    args: cursorArgs,
    returns: v.object({
        ...pageFields,
        missingEvidence: v.number(),
        legacyDates: v.number(),
    }),
    async handler(ctx, { cursor }) {
        const { page, continueCursor, isDone } = await ctx.db
            .query("sources")
            .paginate(pageOptions(cursor));
        return {
            cursor: continueCursor,
            isDone,
            missingEvidence: page.filter(
                (source) => source.dateEvidence === undefined,
            ).length,
            legacyDates: page.filter(
                (source) =>
                    source.publishedAt !== undefined ||
                    source.publishedDate !== undefined,
            ).length,
        };
    },
});

export const appendLegacyCaptureTextDates = internalMutation({
    args: {
        captureId: v.id("sourceCaptures"),
        contentHash: v.string(),
        evidence: v.array(dateEvidenceValidator),
    },
    returns: v.boolean(),
    async handler(ctx, { captureId, contentHash, evidence }) {
        const capture = await ctx.db.get(captureId);
        if (
            capture?.status !== "committed" ||
            capture.document?.dates ||
            capture.contentHash !== contentHash
        )
            return false;
        await appendCaptureDateEvidence(
            ctx,
            await sourceForCapture(ctx, capture),
            captureId,
            evidence,
        );
        return true;
    },
});

export const legacyCaptureTextDates = internalAction({
    args: cursorArgs,
    returns: v.object({
        ...pageFields,
        unreadable: v.array(v.id("sourceCaptures")),
    }),
    async handler(
        ctx,
        args,
    ): Promise<{
        cursor: string;
        isDone: boolean;
        unreadable: Id<"sourceCaptures">[];
    }> {
        const page: FunctionReturnType<
            typeof internal.migrations.captureDateMigrationPage
        > = await ctx.runQuery(
            internal.migrations.captureDateMigrationPage,
            args,
        );
        const unreadable: Id<"sourceCaptures">[] = [];
        for (const { _id, ...capture } of page.legacyText) {
            const result = await ctx.runAction(
                internal.sourceRetrievalActions.verifiedCaptureDateEvidence,
                capture,
            );
            if (
                !result ||
                !(await ctx.runMutation(
                    internal.migrations.appendLegacyCaptureTextDates,
                    {
                        captureId: _id,
                        ...result,
                    },
                ))
            )
                unreadable.push(_id);
        }
        return { cursor: page.cursor, isDone: page.isDone, unreadable };
    },
});

export const dateMigrationReport = internalAction({
    args: {},
    returns: v.object({
        sourcesWithoutDateEvidence: v.number(),
        sourcesWithLegacyDates: v.number(),
        committedCapturesWithDates: v.number(),
    }),
    async handler(ctx): Promise<{
        sourcesWithoutDateEvidence: number;
        sourcesWithLegacyDates: number;
        committedCapturesWithDates: number;
    }> {
        let sourcesWithoutDateEvidence = 0;
        let sourcesWithLegacyDates = 0;
        let committedCapturesWithDates = 0;
        let cursor: string | null = null;
        for (;;) {
            const page: FunctionReturnType<
                typeof internal.migrations.sourceDateMigrationPage
            > = await ctx.runQuery(
                internal.migrations.sourceDateMigrationPage,
                { cursor },
            );
            sourcesWithoutDateEvidence += page.missingEvidence;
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
            committedCapturesWithDates += page.storedDates;
            if (page.isDone) break;
            cursor = page.cursor;
        }
        return {
            sourcesWithoutDateEvidence,
            sourcesWithLegacyDates,
            committedCapturesWithDates,
        };
    },
});
