import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { stableStringify } from "@convex/domain/sourcePassages";
import { generationInterruption } from "@convex/execution/missionData";
import { resolveReasoningPreference } from "@convex/integrations/modelRouting";
import { effectiveModelConfiguration } from "@convex/modelConfigurationSchema";
import { campaignConfiguration } from "@convex/qualificationCampaignPolicy";
import { requireCampaignLot } from "@convex/qualificationCampaigns";
import {
    qualificationAllowanceScopes,
    qualificationUsageResolved,
    readQualificationUsage,
} from "@convex/qualificationUsage";
import { RESOURCE_POLICY_VERSION } from "@convex/resourcePolicy";
import { readWorkbenchQualification } from "@convex/runWorkspace";
import schema from "@convex/schema";
import {
    type PaginationOptions,
    paginationResultValidator,
} from "convex/server";
import { v } from "convex/values";
import { retainedDeliveryBody } from "./conversationBodies";
import { readLocalFixtureRun, requireLocalFixtureRun } from "./fixtureRunScope";
import { hasReceivedResponse } from "./journal";
import { visibleCompletionFeedback } from "./operationContracts";
import {
    completeRetainedText,
    retainedDiagnosticText,
    retainedTextPage,
} from "./retainedText";

export const inspectSourcesQualificationReturns = v.object({
    run: schema.doc("researchRuns"),
    preparation: v.union(
        schema.doc("sourceSelectionProposalRebuilds"),
        v.null(),
    ),
    sources: v.array(schema.doc("sources")),
    captures: v.array(schema.doc("sourceCaptures")),
    tasks: v.array(schema.doc("aiTaskResults")),
    requests: v.array(schema.doc("agentOperationRequests")),
    captureDownloads: v.array(
        v.object({ captureId: v.id("sourceCaptures"), url: v.string() }),
    ),
});

export const inspectSourcesInvocationsReturns = v.object({
    ...paginationResultValidator(schema.doc("agentInvocations")).fields,
    payloads: v.array(schema.doc("agentInvocationPayloads")),
});

export const inspectSourcesTextFragmentsReturns = paginationResultValidator(
    v.object({ index: v.number(), content: v.string() }),
);

export const qualificationSnapshotReturns = v.object({
    firstSourcesInput: v.union(
        v.null(),
        v.object({
            runId: v.id("researchRuns"),
            framingRevisionId: v.optional(v.id("framingRevisions")),
            preset: schema.tables.researchRuns.validator.fields.coveragePreset,
            preparationId: v.id("sourceSelectionProposalRebuilds"),
            missionId: v.id("agentMissions"),
            invocationId: v.id("agentInvocations"),
            providerCallId: v.optional(v.id("providerCalls")),
            contentHash: v.optional(v.string()),
            dispatch: v.union(
                v.literal("observed"),
                v.literal("not_dispatched"),
                v.literal("unknown"),
            ),
        }),
    ),
    contextExpiresAt: v.number(),
    accounting: v.union(schema.doc("qualificationUsage"), v.null()),
    run: schema.doc("researchRuns"),
    conversation: v.union(schema.doc("agentConversations"), v.null()),
    mission: v.union(schema.doc("agentMissions"), v.null()),
    sourcesMission: v.union(schema.doc("agentMissions"), v.null()),
    publishedReply: v.optional(
        v.object({
            messageId: v.id("agentMessageDeliveries"),
            contentHash: v.string(),
        }),
    ),
    lastMessage: v.union(schema.doc("agentMessageDeliveries"), v.null()),
    lastAnalystMessage: v.optional(
        v.union(schema.doc("agentMessageDeliveries"), v.null()),
    ),
    preparation: v.union(
        schema.doc("sourceSelectionProposalRebuilds"),
        v.null(),
    ),
    framing: v.union(schema.doc("framingRevisions"), v.null()),
    nativeSettled: v.boolean(),
});

const continuationConversationValidator = v.union(
    v.object({ kind: v.literal("settled") }),
    v.object({ kind: v.literal("quiet_blocked"), code: v.string() }),
    v.object({
        kind: v.literal("unsettled"),
        code: v.optional(v.string()),
    }),
);

