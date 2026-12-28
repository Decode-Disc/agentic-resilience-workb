"use node";

import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import { internalAction } from "@convex/_generated/server";
import { withWriteConflictRetry } from "@convex/execution/writeConflicts";
import {
    GENERATION_BILLING_LOOKUP_TIMEOUT_MS,
    GENERATION_BILLING_MAX_RESPONSE_BYTES,
} from "@convex/resourcePolicy";
import { v } from "convex/values";
import { readBoundedBody } from "./boundedBody";

/** Reads bounded provider accounting independently of model output and mission authority. */
export const reconcile = internalAction({
    args: { providerCallId: v.id("providerCalls"), attempt: v.number() },
    returns: v.null(),
    handler: async (actionCtx, args) => {
        const ctx = withWriteConflictRetry(actionCtx);
        const claim = await ctx.runMutation(
            internal.providerCalls.claimBilling,
            args,
        );
        if (!claim) return null;
        const startedAt = Date.now();
        let httpStatus: number | undefined;
        let cost: number | undefined;
        let cancelled: true | undefined;
        let reason: NonNullable<Doc<"providerCalls">["billing"]>["reason"];
        const key = process.env.OPENROUTER_API_KEY?.trim();
        if (!key) reason = "missing_configuration";
        else {
            const signal = AbortSignal.timeout(
                GENERATION_BILLING_LOOKUP_TIMEOUT_MS,
            );
            try {
                const url = new URL("https://openrouter.ai/api/v1/generation");
                url.searchParams.set("id", claim.generationId);
                const response = await fetch(url, {
                    method: "GET",
                    headers: { Authorization: `Bearer ${key}` },
                    redirect: "error",
                    signal,
                });
                httpStatus = response.status;
                if (!response.ok) {
                    reason =
                        response.status === 404 ? "not_found" : "http_error";
                    await response.body?.cancel().catch(() => {});
                } else {
                    const body = await readBoundedBody(
                        response,
                        GENERATION_BILLING_MAX_RESPONSE_BYTES,
                    );
                    if (body.kind === "too_large")
                        reason = "response_too_large";
                    else {
                        let value: unknown;
                        try {
                            value = JSON.parse(
                                body.kind === "text" ? body.text : "",
                            );
                        } catch {
                            reason = "invalid_response";
                        }
                        const data =
                            value &&
                            typeof value === "object" &&
                            "data" in value
                                ? value.data
                                : undefined;
                        if (
                            data &&
                            typeof data === "object" &&
                            "id" in data &&
                            data.id === claim.generationId
                        ) {
                            if ("cancelled" in data && data.cancelled === true)
                                cancelled = true;
                            if (
                                "total_cost" in data &&
                                typeof data.total_cost === "number" &&
                                Number.isFinite(data.total_cost) &&
                                data.total_cost >= 0
                            )
                                cost = data.total_cost;
                            else reason = "invalid_response";
                        } else reason = "invalid_response";
                    }
                }
            } catch {
                reason = signal.aborted ? "timeout" : "transport_error";
            }
        }
        await ctx.runMutation(internal.providerCalls.settleBilling, {
            ...args,
            generationId: claim.generationId,
            httpStatus,
            latencyMs: Date.now() - startedAt,
            cancelled,
            ...(cost !== undefined ? { cost } : { reason }),
        });
        return null;
    },
});
