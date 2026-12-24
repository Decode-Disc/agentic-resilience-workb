import type { Doc } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import {
    readingTransportSteps,
    readingTransports,
} from "@convex/domain/documentReadingPlan";
import { MAX_PREPARATION_ATTEMPT_HISTORY } from "@convex/domain/sourcePreparationAuthority";
import { settleLostProviderAttempt } from "@convex/execution/providerCallReceipts";

const framingReadingSteps = new Set<string>(
    readingTransportSteps
        .filter((step) => step !== "reading_publication_date")
        .map((step) => readingTransports[step].framingStep),
);

async function savedDocument(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
    target: { canonicalUrl: string; requestInputHash: string },
) {
    const source = await ctx.db
        .query("sources")
        .withIndex("by_run_and_url", (q) =>
            q
                .eq("runId", request.runId)
                .eq("canonicalUrl", target.canonicalUrl),
        )
        .first();
    if (!source) return null;
    const capture = await ctx.db
        .query("sourceCaptures")
        .withIndex("by_source_and_input_hash_and_status", (q) =>
            q
                .eq("sourceId", source._id)
                .eq("requestInputHash", target.requestInputHash)
                .eq("status", "committed"),
        )
        .first();
    return capture?.operationRequestId === request._id ? capture : null;
}

/**
 * Whether an acquisition whose process died may run once more under its own
 * request: to hand over the document it saved or, in framing, to go on past the
 * call whose answer was lost. Source preparation asks again through its attempt
 * plan instead.
 */
export async function resumeInterruptedAcquisition(
    ctx: MutationCtx,
    request: Doc<"agentOperationRequests">,
) {
    const pin = request.pin;
    if (pin?.kind !== "documentary_v1" || pin.target.kind !== "acquisition")
        return false;
    if (await savedDocument(ctx, request, pin.target)) return true;
    if (pin.scope.kind !== "framing") return false;
    const readings = (
        await ctx.db
            .query("providerCalls")
            .withIndex("by_operation_request_and_attempt", (q) =>
                q.eq("operationRequestId", request._id),
            )
            .take(MAX_PREPARATION_ATTEMPT_HISTORY)
    ).filter((call) => framingReadingSteps.has(call.stepKey ?? ""));
    // A whole text that was obtained and lost is never paid for again, and no reader follows it.
    if (
        readings.some(
            (call) => call.status === "succeeded" && call.textCut !== true,
        )
    )
        return false;
    for (const call of readings)
        await settleLostProviderAttempt(ctx, call, Date.now());
    return true;
}