export const qualificationContinuationReturns = v.object({
    accounting: v.union(schema.doc("qualificationUsage"), v.null()),
    hasEngagedEffects: v.boolean(),
    authorized: v.boolean(),
    accountingSettled: v.boolean(),
    scenarioQuiet: v.boolean(),
    terminalModelBudgetStop: v.boolean(),
    executionStatus: v.string(),
    sourcesStatus: v.union(v.string(), v.null()),
    conversation: continuationConversationValidator,
});

export const inspectQualificationPageReturns = v.union(
    paginationResultValidator(schema.doc("providerCalls")),
    paginationResultValidator(schema.doc("agentMissions")),
    paginationResultValidator(schema.doc("agentOperationRequests")),
    paginationResultValidator(schema.doc("sources")),
    paginationResultValidator(schema.doc("aiTaskResults")),
    paginationResultValidator(schema.doc("agentMessageDeliveries")),
    v.object({
        ...paginationResultValidator(schema.doc("sourceCaptures")).fields,
        downloads: v.array(
            v.object({
                captureId: v.id("sourceCaptures"),
                url: v.string(),
            }),
        ),
    }),
);

export const qualificationRouteReturns = effectiveModelConfiguration.extend({
    resourcePolicy: v.string(),
    deadlineAt: v.number(),
    costAccountingPolicy: v.literal("known_final_v1"),
});

/** No native session is expected before the first turn; a missing session after a turn is unresolved. */
export async function fixtureConversationSettled(
    ctx: QueryCtx,
    conversation: Doc<"agentConversations"> | null,
    session: Doc<"piSessions"> | null,
) {
    if (session)
        return (
            session.settledSequence === session.sequence &&
            session.leaseUntil <= Date.now()
        );
    if (!conversation || conversation.activeTurnId || conversation.queuedCount)
        return false;
    return !(await ctx.db
        .query("agentConversationTurns")
        .withIndex("by_run", (q) => q.eq("runId", conversation.runId))
        .first());
}

/** Bounded evidence export for an owned local Sources qualification; never grants execution. */
export async function inspectSourcesQualificationHandler(
    ctx: QueryCtx,
    args: { runId: Id<"researchRuns">; fixtureKey: string },
) {
    const { run } = await readLocalFixtureRun(ctx, args);
    const preparation = run.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    const [sources, tasks, requests, captures] = await Promise.all([
        ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) => q.eq("runId", run._id))
            .take(61),
        ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", run._id))
            .take(33),
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_logical_key", (q) => q.eq("runId", run._id))
            .take(101),
        preparation
            ? ctx.db
                  .query("sourceCaptures")
                  .withIndex("by_preparation_and_source", (q) =>
                      q.eq("preparationId", preparation._id),
                  )
                  .take(13)
            : [],
    ]);
    if (
        sources.length > 60 ||
        tasks.length > 32 ||
        requests.length > 100 ||
        captures.length > 12
    )
        throw new Error("Sources qualification inspection capacity exceeded");
    const captureDownloads = [];
    for (const capture of captures) {
        if (!capture.storageId) continue;
        const url = await ctx.storage.getUrl(capture.storageId);
        if (url) captureDownloads.push({ captureId: capture._id, url });
    }
    return {
        run,
        preparation,
        sources,
        tasks,
        requests,
        captures,
        captureDownloads,
    };
}

/** Keep transcript hydration in a separate, bounded transaction from documentary inventory. */
export async function inspectSourcesInvocationsHandler(
    ctx: QueryCtx,
    args: {
        runId: Id<"researchRuns">;
        fixtureKey: string;
        invocationId?: Id<"agentInvocations">;
        paginationOpts: PaginationOptions;
    },
) {
    const { run } = await readLocalFixtureRun(ctx, args);
    if (args.paginationOpts.numItems !== 1)
        throw new Error(
            "Sources transcript inspection requires one invocation per page",
        );
    const selected = args.invocationId
        ? await ctx.db.get(args.invocationId)
        : null;
    if (args.invocationId && (!selected || selected.runId !== run._id))
        throw new Error("Transcript correlation mismatch");
    const page = selected
        ? { page: [selected], isDone: true, continueCursor: "" }
        : await ctx.db
              .query("agentInvocations")
              .withIndex("by_run_and_task_key", (q) => q.eq("runId", run._id))
              .paginate(args.paginationOpts);
    const payloads = (
        await Promise.all(
            page.page.map((invocation) =>
                ctx.db
                    .query("agentInvocationPayloads")
                    .withIndex("by_invocation_and_part", (q) =>
                        q.eq("invocationId", invocation._id),
                    )
                    .take(2),
            ),
        )
    ).flat();
    const invocations = await Promise.all(
        page.page.map(async (row) => {
            const invocation = row.correction
                ? {
                      ...row,
                      correction: visibleCompletionFeedback(row.correction),
                  }
                : row;
            if (!invocation.visibleOutput) return invocation;
            const text = await retainedDiagnosticText(
                ctx,
                invocation.visibleOutput.textId,
                `${invocation._id}:visible`,
            );
            return {
                ...invocation,
                visibleOutput: {
                    ...invocation.visibleOutput,
                    contentHash: text.contentHash,
                    sizeBytes: text.sizeBytes,
                },
            };
        }),
    );
    return { ...page, page: invocations, payloads };
}

