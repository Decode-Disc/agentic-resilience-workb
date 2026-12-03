import { api } from "@convex/_generated/api";
import { assert, expect, test, vi } from "vitest";
import { seedWorkbench } from "@/__tests__/setup/workbench";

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
            const run = await ctx.db.get(runId);
            assert(run?.currentFramingRevisionId);
            const revision = await ctx.db.get(run.currentFramingRevisionId);
            assert(revision);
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
            const run = await ctx.db.get(runId);
            assert(run?.currentFramingRevisionId);
            const draft = await ctx.db.get(run.currentFramingRevisionId);
            assert(draft);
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
            });
        await choose(base.revision, "launch");
        await expect(choose(base.revision, "agreement")).rejects.toThrow();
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
