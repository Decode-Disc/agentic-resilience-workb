import {
    type ChronologyReading,
    type ChronologySearchResult,
    competingSearchResultFacts,
} from "@convex/domain/framingAdvisories";
import {
    appendChronologyEvidence,
    citedChronologyReadings,
} from "@convex/domain/framingChronology";
import { framingEventBasis } from "@convex/domain/framingContracts";
import { advisoryValidator } from "@convex/execution/operationContracts";
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";

export const competingSearchResultAdvisory = internalQuery({
    args: {
        requestId: v.id("agentOperationRequests"),
        basis: framingEventBasis,
    },
    returns: v.union(advisoryValidator, v.null()),
    handler: async (ctx, { requestId, basis }) => {
        const request = await ctx.db.get(requestId);
        if (
            !request?.missionId ||
            request.input.kind !== "adjust_framing" ||
            (basis.kind !== "open" &&
                basis.kind !== "unresolved_event" &&
                basis.kind !== "public")
        )
            return null;
        const missionId = request.missionId;
        const authority = { ...request, messageId: request.input.messageId };
        const searchResults: ChronologySearchResult[] = [];
        const readings: ChronologyReading[] = [];
        const previous = new Set<string>();
        const code = "unread_competing_search_results";
        for (const kind of [
            "search_public_context",
            "read_public_context",
            "acquire_document",
            "read_in_context",
            "adjust_framing",
        ] as const) {
            if (kind === "read_in_context" && basis.kind === "open") continue;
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
                if (kind === "adjust_framing") {
                    if (
                        row.runId === request.runId &&
                        row.status === "completed" &&
                        row.adoptedAt !== undefined &&
                        !row.adoptionRefusalCode &&
                        "advisories" in row.outcome
                    )
                        for (const advisory of row.outcome.advisories ?? [])
                            if (advisory.code === code)
                                previous.add(advisory.factsJson);
                    continue;
                }
                appendChronologyEvidence(
                    row,
                    authority,
                    searchResults,
                    readings,
                );
            }
        }
        const facts = competingSearchResultFacts(
            searchResults,
            readings,
            await citedChronologyReadings(ctx, basis),
            basis.kind,
        );
        if (!facts) return null;
        const factsJson = JSON.stringify(facts);
        return previous.has(factsJson) ? null : { code, factsJson };
    },
});