/** Exports immutable bytes under the same local dossier/fixture provenance as transcript metadata. */
export async function inspectSourcesTextFragmentsHandler(
    ctx: QueryCtx,
    args: {
        runId: Id<"researchRuns">;
        fixtureKey: string;
        invocationId: Id<"agentInvocations">;
        part: "input" | "request" | "reply" | "visible";
        paginationOpts: PaginationOptions;
    },
) {
    await readLocalFixtureRun(ctx, args);
    const invocation = await ctx.db.get(args.invocationId);
    if (!invocation || invocation.runId !== args.runId)
        throw new Error("Transcript correlation mismatch");
    const payload =
        args.part === "input" || args.part === "visible"
            ? null
            : await ctx.db
                  .query("agentInvocationPayloads")
                  .withIndex("by_invocation_and_part", (q) =>
                      q
                          .eq("invocationId", invocation._id)
                          .eq(
                              "part",
                              args.part === "reply" ? "reply" : "request",
                          ),
                  )
                  .unique();
    const textId =
        args.part === "visible"
            ? invocation.visibleOutput?.textId
            : args.part === "input"
              ? invocation.inputTextId
              : payload?.textId;
    const contentHash =
        args.part === "visible"
            ? invocation.visibleOutput?.contentHash
            : args.part === "input"
              ? invocation.inputContentHash
              : payload?.contentHash;
    if (
        !textId ||
        (args.part !== "input" &&
            args.part !== "visible" &&
            (payload?.state !== "complete" || payload.runId !== args.runId))
    )
        throw new Error("Complete fragmented transcript not found");
    const text =
        args.part === "visible"
            ? await retainedDiagnosticText(
                  ctx,
                  textId,
                  `${invocation._id}:visible`,
              )
            : await completeRetainedText(ctx, textId);
    if (
        text.key !== `${invocation._id}:${args.part}` ||
        (args.part !== "visible" && text.contentHash !== contentHash) ||
        (payload && text.sizeBytes !== payload.sizeBytes)
    )
        throw new Error("Transcript correlation mismatch");
    return retainedTextPage(ctx, text, args.paginationOpts);
}

/** Small polling snapshot: no transcript scan or sample-dependent ceiling. */
async function readScenarioExecution(ctx: QueryCtx, run: Doc<"researchRuns">) {
    const conversation = await ctx.db
        .query("agentConversations")
        .withIndex("by_run", (q) => q.eq("runId", run._id))
        .unique();
    const session = conversation
        ? await ctx.db
              .query("piSessions")
              .withIndex("by_conversation", (q) =>
                  q.eq("conversationId", conversation._id),
              )
              .unique()
        : null;
    const turn = conversation?.activeTurnId
        ? await ctx.db.get(conversation.activeTurnId)
        : null;
    const mission = turn?.missionId ? await ctx.db.get(turn.missionId) : null;
    const sourcesMission = run.sourcePreparationId
        ? await ctx.db
              .query("agentMissions")
              .withIndex("by_run_and_request_key", (q) =>
                  q
                      .eq("runId", run._id)
                      .eq("requestKey", `sources:${run.sourcePreparationId}`),
              )
              .unique()
        : null;
    return { conversation, session, mission, sourcesMission };
}

