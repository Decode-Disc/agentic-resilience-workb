"use node";

import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { createSecCompanyResolver } from "@convex/integrations/sec";
import { pinnedSecFetch, secUserAgentOrDefault } from "./pinnedSecRequest";

/** Shares authorization, pinned public transport and aggregate throttling for every preparation SEC request. */
export function preparationSecResolver(
    ctx: ActionCtx,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    attempts: Pick<
        Parameters<typeof createSecCompanyResolver>[0],
        "recordAttempt" | "firstAttempt" | "maxAttempts" | "operationScope"
    >,
) {
    const verifyActive = () =>
        ctx.runQuery(internal.sourcePreparation.getForExecution, {
            preparationId: preparation._id,
            now: Date.now(),
        });
    const userAgent = secUserAgentOrDefault();
    return createSecCompanyResolver({
        ...attempts,
        now: Date.now,
        userAgent,
        deadlineAt: preparation.deadlineAt,
        fetch: pinnedSecFetch({
            userAgent,
            deadlineAt: preparation.deadlineAt,
            checkAuthority: verifyActive,
            reserveGrant: () =>
                ctx.runMutation(internal.providerCalls.reserveSecRateLimit, {}),
        }),
    });
}
