import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { SPENDING_LIMIT_REACHED } from "@convex/domain/spendingLimit";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/agentDefinition";
import { assert, expect, test, vi } from "vitest";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { seedPiHistory } from "@/__tests__/setup/pi-mission";
import { nativeToolReply } from "@/__tests__/setup/pi-native";
import {
    budgetRefusal,
    budgetSpendingLimit,
} from "@/__tests__/setup/pi-native-transport-refusals";
import {
    dispatchSourcesOperation,
    seedCapturedSources,
    unexaminedGapDeclaration,
} from "@/__tests__/setup/sources-mission";
import {
    client,
    decideTimeLimit,
    frameSourcesRun,
} from "@/__tests__/setup/sources-time-limit";
import { seedWorkflowOwnedSources } from "@/__tests__/setup/sources-workflow";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

const WINDOW_ENDS = { windowMs: 60_000, cutAfterMs: 61_000 };
// The Convex Node action limit interrupts a call while the Sources window is still open.
const HOST_LIMIT = { windowMs: 900_000, cutAfterMs: 591_000 };

function reply(content: string) {
    return new Response(
        [
            `data: ${JSON.stringify({ id: "reply", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ id: "reply", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}`,
            "data: [DONE]",
            "",
        ].join("\n\n"),
        { headers: { "content-type": "text/event-stream" } },
    );
}

/** Runs the worker until its model call is cut off while the provider is still answering. */
async function cutOffCall(
    { windowMs, cutAfterMs }: typeof WINDOW_ENDS,
    prepare?: (
        f: Awaited<ReturnType<typeof seedWorkflowOwnedSources>>,
    ) => Promise<void>,
    readPage: () => Promise<Response> = async () => {
        throw new Error("No page was expected to be read.");
    },
) {
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(
            () =>
                controller.abort(
                    new DOMException("Authority expired", "TimeoutError"),
                ),
            ms,
        );
        return controller.signal;
    });
    const f = await seedWorkflowOwnedSources(windowMs);
    await prepare?.(f);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    const completion = JSON.stringify({
        kind: "complete",
        needs: preparation.sourcesMission.needs.map((need) => ({
            needId: need.id,
            gap: unexaminedGapDeclaration(),
            unperformed: ["Preparation remains unfinished."],
        })),
    });
    let entered!: () => void;
    const dispatched = new Promise<void>((resolve) => {
        entered = resolve;
    });
    let answering = false;
    const network = vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (answering)
            return String(init?.body).includes(SUBMIT_COMPLETION_TOOL)
                ? nativeToolReply(SUBMIT_COMPLETION_TOOL, completion)
                : reply(completion);
        entered();
        return new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener(
                "abort",
                () => {
                    answering = true;
                    reject(init.signal?.reason);
                },
                { once: true },
            ),
        );
    });
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        const target = input instanceof Request ? input.url : String(input);
        return target.startsWith("https://api.exa.ai/")
            ? readPage()
            : network(input, init);
    });
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    const running = f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        4_000,
    );
    await dispatched;
    // Virtual timer callbacks need the Convex action context used by the storage heartbeat.
    await f.t.action(async () => {
        await vi.advanceTimersByTimeAsync(cutAfterMs);
    });
    await running;
    const [call] = (await f.read()).calls;
    assert(call);
    expect(call.dispatchOutcome).toBeUndefined();
    const decide = async (choice: "once" | "alternative") => {
        await decideTimeLimit(f, choice);
        await f.settle(300);
    };
    const resume = async () => {
        const { run } = await f.read();
        assert(run);
        await client(f).mutation(api.execution.researchControl.resume, {
            runId: f.runId,
            expectedGeneration: run.executionGeneration,
        });
        await f.settle(300);
    };
    return { ...f, call, network, decide, resume };
}

