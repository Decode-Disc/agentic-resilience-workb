import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { secSubmissionsUrl } from "@convex/domain/secUrls";
import { completeSources } from "@convex/domain/sources";
import { readWorkbenchFacts } from "@convex/domain/workbenchContext";
import { getAgentDefinition } from "@convex/execution/agentCatalog";

import { afterEach, assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import {
    cloneFixtureCapture,
    dispatchSourcesOperation,
    gapDeclaration,
    rejectFixtureSource,
    seedCapturedSources,
    startSourcesOperation,
} from "@/__tests__/setup/sources-mission";

const examiner = vi.hoisted(() => vi.fn());
vi.mock("@convex/integrations/documentaryControl", () => ({
    examineDocumentaryContributions: examiner,
}));
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    examiner.mockReset();
});

type Fixture = Awaited<ReturnType<typeof seedCapturedSources>>;

async function workbenchFacts(f: Fixture) {
    await f.t.run((ctx) => ctx.db.patch(f.runId, { startMode: "framed" }));
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "controlled-source-consultation",
            text: "Explain the saved documentary material.",
            delivery: "queue",
        });
    await f.t.run(async (ctx) => {
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .unique();
        assert(conversation);
        await ctx.db.patch(conversation._id, {
            definitionId: "workbench_v1",
            definitionVersion: getAgentDefinition("workbench_v1").version,
        });
    });
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const facts = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId),
            mission = await ctx.db.get(active.missionId);
        assert(run && mission);
        return getAgentDefinition("workbench_v1").context(ctx, mission, run);
    });
    assert(facts.kind === "ready");
    return facts.context;
}

async function qualifyWithConflict(
    f: Fixture,
    conclusions: (
        | "supported"
        | "documentary_conflict"
        | "not_established"
    )[] = ["documentary_conflict"],
    permittedUse:
        | "attributed_argument_only"
        | "context_only"
        | "documentary" = "attributed_argument_only",
) {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    examiner.mockImplementation(async (input, route, dependencies) => {
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: {
                restrictions: input.contributions.flatMap(
                    (c: { id: string }, index: number) =>
                        conclusions[index] === "documentary_conflict"
                            ? [
                                  {
                                      targets: [
                                          {
                                              contributionId: c.id,
                                              needId: null,
                                          },
                                      ],
                                      maximumUse: "blocked",
                                      diagnostic:
                                          "The filing and the call define scope differently.",
                                  },
                              ]
                            : [],
                ),
                findings: Object.fromEntries(
                    input.contributions.map(
                        (
                            c: { id: string; needIds: string[] },
                            index: number,
                        ) => {
                            const conclusion = conclusions[index];
                            const use =
                                conclusion === "supported"
                                    ? permittedUse
                                    : "blocked";
                            return [
                                c.id,
                                {
                                    conclusion,
                                    permittedUse: use,
                                    needs: Object.fromEntries(
                                        c.needIds.map((id) => [id, use]),
                                    ),
                                    diagnostic:
                                        "Another filing states a different scope.",
                                },
                            ];
                        },
                    ),
                ),
            },
        };
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualification",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: conclusions.map((_, index) => ({
                    contribution: {
                        needIds: ["common-context"],
                        statement: `The publisher describes workflow software scope ${index}.`,
                        period: "undated",
                        modality: "publisher statement",
                        attribution: "ServiceNow",
                        kind:
                            permittedUse === "documentary"
                                ? ("asserted_fact" as const)
                                : ("attributed_argument" as const),
                        evidence: [
                            {
                                readRequestId: f.readRequestId,
                                passageOrder: f.passage.order,
                            },
                        ],
                    },
                })),
            },
        },
    );
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: "success" });
    return requestId;
}

