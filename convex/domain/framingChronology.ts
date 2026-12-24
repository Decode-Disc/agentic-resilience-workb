import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import {
    framingCandidateReferences,
    framingPublicReferences,
} from "@convex/domain/framingProvenance";
import {
    acquireDocumentResult,
    readInContextResult,
} from "@convex/domain/savedMaterialOperationResults";
import {
    framingObservationRefusal,
    storedPublicSearchResultValidator,
} from "@convex/domain/workbenchContracts";
import { readOperationCause } from "@convex/execution/authority";
import { executionError } from "@convex/execution/errors";
import {
    ACQUIRE_DOCUMENT,
    READ_IN_CONTEXT,
    SEARCH_PUBLIC_CONTEXT,
} from "@convex/execution/operationNames";
import { validate } from "convex-helpers/validators";
import {
    type ChronologyReading,
    type ChronologySearchResult,
    compareFramingEvidence,
    comparisonDate,
} from "./framingAdvisories";

type Request = Doc<"agentOperationRequests">;
type Basis = NonNullable<Doc<"framingRevisions">["eventBasis"]>;

export async function citedChronologyReadings(ctx: QueryCtx, basis: Basis) {
    return basis.kind === "public"
        ? framingPublicReferences(ctx, basis)
        : framingCandidateReferences(ctx, basis);
}

/** Projects only adopted, instruction-authorized search results and documentary readings. */
export function appendChronologyEvidence(
    row: Request,
    authority: Parameters<typeof framingObservationRefusal>[1],
    searchResults: ChronologySearchResult[],
    readings: ChronologyReading[],
) {
    const kind = row.input.kind;
    if (
        !(
            [
                SEARCH_PUBLIC_CONTEXT,
                READ_IN_CONTEXT,
                ACQUIRE_DOCUMENT,
            ] as readonly string[]
        ).includes(kind) ||
        framingObservationRefusal(row, authority) ||
        row.outcome?.kind !== "success"
    )
        return false;
    const readCount = readings.length;
    const value: unknown = JSON.parse(row.outcome.valueJson);
    if (
        kind === "search_public_context" &&
        validate(storedPublicSearchResultValidator, value)
    )
        searchResults.push(...value.searchResults);
    if (kind === "read_in_context") {
        const read = readInContextResult.parse(value);
        if ("canonicalUrl" in read && read.document)
            readings.push({
                url: read.canonicalUrl,
                title: read.document.title,
                dates: read.document.dates,
            });
    }
    if (kind === "acquire_document") {
        const doc = acquireDocumentResult.parse(value);
        readings.push({
            url: doc.canonicalUrl,
            title: doc.document.title,
            dates: doc.document.dates,
        });
    }
    return readings.length > readCount;
}

/** Compare the current turn's authorized evidence to the exact revision that it committed. */
export async function readFramingChronology(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    requests: readonly Request[],
    instructions: {
        instructionVersion: number;
        messages: readonly { messageId: Id<"agentMessageDeliveries"> }[];
    },
) {
    const revisionId = run.currentFramingRevisionId;
    if (!revisionId) return;
    const write = requests.find(
        (r) =>
            r.effect?.pin.kind === "framing_revision" &&
            r.effect.pin.revisionId === revisionId &&
            r.input.kind === "adjust_framing",
    );
    if (write?.input.kind !== "adjust_framing" || !write.missionId) return;
    const revision = await ctx.db.get(revisionId);
    const basis = revision?.eventBasis;
    if (basis?.kind !== "unresolved_event" && basis?.kind !== "public") return;
    const saveCause = await readOperationCause(
        ctx,
        write,
        write.admissionEventId,
    );
    if (saveCause?.sequence === undefined)
        throw executionError("framing_receipt_unavailable");
    const searchResults: ChronologySearchResult[] = [],
        readings: ChronologyReading[] = [];
    let postSaveReads = 0;
    const activeMessages = new Set(
        instructions.messages.map((m) => m.messageId),
    );
    for (const request of requests) {
        const messageId =
            request.pin?.kind === "documentary_v1" &&
            request.pin.scope.kind === "framing"
                ? request.pin.scope.cause.messageId
                : "messageId" in request.input
                  ? request.input.messageId
                  : undefined;
        if (!messageId || !activeMessages.has(messageId)) continue;
        const authority = {
            runId: write.runId,
            missionId: write.missionId,
            instructionVersion: instructions.instructionVersion,
            messageId,
        };
        if (
            !appendChronologyEvidence(
                request,
                authority,
                searchResults,
                readings,
            )
        )
            continue;
        const cause = await readOperationCause(
            ctx,
            request,
            request.admissionEventId,
        );
        if (cause?.sequence === undefined)
            throw executionError("framing_receipt_unavailable");
        if (cause.sequence > saveCause.sequence) postSaveReads++;
    }
    const cited = await citedChronologyReadings(ctx, basis);
    const { unread, newerRead } = compareFramingEvidence(
        searchResults,
        readings,
        cited,
    );
    const newerObservedDocuments = newerRead
        .map(({ publishedAt, title }) => ({
            date: publishedAt,
            title: title.length > 96 ? `${title.slice(0, 93)}...` : title,
        }))
        .sort(
            (a, b) =>
                b.date.localeCompare(a.date) || a.title.localeCompare(b.title),
        )
        .slice(0, 4);
    const datesOf = (documents: ChronologyReading[]) =>
        [
            ...new Set(
                documents.flatMap((document) => {
                    const date = comparisonDate(document);
                    return date ? [`${date.value} (${date.precision})`] : [];
                }),
            ),
        ].sort();
    return {
        postSaveReads,
        citedDates: datesOf(cited),
        observedDates: datesOf(readings),
        competingSearchResults: unread.length,
        ...(newerObservedDocuments.length ? { newerObservedDocuments } : {}),
    };
}
