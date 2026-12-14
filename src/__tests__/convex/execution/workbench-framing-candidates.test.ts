import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { assert, expect, test, vi } from "vitest";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { activateSourcesMission } from "@/__tests__/setup/sources-mission";
import { seedWorkbench } from "@/__tests__/setup/workbench";

async function currentRevision(ctx: MutationCtx, runId: Id<"researchRuns">) {
    const run = await ctx.db.get(runId);
    assert(run?.currentFramingRevisionId);
    const revision = await ctx.db.get(run.currentFramingRevisionId);
    assert(revision);
    return revision;
}

test("a framing edit detaches only the changed question from a saved candidate", async () => {
    try {
        const { t, client, runId } = await seedWorkbench();
        const scope = "Investigate the latest announcement.";
        const questions = ["control", "switching"].map((id) => ({
            id,
            shortLabel: id,
            text: `What determines ${id}?`,
            rationale: "Identify buyer exposure.",
        }));
        const candidate = {
            id: "launch",
            label: "Product launch",
            references: ["passage-a"],
            questionIds: ["control", "switching"],
        };
        const basis = {
            kind: "open" as const,
            activityExcerpt: scope,
            eventPhrase: "latest announcement",
            candidates: [candidate],
        };
        const revision = await t.run(async (ctx) => {
            const revision = await currentRevision(ctx, runId);
            await ctx.db.patch(revision._id, {
                content: { scope, questions },
                eventBasis: basis,
            });
            return revision.revision;
        });
        await client.mutation(api.framing.save, {
            runId,
            expectedRevision: revision,
            requestKey: "candidate-edit",
            content: {
                scope,
                questions: questions.map((q) =>
                    q.id === "control"
                        ? { ...q, text: "Who approves the purchase?" }
                        : q,
                ),
            },
        });
        const saved = await t.run(async (ctx) => {
            const run = await ctx.db.get(runId);
            assert(run?.currentFramingRevisionId);
            return ctx.db.get(run.currentFramingRevisionId);
        });
        expect(saved?.eventBasis).toEqual({
            ...basis,
            candidates: [{ ...candidate, questionIds: ["switching"] }],
        });
    } finally {
        vi.useRealTimers();
    }
});

test("choosing an event versions the analyst decision and Change restores the other reading", async () => {
    try {
        const { t, client, runId } = await seedWorkbench();
        const base = await t.run(async (ctx) => {
            const draft = await currentRevision(ctx, runId);
            const ids = ["common", "launch", "agreement"];
            await ctx.db.patch(draft._id, {
                content: {
                    scope: "Claims routing",
                    questions: ids.map((id) => ({
                        id,
                        shortLabel: id,
                        text: `Who controls ${id}?`,
                        rationale: "Assess control.",
                    })),
                },
                eventBasis: {
                    kind: "open",
                    activityExcerpt: "Claims routing",
                    eventPhrase: "latest change",
                    candidates: ids.slice(1).map((id) => ({
                        id,
                        label: id,
                        references: [],
                        questionIds: [id],
                    })),
                },
            });
            return draft;
        });
        const choose = (expectedRevision: number, candidateId: string) =>
            client.mutation(api.framing.chooseEvent, {
                runId,
                expectedRevision,
                candidateId,
                delivery: "queue",
                requestKey: `pick-${expectedRevision}`,
            });
        await choose(base.revision, "launch");
        expect(await choose(base.revision, "launch")).toBe(base.revision + 1);
        const queued = await t.run((ctx) =>
            ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_run_and_key", (q) =>
                    q
                        .eq("runId", runId)
                        .eq("requestKey", `pick-${base.revision}`),
                )
                .collect(),
        );
        expect(queued).toMatchObject([{ delivery: "queue", status: "queued" }]);
        await expect(choose(base.revision, "agreement")).rejects.toThrow();
        expect(
            await client.mutation(api.framing.chooseEvent, {
                runId,
                candidateId: "launch",
                expectedRevision: base.revision + 1,
                delivery: "queue",
                requestKey: "same-selection",
            }),
        ).toBe(base.revision + 1);
        await choose(base.revision + 1, "agreement");
        const revisions = await t.run((ctx) =>
            ctx.db
                .query("framingRevisions")
                .withIndex("by_run_and_revision", (q) => q.eq("runId", runId))
                .collect(),
        );
        const decisions = revisions.slice(-2);
        expect(
            decisions.map((d) => d.content.questions.map((q) => q.id)),
        ).toEqual([
            ["common", "launch"],
            ["common", "agreement"],
        ]);
        expect(decisions.map((d) => d.eventChoice?.candidateId)).toEqual([
            "launch",
            "agreement",
        ]);
        expect(decisions[1]?.eventChoice?.baseRevisionId).toBe(
            decisions[0]?._id,
        );
        expect(decisions[0]?.eventChoice?.visitorId).toBeTruthy();
        const latest = decisions.at(-1);
        assert(latest);
        await client.mutation(api.framing.save, {
            runId,
            expectedRevision: latest.revision,
            requestKey: "edit-after-choice",
            content: { ...latest.content, scope: "Insurer claims routing" },
        });
        const edited = await client.query(api.framing.get, { runId });
        expect(edited?.eventChoice).toEqual(latest.eventChoice);
        await expect(
            client.mutation(api.framing.save, {
                runId,
                expectedRevision: latest.revision + 1,
                requestKey: "restore-without-choice",
                content: {
                    ...latest.content,
                    questions: [
                        ...latest.content.questions,
                        {
                            id: "launch",
                            shortLabel: "Launch",
                            text: "Can the insurer override the launch?",
                            rationale: "Locate control.",
                        },
                    ],
                },
            }),
        ).rejects.toThrow("framing_analyst_conflict");
    } finally {
        vi.useRealTimers();
    }
});