export async function publishedReplyFragments(
    ctx: QueryCtx,
    args: {
        runId: Id<"researchRuns">;
        fixtureKey: string;
        messageId: Id<"agentMessageDeliveries">;
        paginationOpts: PaginationOptions;
    },
) {
    const { run } = await readLocalFixtureRun(ctx, args);
    const delivery = await ctx.db.get(args.messageId);
    if (
        delivery?.runId !== run._id ||
        delivery.role !== "assistant" ||
        !delivery.turnId ||
        delivery.delivery !== "reply"
    )
        throw new Error("Published reply unavailable");
    const turn = await ctx.db.get(delivery.turnId);
    if (
        turn?.status !== "published" ||
        turn.publicationHash !== delivery.contentHash
    )
        throw new Error("Published reply unavailable");
    return retainedTextPage(
        ctx,
        await retainedDeliveryBody(ctx, delivery),
        args.paginationOpts,
    );
}

export async function qualificationSnapshotHandler(
    ctx: QueryCtx,
    args: {
        runId: Id<"researchRuns">;
        fixtureKey: string;
        includePublishedReply?: boolean;
        analystMessageAfter?: number;
    },
) {
    const { run, context } = await readLocalFixtureRun(ctx, args);
    const { conversation, session, mission, sourcesMission } =
        await readScenarioExecution(ctx, run);
    const first = sourcesMission?.firstProviderInput;
    const firstReceipt = first ? await ctx.db.get(first.providerCallId) : null;
    const lastMessage = await ctx.db
        .query("agentMessageDeliveries")
        .withIndex("by_run", (q) => q.eq("runId", run._id))
        .order("desc")
        .first();
    const after = args.analystMessageAfter;
    const lastAnalystMessage =
        after === undefined
            ? undefined
            : await ctx.db
                  .query("agentMessageDeliveries")
                  .withIndex("by_run", (q) =>
                      q.eq("runId", run._id).gt("_creationTime", after),
                  )
                  .order("desc")
                  .filter((q) => q.eq(q.field("role"), "user"))
                  .first();
    const publishedTurn = args.includePublishedReply
        ? await ctx.db
              .query("agentConversationTurns")
              .withIndex("by_run", (q) => q.eq("runId", run._id))
              .order("desc")
              .filter((q) => q.eq(q.field("status"), "published"))
              .first()
        : null;
    return {
        firstSourcesInput:
            first && sourcesMission && run.sourcePreparationId
                ? {
                      runId: run._id,
                      framingRevisionId: run.fixedFramingRevisionId,
                      preset: run.coveragePreset,
                      preparationId: run.sourcePreparationId,
                      missionId: sourcesMission._id,
                      invocationId: first.invocationId,
                      providerCallId: firstReceipt?._id,
                      contentHash: first.contentHash,
                      dispatch:
                          firstReceipt?.dispatchOutcome === "not_dispatched"
                              ? ("not_dispatched" as const)
                              : firstReceipt?.dispatchOutcome ===
                                      "response_received" ||
                                  firstReceipt?.providerObservation
                                      ?.httpStatus !== undefined
                                ? ("observed" as const)
                                : ("unknown" as const),
                  }
                : null,
        contextExpiresAt: context.expiresAt,
        accounting: run.browserTestContextId
            ? await readQualificationUsage(
                  ctx,
                  run.browserTestContextId,
                  run._id,
              )
            : null,
        run,
        conversation,
        mission,
        sourcesMission,
        lastMessage,
        lastAnalystMessage,
        ...(publishedTurn?.publishedMessageId && publishedTurn.publicationHash
            ? {
                  publishedReply: {
                      messageId: publishedTurn.publishedMessageId,
                      contentHash: publishedTurn.publicationHash,
                  },
              }
            : {}),
        preparation: run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null,
        framing: run.currentFramingRevisionId
            ? await ctx.db.get(run.currentFramingRevisionId)
            : null,
        nativeSettled: await fixtureConversationSettled(
            ctx,
            conversation,
            session,
        ),
    };
}

/** A retained response can outlive its writer and still need adoption. */
async function sourcesCanStillSettle(
    ctx: QueryCtx,
    sources: Doc<"agentMissions">,
) {
    // A pending result wake is ignored: Pi preparation refuses a blocked mission, so it never runs.
    if (sources.piActiveWriter || sources.piWakeId || sources.piRebinding)
        return true;
    if (
        sources.lastInvocationId &&
        sources.lastInvocationId !== sources.lastSettledInvocationId
    ) {
        const last = await ctx.db.get(sources.lastInvocationId);
        if (!last || last.status === "started") return true;
        const exhausted = stableStringify({
            kind: "blocked",
            code: "qualification_budget_exhausted",
        });
        if (
            hasReceivedResponse(last) &&
            (last.receivedOutputTextId || last.receivedOutputJson !== exhausted)
        )
            return true;
        if (
            last.status === "returned" &&
            (last.blockCode !== "qualification_budget_exhausted" ||
                last.outputTextId ||
                last.outputJson !== exhausted)
        )
            return true;
    }
    for (const status of ["pending", "observed"] as const) {
        if (
            await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_run_and_status", (q) =>
                    q.eq("runId", sources.runId).eq("status", status),
                )
                .first()
        )
            return true;
    }
    return false;
}