test("the Sources workspace keeps reading, contribution, control and membership distinct before and after handoff", async () => {
    const f = await seedCapturedSources();
    const owner = f.t.withIdentity({ subject: f.userId });
    await expect(
        f.t.query(api.sourcesWorkspace.overview, { runId: f.runId }),
    ).rejects.toThrow();

    const requestId = await qualifyWithConflict(f);
    const running = await owner.query(api.sourcesWorkspace.overview, {
        runId: f.runId,
    });
    assert(running);
    expect(running.materialOutcome).toBeNull();
    const need = running.needs.find((entry) => entry.id === "common-context");
    expect(need).toMatchObject({
        outcome: "in_progress",
        // The contradicted contribution supports nothing, as after the handoff; its conflict stays visible.
        documents: 0,
        sourceIds: [],
        contributions: 0,
        conflicts: 1,
    });
    expect(running.contributions).toMatchObject({
        total: 1,
        conflict: 1,
        kinds: { attributed_argument: 1 },
    });
    expect(running.reading.captured).toBeGreaterThanOrEqual(1);
    const pendingRows = await owner.query(api.sourcesWorkspace.listSources, {
        runId: f.runId,
    });
    expect(
        pendingRows?.find((row) => row.sourceId === f.sourceId),
    ).toMatchObject({ membership: "pending", reading: "full" });

    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    unperformed: ["An independent source was not examined."],
                    workRequestIds: [requestId],
                },
            ],
        }),
    );
    const handed = await owner.query(api.sourcesWorkspace.overview, {
        runId: f.runId,
    });
    const prepared = await owner.query(api.sourcesMission.getPreparedMaterial, {
        runId: f.runId,
    });
    assert(handed && prepared?.material);
    // The projection mirrors the persisted handoff; it never re-decides retention.
    expect(handed.materialOutcome).toBe(prepared.material.outcome);
    const outcome = prepared.material.needs.find(
        (entry) => entry.needId === "common-context",
    );
    expect(
        handed.needs.find((entry) => entry.id === "common-context"),
    ).toMatchObject({
        outcome: "unperformed",
        unperformed: ["An independent source was not examined."],
        contributions: outcome?.contributions.length,
    });
    expect(handed.organize.retained).toBe(prepared.material.documents.length);

    const rows = await owner.query(api.sourcesWorkspace.listSources, {
        runId: f.runId,
    });
    assert(rows);
    type Row = NonNullable<typeof rows>[number];
    const tallyOf = (predicate: (entry: Row) => boolean) =>
        rows.filter(predicate).length;
    // Every candidate is accounted for: captured, unavailable, capturing or never captured.
    expect(handed.reading.notCaptured).toBe(
        tallyOf((entry) => entry.reading === "not_captured"),
    );
    expect(
        handed.reading.captured +
            handed.reading.unavailable +
            handed.reading.capturing +
            handed.reading.notCaptured,
    ).toBe(handed.collect.searchResults);
    // Not retained separates read documents with nothing usable from search results never read.
    expect(handed.organize.notRetained).toBe(
        tallyOf((entry) => entry.membership === "not_retained"),
    );
    // Controls on retained material are reported separately from every control performed.
    expect(handed.retainedContributions.total).toBe(
        rows
            .filter((entry) => entry.membership === "retained")
            .reduce((sum, entry) => sum + (entry.contributions?.total ?? 0), 0),
    );
    expect(
        handed.needs.find((entry) => entry.id === "common-context")?.sourceIds,
    ).toEqual(retainedNeedSources(prepared.material, "common-context"));
    const retained = new Set(
        prepared.material.documents.map((document) => document.sourceId),
    );
    for (const entry of rows ?? [])
        expect(entry.membership).toBe(
            retained.has(entry.sourceId) ? "retained" : "not_retained",
        );
    expect(rows?.find((entry) => entry.sourceId === f.sourceId)).toMatchObject({
        reading: "full",
        contributions: {
            total: 1,
            conflict: 1,
            supported: 0,
            effectiveUses: {
                documentary: 0,
                attributed_argument_only: 0,
                context_only: 0,
                blocked: 1,
            },
        },
    });

    const reading = await owner.query(api.sourcesWorkspace.getSource, {
        runId: f.runId,
        sourceId: f.sourceId,
    });
    assert(reading);
    expect(reading.excerpts).toBe("cited");
    expect(
        reading.sections.flatMap((section) =>
            section.passages.map((p) => p.order),
        ),
    ).toContain(f.passage.order);
    expect(reading.contributions).toEqual([
        expect.objectContaining({
            kind: "attributed_argument",
            conclusion: "documentary_conflict",
            permittedUse: "blocked",
            reportedUse: "blocked",
            passageOrders: [f.passage.order],
        }),
    ]);
    expect(reading.contributions[0]?.restrictions).toEqual([
        {
            needIds: [null],
            maximumUse: "blocked",
            diagnosticPreview:
                "The filing and the call define scope differently.",
            diagnosticComplete: true,
        },
    ]);
});

test("a library row keeps the qualification of its current capture when a newer one belongs to another capture", async () => {
    const f = await seedCapturedSources();
    await qualifyWithConflict(f);
    const qualified = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        const qualificationId = preparation.sourcesMission.qualifications[0];
        assert(qualificationId);
        const qualification = await ctx.db.get(qualificationId);
        assert(qualification?.output.kind === "documentary_qualification");
        const control = await ctx.db.get(qualification.output.controlTaskId);
        assert(control?.output.kind === "documentary_control");
        const capture = await ctx.db.get(f.captureId);
        assert(capture);
        // A later capture for the same source that never became the current committed one.
        const secondCaptureId = await ctx.db.insert("sourceCaptures", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            executionGeneration: capture.executionGeneration,
            captureKey: "second-capture-unqualified",
            requestInputHash: "second-capture-input",
            status: "unavailable",
            requestedUrl: capture.requestedUrl,
            contentHash: "second-capture-content-hash",
            normalizerVersion: capture.normalizerVersion,
            createdAt: capture.createdAt + 1,
            updatedAt: capture.updatedAt + 1,
        });
        const {
            _id: _controlId,
            _creationTime: _controlTime,
            ...controlValue
        } = control;
        const secondControlId = await ctx.db.insert("aiTaskResults", {
            ...controlValue,
            inputHash: "second-control-input",
            output: { ...control.output, inputHash: "second-control-input" },
        });
        const {
            _id: _qualificationId,
            _creationTime: _qualificationTime,
            ...qualificationValue
        } = qualification;
        const secondQualificationId = await ctx.db.insert("aiTaskResults", {
            ...qualificationValue,
            inputHash: "second-qualification-input",
            output: {
                ...qualification.output,
                captureId: secondCaptureId,
                contentHash: "second-capture-content-hash",
                version: qualification.output.version + 1,
                controlTaskId: secondControlId,
                contributions: qualification.output.contributions.map(
                    (contribution) => ({
                        ...contribution,
                        statement: "Stated only by the uncommitted capture.",
                    }),
                ),
            },
        });
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                qualifications: [qualificationId, secondQualificationId],
            },
        });
        return { qualificationId, secondQualificationId };
    });
    expect(qualified.secondQualificationId).not.toBe(qualified.qualificationId);
    const rows = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.listSources, { runId: f.runId });
    expect(rows?.find((row) => row.sourceId === f.sourceId)).toMatchObject({
        qualification: {
            status: "recorded",
            taskId: qualified.qualificationId,
        },
        contributions: { total: 1 },
        leadStatement: "The publisher describes workflow software scope 0.",
    });
});

