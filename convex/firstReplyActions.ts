"use node";
import { internal } from "@convex/_generated/api";
import { internalAction } from "@convex/_generated/server";
import {
    FIRST_REPLY_FIELDS,
    FIRST_REPLY_INSTRUCTIONS,
    FIRST_REPLY_OPERATION,
    FIRST_REPLY_SCHEMA_NAME,
} from "@convex/domain/firstReply";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import { withWriteConflictRetry } from "@convex/execution/writeConflicts";
import { invokeOneShot } from "@convex/integrations/modelTransport";
import { readOpenRouterApiKey } from "@convex/integrations/openRouterConfiguration";
import { relayedFetch } from "@convex/integrations/qualificationRelayFetch";
import {
    FIRST_REPLY_TIMEOUT_MS,
    nodeActionGenerationDeadline,
    resolveGenerationAuthority,
    STRUCTURED_OUTPUT_POLICY,
} from "@convex/resourcePolicy";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { v } from "convex/values";
import { z } from "zod";

const replySchema = z.strictObject({
    text: z.string().describe(FIRST_REPLY_FIELDS.text),
});

/**
 * Writes a turn's acknowledgement beside the research agent. One admitted attempt, no retry;
 * every expected ending returns without touching the mission or its turn.
 */
export const execute = internalAction({
    args: {
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
    },
    returns: v.null(),
    handler: async (actionCtx, args) => {
        const ctx = withWriteConflictRetry(actionCtx);
        const startedAt = Date.now();
        const apiKey = readOpenRouterApiKey();
        if (!apiKey) return null;
        let job: FunctionReturnType<typeof internal.firstReply.forExecution>;
        try {
            job = await ctx.runQuery(internal.firstReply.forExecution, args);
        } catch (error) {
            if (!executionFailureCode(error)) throw error;
            return null;
        }
        if (!job) return null;
        const identity = {
            missionId: args.missionId,
            runId: job.runId,
            executionGeneration: args.expectedGeneration,
            workflowVersion: job.workflowVersion,
            inputHash: job.inputHash,
            operation: FIRST_REPLY_OPERATION,
            stepKey: FIRST_REPLY_OPERATION,
            service: "model" as const,
            operationKey: job.operationKey,
            attempt: 1,
        };
        let admitted: FunctionReturnType<
            typeof internal.providerCalls.recordAttempt
        >;
        try {
            admitted = await ctx.runMutation(
                internal.providerCalls.recordAttempt,
                { ...identity, status: "started" },
            );
        } catch (error) {
            if (!executionFailureCode(error)) throw error;
            return null;
        }
        if (!admitted.shouldExecute) return null;
        const authority = resolveGenerationAuthority(
            {
                resourcePolicy: job.authority.resourcePolicy,
                deadlineAt: Math.min(
                    admitted.deadlineAt ?? 0,
                    startedAt + FIRST_REPLY_TIMEOUT_MS,
                ),
            },
            Date.now(),
            nodeActionGenerationDeadline(startedAt),
        );
        if (authority.kind === "blocked") {
            await ctx.runMutation(internal.firstReply.settle, {
                attempt: {
                    ...identity,
                    status: "failed",
                    dispatchOutcome: "not_dispatched",
                    errorCode: authority.code,
                    retryable: false,
                },
            });
            return null;
        }
        let generationId: string | undefined;
        let relayRefused = false;
        const result = await invokeOneShot({
            route: job.route,
            instructions: FIRST_REPLY_INSTRUCTIONS,
            prompt: job.prompt,
            schema: replySchema,
            schemaName: FIRST_REPLY_SCHEMA_NAME,
            dependencies: {
                apiKey,
                authority: {
                    resourcePolicy: job.authority.resourcePolicy,
                    structuredOutputPolicy: STRUCTURED_OUTPUT_POLICY,
                    deadlineAt: authority.deadlineAt,
                },
                signal: AbortSignal.timeout(authority.timeoutMs),
                fetch: relayedFetch({
                    ctx,
                    args,
                    dispatch: {
                        operation: FIRST_REPLY_OPERATION,
                        runId: job.runId,
                        missionId: args.missionId,
                    },
                    onNotDispatched: async () => {
                        relayRefused = true;
                    },
                }),
                // A mission or turn that ended since admission releases the reservation instead of dispatching.
                beforeDispatch: async () => {
                    const current = await ctx.runQuery(
                        internal.firstReply.forExecution,
                        args,
                    );
                    if (current?.inputHash !== job.inputHash)
                        throw executionError("mission_context_changed");
                },
                observeProvider: async (observation) => {
                    generationId ??= observation.generationId;
                },
            },
        });
        const attempt: FunctionArgs<
            typeof internal.providerCalls.recordAttempt
        > = {
            ...identity,
            status: result.status,
            latencyMs: result.latencyMs,
            reportedCost: result.reportedCost,
            usage: {
                model: result.model,
                resolvedModel: result.resolvedModel,
                provider: result.provider,
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
                reasoningTokens: result.reasoningTokens,
                cachedInputTokens: result.cachedInputTokens,
                inputHash: job.inputHash,
            },
            httpStatus: result.httpStatus,
            retryAfterAt: result.retryAfterAt,
            spendingLimit: result.spendingLimit,
            dispatchOutcome: relayRefused
                ? "not_dispatched"
                : result.dispatchOutcome,
            ...(result.status === "failed"
                ? {
                      errorCode: relayRefused
                          ? "qualification_relay_refused"
                          : result.errorCode,
                      retryable: false,
                      diagnostic: result.outputDiagnostic,
                  }
                : {}),
        };
        // A lost acknowledgement leaves the receipt as it is; nothing rewrites known response facts.
        await ctx.runMutation(internal.firstReply.settle, {
            attempt,
            generationId,
            reply: result.status === "succeeded" ? result.value : undefined,
        });
        return null;
    },
});
