import { type ObjectType, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { env, type MutationCtx } from "./_generated/server";
import { mergeRunCompanyMetadata } from "./domain/companyMetadata";
import { claimPausedRunExecution } from "./domain/executionClaim";
import { readPreparationLimits } from "./domain/sourcePreparationAuthority";
import { classifySourceCandidate } from "./domain/sourceSelectionPolicy";
import { fixtureReservationKey } from "./e2eFixtureSeeding";
import { sourcePreparationWindowMs } from "./resourceLimits";
import {
    BROWSER_TEST_SLOT,
    requireBrowserFixtureContext,
    requireBrowserTestOwner,
} from "./runWorkspace";
import { createSourceSelectionProposal } from "./sourceSelectionProposals";

export const stageSourcePreparationRecoveryFixtureArgs = {
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
    slotKey: v.string(),
    exhaustedBudget: v.optional(
        v.union(v.literal("work"), v.literal("incidents")),
    ),
};
export type stageSourcePreparationRecoveryFixtureArgsType = ObjectType<
    typeof stageSourcePreparationRecoveryFixtureArgs
>;

export async function stageSourcePreparationRecovery(
    ctx: MutationCtx,
    args: stageSourcePreparationRecoveryFixtureArgsType,
) {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["127.0.0.1", "localhost"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        )
    )
        throw new Error("Local recovery fixtures are disabled");
    const run = await ctx.db.get(args.runId);
    const invitation = await ctx.db
        .query("invitations")
        .withIndex("by_slot_key", (q) => q.eq("slotKey", args.slotKey))
        .unique();
    const revision = run?.activeCorpusRevisionId
        ? await ctx.db.get(run.activeCorpusRevisionId)
        : null;
    const preparation = run?.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    if (
        !run ||
        run.reservationKey !==
            fixtureReservationKey(
                args.fixtureKey.trim(),
                run.browserTestContextId,
            ) ||
        invitation?.status !== "claimed" ||
        invitation.claimedByVisitorId !== run.ownerVisitorId ||
        revision?.status !== "draft" ||
        run.executionStatus !== "paused" ||
        preparation?.kind !== "preparation"
    )
        throw new Error("Owned recovery fixture is unavailable");
    if (args.exhaustedBudget) {
        const limits = readPreparationLimits();
        const work = args.exhaustedBudget === "work" ? limits.work : 0;
        const incidents =
            args.exhaustedBudget === "incidents" ? limits.incidents : 0;
        await ctx.db.patch(run._id, {
            sourcePreparationBudget: {
                version: 2,
                work,
                incidents,
                reserved: 0,
                dispatches: work + incidents,
            },
            sourceQualificationAttemptCount: work + incidents,
        });
    }
    const sources = await ctx.db
        .query("sources")
        .withIndex("by_run_and_url", (q) => q.eq("runId", run._id))
        .take(4);
    const reading = await ctx.db
        .query("sourceCaptures")
        .withIndex("by_capture_key", (q) =>
            q.eq("captureKey", `e2e:${run._id}:source-reading`),
        )
        .unique();
    if (!reading || sources.length !== 3)
        throw new Error("Inspected recovery fixture is unavailable");
    const unavailableUrl = "https://127.0.0.1/illustrative-unavailable";
    const queued =
        sources.find(
            (source) =>
                source._id !== reading.sourceId &&
                source.canonicalUrl === unavailableUrl,
        ) ?? sources.find((source) => source._id !== reading.sourceId);
    if (!queued) throw new Error("Missing recovery source");
    const sourceIds = sources.map((source) => source._id).sort();
    if (queued.canonicalUrl === unavailableUrl) {
        const proposal = revision.sourceSelectionProposalId
            ? await ctx.db.get(revision.sourceSelectionProposalId)
            : null;
        if (!proposal) throw new Error("Missing recovery proposal");
        return {
            runId: run._id,
            corpusRevisionId: revision._id,
            proposalId: proposal._id,
            proposalVersion: proposal.version,
            sourceIds,
        };
    }
    if (queued.canonicalUrl !== unavailableUrl) {
        await ctx.db.patch(queued._id, { canonicalUrl: unavailableUrl });
        await ctx.db.patch(preparation._id, {
            entryPoint: "manual_addition",
            manualSourceIds: [queued._id],
            readingSourceIds: undefined,
            status: "partial",
            stopCode: "missing_configuration",
            deadlineAt: Date.now() - 1,
            leaseExpiresAt: Date.now() - 1,
            sourceOutcomes: preparation.sourceOutcomes?.filter(
                (outcome) => outcome.sourceId !== queued._id,
            ),
        });
    }
    const proposal = await createSourceSelectionProposal(ctx, {
        run,
        revision,
    });
    return {
        runId: run._id,
        corpusRevisionId: revision._id,
        proposalId: proposal.proposalId,
        proposalVersion: proposal.version,
        sourceIds,
    };
}