async function leadStatementOf(f: Fixture) {
    const rows = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.listSources, { runId: f.runId });
    return rows?.find((row) => row.sourceId === f.sourceId)?.leadStatement;
}

test("a source row leads with its conflicting contribution, ahead of earlier recorded ones", async () => {
    const f = await seedCapturedSources();
    await qualifyWithConflict(
        f,
        ["supported", "documentary_conflict", "documentary_conflict"],
        "documentary",
    );
    expect(await leadStatementOf(f)).toBe(
        "The publisher describes workflow software scope 1.",
    );
});

test("without a conflict, a source row leads with a contribution open to documentary use", async () => {
    const f = await seedCapturedSources();
    await qualifyWithConflict(
        f,
        ["not_established", "supported"],
        "documentary",
    );
    expect(await leadStatementOf(f)).toBe(
        "The publisher describes workflow software scope 1.",
    );
});

test("a source row without a recorded evaluation states nothing", async () => {
    const f = await seedCapturedSources();
    expect(await leadStatementOf(f)).toBeUndefined();
});

test("an issuer-only coordination gap on a prepared need reaches the workspace as its stated limitation", async () => {
    const f = await seedCapturedSources();
    const requestId = await qualifyWithConflict(
        f,
        ["supported"],
        "context_only",
    );
    const gap = {
        kind: "stated" as const,
        points: [
            {
                missing: "An account independent of the issuer",
                detail: "Only the issuer's own statements are available.",
            },
            { missing: "Recent renewal figures", detail: null },
        ],
    };
    const material = await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    gap,
                    unperformed: [],
                    workRequestIds: [requestId, f.readRequestId],
                },
            ],
        }),
    );
    expect(material.outcome).toBe("complete");
    expect(material.needs[0]).toMatchObject({
        gap,
        contributions: [expect.anything()],
    });
    const readNeed = async () =>
        (
            await f.t
                .withIdentity({ subject: f.userId })
                .query(api.sourcesWorkspace.overview, { runId: f.runId })
        )?.needs.find((need) => need.id === "common-context");
    expect(await readNeed()).toMatchObject({
        outcome: "prepared",
        gap: { points: gap.points },
    });

    // A dossier prepared before points existed keeps its paragraph.
    const statement = "Only the issuer's own statements are available.";
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission?.result);
        const { result } = preparation.sourcesMission;
        await ctx.db.patch(preparation._id, {
            sourcesMission: {
                ...preparation.sourcesMission,
                result: {
                    ...result,
                    needs: result.needs.map((need) => ({
                        ...need,
                        gap: { kind: "stated" as const, statement },
                    })),
                },
            },
        });
    });
    expect((await readNeed())?.gap).toEqual({ statement });
});

test("a stored contradictory finding keeps its reported permission inspectable and its effective use blocked", async () => {
    const f = await seedCapturedSources();
    await qualifyWithConflict(f);
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const qualificationId = preparation?.sourcesMission?.qualifications[0];
        assert(qualificationId);
        const qualification = await ctx.db.get(qualificationId);
        assert(qualification?.output.kind === "documentary_qualification");
        const task = await ctx.db.get(qualification.output.controlTaskId);
        assert(task?.output.kind === "documentary_control");
        const examination = task.output.examination;
        assert(examination.state === "examined");
        const contribution = qualification.output.contributions[0];
        assert(contribution);
        const finding = examination.control.findings[contribution.id];
        assert(finding);
        // Restore the recorded shape from before the admission rule changed.
        await ctx.db.patch(task._id, {
            output: {
                ...task.output,
                examination: {
                    ...examination,
                    control: {
                        ...examination.control,
                        findings: {
                            [contribution.id]: {
                                ...finding,
                                permittedUse: "attributed_argument_only",
                                needs: {
                                    "common-context":
                                        "attributed_argument_only",
                                },
                            },
                        },
                    },
                },
            },
        });
    });
    const reading = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.getSource, {
            runId: f.runId,
            sourceId: f.sourceId,
        });
    expect(reading?.contributions).toMatchObject([
        {
            conclusion: "documentary_conflict",
            reportedUse: "attributed_argument_only",
            permittedUse: "blocked",
            passageOrders: [f.passage.order],
        },
    ]);
});

