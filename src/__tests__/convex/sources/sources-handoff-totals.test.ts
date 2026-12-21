import { internal } from "@convex/_generated/api";
import { reconstructQualification } from "@convex/domain/sources";
import { readWorkbenchFacts } from "@convex/domain/workbenchContext";
import { assert, expect, test } from "vitest";
import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import {
    cloneFixtureCapture,
    gapDeclaration,
    readSourcesHandoff,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";

/**
 * Two controlled documents whose contributions serve overlapping needs:
 * per document 3 and 2, per need 2 / 4 / 2 (sum 8, largest 4), 5 distinct.
 */
const documents = [
    [["need-a", "need-b"], ["need-b"], ["need-c"]],
    [["need-a", "need-b", "need-c"], ["need-b"]],
];

test("the Sources handoff and the served state state the distinct document and contribution totals of the prepared material", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const contentHash = (await ctx.db.get(f.captureId))?.contentHash;
        assert(preparation?.sourcesMission && contentHash);
        const { _id: _p, _creationTime: _pt, ...passageValue } = f.passage;
        const data = {
            ...preparation.sourcesMission,
            needs: ["need-a", "need-b", "need-c"].map((id, i) => ({
                id,
                version: 1,
                information: `Documentary need ${id}`,
                questionIds: [],
                commonContext: i === 0,
            })),
        };
        for (const [index, needIdsByContribution] of documents.entries()) {
            const { sourceId, captureId } =
                index === 0
                    ? f
                    : await cloneFixtureCapture(ctx, f, `totals-${index}`);
            if (index !== 0) {
                data.captureIds.push(captureId);
                await ctx.db.insert("sourceSearchPassages", {
                    ...passageValue,
                    sourceId,
                    captureId,
                });
            }
            const contributions = reconstructQualification(
                {
                    sourceId,
                    captureId,
                    expectedTaskId: null,
                    changes: needIdsByContribution.map((needIds, j) => ({
                        contribution: {
                            needIds,
                            statement: `Document ${index} context ${j}`,
                            period: "2026",
                            modality: "reported",
                            attribution: "publisher",
                            kind: "context" as const,
                            evidence: [
                                {
                                    captureId,
                                    passageOrder: f.passage.order,
                                    quotation: f.passage.quotation,
                                },
                            ],
                        },
                    })),
                },
                null,
                data,
                `totals-qualification-${index}`,
            );
            const base = {
                runId: f.runId,
                corpusRevisionId: f.corpusRevisionId,
                sourceId,
                executionMode: "live" as const,
                schemaVersion: "fixture",
                adapterVersion: "fixture",
                createdAt: 1,
            };
            const controlTaskId = await ctx.db.insert("aiTaskResults", {
                ...base,
                inputHash: `totals-control-${index}`,
                taskType: "documentary_control",
                output: {
                    kind: "documentary_control",
                    preparationId: f.preparationId,
                    evidence: contributions.flatMap((c) => c.evidence),
                    inputHash: `totals-control-${index}`,
                    examination: {
                        state: "examined",
                        contractVersion: 3,
                        control: {
                            findings: Object.fromEntries(
                                contributions.map((c) => [
                                    c.id,
                                    {
                                        conclusion: "supported" as const,
                                        permittedUse: "context_only" as const,
                                        diagnostic:
                                            "Controlled contextual contribution.",
                                        needs: Object.fromEntries(
                                            c.needIds.map((needId) => [
                                                needId,
                                                "context_only" as const,
                                            ]),
                                        ),
                                    },
                                ]),
                            ),
                            restrictions: [],
                        },
                    },
                },
            });
            data.qualifications.push(
                await ctx.db.insert("aiTaskResults", {
                    ...base,
                    inputHash: `totals-qualification-${index}`,
                    taskType: "documentary_qualification",
                    output: {
                        kind: "documentary_qualification",
                        preparationId: f.preparationId,
                        captureId,
                        contentHash,
                        version: 1,
                        contributions,
                        controlTaskId,
                    },
                }),
            );
        }
        await ctx.db.patch(f.preparationId, { sourcesMission: data });
    });
    const invocation = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "sources-handoff-totals",
        provenance: "simulation",
    });
    assert(invocation.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: invocation.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: ["need-a", "need-b", "need-c"].map((needId) => ({
                    needId,
                    gap: gapDeclaration(),
                    unperformed: [],
                    readRequestIds: [f.readRequestId],
                })),
            },
        }),
    ).toMatchObject({ kind: "completed" });
    await f.t.mutation(internal.sourcesMission.finish, {
        preparationId: f.preparationId,
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    const handoff = await readSourcesHandoff(f.t, f.runId);
    expect(
        handoff.material.needs.map(
            (need: { contributions: unknown[] }) => need.contributions.length,
        ),
    ).toEqual([2, 4, 2]);
    expect(handoff).toMatchObject({ documentCount: 2, contributionCount: 5 });
    const facts = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        return readWorkbenchFacts(ctx, run);
    });
    assert(facts.kind === "ready");
    expect(facts.context).toMatchObject({
        documentaryPreparation: {
            result: { documentCount: 2, contributionCount: 5 },
        },
    });
});