test("analyst edits preserve only unchanged question memberships and disregard supplied candidate IDs", async () => {
    try {
        const { t, client, runId } = await seedWorkbench();
        const scope = "Ordering";
        const question = (id: string) => ({
            id,
            text: id,
            shortLabel: id,
            rationale: "Study control.",
        });
        const questions = ["edited", "unchanged", "common"].map(question);
        const revision = await t.run(async (ctx) => {
            const draft = await currentRevision(ctx, runId);
            await ctx.db.patch(draft._id, {
                content: {
                    scope,
                    questions: questions.map((q) =>
                        q.id === "common"
                            ? q
                            : { ...q, candidateIds: ["a", "b"] },
                    ),
                },
                eventBasis: {
                    kind: "unresolved_event",
                    activityExcerpt: scope,
                    eventPhrase: "the change",
                    candidates: ["a", "b"].map((id) => ({
                        id,
                        label: id,
                        references: [],
                    })),
                },
            });
            return draft.revision;
        });
        const edit = {
            runId,
            expectedRevision: revision,
            requestKey: "membership-edit",
            content: {
                scope,
                questions: questions.map((q) => ({
                    ...q,
                    text: q.id === "edited" ? "Changed wording" : q.text,
                    candidateIds: ["forged"],
                })),
            },
        };
        await client.mutation(api.framing.save, edit);
        expect(await client.mutation(api.framing.save, edit)).toBe(
            revision + 1,
        );
        const saved = await client.query(api.framing.get, { runId });
        expect(saved?.content.questions.map((q) => q.candidateIds)).toEqual([
            undefined,
            ["a", "b"],
            undefined,
        ]);
    } finally {
        vi.useRealTimers();
    }
});

