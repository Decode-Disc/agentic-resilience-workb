import { uncertaintySentence } from "@convex/domain/framingCondition";
import { readResearchContext } from "@convex/domain/researchContext";
import { assert, expect, test } from "vitest";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";

restoreTestGlobalsAfterEach();

const scope = "Claims coordination after the October 2026 acquisition.";
const questions = [
    {
        id: "q1",
        shortLabel: "Coordination",
        text: "Who controls coordination?",
        rationale: "Identify workflow authority.",
    },
    {
        id: "q2",
        shortLabel: "Bypass",
        text: "Could insurers bypass review?",
        rationale: "Test substitution.",
    },
];

const q1 = questions[0]!;
const q2 = questions[1]!;

test("the documentary brief carries each framed question once, labelling only candidate-specific ones", async () => {
    const { t, runId } = await seedWorkbench(
        false,
        undefined,
        60000,
        "Investigate the workflow.",
        undefined,
        14,
    );
    const { researchAngle } = await t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        assert(run?.currentFramingRevisionId);
        const revision = await ctx.db.get(run.currentFramingRevisionId);
        assert(revision);
        await ctx.db.patch(revision._id, {
            content: {
                scope,
                questions: [q1, { ...q2, candidateIds: ["acquisition"] }],
            },
            eventBasis: {
                kind: "unresolved_event",
                activityExcerpt: scope,
                eventPhrase: "the news",
                candidates: [
                    {
                        id: "acquisition",
                        label: "the acquisition",
                        references: ["passage-a"],
                    },
                ],
            },
        });
        await ctx.db.patch(runId, {
            startMode: "framed",
            fixedFramingRevisionId: revision._id,
        });
        const updated = await ctx.db.get(runId);
        assert(updated);
        return readResearchContext(ctx, updated);
    });
    assert(researchAngle);
    const lines = researchAngle.split("\n");
    expect(lines.slice(lines.indexOf("Framed questions:") + 1)).toEqual([
        q1.text,
        `Only for the acquisition: ${q2.text}`,
    ]);
});

test.each([
    [
        [],
        'Your request mentions "the news". Workbench has not identified which event it refers to.',
    ],
    [
        ["A"],
        'Your request mentions "the news". It could refer to A. Until you confirm, the program keeps the event open.',
    ],
    [
        ["A", "B"],
        'Your request mentions "the news". It could refer to A or B. Until you choose, the program covers both.',
    ],
    [
        ["A", "B", "C"],
        'Your request mentions "the news". It could refer to A, B, or C. Until you choose, the program covers all of them.',
    ],
] as [
    string[],
    string,
][])("renders the analyst's saved candidate list %j", (labels, expected) => {
    expect(
        uncertaintySentence(
            {
                kind: "unresolved_event",
                activityExcerpt: scope,
                eventPhrase: "the news",
                candidates: labels.map((label) => ({
                    id: label,
                    label,
                    references: [],
                })),
            },
            "analyst",
        ),
    ).toBe(expected);
});
