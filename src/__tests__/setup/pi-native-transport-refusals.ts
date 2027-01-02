import type { SpendingLimit } from "@convex/domain/spendingLimit";
import { vi } from "vitest";
// Loaded before the simulated clock starts: a mission whose runtime is still loading uses up the clock without running.
import "@convex/integrations/piMission";
import { fixture } from "./pi-native-transport";

export const budgetRefusalMetadata = {
    limit_source: "openrouter_workspace_budget",
    limit_usd: 30,
    spend_usd: 30.02,
    resets_at: "2027-01-04T00:00:00Z",
};

export const budgetSpendingLimit: SpendingLimit = {
    limit: "workspace",
    limitUsd: 30,
    spentUsd: 30.02,
    resetsAt: Date.UTC(2027, 0, 4),
};

export function budgetRefusal(status = 403) {
    return providerRefusal(status, undefined, budgetRefusalMetadata);
}

export function providerRefusal(
    status: number,
    retryAfterSeconds?: number,
    errorMetadata?: object,
) {
    return new Response(
        JSON.stringify({
            error: {
                message: "Fixture provider refusal",
                ...(errorMetadata === undefined
                    ? {}
                    : { metadata: errorMetadata }),
            },
        }),
        {
            status,
            headers: {
                "content-type": "application/json",
                ...(retryAfterSeconds === undefined
                    ? {}
                    : { "retry-after": String(retryAfterSeconds) }),
            },
        },
    );
}

/** Runs the fixture mission against a provider that answers the nth dispatch, advancing the clock through recovery waits. */
export async function settleAgainst(
    answer: (dispatch: number, captureId: string) => Response,
) {
    const dispatchedAt: number[] = [];
    let captureId = "";
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
            dispatchedAt.push(Date.now());
            return answer(dispatchedAt.length, captureId);
        }),
    );
    const f = await fixture();
    captureId = f.captureId;
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(5_000),
        500,
    );
    return f.t.run(async (ctx) => ({
        captureId: f.captureId,
        dispatchedAt,
        mission: await ctx.db.get(f.missionId),
        calls: (await ctx.db.query("providerCalls").collect()).filter(
            (call) => call.operation === "agent_reasoning",
        ),
    }));
}