/** The mission went on with one new call, and the cut-off one stayed recorded as it was. */
async function expectContinuedOnce(f: Awaited<ReturnType<typeof cutOffCall>>) {
    const { run, mission, calls } = await f.read();
    expect(mission).toMatchObject({ status: "completed" });
    expect(run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
    expect(f.network).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    expect(calls.find((call) => call._id === f.call._id)).toEqual(f.call);
    expect(calls.find((call) => call._id !== f.call._id)).toMatchObject({
        status: "succeeded",
        dispatchOutcome: "response_received",
    });
}

test("a call cut off by the Sources window asks the analyst to continue or hand over", async () => {
    const f = await cutOffCall(WINDOW_ENDS);
    expect((await f.read()).run).toMatchObject({
        executionStatus: "paused",
        pauseReason: "sources_time_limit",
    });
    expect(f.network).toHaveBeenCalledTimes(1);
}, 60_000);

test("Continue after the window ended carries on with one new call", async () => {
    const f = await cutOffCall(WINDOW_ENDS);
    await f.decide("once");
    await expectContinuedOnce(f);
}, 60_000);

test("Always continue carries on with one new call without asking", async () => {
    const f = await cutOffCall(WINDOW_ENDS, async ({ t, runId, visitorId }) => {
        await t.run((ctx) =>
            ctx.db.insert("approvalGrants", {
                runId,
                action: "continue_sources_preparation",
                grantedBy: { type: "visitor", visitorId },
                grantedAt: Date.now(),
            }),
        );
    });
    await f.settle(300);
    await expectContinuedOnce(f);
}, 60_000);

test("Use what's prepared after the window ended makes no further call", async () => {
    const f = await cutOffCall(WINDOW_ENDS);
    await f.decide("alternative");
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
    expect(f.network).toHaveBeenCalledTimes(1);
}, 60_000);

test("Resume after the host limit carries on with one new call", async () => {
    const f = await cutOffCall(HOST_LIMIT);
    expect((await f.read()).run).toMatchObject({
        executionStatus: "paused",
        pauseReason: "execution_interrupted",
    });
    await f.resume();
    await expectContinuedOnce(f);
    const replacementBody = JSON.parse(
        String(f.network.mock.calls[1]?.[1]?.body),
    ) as {
        messages: Array<{ role: string; content: unknown }>;
    };
    expect(
        replacementBody.messages.filter(
            (message) => message.role === "assistant",
        ),
    ).toEqual([]);
    expect(
        replacementBody.messages.some(
            (message) =>
                message.role === "user" &&
                typeof message.content === "string" &&
                message.content.includes(
                    "The preceding model call ended without a confirmed result and was not sent again. Do not repeat completed operations.",
                ),
        ),
    ).toBe(true);
}, 60_000);

test("a resume that is refused pauses the dossier again instead of failing it", async () => {
    const f = await cutOffCall(HOST_LIMIT);
    await f.t.run(async (ctx) => {
        for (const invocation of await ctx.db
            .query("agentInvocations")
            .collect())
            await ctx.db.patch(invocation._id, {
                receivedOutputJson: "{}",
                receivedWhileAuthorized: false,
            });
    });
    await f.resume();
    const { run, mission } = await f.read();
    expect(mission).toMatchObject({
        status: "blocked",
        blockCode: "retained_response_not_reusable",
    });
    expect(run).toMatchObject({
        executionStatus: "paused",
        pauseReason: "execution_interrupted",
    });
    expect(f.network).toHaveBeenCalledTimes(1);
}, 60_000);

test("without a new execution generation, a call with an unknown outcome still blocks the mission", async () => {
    const f = await cutOffCall(HOST_LIMIT);
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        await ctx.db.patch(f.runId, { executionStatus: "running" });
        await ctx.db.patch(f.missionId, {
            generation: run.executionGeneration,
        });
    });
    const { run, calls } = await f.read();
    assert(run);
    await expect(
        f.t.mutation(internal.execution.missions.resume, {
            missionId: f.missionId,
            expectedGeneration: run.executionGeneration,
            simulation: false,
        }),
    ).rejects.toThrow("attempt_outcome_unknown");
    expect((await f.read()).calls).toEqual(calls);
    expect(f.network).toHaveBeenCalledTimes(1);
}, 60_000);

test("Continue replaces a history summary cut off by the Sources window", async () => {
    const f = await cutOffCall(WINDOW_ENDS, async ({ t, missionId }) => {
        await seedPiHistory(t, missionId, 4, 8, 56_000);
    });
    expect(f.call.operation).toBe("agent_compaction");
    await f.decide("once");
    const { run, calls } = await f.read();
    expect(run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
    expect(calls.find((call) => call._id === f.call._id)).toEqual(f.call);
    expect(
        calls.filter(
            (call) =>
                call.operation === "agent_compaction" &&
                call.status === "succeeded",
        ),
    ).toHaveLength(1);
}, 60_000);

/** Seeds a long history whose first model request is a history summary refused for a reached budget. */
async function budgetRefusedSummary() {
    const f = await seedWorkflowOwnedSources(WINDOW_ENDS.windowMs);
    await seedPiHistory(f.t, f.missionId, 4, 8, 56_000);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    const completion = JSON.stringify({
        kind: "complete",
        needs: preparation.sourcesMission.needs.map((need) => ({
            needId: need.id,
            gap: unexaminedGapDeclaration(),
            unperformed: ["Preparation remains unfinished."],
        })),
    });
    const network = vi.fn(async (_url: unknown, init?: RequestInit) =>
        network.mock.calls.length === 1
            ? budgetRefusal()
            : String(init?.body).includes(SUBMIT_COMPLETION_TOOL)
              ? nativeToolReply(SUBMIT_COMPLETION_TOOL, completion)
              : reply(completion),
    );
    vi.stubGlobal("fetch", network);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    return { ...f, network };
}

test("Continue replaces a history summary refused for budget", async () => {
    const f = await budgetRefusedSummary();
    const [call] = (await f.read()).calls;
    assert(call);
    expect(call.operation).toBe("agent_compaction");
    expect(call.errorCode).toBe(SPENDING_LIMIT_REACHED);
    expect(call.spendingLimit).toEqual(budgetSpendingLimit);
    expect(f.network).toHaveBeenCalledTimes(1);
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "blocked",
        blockCode: SPENDING_LIMIT_REACHED,
    });
    const overview = await client(f).query(api.sourcesWorkspace.overview, {
        runId: f.runId,
    });
    assert(overview);
    expect(overview.researchSummary).toContain("January 4, 2027");
    vi.advanceTimersByTime(WINDOW_ENDS.cutAfterMs);
    const { run } = await f.read();
    assert(run);
    await client(f).mutation(api.execution.researchControl.resume, {
        runId: f.runId,
        expectedGeneration: run.executionGeneration,
    });
    await f.settle(300);
    expect((await f.read()).run).toMatchObject({
        executionStatus: "paused",
        pauseReason: "sources_time_limit",
    });
    await decideTimeLimit(f, "once");
    await f.settle(300);
    const { run: settled, calls } = await f.read();
    expect(settled).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
    expect(calls.find((item) => item._id === call._id)).toEqual(call);
    expect(
        calls.filter(
            (item) =>
                item.operation === "agent_compaction" &&
                item.status === "succeeded",
        ),
    ).toHaveLength(1);
}, 60_000);

