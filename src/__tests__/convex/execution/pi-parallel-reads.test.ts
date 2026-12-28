import { api, internal } from "@convex/_generated/api";
import { assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import {
    ignoringFirstReply,
    nativePiFixtureRoute,
    nativeTextReply,
} from "@/__tests__/setup/pi-native";
import { sseToolCalls } from "@/__tests__/setup/pi-native-transport";
import {
    gapDeclaration,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

/** A dossier whose documentary preparation ended with a gap the Research partner can read back. */
async function preparedDossier() {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "prepared-material",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begun.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration("Switching is not established."),
                        unperformed: [],
                        readRequestIds: [f.readRequestId],
                    },
                ],
            },
        }),
    ).toMatchObject({ kind: "completed" });
    await f.t.run(async (ctx) => {
        const framingRevisionId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Prepared workflow", questions: [] },
            requestKey: "parallel-reads-framing",
            contentHash: "parallel-reads-framing-hash",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            lifecycleState: "sources_prepared",
            executionStatus: "idle",
            currentFramingRevisionId: framingRevisionId,
            fixedFramingRevisionId: framingRevisionId,
        });
        await ctx.db.patch(f.preparationId, { status: "blocked" });
    });
    await installModel(f.t, nativePiFixtureRoute);
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "explain-limits",
            text: "Explain the documentary limitation.",
            delivery: "queue",
        });
    return f;
}

test("two identical prepared-need reads of one turn both return their result without blocking the mission", async () => {
    const f = await preparedDossier();
    const read = (callId: string) => ({
        callId,
        name: "consult_prepared_material",
        rawArgs: JSON.stringify({ needId: "common-context" }),
    });
    const payloads: {
        messages: { role: string; tool_call_id?: string; content: string }[];
    }[] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(async (_url, init) => {
            payloads.push(JSON.parse(String(init?.body)));
            return payloads.length === 1
                ? sseToolCalls("turn-1", [read("call-1"), read("call-2")])
                : nativeTextReply("Switching is not established.");
        }),
    );
    const turn = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(turn);
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );

    const mission = await f.t.run((ctx) => ctx.db.get(turn.missionId));
    expect(mission?.blockCode).toBeUndefined();
    expect(mission?.status).toBe("completed");
    const results =
        payloads[1]?.messages.filter((message) => message.role === "tool") ??
        [];
    expect(results.map((result) => result.tool_call_id)).toEqual([
        "call-1",
        "call-2",
    ]);
    for (const result of results)
        expect(JSON.parse(result.content)).toMatchObject({
            kind: "success",
            value: { need: { id: "common-context" } },
        });
    const requests = await f.t.run((ctx) =>
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", turn.missionId))
            .collect(),
    );
    // Both calls ask the same thing, so they share one stored request.
    expect(requests.map((request) => request.input.kind)).toEqual([
        "consult_prepared_material",
    ]);
}, 30_000);