export async function qualificationContinuationHandler(
    ctx: QueryCtx,
    args: { runId: Id<"researchRuns">; fixtureKey: string },
) {
    const { run, context } = await readLocalFixtureRun(ctx, args);
    const execution = await readScenarioExecution(ctx, run);
    const nativeSettled = await fixtureConversationSettled(
        ctx,
        execution.conversation,
        execution.session,
    );
    const quietConversation =
        nativeSettled &&
        !execution.conversation?.activeTurnId &&
        !execution.conversation?.queuedCount;
    const quietBlocked =
        !quietConversation &&
        execution.mission?.status === "blocked" &&
        execution.mission.blockCode !== undefined &&
        generationInterruption(execution.mission.blockCode) !== undefined &&
        !execution.mission.piActiveWriter &&
        !execution.mission.piWakeId &&
        !execution.conversation?.queuedCount &&
        execution.session !== null &&
        execution.session.leaseUntil <= Date.now() &&
        !execution.session.settlementFailureCode;
    const conversation = quietConversation
        ? { kind: "settled" as const }
        : quietBlocked && execution.mission?.blockCode
          ? {
                kind: "quiet_blocked" as const,
                code: execution.mission.blockCode,
            }
          : {
                kind: "unsettled" as const,
                ...(execution.mission?.blockCode
                    ? { code: execution.mission.blockCode }
                    : {}),
            };
    const sourcesQuiet =
        !execution.sourcesMission ||
        ["completed", "blocked", "failed", "cancelled"].includes(
            execution.sourcesMission.status,
        );
    const scenarioQuiet =
        run.executionStatus === "idle" &&
        sourcesQuiet &&
        conversation.kind !== "unsettled";
    let hasEngagedEffects = false;
    const lotRuns = context.paidQualification?.scenarios?.map((s) => s.runId) ??
        context.simulatedScenarios?.map((s) => s.runId) ?? [run._id];
    for (const runId of lotRuns) {
        for (const status of ["running", "waiting", "unknown"] as const) {
            if (
                await ctx.db
                    .query("agentOperationRequests")
                    .withIndex("by_run_and_status", (q) =>
                        q.eq("runId", runId).eq("status", status),
                    )
                    .first()
            ) {
                hasEngagedEffects = true;
                break;
            }
        }
        if (hasEngagedEffects) break;
    }
    const lot = context.campaignLotId
        ? await ctx.db.get(context.campaignLotId)
        : null;
    const campaign = lot ? await ctx.db.get(lot.campaignId) : null;
    const authorized =
        context.status === "active" &&
        context.expiresAt > Date.now() &&
        lot?.status === "running" &&
        campaign?.status === "active" &&
        campaign.activeLotId === lot._id &&
        campaign.manifest.expiresAt > Date.now() &&
        (campaign.manifest.mode === "deterministic" ||
            context.paidQualification?.costAccountingPolicy ===
                "known_final_v1");
    const accounting = await readQualificationUsage(ctx, context._id);
    const accountingSettled =
        qualificationUsageResolved(accounting) &&
        accounting?.pending === 0 &&
        accounting.overruns === 0;
    const sources = execution.sourcesMission;
    let terminalModelBudgetStop = false;
    if (
        authorized &&
        accountingSettled &&
        !hasEngagedEffects &&
        (!execution.conversation || quietConversation) &&
        run.executionStatus === "paused" &&
        run.lifecycleState !== "sources_prepared" &&
        sources?.status === "blocked" &&
        sources.blockCode === "qualification_budget_exhausted"
    ) {
        const scopes = qualificationAllowanceScopes(
            context,
            lot,
            campaign,
            run._id,
        );
        if (scopes) {
            const local = await readQualificationUsage(
                ctx,
                context._id,
                run._id,
            );
            const [[, lotLimits], [, caseLimits]] = scopes;
            if (
                local &&
                (accounting.usage.model >= (lotLimits.model ?? Infinity) ||
                    local.usage.model >= (caseLimits.model ?? Infinity))
            ) {
                terminalModelBudgetStop = !(await sourcesCanStillSettle(
                    ctx,
                    sources,
                ));
            }
        }
    }
    return {
        accounting,
        hasEngagedEffects,
        authorized,
        accountingSettled,
        terminalModelBudgetStop,
        scenarioQuiet,
        executionStatus: run.executionStatus,
        sourcesStatus: execution.sourcesMission?.status ?? null,
        conversation,
    };
}

