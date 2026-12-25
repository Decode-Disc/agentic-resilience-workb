import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { dispatch } from "@convex/execution/operations";
import {
    retainedTextParts,
    stageRetainedText,
} from "@convex/execution/retainedText";
import { createPiRetainedOperations } from "@convex/integrations/piRetainedOperations";
import { createPiSlice } from "@convex/integrations/piSlice";
import { getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import {
    claimFixturePiLease,
    retainFixtureOutput,
    seedPiMission,
} from "@/__tests__/setup/pi-mission";
import { registeredHandler } from "@/__tests__/setup/process-death";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

type Fixture = Awaited<ReturnType<typeof seedPiMission>>;

/** A mission whose last invocation asked for one reading that has not run yet. */
async function operationsRound() {
    const f = await seedPiMission();
    const scope = { missionId: f.missionId, expectedGeneration: 4 };
    const context = await f.t.query(internal.execution.context.build, scope);
    assert(context.kind === "ready");
    const reference: string = JSON.parse(context.inputJson).domain
        .availableMaterials[0].readingReferences[0].reference;
    const piLease = await claimFixturePiLease(f.t, f.missionId, 4);
    const begun = await f.t.mutation(internal.execution.invocations.begin, {
        ...scope,
        piLease,
        taskKey: "settlement-round",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const response = {
        kind: "operations" as const,
        requests: [
            {
                callId: "reading",
                name: "read_in_context",
                inputJson: JSON.stringify({ reference }),
            },
        ],
        workingNotes: "",
    };
    const invocationArgs = {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
    };
    await retainFixtureOutput(f.t, {
        ...invocationArgs,
        responseJson: JSON.stringify(response),
    });
    await f.t.mutation(internal.execution.invocations.finish, {
        ...invocationArgs,
        response,
    });
    return { ...f, scope, piLease, invocationId: begun.invocationId, response };
}

/** Settles as the worker does, returning the names of the backend calls it made. */
async function settle(
    f: Fixture & {
        scope: { missionId: Id<"agentMissions">; expectedGeneration: number };
        piLease: Awaited<ReturnType<typeof claimFixturePiLease>>;
    },
) {
    const calls: string[] = [];
    await f.t.action(async (ctx) => {
        const observed =
            (run: ActionCtx["runQuery"]) =>
            (
                reference: Parameters<ActionCtx["runQuery"]>[0],
                ...args: unknown[]
            ) => {
                calls.push(getFunctionName(reference));
                return run(reference, ...(args as [never]));
            };
        await createPiRetainedOperations({
            ctx: {
                ...ctx,
                runQuery: observed(ctx.runQuery) as ActionCtx["runQuery"],
                runMutation: observed(
                    ctx.runMutation as ActionCtx["runQuery"],
                ) as ActionCtx["runMutation"],
                runAction: observed(
                    ctx.runAction as ActionCtx["runQuery"],
                ) as ActionCtx["runAction"],
            },
            args: f.scope,
            piLease: f.piLease,
            definition: getAgentDefinition("saved_material_inspection_v1"),
            slice: createPiSlice(),
        }).settle();
    });
    return calls;
}

const persisted = (f: Fixture & { invocationId: Id<"agentInvocations"> }) =>
    f.t.run(async (ctx) => ({
        mission: await ctx.db.get(f.missionId),
        invocation: await ctx.db.get(f.invocationId),
        requests: await ctx.db.query("agentOperationRequests").collect(),
        continuations: (
            await ctx.db.query("agentExecutionEvents").collect()
        ).filter((event) => event.kind === "continuation_ready"),
    }));

const settlement = getFunctionName(
    internal.execution.piControlReads.settlement,
);
const settleRound = getFunctionName(internal.execution.invocations.settle);

test("a pending operation is executed before the round is settled", async () => {
    const f = await operationsRound();

    const calls = await settle(f);

    const state = await persisted(f);
    expect(state.requests).toEqual([
        expect.objectContaining({ status: "completed" }),
    ]);
    expect(state.mission?.lastSettledInvocationId).toBe(f.invocationId);
    expect(state.mission?.status).toBe("ready");
    expect(calls).toEqual([
        settlement,
        getFunctionName(internal.execution.operations.dispatch),
        settlement,
        settleRound,
    ]);
});

test("a settled round is not written again", async () => {
    const f = await operationsRound();
    await settle(f);
    const once = await persisted(f);

    expect(await settle(f)).toEqual([settlement]);

    const twice = await persisted(f);
    expect(twice.continuations).toHaveLength(1);
    expect(twice.mission).toEqual(once.mission);
});

test("an invocation of an earlier generation is not settled", async () => {
    const f = await operationsRound();
    await settle(f);
    await f.t.run((ctx) => ctx.db.patch(f.invocationId, { generation: 3 }));
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { lastSettledInvocationId: undefined }),
    );

    await expect(settle(f)).rejects.toThrow("invocation_unavailable");

    expect(
        (await persisted(f)).mission?.lastSettledInvocationId,
    ).toBeUndefined();
});

test("an adopted response kept as a text reference is settled", async () => {
    const f = await operationsRound();
    await settle(f);
    const { manifest, parts } = retainedTextParts(JSON.stringify(f.response));
    let textId: Id<"retainedTexts"> | undefined;
    for (const [index, content] of parts.entries())
        textId = await f.t.run((ctx) =>
            stageRetainedText(
                ctx,
                `${f.invocationId}:response:${manifest.contentHash}`,
                { ...manifest, index, content },
            ),
        );
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.invocationId, {
            outputJson: undefined,
            outputTextId: textId,
        });
        await ctx.db.patch(f.missionId, {
            lastSettledInvocationId: undefined,
        });
    });

    await settle(f);

    expect((await persisted(f)).mission?.lastSettledInvocationId).toBe(
        f.invocationId,
    );
});