function retainedNeedSources(
    material: {
        documents: { sourceId: string; qualificationTaskId: string }[];
        needs: {
            needId: string;
            contributions: { qualificationTaskId: string }[];
        }[];
    },
    needId: string,
) {
    const tasks = new Set(
        material.needs
            .find((entry) => entry.needId === needId)
            ?.contributions.map((entry) => entry.qualificationTaskId),
    );
    return material.documents
        .filter((document) => tasks.has(document.qualificationTaskId))
        .map((document) => document.sourceId);
}

test("coverage handoff freezes unperformed searches for Sources and Workbench", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                coveragePolicy: {
                    version: "sources_coverage_v1",
                    preset: "independent_scrutiny",
                },
            },
        });
    });
    const expectedGeneration = 4;
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration,
            cause: "coverage-search",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "workflow reliability",
            },
        },
    );
    await startSourcesOperation(f.t, {
        requestId,
        expectedGeneration,
    });
    const reserved = await f.t.mutation(internal.sourcesMission.reserve, {
        epoch: 1,
        requestId,
        expectedGeneration,
    });
    assert(reserved.discovery);
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { deadlineAt: Date.now() }),
    );
    await f.t.mutation(internal.execution.operations.expire, {
        requestId,
        expectedGeneration,
    });
    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    unperformed: ["The search outcome could not be confirmed."],
                    workRequestIds: [requestId],
                },
            ],
        }),
    );
    const owner = f.t.withIdentity({ subject: f.userId });
    const before = await owner.query(api.sourcesMission.getPreparedMaterial, {
        runId: f.runId,
    });
    expect(before?.material).toMatchObject({
        coveragePolicy: {
            version: "sources_coverage_v1",
            preset: "independent_scrutiny",
        },
        coverageSearches: [
            {
                requestId,
                outcome: "unperformed",
                reasonCode: "operation_outcome_unknown",
            },
        ],
    });
    await expect(
        f.t.mutation(internal.execution.operations.recordResult, {
            requestId,
            expectedGeneration,
            outcome: {
                kind: "success",
                valueJson: JSON.stringify({
                    needId: "common-context",
                    query: reserved.discovery.query,
                    inserted: 0,
                    total: 0,
                }),
            },
        }),
    ).rejects.toThrow("operation_result_conflict");
    expect(
        await owner.query(api.sourcesMission.getPreparedMaterial, {
            runId: f.runId,
        }),
    ).toEqual(before);
    const overview = await owner.query(api.sourcesWorkspace.overview, {
        runId: f.runId,
    });
    expect(overview?.coverage?.searches).toEqual([
        {
            requestId,
            needIds: ["common-context"],
            ...reserved.discovery,
            outcome: "unperformed",
            reasonCode: "operation_outcome_unknown",
        },
    ]);
    const facts = await workbenchFacts(f);
    expect(facts.documentaryPreparation).toMatchObject({
        coverage: overview?.coverage,
    });
});

test("dossiers without the Sources protocol have no Sources workspace projection", async () => {
    const f = await seedCapturedSources();
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, { sourcesProtocol: undefined }),
    );
    const owner = f.t.withIdentity({ subject: f.userId });
    expect(
        await owner.query(api.sourcesWorkspace.overview, { runId: f.runId }),
    ).toBeNull();
    expect(
        await owner.query(api.sourcesWorkspace.getSource, {
            runId: f.runId,
            sourceId: f.sourceId,
        }),
    ).toBeNull();
});

test("the conversation exposes the same recorded Sources operation and keeps its documentary result distinct", async () => {
    const f = await seedCapturedSources();
    const owner = f.t.withIdentity({ subject: f.userId });
    const snapshot = await owner.query(api.workbench.snapshot, {
        runId: f.runId,
    });
    expect(snapshot).toMatchObject({
        sourcesWork: {
            missionId: f.missionId,
            operations: [
                expect.objectContaining({
                    id: f.readRequestId,
                    title: "Search retained documentary material",
                    status: "completed",
                    succeeded: true,
                    summary: "Search completed. Inspect the matching material.",
                }),
            ],
        },
    });
    expect(JSON.stringify(snapshot)).not.toContain('"valueJson"');
});

