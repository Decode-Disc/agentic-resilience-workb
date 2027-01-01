import { api, internal } from "@convex/_generated/api";
import { insertPendingManualSource } from "@convex/domain/pendingManualSource";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import {
    completeSources,
    summarizeSourcesPreparation,
} from "@convex/domain/sources";
import { extractObservedDestinations } from "@convex/integrations/webPageLinks";
import { approvedPassagesForMission } from "@convex/sourceRetrieval";
import { afterEach, assert, expect, test, vi } from "vitest";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import {
    gapDeclaration,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";

afterEach(() => vi.restoreAllMocks());

test("a manually added filing keeps analyst provenance and the issuer's SEC identity", async () => {
    const { t, runId, corpusRevisionId, visitorId } =
        await seedSourcePreparation();
    const canonicalUrl =
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/now-20251231.htm";
    const sourceId = await t.run((ctx) =>
        insertPendingManualSource(ctx, {
            runId,
            corpusRevisionId,
            reviewerVisitorId: visitorId,
            canonicalUrl,
            title: "Annual report",
            providerReference: "manual:annual-report",
            now: Date.now(),
        }),
    );
    expect(await t.run(({ db }) => db.get(sourceId))).toMatchObject({
        canonicalUrl,
        origin: "sec",
        category: "analyst_supplied",
        secAccessionNumber: "000137371526000001",
        secPrimaryDocument: "now-20251231.htm",
    });
});

test("contextual passage batch RPC declares its return contract", () => {
    assert("exportReturns" in approvedPassagesForMission);
    assert(typeof approvedPassagesForMission.exportReturns === "function");
    const serialized: unknown = approvedPassagesForMission.exportReturns();
    assert(typeof serialized === "string");
    expect(JSON.parse(serialized)).toMatchObject({
        type: "union",
        value: expect.arrayContaining([
            expect.objectContaining({
                type: "object",
                value: expect.objectContaining({
                    status: {
                        optional: false,
                        fieldType: { type: "literal", value: "unavailable" },
                    },
                    reason: expect.objectContaining({
                        optional: false,
                        fieldType: expect.objectContaining({ type: "union" }),
                    }),
                }),
            }),
            expect.objectContaining({
                type: "object",
                value: expect.objectContaining({
                    status: {
                        optional: false,
                        fieldType: { type: "literal", value: "ready" },
                    },
                    capture: {
                        optional: false,
                        fieldType: {
                            type: "object",
                            value: expect.objectContaining({
                                captureId: {
                                    optional: false,
                                    fieldType: {
                                        type: "id",
                                        tableName: "sourceCaptures",
                                    },
                                },
                                contentHash: {
                                    optional: false,
                                    fieldType: { type: "string" },
                                },
                            }),
                        },
                    },
                    passages: {
                        optional: false,
                        fieldType: {
                            type: "array",
                            value: {
                                type: "object",
                                value: expect.objectContaining({
                                    quotation: {
                                        optional: false,
                                        fieldType: { type: "string" },
                                    },
                                    quotationHash: {
                                        optional: false,
                                        fieldType: { type: "string" },
                                    },
                                    startOffset: {
                                        optional: false,
                                        fieldType: { type: "number" },
                                    },
                                    endOffset: {
                                        optional: false,
                                        fieldType: { type: "number" },
                                    },
                                }),
                            },
                        },
                    },
                }),
            }),
        ]),
    });
});

test("blank saved-material search is refused without reading or establishing a gap", async () => {
    const f = await seedCapturedSources();
    const input = {
        kind: "search_available_material" as const,
        reference: documentaryReference({
            issuer: "capture",
            captureId: f.captureId,
        }),
        query: "   ",
    };
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "blank-search",
            input,
        },
    );
    const reads = vi.spyOn(Blob.prototype, "text");
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "retrieval_query_invalid" });
    expect(reads).not.toHaveBeenCalled();
    await expect(
        f.t.run((ctx) =>
            completeSources(ctx, f.preparationId, {
                kind: "complete",
                needListRevision: 1,
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration("Nothing found."),
                        unperformed: [],
                        workRequestIds: [requestId],
                    },
                ],
            }),
        ),
    ).rejects.toThrow("sources_work_invalid");
});

test("the conversational summary bounds need previews while retaining their total and exact preparation reference", async () => {
    const f = await seedCapturedSources();
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    const summary = summarizeSourcesPreparation(
        {
            ...preparation,
            sourcesMission: {
                ...preparation.sourcesMission,
                needs: Array.from({ length: 160 }, (_, i) => ({
                    id: `instruction-${i}`,
                    version: 1,
                    information: "研究".repeat(1000),
                    questionIds: [],
                    commonContext: false,
                })),
            },
        },
        [],
    );
    expect(
        new TextEncoder().encode(JSON.stringify(summary)).length,
    ).toBeLessThan(32 * 1024);
    expect(summary).toMatchObject({
        preparationId: f.preparationId,
        needCount: 160,
        needsPreviewComplete: false,
        needListRevision: 1,
    });
});

