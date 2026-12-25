import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { FIRST_REPLY_SCHEMA_NAME } from "@convex/domain/firstReply";
import { nativeRunSettlement } from "@convex/integrations/piRunFailure";
import { PROVIDER_RECOVERY_COOLDOWN_MS } from "@convex/resourcePolicy";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
    type AssistantMessage,
    createModels,
    fauxAssistantMessage,
    fauxProvider,
} from "@earendil-works/pi-ai";
import {
    createRegistry,
    Harness,
    MemoryStorage,
} from "@earendil-works/pi-durable";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    nativePiFixtureRoute,
    nativeTextReply,
} from "@/__tests__/setup/pi-native";
import { readWorkbenchPageWithBodies } from "@/__tests__/setup/retained-messages";
import {
    saveUsableFramingProgram,
    seedWorkbench,
} from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

type Workbench = Awaited<ReturnType<typeof seedWorkbench>>;

const refusal = () =>
    Response.json({ error: { message: "Rate limited" } }, { status: 429 });

const note = {
    answer: "You may depend on the workflow owner.",
    uncertainty: "The contractual position is unknown.",
    firstCheck: "Check who can reroute the work.",
};

/** The first reply's transport validates full usage, which the agent fixtures omit. */
const noteReply = () =>
    new Response(
        [
            `data: ${JSON.stringify({ id: "first-reply", choices: [{ index: 0, delta: { role: "assistant", content: JSON.stringify(note) }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ id: "first-reply", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 } })}`,
            "data: [DONE]",
            "",
        ].join("\n\n"),
        { headers: { "content-type": "text/event-stream" } },
    );

/** A live framing dossier whose agent calls are answered in order; the first reply answers apart. */
async function liveDossier(
    agentReplies: (() => Response)[],
    { savedProgram }: { savedProgram: boolean },
) {
    const f = await seedWorkbench(false, nativePiFixtureRoute);
    if (savedProgram) await saveUsableFramingProgram(f);
    vi.stubEnv("OPENROUTER_API_KEY", "offline-only");
    const agentCalls: unknown[] = [];
    vi.stubGlobal(
        "fetch",
        async (_url: RequestInfo | URL, init?: RequestInit) => {
            if (
                String(init?.body).includes(
                    `"name":"${FIRST_REPLY_SCHEMA_NAME}"`,
                )
            )
                return noteReply();
            agentCalls.push(init?.body);
            const next = agentReplies[agentCalls.length - 1];
            assert(next, "Unexpected agent call");
            return next();
        },
    );
    return { ...f, agentCalls };
}

/** Runs the scheduled worker, then again after the transient retry has become due. */
async function settle(f: Workbench) {
    const drain = () =>
        f.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    await drain();
    vi.advanceTimersByTime(PROVIDER_RECOVERY_COOLDOWN_MS);
    await drain();
}

function conversation(f: Workbench) {
    return f.client.query(api.execution.conversations.get, { runId: f.runId });
}

function pendingJobs(f: Workbench, missionId: Id<"agentMissions">) {
    return f.t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
            (job) =>
                ["pending", "inProgress"].includes(job.state.kind) &&
                job.args[0]?.missionId === missionId,
        ),
    );
}

async function send(f: Workbench, requestKey: string) {
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey,
        text: "Explain what is already saved.",
        delivery: "queue",
    });
}

test("two transient refusals block the conversation mission and leave nothing scheduled", async () => {
    const f = await liveDossier([refusal, refusal], { savedProgram: false });
    await settle(f);

    const state = await conversation(f);
    expect(state.execution).toMatchObject({
        status: "blocked",
        code: "transport_unavailable",
    });
    expect(f.agentCalls).toHaveLength(2);
    const missionId = state.activeTurn?.missionId;
    assert(missionId);
    expect(await pendingJobs(f, missionId)).toEqual([]);
    const snapshot = await f.client.query(api.workbench.snapshot, {
        runId: f.runId,
    });
    expect(JSON.stringify(snapshot)).toContain(note.answer);
});

test("one transient refusal followed by success still publishes the reply", async () => {
    const f = await liveDossier(
        [refusal, () => nativeTextReply("The saved program is ready.")],
        { savedProgram: true },
    );
    await settle(f);

    expect(f.agentCalls).toHaveLength(2);
    const state = await conversation(f);
    expect(state.activeTurn).toBeNull();
    expect(
        JSON.stringify(
            await readWorkbenchPageWithBodies(f.client, {
                runId: f.runId,
                paginationOpts: { numItems: 20, cursor: null },
            }),
        ),
    ).toContain("The saved program is ready.");
});

test("a new message after the block publishes a reply and no later wake blocks again", async () => {
    const f = await liveDossier(
        [refusal, refusal, () => nativeTextReply("A new reply is here.")],
        { savedProgram: true },
    );
    await settle(f);
    const blocked = await conversation(f);
    expect(blocked.execution).toMatchObject({ status: "blocked" });

    await send(f, "after-block");
    await settle(f);

    expect((await conversation(f)).activeTurn).toBeNull();
    expect(f.agentCalls).toHaveLength(3);
    expect(
        JSON.stringify(
            await readWorkbenchPageWithBodies(f.client, {
                runId: f.runId,
                paginationOpts: { numItems: 20, cursor: null },
            }),
        ),
    ).toContain("A new reply is here.");
    const missions = await f.t.run((ctx) =>
        ctx.db.query("agentMissions").collect(),
    );
    expect(
        missions.filter((mission) => mission.status === "completed"),
    ).toHaveLength(1);
});

/** A real Pi conversation whose provider always refuses until a test scripts an answer. */
async function failedConversation() {
    const faux = fauxProvider({ models: [{ id: "controlled" }] });
    const models = createModels();
    models.setProvider(faux.provider);
    const storage = new MemoryStorage();
    const harness = await Harness.open(
        storage,
        {
            models,
            registry: createRegistry(),
            settings: { retry: { enabled: false } },
        },
        BACKGROUND_CONTEXT,
    );
    const root = await harness.root(BACKGROUND_CONTEXT, {
        agent: {
            model: { provider: faux.provider.id, modelId: "controlled" },
            instructions: "Answer.",
        },
    });
    async function ask(missionId: string, answer: AssistantMessage) {
        faux.setResponses([answer]);
        const submission = await root.submit(
            {
                type: "input",
                content: "What is saved?",
                entry: {
                    kind: "workbench.analyst-input",
                    data: { missionId },
                },
            },
            BACKGROUND_CONTEXT,
        );
        await submission.wait(BACKGROUND_CONTEXT);
    }
    const settlement = (missionId: string) =>
        nativeRunSettlement(
            { harness, storage, conversationId: root.id, missionId },
            BACKGROUND_CONTEXT,
        );
    await ask(
        "first-turn",
        fauxAssistantMessage([], {
            stopReason: "error",
            errorMessage: "Deterministic refusal",
        }),
    );
    return { harness, ask, settlement };
}

test("a failed run counts only for the turn whose input it left unanswered", async () => {
    const f = await failedConversation();
    expect(await f.settlement("first-turn")).toEqual({
        status: "unanswered",
        reason: "model_error",
    });
    // The wake of a later turn that started no run still finds Pi's older failure.
    expect(await f.settlement("second-turn")).toEqual({ status: "done" });

    await f.ask("second-turn", fauxAssistantMessage("An answer."));
    expect(await f.settlement("first-turn")).toEqual({ status: "done" });
    expect(await f.settlement("second-turn")).toEqual({ status: "done" });
    await f.harness.close(BACKGROUND_CONTEXT);
});