export const advanceSourcePreparationFixtureArgs = {
    runId: v.id("researchRuns"),
    fixtureKey: v.string(),
    slotKey: v.string(),
    phase: v.union(
        v.literal("reading"),
        v.literal("comparison"),
        v.literal("comparison_progress"),
        v.literal("supplement"),
        v.literal("additional_reading"),
        v.literal("proposal"),
        v.literal("complete"),
    ),
};
export type advanceSourcePreparationFixtureArgsType = ObjectType<
    typeof advanceSourcePreparationFixtureArgs
>;

export async function advanceSourcePreparation(
    ctx: MutationCtx,
    args: advanceSourcePreparationFixtureArgsType,
): Promise<true> {
    if (
        env.E2E_FIXTURES_ENABLED !== "true" ||
        !["localhost", "127.0.0.1"].includes(
            new URL(env.CONVEX_CLOUD_URL).hostname,
        )
    )
        throw new Error("Local progress fixtures are disabled");
    const run = await ctx.db.get(args.runId);
    const invitation = await ctx.db
        .query("invitations")
        .withIndex("by_slot_key", (q) => q.eq("slotKey", args.slotKey))
        .unique();
    const revision = run?.activeCorpusRevisionId
        ? await ctx.db.get(run.activeCorpusRevisionId)
        : null;
    const preparation = run?.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    const visitor = run?.ownerVisitorId
        ? await ctx.db.get(run.ownerVisitorId)
        : null;
    if (
        !run ||
        run.reservationKey !==
            fixtureReservationKey(
                args.fixtureKey.trim(),
                run.browserTestContextId,
            ) ||
        invitation?.status !== "claimed" ||
        invitation.claimedByVisitorId !== run.ownerVisitorId ||
        visitor?.status !== "active" ||
        revision?.status !== "draft" ||
        !revision.sourceSelectionProposalId ||
        preparation?.kind !== "preparation"
    )
        throw new Error("Owned progress fixture is unavailable");
    const capture = await ctx.db
        .query("sourceCaptures")
        .withIndex("by_capture_key", (q) =>
            q.eq("captureKey", `e2e:${run._id}:source-reading`),
        )
        .unique();
    if (!capture) throw new Error("Inspected progress fixture is unavailable");
    const operationKey = `e2e:${run._id}:live-progress`;
    if (args.phase === "reading") {
        if (preparation.operationKey === operationKey) return true;
        const now = Date.now();
        const executionGeneration = await claimPausedRunExecution(ctx, {
            run,
            visitor,
            checkpoint: {
                lifecycleState: "awaiting_source_review",
                pauseReason: "source_review",
            },
            now,
        });
        const windowMs = sourcePreparationWindowMs();
        await ctx.db.patch(preparation._id, {
            operationKey,
            executionGeneration,
            entryPoint: "source_review",
            status: "started",
            stopCode: undefined,
            completedAt: undefined,
            deadlineAt: now + windowMs,
            leaseExpiresAt: now + windowMs,
            progress: { phase: "reading", updatedAt: now },
            sourceOutcomes: preparation.sourceOutcomes?.filter(
                (outcome) => outcome.sourceId !== capture.sourceId,
            ),
        });
        const source = await ctx.db.get(capture.sourceId);
        if (!source) throw new Error("Missing illustrative source");
        const classification = classifySourceCandidate(
            { ...source, sourceId: source._id },
            mergeRunCompanyMetadata(
                run.companySnapshot,
                run.companyId ? await ctx.db.get(run.companyId) : null,
            ),
        );
        const proposalId = revision.sourceSelectionProposalId;
        const item = await ctx.db
            .query("sourceSelectionProposalItems")
            .withIndex("by_proposal_and_source", (q) =>
                q.eq("proposalId", proposalId).eq("sourceId", source._id),
            )
            .unique();
        if (!item) throw new Error("Missing illustrative proposal item");
        await ctx.db.patch(item._id, {
            sourceCaptureId: undefined,
            qualificationTaskId: undefined,
            comparisonTaskIds: undefined,
            comparisonOutcomes: undefined,
            inspectionStatus: undefined,
            roleAvailability: classification.roleAvailability,
            coverageContributions: classification.coverageContributions,
            eligibleCoverageRoles: classification.eligibleCoverageRoles,
        });
        return true;
    }
    if (preparation.operationKey !== operationKey)
        throw new Error("Progress fixture was not started");
    if (args.phase === "complete") {
        if (preparation.status !== "started") return true;
        await ctx.runMutation(internal.sourcePreparation.finish, {
            preparationId: preparation._id,
            expectedExecutionGeneration: run.executionGeneration,
        });
        return true;
    }
    if (
        args.phase === "comparison_progress" ||
        args.phase === "supplement" ||
        args.phase === "additional_reading"
    ) {
        await ctx.runMutation(internal.sourcePreparation.recordProgress, {
            preparationId: preparation._id,
            phase:
                args.phase === "comparison_progress"
                    ? "comparison"
                    : args.phase === "additional_reading"
                      ? "reading"
                      : "supplement",
            ...(args.phase === "comparison_progress"
                ? { current: 1, total: 1 }
                : {}),
        });
        return true;
    }
    if (args.phase === "comparison") {
        const tasks = await ctx.db
            .query("aiTaskResults")
            .withIndex("by_run_and_task_type_and_input_hash", (q) =>
                q.eq("runId", run._id).eq("taskType", "source_qualification"),
            )
            .take(8);
        const task = tasks.find((task) => task.sourceCaptureId === capture._id);
        if (!task) throw new Error("Missing illustrative qualification");
        await ctx.runMutation(internal.sourcePreparation.recordResult, {
            preparationId: preparation._id,
            outcome: {
                sourceId: capture.sourceId,
                result: {
                    status: "qualified",
                    sourceCaptureId: capture._id,
                    taskId: task._id,
                },
            },
        });
        await ctx.runMutation(internal.sourcePreparation.recordProgress, {
            preparationId: preparation._id,
            phase: "comparison",
            current: 0,
            total: 1,
        });
    } else
        await ctx.runMutation(internal.sourcePreparation.recordProgress, {
            preparationId: preparation._id,
            phase: "proposal",
        });
    return true;
}