/** Audit pages are bounded per transaction; the host follows the cursor until completion. */
export async function inspectQualificationPageHandler(
    ctx: QueryCtx,
    args: {
        runId: Id<"researchRuns">;
        fixtureKey: string;
        kind:
            | "receipts"
            | "missions"
            | "requests"
            | "sources"
            | "tasks"
            | "captures"
            | "messages";
        paginationOpts: PaginationOptions;
    },
) {
    const { run } = await readLocalFixtureRun(ctx, args);
    if (args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 32)
        throw new Error("Audit page size must be 1..32");
    const o = args.paginationOpts;
    switch (args.kind) {
        case "receipts":
            return ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", run._id))
                .paginate(o);
        case "missions":
            return ctx.db
                .query("agentMissions")
                .withIndex("by_run_and_request_key", (q) =>
                    q.eq("runId", run._id),
                )
                .paginate(o);
        case "requests":
            return ctx.db
                .query("agentOperationRequests")
                .withIndex("by_run_and_logical_key", (q) =>
                    q.eq("runId", run._id),
                )
                .paginate(o);
        case "sources":
            return ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) => q.eq("runId", run._id))
                .paginate(o);
        case "tasks":
            return ctx.db
                .query("aiTaskResults")
                .withIndex("by_run", (q) => q.eq("runId", run._id))
                .paginate(o);
        case "messages":
            return ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_run", (q) => q.eq("runId", run._id))
                .paginate(o);
        case "captures": {
            const preparationId = run.sourcePreparationId;
            if (!preparationId)
                return {
                    page: [],
                    isDone: true,
                    continueCursor: "",
                    downloads: [],
                };
            const page = await ctx.db
                .query("sourceCaptures")
                .withIndex("by_preparation_and_source", (q) =>
                    q.eq("preparationId", preparationId),
                )
                .paginate(o);
            const downloads = [];
            for (const capture of page.page) {
                if (capture.storageId) {
                    const url = await ctx.storage.getUrl(capture.storageId);
                    if (url) downloads.push({ captureId: capture._id, url });
                }
            }
            return { ...page, downloads };
        }
    }
}

/** Exports the immutable admitted route for the local diagnostic relay, never credentials. */
export async function qualificationRouteHandler(
    ctx: QueryCtx,
    args: { runId: Id<"researchRuns">; fixtureKey: string },
) {
    const { run } = await requireLocalFixtureRun(ctx, args);
    const context = run.browserTestContextId
        ? await ctx.db.get(run.browserTestContextId)
        : null;
    const qualification = await readWorkbenchQualification(ctx, run);
    if (
        !context ||
        !qualification ||
        context.paidQualification?.costAccountingPolicy !== "known_final_v1"
    )
        throw new Error("Admitted qualification route required");
    const scope = context.campaignLotId
        ? await requireCampaignLot(ctx, context.campaignLotId)
        : null;
    const revision = await ctx.db.get(qualification.modelRevisionId);
    if (!revision) throw new Error("Missing route");
    const profile = scope
        ? campaignConfiguration(
              scope.campaign.manifest,
              scope.lot.configurationId,
          )
        : null;
    return {
        resourcePolicy: RESOURCE_POLICY_VERSION,
        deadlineAt: qualification.deadlineAt,
        costAccountingPolicy: context.paidQualification.costAccountingPolicy,
        model: revision.model,
        provider: revision.provider,
        descriptor: revision.descriptor,
        reasoningEffort: profile
            ? resolveReasoningPreference(
                  revision.descriptor,
                  profile.models.workbench.reasoning,
              )
            : revision.reasoningEffort,
    };
}