test.each([
    ["Continue", WINDOW_ENDS],
    ["Resume", HOST_LIMIT],
] as const)(
    "%s reads a failed document again before the call that replaces the cut-off one",
    async (choice, cut) => {
        const url = "https://example.org/results";
        let callsBeforeReading: number | undefined;
        const f = await cutOffCall(
            cut,
            async ({ t, sourceId, missionId }) => {
                vi.stubEnv("EXA_API_KEY", "fixture-only");
                simulatePublisher(() => new Response(null, { status: 403 }));
                vi.stubGlobal(
                    "fetch",
                    async () => new Response(null, { status: 503 }),
                );
                const failedSourceId = await t.run(async ({ db }) => {
                    await db.patch(missionId, {
                        definitionVersion: currentVersions.sources_v1,
                    });
                    const source = await db.get(sourceId);
                    assert(source);
                    const { _id, _creationTime, ...fields } = source;
                    return db.insert("sources", {
                        ...fields,
                        canonicalUrl: url,
                        origin: "analyst_url",
                        category: "analyst_supplied",
                    });
                });
                const requestId = await t.mutation(
                    internal.execution.operations.enqueue,
                    {
                        missionId,
                        expectedGeneration: 4,
                        cause: "read-document",
                        input: {
                            kind: "acquire_document",
                            reference: documentaryReference({
                                issuer: "source",
                                sourceId: failedSourceId,
                            }),
                        },
                    },
                );
                expect(
                    await dispatchSourcesOperation(t, {
                        requestId,
                        expectedGeneration: 4,
                    }),
                ).toEqual({ kind: "unavailable", code: "capture_unavailable" });
            },
            async () => {
                callsBeforeReading = f.network.mock.calls.length;
                return Response.json({
                    results: [{ id: "page", url, text: "Revenue increased." }],
                });
            },
        );

        await (choice === "Continue" ? f.decide("once") : f.resume());

        expect(callsBeforeReading).toBe(1);
        const [, replacement] = f.network.mock.calls;
        expect(String(replacement?.[1]?.body)).toContain("capture_available");
        await expectContinuedOnce(f);
    },
    60_000,
);

test("an unknown outcome recorded before the window closes does not raise the time-limit decision", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    await frameSourcesRun(f);
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, {
            status: "blocked",
            blockCode: "attempt_outcome_unknown",
        }),
    );
    await f.t.mutation(internal.execution.handoffs.finishChild, {
        missionId: f.missionId,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "paused",
        pauseReason: "execution_interrupted",
    });
}, 30_000);

test("an idle mission whose window ended during an analyst pause resumes without asking again", async () => {
    const f = await seedWorkflowOwnedSources(WINDOW_ENDS.windowMs);
    await client(f).mutation(api.execution.researchControl.pause, {
        runId: f.runId,
        expectedGeneration: 4,
    });
    await f.t.mutation(internal.execution.researchControl.checkpoint, {
        runId: f.runId,
        preparationId: f.preparationId,
    });
    vi.advanceTimersByTime(WINDOW_ENDS.cutAfterMs);
    const { run } = await f.read();
    assert(run?.pauseReason === "analyst");
    await client(f).mutation(api.execution.researchControl.resume, {
        runId: f.runId,
        expectedGeneration: run.executionGeneration,
    });
    await f.t.mutation(internal.execution.researchControl.resumeMissions, {
        runId: f.runId,
        generation: run.executionGeneration + 1,
        paginationOpts: { numItems: 10, cursor: null },
    });
    const resumed = await f.read();
    expect(resumed.run).toMatchObject({ executionStatus: "running" });
    expect(resumed.mission).toMatchObject({
        status: "ready",
        deadlineAt: resumed.run?.executionHarnessDeadlineAt,
    });
}, 60_000);