/** Observes the calls inside the registered dispatch action. */
function observeDispatch(
    after: (name: string, ctx: ActionCtx) => Promise<void> = async () => {},
) {
    const calls: string[] = [];
    const registered = registeredHandler(dispatch);
    const handler = registered._handler;
    vi.spyOn(registered, "_handler").mockImplementationOnce((ctx, args) => {
        const observed =
            (run: ActionCtx["runQuery"]) =>
            async (
                reference: Parameters<ActionCtx["runQuery"]>[0],
                ...rest: unknown[]
            ) => {
                const name = getFunctionName(reference);
                calls.push(name);
                const result = await run(reference, ...(rest as [never]));
                await after(name, ctx);
                return result;
            };
        return handler(
            {
                ...ctx,
                runQuery: observed(ctx.runQuery) as ActionCtx["runQuery"],
                runMutation: observed(
                    ctx.runMutation as ActionCtx["runQuery"],
                ) as ActionCtx["runMutation"],
            },
            args,
        );
    });
    return calls;
}

const claim = getFunctionName(internal.execution.operations.claim);
const recordResult = getFunctionName(
    internal.execution.operations.recordResult,
);

test("dispatch runs the callback from what its claim returned", async () => {
    const f = await operationsRound();
    const [request] = (await persisted(f)).requests;
    assert(request);
    const calls = observeDispatch();

    const outcome = await f.t.action(internal.execution.operations.dispatch, {
        requestId: request._id,
        expectedGeneration: 4,
        piLease: f.piLease,
    });

    expect(outcome.kind).toBe("success");
    // The callback's own reads stay; execution itself no longer rereads the mission.
    expect(calls.filter((name) => name.startsWith("execution/"))).toEqual([
        claim,
        recordResult,
    ]);
});

test("a mission cancelled between claim and callback adopts no effect", async () => {
    const f = await operationsRound();
    const [request] = (await persisted(f)).requests;
    assert(request);
    observeDispatch(async (name) => {
        if (name !== claim) return;
        await f.t.run((ctx) =>
            ctx.db.patch(f.missionId, { status: "cancelled" }),
        );
    });

    const outcome = await f.t.action(internal.execution.operations.dispatch, {
        requestId: request._id,
        expectedGeneration: 4,
        piLease: f.piLease,
    });

    expect(outcome.kind).toBe("refused");
    const state = await persisted(f);
    expect(state.requests[0]?.adoptedAt).toBeUndefined();
    expect(state.mission?.progressKeys).toEqual([]);
});
