import { internal } from "@convex/_generated/api";
import { getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import {
    fixtureExaminationReply,
    longDocumentFixture,
    registeredSourcesWorker,
} from "@/__tests__/setup/documentary-control";
import {
    providerFixtureResponse,
    scopedFixtureControl,
} from "@/__tests__/setup/model-stream";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";

/** A window the model's own output maximum fills, so the window always bounds the reply's room. */
const narrow = { contextWindow: 32768, maxTokens: 32768 };
const wide = { contextWindow: 131072, maxTokens: 8192 };

type Usage = { prompt_tokens: number; completion_tokens: number };

const supportedReply = (init?: RequestInit) =>
    fixtureExaminationReply(init, (contributions) =>
        scopedFixtureControl(
            contributions,
            contributions.map((c) => ({
                contributionId: c.id,
                conclusion: "supported",
                permittedUse: "context_only",
                diagnostic: "The passage describes the workflow.",
            })),
        ),
    );

const cutReply = (content: string, usage: Usage) =>
    providerFixtureResponse({
        id: "offline-cut",
        model: "z-ai/glm-5.3-flash",
        choices: [
            {
                index: 0,
                message: { role: "assistant", content },
                finish_reason: "length",
            },
        ],
        usage: {
            ...usage,
            total_tokens: usage.prompt_tokens + usage.completion_tokens,
            cost: 0.00001,
        },
    });

/** One accepted contribution, then a second submission whose first examination reply is cut. */
async function secondSubmissionCut(
    capabilities: typeof narrow,
    usage: (maxOutput: number) => Usage,
    content = "{unfinished",
) {
    const f = await longDocumentFixture(2, 1000, capabilities);
    const [first, second] = f.input.changes;
    assert(first && second);
    const limits: number[] = [];
    let cut = false;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        // Only examination requests count; the mission's own generations are outside this contract.
        if (!String(init?.body).includes('"documentary_control"'))
            return new Response("Unavailable", { status: 400 });
        const wire = JSON.parse(String(init?.body));
        limits.push(wire.max_tokens ?? wire.max_completion_tokens);
        if (!cut) return supportedReply(init);
        cut = false;
        return cutReply(content, usage(limits.at(-1) ?? 0));
    });
    const settled = async (
        dispatched: Awaited<ReturnType<typeof f.submit>>,
    ) => {
        if (dispatched.kind !== "waiting") return dispatched;
        await f.t.finishAllScheduledFunctions(
            () => vi.advanceTimersByTime(10),
            10000,
        );
        const requests = await f.t.run((ctx) =>
            ctx.db.query("agentOperationRequests").collect(),
        );
        return requests.at(-1)?.outcome;
    };
    expect(await settled(await f.submit([first]))).toMatchObject({
        kind: "success",
    });
    const accepted = await f.retained();
    assert(accepted.taskId);
    cut = true;
    const outcome = await settled(await f.submit([second]));
    return { f, second, limits, accepted, outcome, settled };
}

test.each([
    [
        "the granted room, which the window had reduced",
        narrow,
        (maxOutput: number) => ({
            prompt_tokens: narrow.contextWindow - maxOutput,
            completion_tokens: maxOutput,
        }),
        "{unfinished",
    ],
    [
        "the granted room on reasoning alone, with no visible reply",
        narrow,
        (maxOutput: number) => ({
            prompt_tokens: narrow.contextWindow - maxOutput,
            completion_tokens: maxOutput,
        }),
        "",
    ],
    [
        "the room the window really left, below the maximum requested",
        wide,
        () => ({ prompt_tokens: 130000, completion_tokens: 1072 }),
        "{unfinished",
    ],
] as const)(
    "a reply cut after using %s is not requested again",
    async (_room, capabilities, usage, content) => {
        const { f, second, limits, accepted, outcome, settled } =
            await secondSubmissionCut(capabilities, usage, content);

        expect(outcome).toMatchObject({
            kind: "unavailable",
            code: "documentary_examination_capacity",
        });
        expect(limits).toHaveLength(2);
        const after = await f.retained();
        expect(after.taskId).toBe(accepted.taskId);
        expect(after.output?.contributions).toHaveLength(1);
        expect(after.calls.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "invalid_output",
            retryable: false,
        });
        const run = await f.t.run((ctx) => ctx.db.get(f.runId));
        expect(run?.sourcePreparationBudget).toMatchObject({
            work: 1,
            incidents: 1,
            reserved: 0,
            dispatches: 2,
        });

        expect(await settled(await f.submit([second], 1))).toMatchObject({
            code: "documentary_examination_capacity",
        });
        expect(limits).toHaveLength(2);
    },
    60_000,
);

test.each([
    [
        "it stopped far short of the room the window left",
        narrow,
        () => ({ prompt_tokens: 10, completion_tokens: 10 }),
    ],
    [
        "it used the model's whole output maximum in an ample window",
        wide,
        (maxOutput: number) => ({
            prompt_tokens: 10,
            completion_tokens: maxOutput,
        }),
    ],
] as const)(
    "a cut reply is requested once more when %s",
    async (_why, capabilities, usage) => {
        const { f, limits, outcome } = await secondSubmissionCut(
            capabilities,
            usage,
        );

        expect(outcome).toMatchObject({ kind: "success" });
        expect(limits).toHaveLength(3);
        expect((await f.retained()).output?.contributions).toHaveLength(2);
    },
    60_000,
);

test("a worker that loses its acknowledgement after a capacity cut is woken without paying again", async () => {
    const f = await longDocumentFixture(1, 1000, narrow);
    let calls = 0;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        calls++;
        const wire = JSON.parse(String(init?.body));
        const maxOutput = wire.max_tokens ?? wire.max_completion_tokens;
        return cutReply("{unfinished", {
            prompt_tokens: narrow.contextWindow - maxOutput,
            completion_tokens: maxOutput,
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "interrupted-capacity-cut",
            input: f.input,
        },
    );
    const args = { requestId, expectedGeneration: 4 };
    await dispatchFixtureOperation(f.t, args);
    const execute = await registeredSourcesWorker();
    let lost = false;
    await f.t.action((ctx) =>
        execute._handler(
            {
                ...ctx,
                async runMutation(reference, ...mutationArgs) {
                    const committed = await ctx.runMutation(
                        reference,
                        ...mutationArgs,
                    );
                    if (
                        !lost &&
                        getFunctionName(reference) ===
                            "execution/invocationLifecycle:finishOneShot"
                    ) {
                        lost = true;
                        throw new Error("Response lost after commit");
                    }
                    return committed;
                },
            },
            { ...args, epoch: 1 },
        ),
    );
    expect(lost).toBe(true);
    await f.t.mutation(internal.execution.operations.wakeStructuredExecution, {
        ...args,
        epoch: 1,
    });

    const request = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(request?.outcome).toMatchObject({
        kind: "unavailable",
        code: "documentary_examination_capacity",
    });
    expect(request?.scheduledExecution?.phase).not.toBe("queued");
    expect(calls).toBe(1);
}, 60_000);
