import { createBoundedModelFetch } from "@convex/integrations/modelTransport";
import { expect, test } from "vitest";
import {
    providerRefusal,
    settleAgainst,
} from "@/__tests__/setup/pi-native-transport-refusals";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

const workspaceMetadata = {
    limit_source: "openrouter_workspace_budget",
    limit_usd: 30,
    spend_usd: 30.02,
    resets_at: "2027-01-04T00:00:00Z",
};

test("a reached budget stops the agent after one request and keeps its facts", async () => {
    const observed = await settleAgainst(() =>
        providerRefusal(403, undefined, workspaceMetadata),
    );
    expect(observed.dispatchedAt).toHaveLength(1);
    expect(observed.calls).toEqual([
        expect.objectContaining({
            status: "failed",
            errorCode: "spending_limit_reached",
            retryable: false,
            httpStatus: 403,
            spendingLimit: {
                limit: "workspace",
                limitUsd: 30,
                spentUsd: 30.02,
                resetsAt: Date.UTC(2027, 0, 4),
            },
        }),
    ]);
    expect(observed.mission).toMatchObject({
        status: "blocked",
        blockCode: "spending_limit_reached",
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
        providerRefusal(403, undefined, workspaceMetadata),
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
    expect(state.spendingLimit).toMatchObject({ limit: "workspace" });
    await send("https://provider.test");
    expect(state.spendingLimit).toBeUndefined();
});