export const seedAdministrationPaginationScenarioArgs = {
    fixtureKey: v.string(),
    slotKey: v.optional(v.string()),
};
export type seedAdministrationPaginationScenarioArgsType = ObjectType<
    typeof seedAdministrationPaginationScenarioArgs
>;

export async function seedAdministrationPagination(
    ctx: MutationCtx,
    args: seedAdministrationPaginationScenarioArgsType,
) {
    const visitor = await requireBrowserTestOwner(
        ctx,
        args.slotKey?.trim() || BROWSER_TEST_SLOT,
    );
    const contextId = await requireBrowserFixtureContext(ctx, visitor);
    const key = args.fixtureKey.trim();
    if (!/^[a-zA-Z0-9._:-]{1,80}$/.test(key))
        throw new Error("Invalid pagination fixture key");
    const result: {
        evaluationRunIds: Array<Id<"researchRuns">>;
        browserRunIds: Array<Id<"researchRuns">>;
    } = { evaluationRunIds: [], browserRunIds: [] };
    const now = Date.now();
    for (const purpose of ["evaluation", "browser_test"] as const) {
        const ids =
            purpose === "evaluation"
                ? result.evaluationRunIds
                : result.browserRunIds;
        for (
            let index = 0;
            index < (purpose === "evaluation" ? 40 : 20);
            index++
        ) {
            const reservationKey = fixtureReservationKey(
                `${key}:${purpose}:${index}`,
                contextId,
            );
            const existing = await ctx.db
                .query("researchRuns")
                .withIndex("by_owner_and_reservation_key", (q) =>
                    q
                        .eq("ownerVisitorId", visitor._id)
                        .eq("reservationKey", reservationKey),
                )
                .unique();
            if (existing) {
                if (
                    existing.purpose !== purpose ||
                    existing.browserTestContextId !== contextId
                )
                    throw new Error("Pagination fixture identity mismatch");
                ids.push(existing._id);
                continue;
            }
            ids.push(
                await ctx.db.insert("researchRuns", {
                    purpose,
                    browserTestContextId: contextId,
                    ownerVisitorId: visitor._id,
                    reservationKey,
                    companySnapshot: {
                        cik: `e2e-pagination-${index}`,
                        legalName: `Pagination fixture ${purpose} ${index + 1} · Not live`,
                        ticker: "TEST",
                        exchange: "TEST",
                    },
                    lifecycleState: "draft",
                    executionStatus: "idle",
                    executionGeneration: 0,
                    nextEventSequence: 0,
                    createdAt: now,
                    updatedAt: now,
                }),
            );
        }
    }
    return result;
}
