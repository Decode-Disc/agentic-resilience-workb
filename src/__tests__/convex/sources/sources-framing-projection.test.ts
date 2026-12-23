import { readResearchContext } from "@convex/domain/researchContext";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test("the fixed unresolved_event brief preserves candidate membership", async () => {
    const f = await seedCapturedSources();
    const question = {
        id: "rights",
        shortLabel: "Rights",
        text: "Does the service withdrawal change approval rights?",
        rationale: "Identify buyer control.",
        candidateIds: ["withdrawal", "renewal"],
    };
    const scope = "Examine buyer approval.";
    const uncertainty =
        'The request mentions "recent news". It could refer to the service withdrawal or the renewal. The analyst has not chosen.';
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
                kind: "unresolved_event",
                activityExcerpt: scope,
                eventPhrase: "recent news",
                candidates: [
                    {
                        id: "withdrawal",
                        label: "the service withdrawal",
                        references: ["adopted-passage"],
                    },
                    {
                        id: "renewal",
                        label: "the renewal",
                        references: ["other-passage"],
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
            [
                scope,
                uncertainty,
                "Framed questions:",
                `Only for the service withdrawal or the renewal: ${question.text}`,
            ].join("\n"),
        );
        const definition = getAgentDefinition("sources_v1");
        const facts = await definition.context(ctx, mission, run);
        assert(facts.kind === "ready");
        const { rationale, ...withoutRationale } = question;
        void rationale;
        expect(facts.context.framing).toMatchObject({ uncertainty });
        expect(
            (facts.context.framing as { questions: unknown[] }).questions,
        ).toEqual([withoutRationale]);
    });
});
