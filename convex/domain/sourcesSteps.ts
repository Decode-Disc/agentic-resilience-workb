import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { operationHasStarted } from "@convex/execution/executionProtocol";
import { type Infer, v } from "convex/values";

/** The document a Source preparation step works on. Without `startedAt`, the step is suspended: nothing runs until its provider can be called again. */
export const documentStepValidator = v.object({
    sourceId: v.id("sources"),
    step: v.union(
        v.literal("opening"),
        v.literal("reading"),
        v.literal("checking"),
    ),
    startedAt: v.optional(v.number()),
});

type Request = Doc<"agentOperationRequests">;

const steps: Partial<
    Record<
        Request["input"]["kind"],
        Infer<typeof documentStepValidator>["step"]
    >
> = {
    acquire_document: "opening",
    read_in_context: "reading",
    search_available_material: "reading",
    submit_documentary_qualification: "checking",
    request_documentary_check: "checking",
};

/** Reads and page openings name their document in the scope pinned when they were requested. */
async function stepSourceId(
    ctx: QueryCtx,
    { input, pin, runId }: Request,
): Promise<Id<"sources"> | undefined> {
    if ("sourceId" in input) return input.sourceId;
    if (pin?.kind !== "documentary_v1" || pin.scope.kind !== "sources")
        return undefined;
    const { target } = pin;
    if (target.kind === "capture") return target.sourceId;
    const source = await ctx.db
        .query("sources")
        .withIndex("by_run_and_url", (q) =>
            q.eq("runId", runId).eq("canonicalUrl", target.canonicalUrl),
        )
        .first();
    return source?._id;
}

/** Suspended after an attempt, as opposed to a first run the scheduler is about to start. */
function isSuspended({ status, scheduledExecution }: Request) {
    return (
        status === "waiting" &&
        (scheduledExecution?.phase === "waiting_provider" ||
            (scheduledExecution?.phase === "queued" &&
                scheduledExecution.firstInvocationId !== undefined))
    );
}

/** When the attempt under way began, never when it was requested or first tried. */
async function attemptStartedAt(ctx: QueryCtx, request: Request) {
    if (request.scheduledExecution?.phase === "running")
        return request.scheduledExecution.startedAt;
    const call = await ctx.db
        .query("providerCalls")
        .withIndex("by_operation_request_and_attempt", (q) =>
            q.eq("operationRequestId", request._id),
        )
        .first();
    return call?.createdAt ?? request.createdAt;
}

/** Present only while the step is engaged: a queued, settled or unconfirmed step works on nothing. */
export async function engagedDocumentStep(
    ctx: QueryCtx,
    request: Request,
): Promise<Infer<typeof documentStepValidator> | undefined> {
    const step = steps[request.input.kind];
    const started = operationHasStarted(request);
    if (!step || !(started || isSuspended(request))) return undefined;
    const sourceId = await stepSourceId(ctx, request);
    if (!sourceId) return undefined;
    return {
        sourceId,
        step,
        ...(started && { startedAt: await attemptStartedAt(ctx, request) }),
    };
}
