import { internal } from "@convex/_generated/api";
import type { DateEvidence } from "@convex/domain/documentDates";
import { sha256Hex } from "@convex/domain/hashing";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import type { modelSourceDocumentMetadataValidator } from "@convex/domain/sourceRetrievalPolicy";
import type { Infer } from "convex/values";
import { assert, vi } from "vitest";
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
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 0, readings: 2 }),
    );
    const fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60_000,
        angle,
        undefined,
        20,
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
