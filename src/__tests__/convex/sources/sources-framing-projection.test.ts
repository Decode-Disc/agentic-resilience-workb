import { readResearchContext } from "@convex/domain/researchContext";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test.each([
    "open",
    "unresolved_event",
] as const)("the fixed %s brief preserves candidate membership across Sources versions", async (kind) => {
    const f = await seedCapturedSources();
    const question = {
        id: "rights",
        shortLabel: "Rights",
        text: "Does the service withdrawal change approval rights?",
        rationale: "Identify buyer control.",
        ...(kind === "unresolved_event"
            ? { candidateIds: ["withdrawal", "renewal"] }
            : {}),
    };
    const scope = "Examine buyer approval.";
    const uncertainty =
        kind === "unresolved_event"
            ? 'The request mentions "recent news". It could refer to the service withdrawal or the renewal. The analyst has not chosen.'
            : 'The request mentions "recent news". It could refer to the service withdrawal. The analyst has not chosen.';
    await f.t.run(async (ctx) => {
        const revisionId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 4,
            origin: "workbench",
            createdAt: 1,
            requestKey: "candidate-projection",
            contentHash: "fixture",
            content: { scope, questions: [question] },
            eventBasis:
                kind === "open"
                    ? {
                          kind,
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
                      }
                    : {
                          kind,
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
                "Research questions:",
                kind === "unresolved_event"
                    ? `Only for the service withdrawal or the renewal: ${question.text}`
                    : question.text,
            ].join("\n"),
        );
        for (const version of [9, 10, 11]) {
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
                    ...(kind === "open" ? { candidateId: "withdrawal" } : {}),
                },
            ]);
        }
    });
});
