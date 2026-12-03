import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { readResearchContext } from "@convex/domain/researchContext";
import { assert, expect, test, vi, afterEach } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test("the fixed brief and both Sources versions keep the candidate question, and Sources 10 omits its rationale", async () => {
    const f = await seedCapturedSources();
    const question = {
        id: "rights",
        shortLabel: "Rights",
        text: "Does the service withdrawal change approval rights?",
        rationale: "Identify buyer control.",
    };
    const scope = "Examine buyer approval.";
    const uncertainty =
        'The request mentions "recent news". It could refer to the service withdrawal. The analyst has not chosen.';
    await f.t.run(async (ctx) => {
        const revisionId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 4,
            origin: "workbench",
            createdAt: 1,
            requestKey: "candidate-projection",
            contentHash: "fixture",
            content: { scope, questions: [question] },
            eventBasis: {
                kind: "open",
                activityExcerpt: scope,
                eventPhrase: "recent news",
                candidates: [
                    {
                        id: "withdrawal",
                        label: "the service withdrawal",
                        references: ["adopted-passage"],
                        questionIds: ["rights"],
                    },
                ],
            },
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            fixedFramingRevisionId: revisionId,
        });
        const run = await ctx.db.get(f.runId);
        const mission = await ctx.db.get(f.missionId);
        assert(run && mission);
        expect((await readResearchContext(ctx, run)).researchAngle).toBe(
            [scope, uncertainty, "Research questions:", question.text].join(
                "\n",
            ),
        );
        for (const version of [9, 10]) {
            const definition = getAgentDefinition("sources_v1", version);
            const facts = await definition.context(
                ctx,
                { ...mission, definitionVersion: version },
                run,
            );
            assert(facts.kind === "ready");
            const { rationale, ...withoutRationale } = question;
            expect(facts.context.framing).toMatchObject({ uncertainty });
            expect(
                (facts.context.framing as { questions: unknown[] }).questions,
            ).toEqual([
                {
                    ...withoutRationale,
                    ...(version === 9 ? { rationale } : {}),
                    candidateId: "withdrawal",
                },
            ]);
        }
    });
});
