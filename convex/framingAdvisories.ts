import {
    type ChronologyLead,
    type ChronologyReading,
    competingLeadFacts,
} from "@convex/domain/framingAdvisories";
import { framingEventBasis } from "@convex/domain/framingContracts";
import { framingConditionalReferences } from "@convex/domain/framingProvenance";
import { acquireDocumentResult } from "@convex/domain/savedMaterialOperationResults";
import {
    framingObservationRefusal,
    publicReadResultValidator,
    storedPublicSearchResultValidator,
} from "@convex/domain/workbenchContracts";
import { advisoryValidator } from "@convex/execution/operationContracts";
import { v } from "convex/values";
import { validate } from "convex-helpers/validators";
import { internalQuery } from "./_generated/server";

export const competingLeadAdvisory = internalQuery({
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
            basis.kind !== "open"
        )
            return null;
        const missionId = request.missionId;
        const authority = { ...request, messageId: request.input.messageId };
        const leads: ChronologyLead[] = [];
        const readings: ChronologyReading[] = [];
        const previous = new Set<string>();
        const code = "unread_competing_leads";
        for (const kind of [
            "search_public_context",
            "read_public_context",
            "acquire_document",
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
                if (framingObservationRefusal(row, authority)) continue;
                const value: unknown = JSON.parse(row.outcome.valueJson);
                if (
                    kind === "search_public_context" &&
                    validate(storedPublicSearchResultValidator, value)
                )
                    leads.push(...value.candidates);
                if (
                    kind === "read_public_context" &&
                    validate(publicReadResultValidator, value) &&
                    value.status === "observed" &&
                    value.reference
                )
                    readings.push(value.reference);
                if (kind === "acquire_document") {
                    const doc = acquireDocumentResult.parse(value);
                    readings.push({
                        url: doc.canonicalUrl,
                        title: doc.document.title,
                        dates: doc.document.dates,
                    });
                }
            }
        }
        const facts = competingLeadFacts(
            leads,
            readings,
            await framingConditionalReferences(ctx, basis),
        );
        if (!facts) return null;
        const factsJson = JSON.stringify(facts);
        return previous.has(factsJson) ? null : { code, factsJson };
    },
});
