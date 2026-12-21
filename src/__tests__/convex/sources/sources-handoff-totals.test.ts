import { api, internal } from "@convex/_generated/api";
import {
    completeSources,
    reconstructQualification,
} from "@convex/domain/sources";
import { readWorkbenchFacts } from "@convex/domain/workbenchContext";
import { assert, expect, test } from "vitest";
import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import {
    cloneFixtureCapture,
    gapDeclaration,
    readSourcesHandoff,
    rejectFixtureSource,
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

test("the Research partner context carries the same unread search results as the Sources overview", async () => {
    const f = await seedCapturedSources();
    const seeded = await f.t.run(async (ctx) => {
        const addSource = (canonicalUrl: string, title: string) =>
            ctx.db.insert("sources", {
                dateEvidence: [],
                runId: f.runId,
                canonicalUrl,
                title,
                origin: "exa",
                category: "official_product",
                createdAt: 2,
            });
        const unreadId = await addSource(
            "https://example.com/aa-unread",
            "Unread interim report",
        );
        await ctx.db.patch(unreadId, {
            secForm: "10-K",
            dateEvidence: [
                {
                    kind: "filing",
                    value: "2026-05-07",
                    precision: "day",
                    origin: {
                        kind: "sec_field",
                        label: "filingDate",
                        raw: "2026-05-07",
                    },
                },
            ],
        });
        const excludedId = await addSource(
            "https://example.com/bb-excluded",
            "Excluded document",
        );
        const unreadWithoutOriginId = await addSource(
            "https://example.com/cc-before-preparation",
            "Found before this preparation",
        );
        await cloneFixtureCapture(ctx, f, "context-captured-not-retained");
        return { unreadId, excludedId, unreadWithoutOriginId };
    });
    // Excluded with no qualification: only the dossier decision row records the analyst's choice.
    await rejectFixtureSource(
        { ...f, sourceId: seeded.excludedId },
        "exclude-context",
    );
    const readFacts = () =>
        f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            assert(run);
            return readWorkbenchFacts(ctx, run);
        });
    const before = await readFacts();
    assert(before.kind === "ready");
    expect(
        (
            before.context.documentaryPreparation as
                | { unreadSearchResults?: unknown }
                | undefined
        )?.unreadSearchResults,
    ).toEqual([]);

    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(
                        "The examined search left no controlled contribution.",
                    ),
                    unperformed: [],
                    workRequestIds: [f.readRequestId],
                },
            ],
        }),
    );
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(seeded.unreadId, {
            foundByRequestId: f.readRequestId,
        });
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                work: [
                    ...preparation.sourcesMission.work,
                    {
                        requestId: f.readRequestId,
                        kind: "discover_sources_for_need",
                        needIds: ["common-context"],
                    },
                ],
            },
        });
    });
    const overview = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.overview, { runId: f.runId });
    const after = await readFacts();
    assert(after.kind === "ready");
    expect(overview?.unreadSearchResults).toEqual([
        {
            sourceId: seeded.unreadId,
            title: "Unread interim report",
            url: "https://example.com/aa-unread",
            publishedAt: Date.UTC(2026, 4, 7),
        },
        {
            sourceId: seeded.unreadWithoutOriginId,
            title: "Found before this preparation",
            url: "https://example.com/cc-before-preparation",
        },
    ]);
    const partner = (
        after.context.documentaryPreparation as
            | {
                  unreadSearchResults?: {
                      sourceId: string;
                      form?: string | null;
                      date?: string | null;
                      foundForNeedIds: string[];
                  }[];
              }
            | undefined
    )?.unreadSearchResults;
    // Both readers select the same documents in the same order.
    expect(partner?.map((entry) => entry.sourceId)).toEqual(
        overview?.unreadSearchResults.map((entry) => entry.sourceId),
    );
    expect(partner?.[0]).toMatchObject({
        sourceId: seeded.unreadId,
        title: "Unread interim report",
        form: "10-K",
        date: "2026-05-07T00:00:00.000Z",
        dateKind: "filing",
        foundForNeedIds: ["common-context"],
    });
    // A document present before this preparation searched has no search origin.
    expect(partner?.[1]).toMatchObject({
        sourceId: seeded.unreadWithoutOriginId,
        foundForNeedIds: [],
    });
});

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
