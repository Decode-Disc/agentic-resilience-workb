import { api, internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import { assert, expect, test } from "vitest";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { seedWorkbench } from "@/__tests__/setup/workbench";

const question = {
    id: "control",
    shortLabel: "Control",
    text: "Who controls customer billing?",
    rationale: "Locate the decision authority.",
};
const orderingProgram = { scope: "Customer ordering", questions: [question] };
const billingProgram = { scope: "Customer billing", questions: [question] };

type EventBasis = Doc<"framingRevisions">["eventBasis"];

/** An established program with the given event basis, open to analyst edits and agent saves. */
async function setupSavedProgram(
    basisFor?: (messageId: Doc<"agentMessageDeliveries">["_id"]) => EventBasis,
) {
    const { t, client, runId } = await seedWorkbench(true);
    const turn = await t.mutation(internal.execution.conversations.startTurn, {
        runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        simulation: true,
    });
    assert(turn);
    const messageId = await t.run(async (ctx) => {
        const message = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", turn.turnId))
            .first();
        const run = await ctx.db.get(runId);
        assert(message && run?.currentFramingRevisionId);
        await ctx.db.patch(run.currentFramingRevisionId, {
            content: orderingProgram,
            eventBasis: basisFor?.(message._id),
        });
        return message._id;
    });
    const program = async () => {
        const saved = await client.query(api.framing.get, { runId });
        assert(saved);
        return saved;
    };
    return {
        program,
        analystSave: async (content: typeof orderingProgram) => {
            const { revision } = await program();
            await client.mutation(api.framing.save, {
                runId,
                expectedRevision: revision,
                requestKey: `analyst-${revision}`,
                content,
            });
        },
        agentSave: async (
            content: typeof orderingProgram,
            eventBasis: { kind: "none" | "saved" } = { kind: "saved" },
        ) => {
            const requestId = await t.mutation(
                internal.execution.operations.enqueue,
                {
                    missionId: turn.missionId,
                    expectedGeneration: 1,
                    cause: crypto.randomUUID(),
                    input: {
                        kind: "adjust_framing",
                        messageId,
                        expectedRevision: (await program()).revision,
                        content,
                        eventBasis,
                    },
                },
            );
            return dispatchFixtureOperation(t, {
                requestId,
                expectedGeneration: 1,
            });
        },
        /** The framing part of the context the agent receives. */
        framingState: async () => {
            const context = await t.query(internal.execution.context.build, {
                missionId: turn.missionId,
                expectedGeneration: 1,
            });
            assert(context.kind === "ready", JSON.stringify(context));
            return JSON.parse(context.inputJson).domain.framing;
        },
    };
}

const reworded = {
    ...billingProgram,
    questions: [{ ...question, rationale: "Locate who approves invoices." }],
};

const extended = {
    ...reworded,
    questions: [
        ...reworded.questions,
        { ...question, id: "switching", text: "What must customers rebuild?" },
    ],
};

test("a program without an event stays without one when the analyst changes the scope", async () => {
    const f = await setupSavedProgram(() => ({ kind: "none" }));
    await f.analystSave(billingProgram);

    const state = await f.framingState();
    expect(state.eventBasis).toEqual({ kind: "none" });
    expect(state).not.toHaveProperty("eventBasisNotice");

    expect(await f.agentSave(reworded)).toMatchObject({ kind: "success" });
    expect(await f.program()).toMatchObject({
        content: reworded,
        eventBasis: { kind: "none" },
    });
});

test("a Research partner scope change still requires its own event basis", async () => {
    const f = await setupSavedProgram(() => ({ kind: "none" }));
    expect(await f.agentSave(billingProgram)).toMatchObject({
        kind: "refused",
    });
    expect((await f.program()).content).toEqual(orderingProgram);
});

const savedEvents: {
    kind: string;
    basis: (messageId: Doc<"agentMessageDeliveries">["_id"]) => EventBasis;
    named: string;
}[] = [
    {
        kind: "public",
        basis: () => ({
            kind: "public",
            label: "Withdrawal of dispatch",
            references: [],
        }),
        named: 'recorded: "Withdrawal of dispatch".',
    },
    {
        kind: "analyst",
        basis: (messageId) => ({
            kind: "analyst",
            excerpt: "the dispatch withdrawal",
            messageId,
        }),
        named: 'recorded: "the dispatch withdrawal".',
    },
    {
        kind: "unresolved",
        basis: () => ({
            kind: "unresolved_event",
            activityExcerpt: "Customer ordering",
            eventPhrase: "the recent news",
            candidates: ["Price increase", "Partner opening"].map((label) => ({
                id: label,
                label,
                references: [],
            })),
        }),
        named: 'recorded: "the recent news", which could refer to Price increase or Partner opening.',
    },
];

test.each(
    savedEvents,
)("a save that keeps the $kind event records it unchanged with the revised questions", async ({
    basis,
}) => {
    const f = await setupSavedProgram(basis);
    const before = (await f.program()).eventBasis;
    // No saved question names a candidate, so the revised ones do not have to.
    const revised = { ...extended, scope: orderingProgram.scope };

    expect(await f.agentSave(revised)).toMatchObject({ kind: "success" });
    expect(await f.program()).toMatchObject({
        content: revised,
        eventBasis: before,
    });
});

test.each(
    savedEvents,
)("a save cannot keep the $kind event under another scope", async ({
    basis,
}) => {
    const f = await setupSavedProgram(basis);
    expect(await f.agentSave(billingProgram)).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_required",
    });
    expect((await f.program()).content).toEqual(orderingProgram);
});

test("a first program has no event to keep", async () => {
    const f = await setupSavedProgram();
    expect(await f.agentSave(extended)).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        issues: [expect.objectContaining({ path: "eventBasis.kind" })],
    });
    expect((await f.program()).content).toEqual(orderingProgram);
});

test.each(
    savedEvents,
)("an analyst scope change asks the agent to judge the $kind event again", async ({
    basis,
    named,
}) => {
    const f = await setupSavedProgram(basis);
    expect(await f.framingState()).not.toHaveProperty("eventBasisNotice");
    await f.analystSave(billingProgram);
    // A later edit that leaves the scope alone does not answer the question.
    await f.analystSave(reworded);

    const state = await f.framingState();
    expect(state).not.toHaveProperty("eventBasis");
    expect(state.eventBasisNotice).toContain(named);

    expect(await f.agentSave(extended)).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
    });
    expect((await f.program()).content).toEqual(reworded);

    expect(await f.agentSave(extended, { kind: "none" })).toMatchObject({
        kind: "success",
    });
    expect((await f.program()).content).toEqual(extended);
    expect(await f.framingState()).not.toHaveProperty("eventBasisNotice");
});

test("a program that never recorded an event basis names no earlier event", async () => {
    const f = await setupSavedProgram();
    await f.analystSave(billingProgram);
    expect(await f.framingState()).not.toHaveProperty("eventBasisNotice");
});
