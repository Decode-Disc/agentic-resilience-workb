"use node";

import { internal } from "@convex/_generated/api";
import { type ActionCtx, internalAction } from "@convex/_generated/server";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import { isSourcesDomainRefusalCode } from "@convex/domain/sources";
import { sourcesRefusals } from "@convex/domain/sourcesRefusals";
import { commonRefusals } from "@convex/execution/commonRefusals";
import {
    executionFailureCode,
    executionFailureIssues,
} from "@convex/execution/errors";
import {
    operationOutcomeValidator,
    scheduledOperationArgs,
} from "@convex/execution/executionProtocol";
import { boundedOperationIssues } from "@convex/execution/operationContracts";
import { executeScheduledOperation } from "@convex/execution/operations";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { type Infer, v } from "convex/values";
import { discoverForNeed } from "./sources/discoverForNeed";
import { examineContributions } from "./sources/examineContributions";

/** A canonical durable operation reuses acquisition, discovery, model receipts and indexing owners. */
export const execute = internalAction({
    args: scheduledOperationArgs,
    returns: v.union(operationOutcomeValidator, v.null()),
    handler: async (
        ctx,
        args,
    ): Promise<Infer<typeof operationOutcomeValidator> | null> => {
        const executionDeadlineAt = nodeActionGenerationDeadline(Date.now());
        return executeScheduledOperation(ctx, args, (operationCtx) =>
            executeSourcesOperation(operationCtx, args, executionDeadlineAt),
        );
    },
});

async function executeSourcesOperation(
    ctx: ActionCtx,
    args: {
        requestId: import("@convex/_generated/dataModel").Id<"agentOperationRequests">;
        expectedGeneration: number;
        epoch: number;
    },
    executionDeadlineAt: number,
): Promise<Infer<typeof operationOutcomeValidator>> {
    try {
        const reservation = await ctx.runMutation(
            internal.sourcesMission.reserve,
            args,
        );
        const { preparation, input } = reservation;
        const simulation = await ctx.runQuery(
            internal.sourcesSimulation.enabled,
            { runId: preparation.runId },
        );
        if (input.kind === "discover_sources_for_need")
            return await discoverForNeed(
                ctx,
                args,
                reservation,
                input,
                simulation,
            );
        return await examineContributions(
            ctx,
            args,
            reservation,
            simulation,
            executionDeadlineAt,
        );
    } catch (error) {
        const code = executionFailureCode(error);
        if (!code) throw error;
        if (isSourcesDomainRefusalCode(code))
            return { kind: "refused" as const, code };
        if (
            !sourcesRefusals.has(code) &&
            !documentaryRefusals.has(code) &&
            !commonRefusals.has(code)
        )
            throw error;
        const issues = executionFailureIssues(error);
        return {
            kind: "unavailable" as const,
            code,
            ...(issues?.length
                ? { issues: boundedOperationIssues(issues, code) }
                : {}),
        };
    }
}