test("retention preserves per-contribution conflict and non-establishment limits", async () => {
    const f = await seedCapturedSources();
    const requestId = await qualifyWithConflict(f, [
        "supported",
        "documentary_conflict",
        "not_established",
    ]);
    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(),
                    unperformed: [],
                    workRequestIds: [requestId],
                },
            ],
        }),
    );
    const rows = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.listSources, { runId: f.runId });
    expect(rows?.find((row) => row.sourceId === f.sourceId)).toMatchObject({
        membership: "retained",
        contributions: {
            total: 3,
            supported: 1,
            conflict: 1,
            notEstablished: 1,
            inspectionOnly: 2,
            effectiveUses: {
                documentary: 0,
                attributed_argument_only: 1,
                context_only: 0,
                blocked: 2,
            },
        },
    });
    expect((await workbenchFacts(f)).availableMaterials).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                sourceId: f.sourceId,
                documentaryState: expect.objectContaining({
                    membership: "retained",
                    contributions: expect.objectContaining({
                        total: 3,
                        supported: 1,
                        conflict: 1,
                        notEstablished: 1,
                        inspectionOnly: 2,
                        effectiveUses: {
                            documentary: 0,
                            attributed_argument_only: 1,
                            context_only: 0,
                            blocked: 2,
                        },
                    }),
                }),
            }),
        ]),
    );
});

test("supported attribution-only use stays restricted without an additional restriction record", async () => {
    const f = await seedCapturedSources();
    await qualifyWithConflict(f, ["supported"]);
    const rows = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.listSources, { runId: f.runId });
    expect(rows?.find((row) => row.sourceId === f.sourceId)).toMatchObject({
        contributions: {
            supported: 1,
            restricted: 0,
            effectiveUses: {
                documentary: 0,
                attributed_argument_only: 1,
                context_only: 0,
                blocked: 0,
            },
        },
    });
    expect((await workbenchFacts(f)).availableMaterials).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                sourceId: f.sourceId,
                documentaryState: expect.objectContaining({
                    contributions: expect.objectContaining({
                        supported: 1,
                        restricted: 0,
                        effectiveUses: {
                            documentary: 0,
                            attributed_argument_only: 1,
                            context_only: 0,
                            blocked: 0,
                        },
                    }),
                }),
            }),
        ]),
    );
});

test("context-only effective permission reaches Sources and Workbench without an extra restriction", async () => {
    const f = await seedCapturedSources();
    await qualifyWithConflict(f, ["supported"], "context_only");
    const rows = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.listSources, { runId: f.runId });
    expect(rows?.find((row) => row.sourceId === f.sourceId)).toMatchObject({
        contextOnly: true,
        contributions: {
            supported: 1,
            restricted: 0,
            effectiveUses: {
                documentary: 0,
                attributed_argument_only: 0,
                context_only: 1,
                blocked: 0,
            },
        },
    });
    const context = await workbenchFacts(f);
    expect(context.availableMaterials).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                sourceId: f.sourceId,
                documentaryState: expect.objectContaining({
                    contextOnly: true,
                    contributions: expect.objectContaining({
                        supported: 1,
                        restricted: 0,
                        effectiveUses: {
                            documentary: 0,
                            attributed_argument_only: 0,
                            context_only: 1,
                            blocked: 0,
                        },
                    }),
                }),
            }),
        ]),
    );
    expect(context.documentaryPreparation).toMatchObject({
        controlledDocuments: [
            expect.objectContaining({
                sourceId: f.sourceId,
                contributions: [
                    expect.objectContaining({
                        permittedUse: "context_only",
                        checkRestrictions: [],
                    }),
                ],
            }),
        ],
    });
});

test("retained context counts follow the frozen capture when a newer capture is unqualified", async () => {
    const f = await seedCapturedSources();
    const requestId = await qualifyWithConflict(
        f,
        ["supported"],
        "context_only",
    );
    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(),
                    unperformed: [],
                    workRequestIds: [requestId],
                },
            ],
        }),
    );
    await f.t.run(async (ctx) => {
        const capture = await ctx.db.get(f.captureId);
        assert(capture);
        const { _id, _creationTime, ...fields } = capture;
        await ctx.db.insert("sourceCaptures", {
            ...fields,
            captureKey: "newer-unqualified-context",
            contentHash: "newer-capture-hash",
            updatedAt: capture.updatedAt + 1,
        });
    });
    const owner = f.t.withIdentity({ subject: f.userId });
    expect(
        await owner.query(api.sourcesWorkspace.overview, { runId: f.runId }),
    ).toMatchObject({
        organize: { retained: 1, contextOnly: 1 },
        retainedContributions: { effectiveUses: { context_only: 1 } },
    });
    const rows = await owner.query(api.sourcesWorkspace.listSources, {
        runId: f.runId,
    });
    expect(rows?.find((row) => row.sourceId === f.sourceId)).toMatchObject({
        contextOnly: false,
        qualification: { status: "not_recorded" },
        contributions: null,
        retainedSnapshot: { captureId: f.captureId },
    });
    const frozen = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    await rejectFixtureSource(f, "exclude-frozen-context");
    expect(
        await owner.query(api.sourcesWorkspace.overview, { runId: f.runId }),
    ).toMatchObject({
        organize: { retained: 0, contextOnly: 0, excluded: 1 },
        retainedContributions: { total: 0 },
    });
    expect(
        (
            await owner.query(api.sourcesWorkspace.listSources, {
                runId: f.runId,
            })
        )?.find((row) => row.sourceId === f.sourceId),
    ).toMatchObject({
        membership: "excluded",
        retainedSnapshot: { captureId: f.captureId },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toEqual(frozen?.sourcesMission?.result);
});