test("a steered choice supersedes an older message's event authority and links the clarified alternatives", async () => {
    const { t, client, runId } = await seedWorkbench(
        true,
        undefined,
        undefined,
        "Compare the launch.",
        undefined,
        null,
    );
    const turn = await t.mutation(internal.execution.conversations.startTurn, {
        runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        simulation: true,
    });
    assert(turn);
    const url = "https://example.org/event";
    const label = "launch at " + url + " — keep the research program unchanged";
    const original = await t.run(async (ctx) => {
        const draft = await currentRevision(ctx, runId);
        const content = {
            scope: "Compare the launch.",
            questions: [
                {
                    id: "q",
                    shortLabel: "Control",
                    text: "Who decides?",
                    rationale: "Check authority.",
                },
            ],
        };
        const excluded = {
            id: "decline-only",
            text: "Which buyers declined?",
            shortLabel: "Decline",
            rationale: "Identify buyers.",
        };
        await ctx.db.patch(draft._id, {
            content: {
                ...content,
                questions: [
                    ...content.questions,
                    { ...excluded, candidateIds: ["decline"] },
                ],
            },
            eventBasis: {
                kind: "unresolved_event",
                activityExcerpt: content.scope,
                eventPhrase: "launch",
                candidates: [
                    { id: "launch", label, references: [] },
                    { id: "decline", label: "decline", references: [] },
                ],
            },
        });
        const message = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", turn.turnId))
            .first();
        assert(message);
        return { draft, content, message, excluded };
    });
    await client.mutation(api.framing.chooseEvent, {
        runId,
        expectedRevision: original.draft.revision,
        candidateId: "launch",
        requestKey: "steered-choice",
        delivery: "steer",
        turnId: turn.turnId,
    });
    const choiceMessage = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_key", (q) =>
                q.eq("runId", runId).eq("requestKey", "steered-choice"),
            )
            .unique(),
    );
    assert(choiceMessage);
    const lot = await t.mutation(internal.execution.piControl.admittedInputs, {
        missionId: turn.missionId,
        expectedGeneration: 1,
    });
    expect(
        lot
            .flatMap((entry) => entry.messages)
            .find((m) => m.messageId === choiceMessage._id),
    ).toEqual({
        messageId: choiceMessage._id,
        text: "Use the event I selected in the research program.",
    });
    const read = await t.mutation(internal.execution.operations.enqueue, {
        missionId: turn.missionId,
        expectedGeneration: 1,
        cause: "selection-url",
        input: {
            kind: "read_public_context",
            messageId: choiceMessage._id,
            target: { kind: "supplied", url },
        },
    });
    expect(
        await dispatchFixtureOperation(t, {
            requestId: read,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "operation_not_allowed" });
    const clarify = async (
        message: typeof choiceMessage,
        restore = false,
        afterConfirmation = false,
    ) => {
        const requestId = await t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: turn.missionId,
                expectedGeneration: 1,
                cause:
                    String(message._id) +
                    String(restore) +
                    String(afterConfirmation),
                input: {
                    kind: "adjust_framing",
                    expectedRevision:
                        original.draft.revision + (afterConfirmation ? 2 : 1),
                    messageId: message._id,
                    content: restore
                        ? {
                              ...original.content,
                              questions: [
                                  ...original.content.questions,
                                  original.excluded,
                              ],
                          }
                        : original.content,
                    eventBasis:
                        afterConfirmation && restore
                            ? { kind: "none" }
                            : {
                                  kind: "analyst",
                                  excerpt:
                                      message._id === choiceMessage._id
                                          ? label
                                          : "launch",
                              },
                },
            },
        );
        return dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 1,
        });
    };
    expect(await clarify(original.message)).toMatchObject({
        kind: "refused",
        code: "framing_analyst_conflict",
    });
    expect(await clarify(choiceMessage, true)).toMatchObject({
        kind: "refused",
        code: "framing_analyst_conflict",
    });
    expect(await clarify(choiceMessage)).toMatchObject({ kind: "success" });
    expect(await clarify(choiceMessage, true, true)).toMatchObject({
        kind: "refused",
        code: "framing_analyst_conflict",
    });
    expect(await clarify(original.message, false, true)).toMatchObject({
        kind: "refused",
        code: "framing_analyst_conflict",
    });
    const saved = await client.query(api.framing.get, { runId });
    expect(saved?.eventChoice).toBeUndefined();
    expect(saved?.eventBasis).toMatchObject({
        kind: "analyst",
        clarifiedRevisionId: original.draft._id,
        messageId: choiceMessage._id,
    });
    assert(saved);
    await activateSourcesMission(t);
    await client.mutation(api.framing.startResearch, {
        runId,
        expectedRevision: saved.revision,
        requestKey: "launch-after-choice",
    });
    const forward = await t.mutation(internal.execution.operations.enqueue, {
        missionId: turn.missionId,
        expectedGeneration: 1,
        cause: "selection-forward",
        input: {
            kind: "transmit_source_request",
            messageId: choiceMessage._id,
            interpretedNeed: "Review this event",
            coverageRole: null,
        },
    });
    expect(
        await dispatchFixtureOperation(t, {
            requestId: forward,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ code: "instruction_not_authorized" });
    expect(
        await t.run((ctx) => ctx.db.query("workbenchInstructions").collect()),
    ).toHaveLength(0);
});

