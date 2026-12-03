import { uncertaintySentence } from "@convex/domain/framingCondition";
import { readResearchContext } from "@convex/domain/researchContext";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedWorkbench } from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

const scope = "Claims coordination after the October 2026 acquisition.";
const hypothesis = "The analyst means the October 15, 2026 announcement.";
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

async function brief(secondText: string) {
    const { t, runId } = await seedWorkbench(
        false,
        undefined,
        60000,
        "Investigate the workflow.",
        undefined,
        14,
    );
    return t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        assert(run?.currentFramingRevisionId);
        const revision = await ctx.db.get(run.currentFramingRevisionId);
        assert(revision);
        await ctx.db.patch(revision._id, {
            content: {
                scope,
                questions: [q1, { ...q2, text: secondText }],
            },
            eventBasis: {
                kind: "open",
                activityExcerpt: scope,
                conditions: [
                    {
                        questionId: "q2",
                        hypothesis,
                        basis: { kind: "public", references: ["passage-a"] },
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
}

test("the documentary brief renders a structured condition once", async () => {
    const { researchAngle } = await brief("Could insurers bypass review?");
    assert(researchAngle);
    expect(researchAngle).toContain("Research questions:");
    expect(researchAngle).toContain("Who controls coordination?");
    expect(researchAngle).toContain(
        `If ${hypothesis}, Could insurers bypass review?`,
    );
    expect(researchAngle.split(`If ${hypothesis},`).length - 1).toBe(1);
});

test("the documentary brief keeps a historical prefixed question unchanged", async () => {
    const prefixed = `If ${hypothesis}, Could insurers bypass review?`;
    const { researchAngle } = await brief(prefixed);
    assert(researchAngle);
    expect(researchAngle).toContain(prefixed);
    expect(researchAngle.split(`If ${hypothesis},`).length - 1).toBe(1);
    expect(researchAngle).not.toContain(`If ${hypothesis}, If ${hypothesis}`);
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
                kind: "open",
                activityExcerpt: scope,
                eventPhrase: "the news",
                candidates: labels.map((label) => ({
                    id: label,
                    label,
                    references: [],
                    questionIds: [],
                })),
            },
            "analyst",
        ),
    ).toBe(expected);
});