test.each([
    { detail: null },
    { detail: "Only the issuer describes them." },
])("the conversational summary previews what is missing and says when a detail is left out: $detail", async ({
    detail,
}) => {
    const f = await seedCapturedSources();
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    const data = preparation.sourcesMission;
    const [first] = data.needs;
    assert(first);
    const needs = [
        first,
        { ...first, id: "second", information: "Second need" },
    ];
    const summary = summarizeSourcesPreparation(
        {
            ...preparation,
            sourcesMission: {
                ...data,
                needs,
                result: {
                    version: 1,
                    needListRevision: data.needListRevision,
                    outcome: "complete",
                    documents: [],
                    needs: [
                        {
                            needId: first.id,
                            gap: {
                                kind: "stated",
                                points: [
                                    { missing: "Contract terms", detail },
                                    { missing: "Renewals.", detail: null },
                                ],
                            },
                            unperformed: [],
                            contributions: [],
                            workRequestIds: [],
                        },
                        {
                            needId: "second",
                            gap: gapDeclaration(),
                            unperformed: [],
                            contributions: [],
                            workRequestIds: [],
                        },
                    ],
                    retentionAuthority: "system_mandate",
                    policyVersion: "sources_mission_v1",
                },
            },
        },
        [],
    );
    assert(summary);
    const byId = new Map(summary.needs.map((need) => [need.id, need]));
    expect(byId.get(first.id)).toMatchObject({
        gapPreview: "Contract terms; Renewals",
        gapPointsTotal: 2,
        gapPreviewComplete: detail === null,
    });
    expect(byId.get("second")?.gapPreview).toBeNull();
    expect(JSON.stringify(summary)).not.toContain("none_identified");
});

test("Workbench lists large retained captures within one transaction without hydrating every capture per source", async () => {
    const f = await seedCapturedSources();
    const destinations = extractObservedDestinations(
        Array.from(
            { length: 64 },
            (_, i) =>
                `<a href="${" ".repeat(2200)}https://example.com/${i}/${"a".repeat(1990)}">Guide</a>`,
        ).join("\n"),
        "https://example.com",
    );
    const sourceIds = await f.t.run(async (ctx) => {
        const capture = await ctx.db.get(f.captureId);
        const preparation = await ctx.db.get(f.preparationId);
        assert(capture && preparation?.sourcesMission);
        const { _id, _creationTime, ...value } = capture;
        const ids = [f.sourceId];
        const captureIds = [f.captureId];
        await ctx.db.patch(f.captureId, { observedDestinations: destinations });
        for (let i = 1; i < 48; i++) {
            const sourceId = await ctx.db.insert("sources", {
                dateEvidence: [],
                runId: f.runId,
                canonicalUrl: `https://example.com/${i}`,
                title: `Document ${i}`,
                origin: "exa",
                category: "search_result",
                createdAt: 1,
            });
            ids.push(sourceId);
            captureIds.push(
                await ctx.db.insert("sourceCaptures", {
                    ...value,
                    sourceId,
                    captureKey: `capture-${i}`,
                    observedDestinations: destinations,
                }),
            );
        }
        await ctx.db.patch(f.preparationId, {
            sourcesMission: { ...preparation.sourcesMission, captureIds },
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
        });
        return ids;
    });
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "list-captures",
            text: "What material is available?",
            delivery: "queue",
        });
    const turnId = await f.t.mutation(
        internal.execution.conversations.claimTurn,
        { runId: f.runId, single: true },
    );
    assert(turnId);
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        conversationTurnId: turnId,
        expectedGeneration: 1,
        requestKey: "list-material",
    });
    const available = await f.t.run((ctx) =>
        ctx.runQuery(
            internal.sourceRetrieval.availableCapturesForMission,
            { missionId, expectedGeneration: 1, sourceIds },
            { transactionLimits: { bytesRead: 16 * 1024 * 1024 } },
        ),
    );
    expect(available).toEqual(sourceIds);
});

test("shared reading stays usable when the capture contains large observed destinations", async () => {
    const f = await seedCapturedSources();
    const html = Array.from(
        { length: 20 },
        (_, i) =>
            `<a href="https://example.com/${i}/${"a".repeat(1750)}">Guide ${i}</a>`,
    ).join("\n");
    const observedDestinations = extractObservedDestinations(
        html,
        "https://example.com",
    );
    await f.t.run((ctx) => ctx.db.patch(f.captureId, { observedDestinations }));
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "bounded-read",
            input: {
                kind: "search_available_material",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: f.captureId,
                }),
                query: "workflow",
            },
        },
    );
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(outcome).toMatchObject({ kind: "success" });
    assert(outcome.kind === "success");
    expect(new TextEncoder().encode(outcome.valueJson).length).toBeLessThan(
        65536,
    );
    const value = JSON.parse(outcome.valueJson);
    expect(value).toMatchObject({
        kind: "search_available_material",
        captureId: f.captureId,
    });
    expect(value.passages.length).toBeGreaterThan(0);
    expect(outcome.valueJson).not.toContain("storageId");
    expect(outcome.valueJson).not.toContain("observedDestinations");
});