test("a queued choice stops blocked work and switching restores only newly eligible questions", async () => {
    try {
        const { t, client, runId } = await seedWorkbench(
            true,
            undefined,
            undefined,
            "Review claims",
            undefined,
            currentVersions.workbench_v1,
        );
        const startTurn = () =>
            t.mutation(internal.execution.conversations.startTurn, {
                runId,
                definitionId: "workbench_v1",
                scope: { kind: "workbench_v1" },
                simulation: true,
            });
        const active = await startTurn();
        assert(active);
        const question = (id: string, candidateIds?: string[]) => ({
            id,
            text: id,
            shortLabel: id,
            rationale: "Review control.",
            ...(candidateIds ? { candidateIds } : {}),
        });
        const original = await t.run(async (ctx) => {
            const draft = await currentRevision(ctx, runId);
            await ctx.db.patch(active.missionId, { status: "blocked" });
            await ctx.db.patch(draft._id, {
                content: {
                    scope: "Claims",
                    questions: [
                        question("common"),
                        question("shared", ["a", "b"]),
                        question("deleted", ["a", "b"]),
                        question("a", ["a"]),
                        question("b", ["b"]),
                    ],
                },
                eventBasis: {
                    kind: "unresolved_event",
                    activityExcerpt: "Claims",
                    eventPhrase: "claims",
                    candidates: ["a", "b", "c"].map((id) => ({
                        id,
                        label: id,
                        references: [],
                    })),
                },
            });
            return draft;
        });
        const choose = (candidateId: string, expectedRevision: number) =>
            client.mutation(api.framing.chooseEvent, {
                runId,
                candidateId,
                expectedRevision,
                requestKey: `select-${candidateId}`,
                delivery: "queue",
            });
        const admission = () =>
            t.run(async (ctx) => ({
                revision: (await currentRevision(ctx, runId)).revision,
                messages: (
                    await ctx.db.query("agentMessageDeliveries").collect()
                ).length,
                pumps: (
                    await ctx.db.system.query("_scheduled_functions").collect()
                ).filter(
                    (job) =>
                        job.name.includes("pumpWorkbench") &&
                        job.args[0]?.runId === runId,
                ).length,
            }));
        const before = await admission();
        await expect(
            client.mutation(api.framing.chooseEvent, {
                runId,
                candidateId: "a",
                expectedRevision: original.revision,
                requestKey: "select-a",
                delivery: "steer",
            }),
        ).rejects.toThrow(/active_turn_required/);
        expect(await admission()).toEqual(before);
        const revision = await choose("a", original.revision);
        expect(await choose("a", original.revision)).toBe(revision);
        expect(await admission()).toEqual({
            revision,
            messages: before.messages + 1,
            pumps: before.pumps + 1,
        });
        expect(await t.run((ctx) => ctx.db.get(active.turnId))).toMatchObject({
            status: "interrupted",
        });
        expect(
            await client.query(api.execution.conversations.get, { runId }),
        ).toMatchObject({
            activeTurn: null,
            queuePaused: false,
            queuedCount: 1,
        });
        await t.mutation(internal.execution.conversations.pumpWorkbench, {
            runId,
        });
        const followup = (
            await client.query(api.execution.conversations.get, { runId })
        )?.activeTurn;
        const followupMissionId = followup?.missionId;
        assert(followupMissionId);
        await t.run((ctx) =>
            ctx.db.patch(followupMissionId, { status: "blocked" }),
        );
        const selected = await client.query(api.framing.get, { runId });
        assert(selected);
        expect(selected.content.questions.map((q) => q.id)).toEqual([
            "common",
            "shared",
            "deleted",
            "a",
        ]);
        const edited = await client.mutation(api.framing.save, {
            runId,
            expectedRevision: revision,
            requestKey: "edit-questions",
            content: {
                scope: "Claims",
                questions: [
                    question("common"),
                    question("shared"),
                    question("added"),
                ].map((q) =>
                    q.id === "common"
                        ? { ...q, text: "Updated by analyst" }
                        : q,
                ),
            },
        });
        await choose("b", edited);
        const switched = await client.query(api.framing.get, { runId });
        expect(switched?.content.questions).toEqual([
            { ...question("common"), text: "Updated by analyst" },
            question("shared"),
            question("added"),
            question("b"),
        ]);
    } finally {
        vi.useRealTimers();
    }
});