test("a corpus-scoped index keeps an already qualified excerpt readable and retained across upgrade", async () => {
    const f = await seedCapturedSources();
    const requestId = await qualifyWithConflict(
        f,
        ["supported"],
        "context_only",
    );
    await f.t.run(async (ctx) => {
        const scopeKey = `${f.runId}:${f.corpusRevisionId}:structured-v1`;
        for (const passage of await ctx.db
            .query("sourceSearchPassages")
            .collect()) {
            if (passage.captureId === f.captureId)
                await ctx.db.patch(passage._id, { scopeKey });
        }
        for (const index of await ctx.db
            .query("sourceSearchCaptures")
            .collect()) {
            if (index.captureId === f.captureId)
                await ctx.db.patch(index._id, { scopeKey });
        }
    });
    const owner = f.t.withIdentity({ subject: f.userId });
    const reader = await owner.query(api.sourcesWorkspace.getSource, {
        runId: f.runId,
        sourceId: f.sourceId,
    });
    expect(
        reader?.sections.flatMap((section) => section.passages),
    ).toContainEqual({
        order: f.passage.order,
        quotation: f.passage.quotation,
    });
    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(),
                    unperformed: [],
                    workRequestIds: [requestId],
                },
            ],
        }),
    );
    const prepared = await owner.query(api.sourcesMission.getPreparedMaterial, {
        runId: f.runId,
    });
    expect(prepared?.material?.documents).toContainEqual(
        expect.objectContaining({
            sourceId: f.sourceId,
            captureId: f.captureId,
        }),
    );
});

test("Sources counts an unselected capture with unknown completeness as available after handoff", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.captureId, {
            representationCompleteness: "unknown",
            readingCompleteness: undefined,
        });
        await completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    unperformed: ["No qualifying evidence was recorded."],
                    workRequestIds: [],
                },
            ],
        });
    });
    const overview = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.overview, { runId: f.runId });
    expect(overview).toMatchObject({
        reading: { captured: 1, unknown: 1 },
        organize: {
            notRetained: 1,
            notRetainedWithoutAvailableCapture: 0,
        },
    });
});

test("an agent-authored completion contributes no stop reason", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const invocationId = await ctx.db.insert("agentInvocations", {
            runId: f.runId,
            generation: 4,
            definitionVersion: 1,
            taskKey: "fixture-agent-completion",
            provenance: "simulation",
            status: "returned",
            inputJson: "{}",
            createdAt: 1,
        });
        await completeSources(
            ctx,
            f.preparationId,
            {
                kind: "complete",
                needListRevision: 1,
                needs: [
                    {
                        needId: "common-context",
                        unperformed: ["The patent register was unreachable."],
                        workRequestIds: [],
                    },
                ],
            },
            undefined,
            {
                type: "agent",
                missionId: f.missionId,
                invocationId,
            },
        );
    });
    const overview = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.overview, { runId: f.runId });
    expect(overview?.stopReasons).toEqual([]);
    expect(
        overview?.needs.find((need) => need.id === "common-context")
            ?.unperformed,
    ).toEqual(["The patent register was unreachable."]);
});

test("the overview lists documents found but never read, separately from every not-captured document", async () => {
    const f = await seedCapturedSources();
    const owner = f.t.withIdentity({ subject: f.userId });
    const seeded = await f.t.run(async (ctx) => {
        const addSource = (
            canonicalUrl: string,
            title: string,
            extra: Partial<Doc<"sources">> = {},
        ) =>
            ctx.db.insert("sources", {
                dateEvidence: [],
                runId: f.runId,
                canonicalUrl,
                title,
                origin: "exa",
                category: "official_product",
                createdAt: 2,
                ...extra,
            });
        const addCapture = (
            sourceId: Id<"sources">,
            status: "reserved" | "unavailable",
            key: string,
        ) =>
            ctx.db.insert("sourceCaptures", {
                runId: f.runId,
                corpusRevisionId: f.corpusRevisionId,
                sourceId,
                executionGeneration: 3,
                captureKey: key,
                requestInputHash: `${key}-input`,
                status,
                requestedUrl: `https://example.com/${key}`,
                normalizerVersion: "test-v1",
                createdAt: 1,
                updatedAt: 1,
            });
        const unreadId = await addSource(
            "https://example.com/aa-unread",
            "Unread annual report",
            {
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
            },
        );
        const excludedId = await addSource(
            "https://example.com/bb-excluded",
            "Excluded document",
        );
        const analystId = await addSource(
            "https://example.com/cc-analyst",
            "Analyst reference",
            { origin: "analyst_url", category: "analyst_supplied" },
        );
        const unavailableId = await addSource(
            "https://example.com/dd-unavailable",
            "Unavailable document",
        );
        await addCapture(unavailableId, "unavailable", "unavailable-document");
        const capturingId = await addSource(
            "https://example.com/ee-capturing",
            "Capturing document",
        );
        await addCapture(capturingId, "reserved", "capturing-document");
        const captured = await cloneFixtureCapture(
            ctx,
            f,
            "captured-not-retained",
        );
        return {
            unreadId,
            excludedId,
            analystId,
            unavailableId,
            capturingId,
            capturedId: captured.sourceId,
        };
    });
    // The analyst excluded this un-captured document; it has no qualification, only a decision row.
    await rejectFixtureSource(
        { ...f, sourceId: seeded.excludedId },
        "exclude-unread",
    );

    const before = await owner.query(api.sourcesWorkspace.overview, {
        runId: f.runId,
    });
    assert(before);
    expect(before.unreadSearchResults).toEqual([]);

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

    const overview = await owner.query(api.sourcesWorkspace.overview, {
        runId: f.runId,
    });
    assert(overview);
    // The unread search result alone would leave the handoff complete; the unopened analyst reference limits it.
    expect(overview.materialOutcome).toBe("blocked");
    expect(overview.unreadSearchResults).toEqual([
        {
            sourceId: seeded.unreadId,
            title: "Unread annual report",
            url: "https://example.com/aa-unread",
            publishedAt: Date.UTC(2026, 4, 7),
            dateKind: "filing",
        },
    ]);
    // notCaptured counts every never-captured document: the unread, analyst-supplied and excluded ones.
    expect(overview.reading.notCaptured).toBe(3);
});

