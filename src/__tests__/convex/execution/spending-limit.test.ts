import { api } from "@convex/_generated/api";
import { SPENDING_LIMIT_REACHED } from "@convex/domain/spendingLimit";
import { createBoundedModelFetch } from "@convex/integrations/modelTransport";
import { assert, expect, test, vi } from "vitest";
import { admittedModelAdmin } from "@/__tests__/setup/model-configuration";
import {
    ignoringFirstReply,
    nativePiFixtureRoute,
    nativeTextReply,
} from "@/__tests__/setup/pi-native";
import {
    budgetRefusal,
    budgetSpendingLimit,
    providerRefusal,
    settleAgainst,
} from "@/__tests__/setup/pi-native-transport-refusals";
import { readWorkbenchPageWithBodies } from "@/__tests__/setup/retained-messages";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";

restoreTestGlobalsAfterEach();

test("a reached budget stops the agent after one request and keeps its facts", async () => {
    const observed = await settleAgainst(() => budgetRefusal());
    expect(observed.dispatchedAt).toHaveLength(1);
    expect(observed.calls).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: SPENDING_LIMIT_REACHED,
            retryable: false,
            httpStatus: 403,
            spendingLimit: budgetSpendingLimit,
        }),
    ]);
    expect(observed.mission).toMatchObject({
        status: "blocked",
        blockCode: "spending_limit_reached",
    });
}, 60000);

test("a 402 with a limit source is a spending refusal", async () => {
    const observed = await settleAgainst(() => budgetRefusal(402));
    expect(observed.dispatchedAt).toHaveLength(1);
    expect(observed.calls).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: SPENDING_LIMIT_REACHED,
            retryable: false,
            httpStatus: 402,
            spendingLimit: budgetSpendingLimit,
        }),
    ]);
    expect(observed.mission).toMatchObject({
        status: "blocked",
        blockCode: SPENDING_LIMIT_REACHED,
    });
}, 60000);

test("a 403 without a limit source stays an access refusal", async () => {
    const observed = await settleAgainst(() => providerRefusal(403));
    expect(observed.dispatchedAt).toHaveLength(1);
    expect(observed.calls).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: "access_unavailable",
            retryable: false,
            httpStatus: 403,
        }),
    ]);
    expect(observed.calls[0]?.spendingLimit).toBeUndefined();
}, 60000);

test("a refusal is forgotten when a later streamed answer arrives on the same connection", async () => {
    const answers = [
        budgetRefusal(),
        new Response("data: [DONE]\n\n", {
            headers: { "content-type": "text/event-stream" },
        }),
    ];
    const state: Parameters<typeof createBoundedModelFetch>[1] = {
        responseTooLarge: false,
    };
    const send = createBoundedModelFetch(
        { fetch: async () => answers.shift() ?? Response.error() },
        state,
    );
    await send("https://provider.test");
    expect(state.spendingLimit).toEqual(budgetSpendingLimit);
    await send("https://provider.test");
    expect(state.spendingLimit).toBeUndefined();
});

test("only an administrator reads the amounts of a reached budget", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    let dispatches = 0;
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(async () => {
            dispatches += 1;
            return dispatches === 1
                ? budgetRefusal()
                : nativeTextReply("The saved program is ready.");
        }),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const conversation = await client.query(api.execution.conversations.get, {
        runId,
    });
    expect(conversation.execution).toEqual({
        status: "blocked",
        code: SPENDING_LIMIT_REACHED,
        resumesAt: budgetSpendingLimit.resetsAt,
    });
    expect(JSON.stringify(conversation)).not.toContain("30.02");
    expect(JSON.stringify(conversation)).not.toContain("limitUsd");

    const admin = await admittedModelAdmin(t);
    const operations = await admin.query(api.adminOperations.get, {});
    const refused = operations.providerCalls.find(
        (call) => call.errorCode === SPENDING_LIMIT_REACHED,
    );
    assert(refused);
    expect(refused.spendingLimit).toEqual(budgetSpendingLimit);

    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "after-budget",
        text: "Explain what is already saved.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(dispatches).toBe(2);
    const resumed = await client.query(api.execution.conversations.get, {
        runId,
    });
    expect(resumed.activeTurn).toBeNull();
    expect(resumed.queuedCount).toBe(0);
    expect(resumed.execution).toBeNull();
    const page = await readWorkbenchPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(page.page.find((m) => m.role === "assistant")?.text).toBe(
        "The saved program is ready.",
    );
}, 60000);
