import {
    boundResultTitle,
    type ChronologyReading,
    type ChronologySearchResult,
    compareFramingEvidence,
} from "@convex/domain/framingAdvisories";
import {
    appendChronologyEvidence,
    citedChronologyReadings,
} from "@convex/domain/framingChronology";
import {
    framingEventBasis,
    undatedResultsNotOpened,
} from "@convex/domain/framingContracts";
import { canonicalFramingUrl } from "@convex/domain/framingUrls";
import { advisoryValidator } from "@convex/execution/operationContracts";
import { MAX_VALIDATION_FEEDBACK_ISSUES } from "@convex/resourcePolicy";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";

const ADVISORY_CODE = "newer_documents_not_cited";

/** Compares the adopted evidence of the current instruction with the basis that a save proposes. */
export const reviewFramingEvidence = internalQuery({
    args: {
        requestId: v.id("agentOperationRequests"),
        basis: framingEventBasis,
    },
    returns: v.object({
        unhandled: v.array(
            v.object({
                url: v.string(),
                title: v.string(),
                reference: v.optional(v.string()),
                publishedAt: v.union(v.string(), v.null()),
            }),
        ),
        undated: v.union(undatedResultsNotOpened, v.null()),
        advisory: v.union(advisoryValidator, v.null()),
    }),
    handler: async (ctx, { requestId, basis }) => {
        const request = await ctx.db.get(requestId);
        if (
            !request?.missionId ||
            request.input.kind !== "adjust_framing" ||
            (basis.kind !== "unresolved_event" && basis.kind !== "public")
        )
            return { unhandled: [], undated: null, advisory: null };
        const missionId = request.missionId;
        const authority = { ...request, messageId: request.input.messageId };
        const searchResults: ChronologySearchResult[] = [];
        const readings: ChronologyReading[] = [];
        const previousAdvice = new Set<string>();
        const setAside = new Set<string>();
        const addSetAside = (input: Doc<"agentOperationRequests">["input"]) => {
            if (input.kind !== "adjust_framing") return;
            for (const { references, reason } of input.setAsideResults ?? [])
                if (reason.trim())
                    for (const reference of references) setAside.add(reference);
        };
        addSetAside(request.input);
        for (const kind of [
            "search_public_context",
            "acquire_document",
            "read_in_context",
            "adjust_framing",
        ] as const) {
            const rows = ctx.db
                .query("agentOperationRequests")
                .withIndex("by_advisory_evidence", (q) => {
                    const completed = q
                        .eq("missionId", missionId)
                        .eq("input.kind", kind)
                        .eq("status", "completed");
                    // Previous saves suppress duplicate advice across instructions in this mission.
                    return kind === "adjust_framing"
                        ? completed
                        : completed
                              .eq(
                                  "instructionVersion",
                                  request.instructionVersion,
                              )
                              .gt("adoptedAt", undefined);
                });
            for await (const row of rows) {
                if (row.outcome?.kind !== "success") continue;
                if (kind !== "adjust_framing") {
                    appendChronologyEvidence(
                        row,
                        authority,
                        searchResults,
                        readings,
                    );
                    continue;
                }
                if (
                    row.runId !== request.runId ||
                    row.adoptedAt === undefined ||
                    row.adoptionRefusalCode
                )
                    continue;
                if (row.instructionVersion === request.instructionVersion)
                    addSetAside(row.input);
                if ("advisories" in row.outcome)
                    for (const advisory of row.outcome.advisories ?? [])
                        if (advisory.code === ADVISORY_CODE)
                            previousAdvice.add(advisory.factsJson);
            }
        }
        const { citedDates, unread, newerRead } = compareFramingEvidence(
            searchResults,
            readings,
            await citedChronologyReadings(ctx, basis),
        );
        // Handling one reference of a page handles the page.
        const urlOfReference = new Map(
            searchResults.flatMap(({ reference, url }) =>
                reference ? [[reference, canonicalFramingUrl(url)]] : [],
            ),
        );
        const handledUrls = new Set(
            [...setAside].map((reference) => urlOfReference.get(reference)),
        );
        const undated = unread.filter(
            ({ publishedAt }) => publishedAt === null,
        );
        const undatedUrls = new Set(undated.map(({ url }) => url));
        const setAsideReferences = (
            request.input.setAsideResults ?? []
        ).flatMap(({ references }) =>
            references.filter((reference) =>
                undatedUrls.has(urlOfReference.get(reference) ?? ""),
            ),
        );
        const factsJson = JSON.stringify({
            citedDates,
            total: newerRead.length,
            documents: newerRead,
        });
        return {
            unhandled: unread.filter(
                ({ url, publishedAt }) =>
                    publishedAt !== null && !handledUrls.has(url),
            ),
            undated: undated.length
                ? {
                      total: undated.length,
                      results: undated
                          .slice(0, MAX_VALIDATION_FEEDBACK_ISSUES)
                          .map(({ reference, title }) => ({
                              ...(reference ? { reference } : {}),
                              title: boundResultTitle(title),
                          })),
                      setAsideReferences: [...new Set(setAsideReferences)],
                  }
                : null,
            advisory:
                newerRead.length && !previousAdvice.has(factsJson)
                    ? { code: ADVISORY_CODE, factsJson }
                    : null,
        };
    },
});