const secCopy = {
    read: "https://www.sec.gov/Archives/edgar/data/1528396/000152839626000046/gwre-20260731.htm",
    mirror: "https://d1f19qmytqk9eo.cloudfront.net/edgar0105/2026/09/11/1528396/000152839626000046/document/gwre-20260731.htm",
    exhibit:
        "https://d1f19qmytqk9eo.cloudfront.net/edgar0105/2026/09/11/1528396/000152839626000046/document/example-ex991.htm",
    padded: "https://investors.example.com/filings/0001528396/0001528396-26-000046/gwre-20260731.htm",
    otherAccession:
        "https://d1f19qmytqk9eo.cloudfront.net/edgar0105/2025/09/11/1528396/000152839625000046/document/gwre-20260731.htm",
};

function addFoundSource(
    ctx: MutationCtx,
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
    canonicalUrl: string,
    origin: Doc<"sources">["origin"] = "exa",
) {
    return ctx.db.insert("sources", {
        dateEvidence: [],
        runId: f.runId,
        canonicalUrl,
        title: canonicalUrl,
        origin,
        category: "regulatory",
        createdAt: 2,
    });
}

async function tableUrls(f: Awaited<ReturnType<typeof seedCapturedSources>>) {
    const rows = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.listSources, { runId: f.runId });
    assert(rows);
    return rows.map((row) => row.url);
}

async function handedOffUrls(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
) {
    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration("No controlled contribution."),
                    unperformed: [],
                    workRequestIds: [f.readRequestId],
                },
            ],
        }),
    );
    const owner = f.t.withIdentity({ subject: f.userId });
    const [overview, table, partner] = await Promise.all([
        owner.query(api.sourcesWorkspace.overview, { runId: f.runId }),
        owner.query(api.sourcesWorkspace.listSources, { runId: f.runId }),
        f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            assert(run);
            const facts = await readWorkbenchFacts(ctx, run);
            assert(facts.kind === "ready");
            return facts.context.documentaryPreparation as {
                unreadSearchResults: { url: string }[];
            };
        }),
    ]);
    assert(overview && table);
    return {
        overview,
        table: table.map((row) => row.url),
        unread: overview.unreadSearchResults.map((row) => row.url),
        partner: partner.unreadSearchResults.map((row) => row.url),
    };
}

test.each([
    "admitted by the preparation",
    "captured outside it",
])("a copy of a filing document read at the SEC address (%s) is not listed again", async (capture) => {
    const f = await seedCapturedSources();
    const mirrorId = await f.t.run(async (ctx) => {
        const readId =
            capture === "admitted by the preparation"
                ? f.sourceId
                : (await cloneFixtureCapture(ctx, f, "sec-read")).sourceId;
        await ctx.db.patch(readId, {
            canonicalUrl: secCopy.read,
            origin: "sec",
        });
        const id = await addFoundSource(ctx, f, secCopy.mirror);
        await addFoundSource(ctx, f, secCopy.exhibit);
        await addFoundSource(ctx, f, secCopy.otherAccession);
        return id;
    });

    const listed = await handedOffUrls(f);
    const others = [secCopy.otherAccession, secCopy.exhibit];
    expect(listed.unread).toEqual(others);
    expect(listed.partner).toEqual(others);
    expect(listed.table).not.toContain(secCopy.mirror);
    expect(listed.table).toEqual(
        expect.arrayContaining([secCopy.read, ...others]),
    );
    expect(listed.overview.collect.searchResults).toBe(listed.table.length);
    expect(listed.overview.reading.notCaptured).toBe(2);
    await expect(
        f.t
            .withIdentity({ subject: f.userId })
            .query(api.sourcesWorkspace.getSource, {
                runId: f.runId,
                sourceId: mirrorId,
            }),
    ).resolves.toMatchObject({
        source: { url: secCopy.mirror, origin: "exa" },
    });
});

