import { createHash } from "node:crypto";
import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import type { DateEvidence } from "@convex/domain/documentDates";
import { sha256Hex } from "@convex/domain/hashing";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import type { modelSourceDocumentMetadataValidator } from "@convex/domain/sourceRetrievalPolicy";
import {
    retainedTextParts,
    stageOperationObservation,
} from "@convex/execution/retainedText";
import type { Infer } from "convex/values";
import { assert } from "vitest";
import { secFiling } from "./framing-publisher";
import { dispatchFixtureOperation } from "./pi-mission";
import { nativePiFixtureRoute } from "./pi-native";
import { seedWorkbench, startWorkbenchTurn } from "./workbench";

export const publicationDate = {
    kind: "publication",
    value: "2026-05-07",
    precision: "day",
    origin: {
        kind: "metadata",
        label: "article:published_time",
        raw: "2026-05-07",
    },
} as const satisfies DateEvidence;

export const anotherPublicationDate = {
    ...publicationDate,
    value: "2026-05-08",
    origin: { ...publicationDate.origin, raw: "2026-05-08" },
} as const satisfies DateEvidence;

export const framingFilingDate = {
    kind: "filing",
    value: "2026-02-24",
    precision: "day",
    origin: { kind: "sec_field", label: "filingDate", raw: "2026-02-24" },
} as const satisfies DateEvidence;

export function shownPublicationDate(evidence: DateEvidence = publicationDate) {
    const publishedAt = Date.parse(evidence.value);
    return {
        title: "example.com",
        form: null,
        dates: {
            publication: { status: "known" as const, evidence: [evidence] },
            filing: { status: "unknown" as const, evidence: [] },
            event: { status: "unknown" as const, evidence: [] },
        },
        publishedAt,
        date: new Date(publishedAt).toISOString(),
        dateKind: "publication" as const,
    };
}

export async function seedFramingDateCapture() {
    const url = "https://example.com/filing-date";
    const angle = `Investigate insurer estimate review using ${url}`;
    const fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60_000,
        angle,
    );
    await fixture.t.run((ctx) =>
        ctx.db.patch(fixture.runId, {
            publicContextAllowance: { searches: 0, readings: 2 },
        }),
    );
    const { t } = fixture;
    const active = await startWorkbenchTurn(fixture);
    const message = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
            .first(),
    );
    assert(message);
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "framing-date",
        input: { kind: "acquire_document", reference: url },
    });
    const scheduled = { requestId, expectedGeneration: 1 };
    const pending = await dispatchFixtureOperation(t, scheduled);
    assert(pending.kind === "waiting", JSON.stringify(pending));
    assert(
        await t.mutation(
            internal.execution.operations.beginScheduledExecution,
            { ...scheduled, epoch: 1 },
        ),
    );
    const { capture, source } = await t.mutation(
        internal.sourceCaptures.reserveFramingUpload,
        scheduled,
    );
    const text =
        "The insurer retains independent oversight of estimate review.";
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])));
    const owner = { captureId: capture._id, operationRequestId: requestId };
    await t.mutation(internal.sourceCaptures.attachStorage, {
        ...owner,
        storageId,
    });
    const contentHash = sha256Hex(text);
    const retrievedAt = Date.now();
    const { title, form } = shownPublicationDate();
    await t.mutation(internal.sourceCaptures.finalize, {
        ...owner,
        contentHash,
        byteCount: text.length,
        resolvedUrl: url,
        retrievalVersion: "framing-date-fixture",
        normalizerVersion: capture.normalizerVersion,
        representationCompleteness: "complete",
        document: { title, form },
        dateEvidence: [publicationDate],
        retrievedAt,
    });
    const acquisition = {
        kind: "acquire_document" as const,
        sourceId: source._id,
        captureId: capture._id,
        contentHash,
        canonicalUrl: url,
        representationCompleteness: "complete" as const,
        retrievedAt,
        indexStatus: "not_indexed" as const,
        readingReference: documentaryReference({
            issuer: "operation",
            operationId: requestId,
            item: "document",
        }),
    };
    const settle = (
        shown: Infer<typeof modelSourceDocumentMetadataValidator>,
    ) =>
        t.mutation(internal.execution.operations.recordResult, {
            ...scheduled,
            epoch: 1,
            outcome: {
                kind: "success",
                captureId: capture._id,
                valueJson: JSON.stringify({ ...acquisition, document: shown }),
            },
        });
    return {
        ...fixture,
        active,
        message,
        requestId,
        capture,
        source,
        acquisition,
        settle,
    };
}

/** Inserts an adopted historical public read with its retained text parts, as an observed framing root. */
export async function insertRetainedPublicRead(
    ctx: MutationCtx,
    args: {
        runId: Id<"researchRuns">;
        missionId: Id<"agentMissions">;
        messageId: Id<"agentMessageDeliveries">;
        framingRevisionId: Id<"framingRevisions">;
        url: string;
        text: string;
        legacyPublishedAt?: string;
    },
) {
    const { url, text, legacyPublishedAt } = args;
    const contentHash = createHash("sha256").update(text).digest("hex");
    const requestId = await ctx.db.insert("agentOperationRequests", {
        protocolVersion: 3,
        runId: args.runId,
        missionId: args.missionId,
        actor: "agent",
        cause: "retained-public-read",
        logicalKey: "retained-public-read",
        input: {
            kind: "read_public_context",
            messageId: args.messageId,
            target: { kind: "supplied", url },
        },
        pin: {
            kind: "framing_revision",
            revisionId: args.framingRevisionId,
        },
        operationVersion: 1,
        expectedGeneration: 1,
        instructionVersion: 1,
        status: "completed",
        adoptedAt: 5,
        completedAt: 5,
        createdAt: 2,
    });
    const value = {
        readId: requestId,
        status: "observed",
        reference: {
            url,
            publisher: new URL(url).hostname,
            excerpt: text,
            ...(legacyPublishedAt
                ? { publishedAt: legacyPublishedAt }
                : {
                      dates: {
                          publication: {
                              status: url === secFiling ? "known" : "conflict",
                              evidence: (url === secFiling
                                  ? ["2024-04-01"]
                                  : ["2024-04-01", "2024-04-03"]
                              ).map((value) => ({
                                  kind: "publication",
                                  value,
                                  precision: "day",
                                  origin: {
                                      kind: "metadata",
                                      label: "publication",
                                      raw: value,
                                  },
                              })),
                          },
                          filing: { status: "unknown", evidence: [] },
                          event: { status: "unknown", evidence: [] },
                      },
                  }),
        },
        document: {
            readId: requestId,
            contentHash,
            characters: text.length,
            acquisitionCompleteness: "unknown",
        },
        range: { start: 0, end: text.length },
    };
    await ctx.db.patch(requestId, {
        outcome: { kind: "success", valueJson: JSON.stringify(value) },
    });
    const parts = retainedTextParts(text);
    for (const [index, content] of parts.parts.entries())
        await stageOperationObservation(ctx, requestId, {
            ...parts.manifest,
            index,
            content,
        });
    return ctx.db.get(requestId);
}
