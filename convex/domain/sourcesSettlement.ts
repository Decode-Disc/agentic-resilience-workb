import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import type { AuditActor } from "@convex/execution/approvalContracts";
import { executionError } from "@convex/execution/errors";
import { cancelPendingWake } from "@convex/execution/executionProtocol";
import type { ExecutionErrorCode } from "@convex/execution/refusalCodes";
import {
    notifyResearchControlWaits,
    recordResearchObservation,
} from "@convex/execution/researchControlCore";
import {
    readSourcesMission,
    SETTLEMENT_REQUESTED_CODE,
    sourcesContinuationAvailable,
} from "./sources";
import { isSourcesSettlementPause } from "./transitions";

/** A paused Source preparation hands off instead of resuming: the analyst settled, or nothing is left to continue. */
export function isSourcesHandoffDue(
    run: Doc<"researchRuns">,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
) {
    return (
        isSourcesSettlementPause(run) &&
        (preparation.settlementRequestedAt !== undefined ||
            // An explicit analyst pause lasts until the analyst decides, even with nothing left to spend.
            (run.pauseReason !== "analyst" &&
                !sourcesContinuationAvailable(run, preparation)))
    );
}

export async function sourcesSettlementBlock(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
): Promise<ExecutionErrorCode | null> {
    if (!isSourcesSettlementPause(run) || !run.sourcePreparationId)
        return "stale_execution";
    const preparation = await ctx.db.get(run.sourcePreparationId);
    if (
        preparation?.status !== "started" ||
        preparation.settlementRequestedAt !== undefined
    )
        return "stale_execution";
    // An analyst can pause before the Source researcher starts; nothing is prepared yet.
    if (run.pauseReason === "analyst" && !(await readSourcesMission(ctx, run)))
        return "action_not_applicable";
    return null;
}

export async function requestSourcesSettlement(
    ctx: MutationCtx,
    { run, actor }: { run: Doc<"researchRuns">; actor: AuditActor },
): Promise<void> {
    const block = await sourcesSettlementBlock(ctx, run);
    if (block) throw executionError(block);
    if (!run.sourcePreparationId) throw executionError("stale_execution");
    let eventActor: NonNullable<Doc<"agentExecutionEvents">["actor"]> = {
        type: "system",
    };
    if (actor.type === "visitor") {
        const visitorId = ctx.db.normalizeId("visitors", actor.visitorId);
        if (!visitorId) throw executionError("not_authorized");
        eventActor = { type: "visitor", visitorId };
    }
    const mission = await readSourcesMission(ctx, run);
    await ctx.db.patch(run.sourcePreparationId, {
        settlementRequestedAt: Date.now(),
    });
    if (mission && ["ready", "running", "waiting"].includes(mission.status)) {
        // An analyst pause leaves the mission able to wake; the decision ends its work before the handoff.
        if (mission.piWakeId) await cancelPendingWake(ctx, mission.piWakeId);
        await ctx.db.patch(mission._id, {
            status: "blocked",
            blockCode: SETTLEMENT_REQUESTED_CODE,
            piWakeId: undefined,
            piWakeAt: undefined,
            piWakeToken: undefined,
            updatedAt: Date.now(),
        });
    }
    if (mission && mission.status !== "completed") {
        // Settlement eligibility comes from the recorded decision; preserve the actual stop reason.
        await ctx.runMutation(internal.execution.handoffs.finishChild, {
            missionId: mission._id,
        });
    }
    await notifyResearchControlWaits(ctx, run._id);
    await recordResearchObservation(
        ctx,
        run._id,
        "sources_settlement_requested",
        eventActor,
    );
}
