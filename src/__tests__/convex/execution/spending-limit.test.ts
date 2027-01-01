import { api } from "@convex/_generated/api";
import { SPENDING_LIMIT_REACHED } from "@convex/domain/spendingLimit";
import { createBoundedModelFetch } from "@convex/integrations/modelTransport";
import { assert, expect, test } from "vitest";
import { admittedModelAdmin } from "@/__tests__/setup/model-configuration";
import {
    providerRefusal,
    settleAgainst,
} from "@/__tests__/setup/pi-native-transport-refusals";
import { seedResearchStateScenario } from "@/__tests__/setup/research-state";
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

test("only an administrator reads the amounts of a reached budget", async () => {
    const resumesAt = Date.UTC(2027, 0, 4);
    const f = await seedResearchStateScenario({
        outcome: "partial",
        blockCode: SPENDING_LIMIT_REACHED,
        retainedDocumentCount: 1,
        capturedDocumentCount: 1,
    });
    const spendingLimit = {
        limit: "workspace" as const,
        limitUsd: 30,
        spentUsd: 30.02,
        resetsAt: resumesAt,
    };
    const callId = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.workbenchMissionId);
        assert(mission);
        const id = await ctx.db.insert("providerCalls", {
            runId: f.runId,
            missionId: f.workbenchMissionId,
            service: "model",
            operation: "agent_reasoning",
            operationKey: `budget:${f.workbenchMissionId}`,
            status: "failed",
            attempt: 1,
            errorCode: SPENDING_LIMIT_REACHED,
            spendingLimit,
            createdAt: 1,
        });
        const invocationId = await ctx.db.insert("agentInvocations", {
            runId: f.runId,
            missionId: f.workbenchMissionId,
            generation: mission.generation,
            definitionVersion: mission.definitionVersion,
            taskKey: "budget-refusal",
            provenance: "live",
            status: "blocked",
            inputJson: "{}",
            providerCallId: id,
            blockCode: SPENDING_LIMIT_REACHED,
            createdAt: 1,
        });
        await ctx.db.patch(f.workbenchMissionId, {
            status: "blocked",
            blockCode: SPENDING_LIMIT_REACHED,
            lastInvocationId: invocationId,
        });
        return id;
    });
    const conversation = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.execution.conversations.get, { runId: f.runId });
    expect(conversation?.execution).toEqual({
        status: "blocked",
        code: SPENDING_LIMIT_REACHED,
        resumesAt,
    });
    expect(JSON.stringify(conversation)).not.toContain("30.02");
    expect(JSON.stringify(conversation)).not.toContain("limitUsd");

    const admin = await admittedModelAdmin(f.t);
    const operations = await admin.query(api.adminOperations.get, {});
    expect(
        operations.providerCalls.find((call) => call._id === callId)
            ?.spendingLimit,
    ).toEqual(spendingLimit);
}, 60000);