test.each([
    ["SEC first", [secCopy.read, secCopy.mirror]],
    ["copy first", [secCopy.padded, secCopy.read]],
])("a filing document never opened is listed once, at its SEC address (%s)", async (_order, urls) => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        for (const url of urls)
            await addFoundSource(
                ctx,
                f,
                url,
                url === secCopy.read ? "sec" : "exa",
            );
    });

    const copy = urls.find((url) => url !== secCopy.read);
    expect(await tableUrls(f)).not.toContain(copy);
    const listed = await handedOffUrls(f);
    expect(listed.unread).toEqual([secCopy.read]);
    expect(listed.partner).toEqual([secCopy.read]);
    expect(listed.table).not.toContain(copy);
});

test.each([
    ["a public copy", secCopy.mirror, "exa", false],
    ["the SEC address", secCopy.read, "sec", true],
] as const)("a supplied filing address stays beside %s only when that is the SEC one", async (_other, url, origin, listedToo) => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        await addFoundSource(ctx, f, url, origin);
        await addFoundSource(ctx, f, secCopy.padded, "analyst_url");
    });

    const table = await tableUrls(f);
    expect(table).toContain(secCopy.padded);
    expect(table.includes(url)).toBe(listedToo);
    const listed = await handedOffUrls(f);
    expect(listed.unread).toEqual(listedToo ? [url] : []);
    expect(listed.partner).toEqual(listed.unread);
});

test("a filing document whose SEC reading failed keeps its copy listed", async () => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const sourceId = await addFoundSource(ctx, f, secCopy.read, "sec");
        await ctx.db.insert("sourceCaptures", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId,
            executionGeneration: 3,
            captureKey: "failed-sec-reading",
            requestInputHash: "failed-sec-reading-input",
            status: "unavailable",
            requestedUrl: secCopy.read,
            normalizerVersion: "test-v1",
            createdAt: 1,
            updatedAt: 1,
        });
        await addFoundSource(ctx, f, secCopy.mirror);
    });

    const listed = await handedOffUrls(f);
    expect(listed.unread).toEqual([secCopy.mirror]);
    expect(listed.partner).toEqual([secCopy.mirror]);
    expect(listed.table).toEqual(
        expect.arrayContaining([secCopy.read, secCopy.mirror]),
    );
});

test("source rows expose the reconciled timestamp without SEC fetch or capture provenance", async () => {
    const f = await seedCapturedSources();
    const owner = f.t.withIdentity({ subject: f.userId });
    const row = async () =>
        (
            await owner.query(api.sourcesWorkspace.listSources, {
                runId: f.runId,
            })
        )?.find(({ sourceId }) => sourceId === f.sourceId);
    const fetchId = await f.t.run(async ({ db }) => {
        const run = await db.get(f.runId);
        const cik =
            run?.companySnapshot?.cik ??
            (run?.companyId ? (await db.get(run.companyId))?.cik : undefined);
        assert(cik);
        await db.patch(f.sourceId, { dateEvidence: [] });
        return db.insert("secFilingIndexFetches", {
            cik,
            url: secSubmissionsUrl(cik),
            source: "recent",
            rowCount: 1,
            settledAt: Date.UTC(2026, 4, 7),
        });
    });
    const undated = await row();
    assert(undated);
    expect(undated).not.toHaveProperty("publishedAt");
    expect(undated).not.toHaveProperty("dateKind");
    const first = {
        kind: "filing",
        value: "2026-05-07",
        precision: "day",
        origin: {
            kind: "sec_field",
            label: "filingDate",
            raw: "2026-05-07",
            fetchId,
        },
        captureId: f.captureId,
    } as const;
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            dateEvidence: [first],
        }),
    );
    expect(await row()).toEqual({
        ...undated,
        publishedAt: Date.UTC(2026, 4, 7),
        dateKind: "filing",
    });
    const publicationId = await f.t.run((ctx) =>
        ctx.db.insert("sources", {
            dateEvidence: [
                {
                    kind: "publication",
                    value: "2023-06-15",
                    precision: "day",
                    origin: {
                        kind: "metadata",
                        label: "article:published_time",
                        raw: "2023-06-15",
                    },
                },
            ],
            runId: f.runId,
            canonicalUrl: "https://example.com/published-article",
            title: "Published article",
            origin: "exa",
            category: "news",
            createdAt: 2,
        }),
    );
    const published = (
        await owner.query(api.sourcesWorkspace.listSources, {
            runId: f.runId,
        })
    )?.find((entry) => entry.sourceId === publicationId);
    expect(published).toMatchObject({
        publishedAt: Date.UTC(2023, 5, 15),
        dateKind: "publication",
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            dateEvidence: [
                first,
                {
                    ...first,
                    value: "2026-05-08",
                    origin: { ...first.origin, raw: "2026-05-08" },
                },
            ],
        }),
    );
    expect(await row()).toEqual(undated);
});
