import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import {
    framingConditionalReferences,
    framingPublicReferences,
} from "@convex/domain/framingProvenance";
import {
    acquireDocumentResult,
    readInContextResult,
} from "@convex/domain/savedMaterialOperationResults";
import {
    framingObservationRefusal,
    publicReadResultValidator,
    storedPublicSearchResultValidator,
} from "@convex/domain/workbenchContracts";
import { readOperationCause } from "@convex/execution/authority";
import { executionError } from "@convex/execution/errors";
import {
    ACQUIRE_DOCUMENT,
    ADJUST_FRAMING,
    READ_IN_CONTEXT,
    READ_PUBLIC_CONTEXT,
    SEARCH_PUBLIC_CONTEXT,
} from "@convex/execution/operationNames";
import { validate } from "convex-helpers/validators";
import {
    type ChronologyReading,
    type ChronologySearchResult,
    comparisonDate,
    competingSearchResultFacts,
} from "./framingAdvisories";
import { canonicalFramingUrl } from "./framingUrls";
import { sha256Hex, stableStringify } from "./sourcePassages";

type Request = Doc<"agentOperationRequests">;
type Basis = NonNullable<Doc<"framingRevisions">["eventBasis"]>;

export async function citedChronologyReadings(ctx: QueryCtx, basis: Basis) {
    return basis.kind === "public"
        ? framingPublicReferences(ctx, basis)
        : framingConditionalReferences(ctx, basis);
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
                READ_PUBLIC_CONTEXT,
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
    if (
        kind === "read_public_context" &&
        validate(publicReadResultValidator, value) &&
        value.status === "observed" &&
        value.reference
    )
        readings.push(value.reference);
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
    const preSaveReadUrls = new Set<string>();
    const postSaveReads: {
        requestId: Id<"agentOperationRequests">;
        sequence: number;
        urls: string[];
    }[] = [];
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
        const priorReadCount = readings.length;
        if (
            !appendChronologyEvidence(
                request,
                authority,
                searchResults,
                readings,
            )
        )
            continue;
        const addedUrls = readings.slice(priorReadCount).flatMap((reading) => {
            const url = canonicalFramingUrl(reading.url);
            return url ? [url] : [];
        });
        const cause = await readOperationCause(
            ctx,
            request,
            request.admissionEventId,
        );
        if (cause?.sequence === undefined)
            throw executionError("framing_receipt_unavailable");
        if (cause.sequence <= saveCause.sequence) {
            for (const url of addedUrls) preSaveReadUrls.add(url);
        } else
            postSaveReads.push({
                requestId: request._id,
                sequence: cause.sequence,
                urls: addedUrls,
            });
    }
    postSaveReads.sort((a, b) => a.sequence - b.sequence);
    const newPostSaveUrls = [
        ...new Set(
            postSaveReads.flatMap((read) =>
                read.urls.filter((url) => !preSaveReadUrls.has(url)),
            ),
        ),
    ].sort();
    const cited = await citedChronologyReadings(ctx, basis);
    const competingFacts = competingSearchResultFacts(
        searchResults,
        readings,
        cited,
        basis.kind,
    );
    const unreadOrUndatedSearchResults =
        competingFacts?.searchResults.filter(
            (searchResult) => searchResult.reason !== "uncited",
        ) ?? [];
    const newerObservedDocuments = (competingFacts?.searchResults ?? [])
        .filter(
            (
                searchResult,
            ): searchResult is typeof searchResult & { publishedAt: string } =>
                searchResult.reason === "uncited" &&
                searchResult.publishedAt !== null,
        )
        .map((searchResult) => ({
            date: searchResult.publishedAt,
            title:
                searchResult.title.length > 96
                    ? `${searchResult.title.slice(0, 93)}...`
                    : searchResult.title,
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
    const summary = {
        postSaveReads: postSaveReads.length,
        citedDates: datesOf(cited),
        observedDates: datesOf(readings),
        competingSearchResults: unreadOrUndatedSearchResults.length,
        ...(newerObservedDocuments.length ? { newerObservedDocuments } : {}),
    };
    const gateUrls = [
        ...new Set([
            ...unreadOrUndatedSearchResults.map(
                (searchResult) => searchResult.url,
            ),
            ...newPostSaveUrls,
        ]),
    ].sort();
    if (!gateUrls.length) return { summary };
    const fingerprint = sha256Hex(stableStringify({ gateUrls }));
    const missionId = write.missionId;
    const prior = await ctx.db
        .query("agentInvocations")
        .withIndex("by_mission_and_correction", (q) =>
            q
                .eq("missionId", missionId)
                .eq("correction.fingerprint", fingerprint),
        )
        .first();
    const newerSummary = newerObservedDocuments.length
        ? ` Newer dated documents were observed after the cited candidates (${newerObservedDocuments.map((doc) => `${doc.date}: ${doc.title}`).join("; ")} vs cited ${summary.citedDates.join(", ") || "none"}); do not describe an older cited candidate as the newest or latest dated issuer announcement even when those newer documents remain economic context.`
        : "";
    return {
        summary,
        ...(!prior
            ? {
                  requiresReview: {
                      code: "framing_chronology_review_required",
                      fingerprint,
                      issues: [
                          {
                              path: "framing",
                              expected: `Reconcile ${newPostSaveUrls.length} subsequent documentary reads and ${unreadOrUndatedSearchResults.length} unread or undated competing search results before replying. Update ${ADJUST_FRAMING} only if they change the event or program; keep non-workflow financial or valuation commentary out of eventBasis candidates. If the saved program still applies, explain why in your reply.${newerSummary}`,
                          },
                      ],
                  },
              }
            : {}),
    };
}
