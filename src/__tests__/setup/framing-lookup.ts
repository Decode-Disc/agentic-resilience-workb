import { internal } from "@convex/_generated/api";
import { assert } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import { seedWorkbench } from "@/__tests__/setup/workbench";
export async function enqueueLookup(
    query: string,
    readings = 1,
    originalText?: string,
    preset:
        | "balanced"
        | "first_party_depth"
        | "independent_scrutiny" = "balanced",
    focus?: "mixed" | "official" | "independent",
) {
    const fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        originalText ?? `Read ${query}`,
        undefined,
        undefined,
        preset,
        false,
        {
            publicContextBudget: {
                searches: 5,
                readings,
            },
        },
    );
    rateLimiterTest.register(fixture.t);
    const active = await fixture.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: fixture.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const message = await fixture.t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
            .first(),
    );
    assert(message);
    const requestId = await fixture.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "public-context-lookup",
            input: {
                kind: "search_public_context",
                messageId: message._id,
                query,
                ...(focus ? { focus } : {}),
            },
        },
    );
    return {
        ...fixture,
        missionId: active.missionId,
        messageId: message._id,
        requestId,
    };
}

export type Lookup = Awaited<ReturnType<typeof enqueueLookup>>;

export function dispatchLookup(f: Lookup) {
    return dispatchFixtureOperation(f.t, {
        requestId: f.requestId,
        expectedGeneration: 1,
    });
}

export function providerReceipts(f: Pick<Lookup, "t" | "runId">) {
    return f.t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
    );
}
