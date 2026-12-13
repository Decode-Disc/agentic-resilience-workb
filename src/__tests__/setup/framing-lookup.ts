import { api, internal } from "@convex/_generated/api";
import { assert, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import { seedWorkbench } from "@/__tests__/setup/workbench";
export async function enqueueLookup(
    query: string,
    readings = 1,
    kind:
        | "verify_public_context"
        | "search_public_context"
        | "read_public_context" = "verify_public_context",
    originalText?: string,
    version?: 4 | 5 | 6 | 7 | 15 | 16,
    preset:
        | "balanced"
        | "first_party_depth"
        | "independent_scrutiny" = "balanced",
    focus?: "mixed" | "official" | "independent",
) {
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({
            searches: kind === "search_public_context" ? 5 : 1,
            readings,
        }),
    );
    const fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        originalText ?? `Read ${query}`,
        undefined,
        version ?? (kind !== "verify_public_context" ? 5 : 4),
        preset,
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
            input:
                kind === "read_public_context"
                    ? {
                          kind,
                          messageId: message._id,
                          target: { kind: "supplied", url: query },
                      }
                    : {
                          kind,
                          messageId: message._id,
                          query,
                          ...(kind === "search_public_context" && focus
                              ? { focus }
                              : {}),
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

export async function adoptLookup(f: Lookup) {
    const lookupRequestId = f.requestId;
    const before = await f.client.query(api.framing.get, { runId: f.runId });
    assert(before);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "save-supplied-sec-event",
            input: {
                kind: "adjust_framing",
                expectedRevision: before.revision,
                messageId: f.messageId,
                eventBasisRequired: true,
                content: { scope: "April 2025 licensing event", questions: [] },
                eventBasis: {
                    kind: "public",
                    label: "April 2025 licensing event",
                    lookupRequestId,
                    referenceIndexes: [0],
                },
            },
        },
    );
    return dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
}
