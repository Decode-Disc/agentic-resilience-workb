import "@/__tests__/setup/public-dns";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { readSourcesCoverage } from "@convex/domain/sources";
import { domainSnapshot } from "@convex/execution/agentDefinition";
import { afterEach, assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
    retainFixtureOutput,
} from "@/__tests__/setup/pi-mission";
import { readRetainedBody } from "@/__tests__/setup/retained-history";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    seedCapturedSources,
    unexaminedGapDeclaration,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const examiner = vi.hoisted(() => vi.fn());
vi.mock("@convex/integrations/documentaryControl", () => ({
    examineDocumentaryContributions: examiner,
}));
restoreTestGlobalsAfterEach();
afterEach(() => {
    examiner.mockReset();
});

/** Rebinds a request to a distinct real mission copied from its current owner. */
async function patchToForeignMission(
    ctx: MutationCtx,
    requestId: Id<"agentOperationRequests">,
) {
    const request = await ctx.db.get(requestId);
    assert(request);
    const mission = await ctx.db.get(request.missionId);
    assert(mission);
    const { _id, _creationTime, ...fields } = mission;
    const foreignMissionId = await ctx.db.insert("agentMissions", {
        ...fields,
        requestKey: `${fields.requestKey}-foreign`,
        objectiveKey: `${fields.objectiveKey}-foreign`,
    });
    await ctx.db.patch(requestId, { missionId: foreignMissionId });
}

/** A configured examiner that supports every contribution it is given, so admitted evidence is persisted. */
async function installSupportingExaminer(
    f: Awaited<ReturnType<typeof seedCapturedSources>>,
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
            output: scopedFixtureControl(
                input.contributions,
                input.contributions.map((c: { id: string }) => ({
                    contributionId: c.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Supported context.",
                })),
            ),
        };
    });
}

async function qualifyObservedPassage() {
    const f = await seedCapturedSources();
    await installSupportingExaminer(f);
    const read = await f.t.run((ctx) =>
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_status", (q) =>
                q.eq("missionId", f.missionId).eq("status", "completed"),
            )
            .first(),
    );
    assert(read?.input.kind === "search_available_material");
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "observed-evidence",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(
        JSON.parse(begun.inputJson).triggeringRequestsAndResults,
    ).toContainEqual(
        expect.objectContaining({
            requestId: f.readRequestId,
            status: "completed",
            adopted: true,
        }),
    );
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "observed-evidence",
                    name: "submit_documentary_qualification",
                    inputJson: JSON.stringify({
                        sourceId: f.sourceId,
                        captureId: f.captureId,
                        producer: { state: "not_established" },
                        changes: [
                            {
                                contribution: {
                                    needIds: ["common-context"],
                                    statement:
                                        "The source describes the workflow.",
                                    period: "undated",
                                    modality: "description",
                                    attribution: "Publisher",
                                    kind: "context",
                                    evidence: [
                                        {
                                            readRequestId: read._id,
                                            passageOrder: f.passage.order,
                                        },
                                    ],
                                },
                            },
                        ],
                    }),
                },
            ],
        },
    });
    assert(finished.requestIds[0]);
    const result = await dispatchSourcesOperation(f.t, {
        requestId: finished.requestIds[0],
        expectedGeneration: 4,
    });
    expect(result.kind).toBe("success");
    const qualification = await f.t.run((ctx) =>
        ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .take(3),
    );
    const retained = qualification.find(
        (task) => task.output.kind === "documentary_qualification",
    );
    assert(retained?.output.kind === "documentary_qualification");
    expect(retained.output.contributions[0]?.evidence).toEqual([
        {
            captureId: f.captureId,
            passageOrder: f.passage.order,
            quotation: f.passage.quotation,
        },
    ]);
    await f.t.mutation(internal.execution.invocations.settle, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
    });
    return {
        ...f,
        qualification: retained,
        qualificationRequestId: finished.requestIds[0],
    };
}

test("a qualification selects an observed passage and retains its exact quotation without model transcription", async () => {
    const f = await qualifyObservedPassage();
    assert(f.qualification.output.kind === "documentary_qualification");
    const [contribution] = f.qualification.output.contributions;
    assert(contribution);
    const observationsRows = await f.t.run(async (ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_run_and_native_input_sequence", (q) =>
                q.eq("runId", f.runId).gt("nativeInputSequence", 0),
            )
            .collect(),
    );
    const observations = await Promise.all(
        observationsRows.map(async (event) =>
            event.contextObservation
                ? JSON.parse(
                      await readRetainedBody(
                          f.t,
                          event.contextObservation.textId,
                      ),
                  )
                : null,
        ),
    );
    expect(observations).toContainEqual(
        expect.objectContaining({
            event: "contributions_qualified",
            taskId: f.qualification._id,
            contributions: expect.any(Array),
            control: {
                findings: expect.objectContaining({
                    [contribution.id]: expect.objectContaining({
                        conclusion: "supported",
                        needs: { "common-context": "context_only" },
                    }),
                }),
                restrictions: [],
            },
        }),
    );
});

/** An invocation over a passage with one recorded qualification, ready to submit changes to it. */
async function beginObservedQualificationChange(taskKey: string) {
    const f = await qualifyObservedPassage();
    assert(f.qualification.output.kind === "documentary_qualification");
    const first = f.qualification.output.contributions[0];
    assert(first);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey,
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    return { f, first, begun };
}

test.each([
    { contributionId: "", legacy: false },
    { contributionId: "   ", legacy: false },
    { contributionId: "", legacy: true },
    { contributionId: "   ", legacy: true },
    { contributionId: "src-invented-identity", legacy: false },
    { contributionId: "src-invented-identity", legacy: true },
])("Sources refuses a supplied blank or unobserved contribution identity '$contributionId' (legacy: $legacy) as an input mistake", async ({
    contributionId,
    legacy,
}) => {
    const { f, first, begun } = await beginObservedQualificationChange(
        "blank-contribution-identity",
    );
    const { id: _id, version: _version, ...contribution } = first;
    if (legacy) {
        const snapshot = JSON.parse(begun.inputJson);
        const work = domainSnapshot(snapshot).activeWork as Record<
            string,
            unknown
        >;
        delete work.qualificationInputVersion;
        await f.t.run((ctx) =>
            ctx.db.patch(begun.invocationId, {
                inputJson: JSON.stringify(snapshot),
                inputContentHash: undefined,
                sourcesOperationAdmission: undefined,
            }),
        );
    }
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "blank-identity",
                    name: "submit_documentary_qualification",
                    inputJson: JSON.stringify({
                        sourceId: f.sourceId,
                        captureId: f.captureId,
                        ...(legacy
                            ? { expectedTaskId: f.qualification._id }
                            : {}),
                        changes: [
                            {
                                contributionId,
                                contribution: {
                                    ...contribution,
                                    evidence: [
                                        {
                                            readRequestId: f.readRequestId,
                                            passageOrder: f.passage.order,
                                        },
                                    ],
                                },
                            },
                        ],
                    }),
                },
            ],
        },
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "unavailable",
        code: "qualification_invalid",
        issues: [
            {
                path: "changes[0].contributionId",
                expected: expect.stringContaining("Omit"),
            },
        ],
    });
    expect(examiner).toHaveBeenCalledTimes(1);
    const current = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(current?.sourcesMission?.qualifications).toEqual([
        f.qualification._id,
    ]);
    expect(await f.t.run((ctx) => ctx.db.get(f.qualification._id))).toEqual(
        f.qualification,
    );
});

test.each([
    false,
    true,
])("Sources replays a retained legacy qualification response with stale version %s using its admitted input contract", async (stale) => {
    const f = await qualifyObservedPassage();
    assert(f.qualification.output.kind === "documentary_qualification");
    const first = f.qualification.output.contributions[0];
    assert(first);
    const { id, version, evidence: _evidence, ...content } = first;
    const args = {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "retained-legacy-qualification",
        provenance: "simulation" as const,
    };
    const begun = await beginFixtureInvocation(f.t, args);
    assert(begun.kind === "ready");
    // Reconstruct the immutable snapshot admitted before semantic-only model inputs.
    const snapshot = JSON.parse(begun.inputJson);
    const work = domainSnapshot(snapshot).activeWork as Record<string, unknown>;
    delete work.qualificationInputVersion;
    work.contributionObservations = [
        {
            taskId: f.qualification._id,
            captureId: f.captureId,
        },
    ];
    const inputJson = JSON.stringify(snapshot);
    await f.t.run((ctx) =>
        ctx.db.patch(begun.invocationId, {
            inputJson,
            inputContentHash: undefined,
            sourcesOperationAdmission: undefined,
        }),
    );
    const response = {
        kind: "operations" as const,
        requests: [
            {
                callId: "legacy-correction",
                name: "submit_documentary_qualification",
                inputJson: JSON.stringify({
                    sourceId: f.sourceId,
                    captureId: f.captureId,
                    expectedTaskId: f.qualification._id,
                    changes: [
                        {
                            contributionId: id,
                            expectedVersion: stale ? version + 1 : version,
                            contribution: {
                                ...content,
                                statement:
                                    "A retained legacy correction with an explicit scope.",
                                evidence: [
                                    {
                                        readRequestId: f.readRequestId,
                                        passageOrder: f.passage.order,
                                    },
                                ],
                            },
                        },
                    ],
                }),
            },
        ],
    };
    await retainFixtureOutput(f.t, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        responseJson: JSON.stringify(response),
    });
    const resumed = await beginFixtureInvocation(f.t, args);
    expect(resumed).toEqual({ ...begun, inputJson });
    const retained = await f.t.run((ctx) => ctx.db.get(begun.invocationId));
    assert(retained?.receivedOutputJson);
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: JSON.parse(retained.receivedOutputJson),
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    const result = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject(
        stale
            ? { kind: "unavailable", code: "qualification_version_conflict" }
            : { kind: "success" },
    );
    const current = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const taskId = preparation?.sourcesMission?.qualifications[0];
        assert(taskId);
        return ctx.db.get(taskId);
    });
    expect(current?.output).toMatchObject({
        contributions: [{ id, version: stale ? 1 : 2 }],
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.qualification._id))).toEqual(
        f.qualification,
    );
});

test("Sources refuses a contribution corrected twice in one submission as an input mistake", async () => {
    const { f, first, begun } = await beginObservedQualificationChange(
        "repeated-contribution-identity",
    );
    const { id, version: _version, evidence: _evidence, ...content } = first;
    const correction = (statement: string) => ({
        contributionId: id,
        contribution: {
            ...content,
            statement,
            evidence: [
                {
                    readRequestId: f.readRequestId,
                    passageOrder: f.passage.order,
                },
            ],
        },
    });
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "repeated-identity",
                    name: "submit_documentary_qualification",
                    inputJson: JSON.stringify({
                        sourceId: f.sourceId,
                        captureId: f.captureId,
                        changes: [
                            correction("A first correction of the workflow."),
                            correction("A second correction of the workflow."),
                        ],
                    }),
                },
            ],
        },
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "unavailable",
        code: "qualification_invalid",
        issues: [
            {
                path: "changes[1].contributionId",
                expected: expect.stringContaining("at most once"),
            },
        ],
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.qualification._id))).toEqual(
        f.qualification,
    );
});

test("Sources adds to and corrects an observed qualification without model-supplied versions", async () => {
    const f = await qualifyObservedPassage();
    assert(f.qualification.output.kind === "documentary_qualification");
    const first = f.qualification.output.contributions[0];
    assert(first);
    const { id, version: _version, evidence: _evidence, ...content } = first;
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "semantic-qualification-changes",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "semantic-changes",
                    name: "submit_documentary_qualification",
                    inputJson: JSON.stringify({
                        sourceId: f.sourceId,
                        captureId: f.captureId,
                        changes: [
                            {
                                contributionId: id,
                                contribution: {
                                    ...content,
                                    statement:
                                        "The publisher describes the same workflow with an explicit scope.",
                                    evidence: [
                                        {
                                            readRequestId: f.readRequestId,
                                            passageOrder: f.passage.order,
                                        },
                                    ],
                                },
                            },
                            {
                                distinctFromExisting: true,
                                contribution: {
                                    ...content,
                                    statement:
                                        "This additional context retains its own contribution identity.",
                                    evidence: [
                                        {
                                            readRequestId: f.readRequestId,
                                            passageOrder: f.passage.order,
                                        },
                                    ],
                                },
                            },
                        ],
                    }),
                },
            ],
        },
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        input: {
            expectedTaskId: f.qualification._id,
            changes: [
                { contributionId: id, expectedVersion: 1 },
                {
                    contribution: {
                        statement:
                            "This additional context retains its own contribution identity.",
                    },
                },
            ],
        },
    });
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const current = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const taskId = preparation?.sourcesMission?.qualifications[0];
        assert(taskId);
        return ctx.db.get(taskId);
    });
    assert(current?.output.kind === "documentary_qualification");
    expect(current.output.contributions).toHaveLength(2);
    expect(current.output.contributions[0]).toMatchObject({ id, version: 2 });
    expect(current.output.contributions[1]).toMatchObject({ version: 1 });
    expect(await f.t.run((ctx) => ctx.db.get(f.qualification._id))).toEqual(
        f.qualification,
    );
});

test("a second submission for one document in the same turn is refused, and a later turn adds to what the first recorded", async () => {
    const f = await qualifyObservedPassage();
    assert(f.qualification.output.kind === "documentary_qualification");
    const first = f.qualification.output.contributions[0];
    assert(first);
    const { id: _id, version: _version, evidence: _e, ...content } = first;
    const turn = async (taskKey: string, statements: string[]) => {
        const begun = await beginFixtureInvocation(f.t, {
            missionId: f.missionId,
            expectedGeneration: 4,
            taskKey,
            provenance: "simulation",
        });
        assert(begun.kind === "ready");
        const { requestIds } = await f.t.mutation(
            internal.execution.invocations.finish,
            {
                invocationId: begun.invocationId,
                expectedGeneration: 4,
                response: {
                    kind: "operations",
                    requests: statements.map((statement) => ({
                        callId: statement,
                        name: "submit_documentary_qualification",
                        inputJson: JSON.stringify({
                            sourceId: f.sourceId,
                            captureId: f.captureId,
                            changes: [
                                {
                                    distinctFromExisting: true,
                                    contribution: {
                                        ...content,
                                        statement,
                                        evidence: [
                                            {
                                                readRequestId: f.readRequestId,
                                                passageOrder: f.passage.order,
                                            },
                                        ],
                                    },
                                },
                            ],
                        }),
                    })),
                },
            },
        );
        const results = [];
        for (const requestId of requestIds)
            results.push(
                await dispatchSourcesOperation(f.t, {
                    requestId,
                    expectedGeneration: 4,
                }),
            );
        return results;
    };
    expect(
        await turn("same-turn", ["First addition.", "Second addition."]),
    ).toMatchObject([
        { kind: "success" },
        { kind: "unavailable", code: "qualification_version_conflict" },
    ]);
    expect(await turn("later-turn", ["Second addition."])).toMatchObject([
        { kind: "success" },
    ]);
    const current = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const taskId = preparation?.sourcesMission?.qualifications[0];
        assert(taskId);
        return ctx.db.get(taskId);
    });
    assert(current?.output.kind === "documentary_qualification");
    expect(current.output.contributions.map((c) => c.statement)).toEqual([
        first.statement,
        "First addition.",
        "Second addition.",
    ]);
});

test("Sources preserves the invocation's observed qualification when another writer commits a newer one", async () => {
    const f = await qualifyObservedPassage();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "stale-qualification-observation",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(
        await f.t.run((ctx) => ctx.db.get(begun.invocationId)),
    ).toMatchObject({
        sourcesOperationAdmission: {
            activeWork: {
                qualificationInputVersion: "observed_v1",
                contributionObservations: [
                    { taskId: f.qualification._id, captureId: f.captureId },
                ],
            },
        },
    });
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        const { _id, _creationTime, ...task } = f.qualification;
        assert(task.output.kind === "documentary_qualification");
        const newerId = await ctx.db.insert("aiTaskResults", {
            ...task,
            output: { ...task.output, version: 2, previousTaskId: _id },
        });
        await ctx.db.patch(preparation._id, {
            sourcesMission: {
                ...preparation.sourcesMission,
                qualifications: [newerId],
            },
        });
    });
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "stale-change",
                    name: "submit_documentary_qualification",
                    inputJson: JSON.stringify({
                        sourceId: f.sourceId,
                        captureId: f.captureId,
                        changes: [
                            {
                                contribution: {
                                    needIds: ["common-context"],
                                    statement: "Additional context.",
                                    period: "undated",
                                    modality: "description",
                                    attribution: "Publisher",
                                    kind: "context",
                                    evidence: [
                                        {
                                            readRequestId: f.readRequestId,
                                            passageOrder: f.passage.order,
                                        },
                                    ],
                                },
                            },
                        ],
                    }),
                },
            ],
        },
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        input: { expectedTaskId: f.qualification._id },
    });
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "unavailable",
        code: "qualification_version_conflict",
    });
    expect(examiner).toHaveBeenCalledTimes(1);
});

test("Sources completes from semantic need outcomes while the domain supplies the admitted revision and mandatory work", async () => {
    const f = await qualifyObservedPassage();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "observed-completion",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const result = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(),
                    unperformed: [],
                },
            ],
        },
    });
    expect(result.kind).toBe("completed");
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.result).toMatchObject({
        outcome: "complete",
        needListRevision: 1,
        needs: [
            {
                needId: "common-context",
                workRequestIds: [f.qualificationRequestId],
            },
        ],
    });
    expect(preparation?.sourcesMission?.result?.documents).toHaveLength(1);
});

test("mission refuses a passage present in the index but absent from the selected read result before examiner work", async () => {
    const f = await seedCapturedSources();
    const readRequestId = f.readRequestId;
    await f.t.run(async (ctx) => {
        const { _id, _creationTime, ...passage } = f.passage;
        await ctx.db.insert("sourceSearchPassages", { ...passage, order: 999 });
    });
    const input = {
        kind: "submit_documentary_qualification" as const,
        sourceId: f.sourceId,
        captureId: f.captureId,
        expectedTaskId: null,
        producer: { state: "not_established" as const },
        changes: [
            {
                contribution: {
                    needIds: ["common-context"],
                    statement: "Context",
                    attribution: "Publisher",
                    period: "undated",
                    modality: "description",
                    kind: "context" as const,
                    evidence: [{ readRequestId, passageOrder: 999 }],
                },
            },
        ],
    };
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "unobserved-passage",
            input,
        },
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject({
        kind: "unavailable",
        code: "documentary_quote_invalid",
    });
    expect(examiner).not.toHaveBeenCalled();
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(0);
});

test("a contribution naming a search answer instead of a reading is refused", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedCapturedSources();
    await installSupportingExaminer(f);
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json({
                results: [
                    {
                        id: "agreement",
                        url: "https://example.com/agreement",
                        title: "Agreement",
                        highlights: [f.passage.quotation],
                    },
                ],
            }),
        ),
    );
    const searchRequestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "search-answer",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Claims agreement",
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId: searchRequestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "cite-search-answer",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Context",
                            attribution: "Publisher",
                            period: "undated",
                            modality: "description",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: searchRequestId,
                                    passageOrder: f.passage.order,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );

    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "unavailable",
        code: "documentary_quote_invalid",
    });
    expect(examiner).not.toHaveBeenCalled();
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission,
    ).toMatchObject({ controls: 0, qualifications: [] });
});

test.each([
    "foreign-run",
    "foreign-mission",
    "not-adopted",
    "adoption-refused",
    "failed",
    "capture-hash",
    "changed-quotation",
] as const)("a qualification rejects %s observed material without consuming control allowance", async (variant) => {
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const read = await ctx.db.get(f.readRequestId);
        assert(
            read?.pin?.kind === "documentary_v1" &&
                read.pin.target.kind === "capture" &&
                read.outcome?.kind === "success",
        );
        if (variant === "foreign-run") {
            const run = await ctx.db.get(f.runId);
            assert(run);
            const { _id, _creationTime, ...fields } = run;
            const otherRun = await ctx.db.insert("researchRuns", {
                ...fields,
                executionStatus: "idle",
            });
            await ctx.db.patch(read._id, { runId: otherRun });
        } else if (variant === "foreign-mission") {
            await patchToForeignMission(ctx, read._id);
        } else if (variant === "not-adopted") {
            await ctx.db.patch(read._id, { adoptedAt: undefined });
        } else if (variant === "adoption-refused") {
            await ctx.db.patch(read._id, {
                adoptionRefusalCode: "stale_execution",
            });
        } else if (variant === "failed") {
            await ctx.db.patch(read._id, {
                outcome: { kind: "unavailable", code: "retrieval_failed" },
            });
        } else if (variant === "capture-hash") {
            assert(read.pin.target.kind === "capture");
            await ctx.db.patch(read._id, {
                pin: {
                    ...read.pin,
                    target: {
                        ...read.pin.target,
                        contentHash: "different-content",
                    },
                },
            });
        } else {
            const result = JSON.parse(read.outcome.valueJson);
            result.passages[0].exactQuote = "Invented quotation";
            await ctx.db.patch(read._id, {
                outcome: { ...read.outcome, valueJson: JSON.stringify(result) },
            });
        }
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "invalid-observation",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                producer: { state: "not_established" },
                changes: [
                    {
                        contribution: {
                            needIds: ["common-context"],
                            statement: "Context",
                            attribution: "Publisher",
                            period: "undated",
                            modality: "reported",
                            kind: "context",
                            evidence: [
                                {
                                    readRequestId: f.readRequestId,
                                    passageOrder: f.passage.order,
                                },
                            ],
                        },
                    },
                ],
            },
        },
    );
    expect(
        await dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "unavailable", code: "documentary_quote_invalid" });
    expect(examiner).not.toHaveBeenCalled();
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission,
    ).toMatchObject({ controls: 0, qualifications: [] });
});

test.each([
    "chosen-read",
    "missing-read",
    "duplicate-read",
] as const)("completion preserves explicit semantic gap and %s accounting", async (variant) => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "explicit-reading",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const readRequestIds =
        variant === "chosen-read"
            ? [f.readRequestId]
            : variant === "duplicate-read"
              ? [f.readRequestId, f.readRequestId]
              : [];
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(
                        "The examined passage does not establish the requested economics.",
                    ),
                    unperformed: [],
                    readRequestIds,
                },
            ],
        },
    });
    if (variant === "chosen-read") {
        expect(outcome).toMatchObject({ kind: "completed" });
        expect(
            (await f.t.run((ctx) => ctx.db.get(f.preparationId)))
                ?.sourcesMission?.result,
        ).toMatchObject({
            outcome: "complete",
            documents: [],
            needs: [
                {
                    gap: gapDeclaration(
                        "The examined passage does not establish the requested economics.",
                    ),
                    workRequestIds: [f.readRequestId],
                },
            ],
        });
    } else {
        expect(outcome).toMatchObject({
            kind: "blocked",
            code: "completion_correction_required",
        });
        expect(
            (await f.t.run((ctx) => ctx.db.get(f.preparationId)))
                ?.sourcesMission?.result,
        ).toBeUndefined();
    }
});

test.each([
    "adopted",
    "not-adopted",
    "foreign-mission",
    "failed",
    "capture-hash",
] as const)("a contextual-only gap requires an admitted reading: %s", async (variant) => {
    const f = await seedCapturedSources();
    const seedRead = await f.t.run((ctx) => ctx.db.get(f.readRequestId));
    assert(seedRead?.outcome?.kind === "success");
    const passageReference = JSON.parse(
        seedRead.outcome.valueJson,
    ).passages.find(
        (passage: { passageOrder: number }) =>
            passage.passageOrder === f.passage.order,
    )?.reference;
    assert(typeof passageReference === "string");
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "examine-gap-in-context",
            input: {
                kind: "read_in_context",
                reference: passageReference,
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const read = await f.t.run((ctx) => ctx.db.get(requestId));
    expect(read).toMatchObject({
        status: "completed",
        input: { kind: "read_in_context" },
        adoptedAt: expect.any(Number),
    });
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "contextual-gap",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    if (variant !== "adopted") {
        await f.t.run(async (ctx) => {
            const retained = await ctx.db.get(requestId);
            assert(
                retained?.pin?.kind === "documentary_v1" &&
                    retained.pin.target.kind === "capture",
            );
            if (variant === "not-adopted")
                await ctx.db.patch(requestId, { adoptedAt: undefined });
            else if (variant === "foreign-mission")
                await patchToForeignMission(ctx, requestId);
            else if (variant === "failed")
                await ctx.db.patch(requestId, {
                    outcome: { kind: "unavailable", code: "retrieval_failed" },
                });
            else
                await ctx.db.patch(requestId, {
                    pin: {
                        ...retained.pin,
                        target: {
                            ...retained.pin.target,
                            contentHash: "different-capture",
                        },
                    },
                });
        });
    }
    if (variant === "adopted")
        // A coverage policy makes the stated gap's assessment observable.
        await f.t.run(async (ctx) => {
            const saved = await ctx.db.get(f.preparationId);
            assert(saved?.sourcesMission);
            await ctx.db.patch(f.preparationId, {
                sourcesMission: {
                    ...saved.sourcesMission,
                    coveragePolicy: {
                        version: "sources_coverage_v1",
                        preset: "independent_scrutiny",
                    },
                },
            });
        });
    const gap = gapDeclaration(
        "The requested economics.",
        "The examined passage does not establish them",
    );
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap,
                    unperformed: [],
                    readRequestIds: [requestId],
                },
            ],
        },
    });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    if (variant === "adopted") {
        expect(outcome, JSON.stringify(outcome)).toMatchObject({
            kind: "completed",
        });
        expect(preparation?.sourcesMission?.result).toMatchObject({
            outcome: "complete",
            documents: [],
            needs: [
                { needId: "common-context", gap, workRequestIds: [requestId] },
            ],
        });
        const coverage = await f.t.run(async (ctx) => {
            const saved = await ctx.db.get(f.preparationId);
            assert(saved);
            return readSourcesCoverage(ctx, saved);
        });
        expect(coverage?.assessments).toEqual([
            expect.objectContaining({
                needId: "common-context",
                statement:
                    "The requested economics. The examined passage does not establish them.",
                readings: [
                    expect.objectContaining({ passageOrder: f.passage.order }),
                ],
            }),
        ]);
    } else {
        expect(outcome).toMatchObject({
            kind: "blocked",
            code:
                variant === "capture-hash"
                    ? "documentary_quote_invalid"
                    : "completion_correction_required",
        });
        expect(preparation?.sourcesMission?.result).toBeUndefined();
        expect(
            (await f.t.run((ctx) => ctx.db.get(f.missionId)))?.status,
        ).not.toBe("completed");
    }
    expect(preparation?.sourcesMission).toMatchObject({
        controls: 0,
        qualifications: [],
    });
    expect(examiner).not.toHaveBeenCalled();
});

test("a fully treated need without a gap declaration is refused before any material is persisted", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "missing-gap-declaration",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "completion_submission",
            call: {
                callId: "missing-gap-declaration",
                inputJson: JSON.stringify({
                    kind: "complete",
                    needs: [
                        {
                            needId: "common-context",
                            unperformed: [],
                            readRequestIds: [f.readRequestId],
                        },
                    ],
                }),
            },
        },
    });
    expect(outcome).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: {
            code: "invalid_completion",
            issues: expect.arrayContaining([
                expect.objectContaining({ path: "needs[0].gap" }),
            ]),
        },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("a stated gap persists from the proposal and projects to the Sources workspace", async () => {
    const f = await seedCapturedSources();
    const statement =
        "The examined search establishes only the publisher's own description.";
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "stated-gap",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begun.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration(statement),
                        unperformed: [],
                        readRequestIds: [f.readRequestId],
                    },
                ],
            },
        }),
    ).toMatchObject({ kind: "completed" });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.result?.needs[0]?.gap).toEqual(
        gapDeclaration(statement),
    );
    const overview = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.overview, { runId: f.runId });
    expect(
        overview?.needs.find((need) => need.id === "common-context")?.gap,
    ).toEqual({ points: [{ missing: statement, detail: null }] });
});

test.each([
    { points: [], path: "needs[0].gap.points" },
    {
        points: [{ missing: "  ", detail: null }],
        path: "needs[0].gap.points[0].missing",
    },
    {
        points: [
            { missing: "Renewal figures", detail: null },
            { missing: "Contract terms", detail: " " },
        ],
        path: "needs[0].gap.points[1].detail",
    },
])("a stated gap without a usable point is refused at $path", async ({
    points,
    path,
}) => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "blank-stated-gap",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap: { kind: "stated", points },
                    unperformed: [],
                    readRequestIds: [f.readRequestId],
                },
            ],
        },
    });
    expect(outcome).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: {
            code: "sources_need_invalid",
            issues: expect.arrayContaining([expect.objectContaining({ path })]),
        },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("a stated gap without examined material is refused", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "unexamined-stated-gap",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    // No reading cited: the stated gap has no examined basis.
                    gap: gapDeclaration("Nothing was available."),
                    unperformed: ["The retained read was not examined."],
                },
            ],
        },
    });
    expect(outcome).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: { code: "documentary_gap_not_examined" },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("none_identified persists on a need with contributions and has no workspace display", async () => {
    const f = await qualifyObservedPassage();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "none-identified",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begun.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration(),
                        unperformed: [],
                    },
                ],
            },
        }),
    ).toMatchObject({ kind: "completed" });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.result?.needs[0]).toMatchObject({
        gap: { kind: "none_identified" },
        contributions: [expect.anything()],
    });
    const overview = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.overview, { runId: f.runId });
    expect(
        overview?.needs.find((need) => need.id === "common-context"),
    ).toMatchObject({ outcome: "prepared" });
    expect(
        overview?.needs.find((need) => need.id === "common-context"),
    ).not.toHaveProperty("gap");
});

test("a need with unperformed work still accepts an explicit none_identified declaration", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "unperformed-with-declaration",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begun.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration(),
                        unperformed: ["The saved material was not qualified."],
                        readRequestIds: [f.readRequestId],
                    },
                ],
            },
        }),
    ).toMatchObject({ kind: "completed" });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.result?.needs[0]).toMatchObject({
        gap: { kind: "none_identified" },
        unperformed: ["The saved material was not qualified."],
    });
});

test("not_examined persists on an unexamined need with unperformed work and has no workspace display", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "not-examined",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const reason = "No search or reading examined this need.";
    expect(
        await f.t.mutation(internal.execution.invocations.finish, {
            invocationId: begun.invocationId,
            expectedGeneration: 4,
            response: {
                kind: "complete",
                needs: [
                    {
                        needId: "common-context",
                        gap: unexaminedGapDeclaration(),
                        unperformed: [reason],
                    },
                ],
            },
        }),
    ).toMatchObject({ kind: "completed" });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.result?.needs[0]).toMatchObject({
        gap: { kind: "not_examined" },
        unperformed: [reason],
    });
    const overview = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.overview, { runId: f.runId });
    const need = overview?.needs.find((entry) => entry.id === "common-context");
    expect(need).toMatchObject({
        outcome: "unperformed",
        unperformed: [reason],
    });
    expect(need).not.toHaveProperty("gap");
});

test("none_identified on an unexamined need is refused", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "unexamined-none-identified",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(),
                    unperformed: ["The saved material was not qualified."],
                },
            ],
        },
    });
    expect(outcome).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: {
            code: "documentary_gap_not_examined",
            issues: expect.arrayContaining([
                expect.objectContaining({ path: "needs[0].gap" }),
            ]),
        },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("not_examined on an examined need is refused", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "examined-not-examined",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap: unexaminedGapDeclaration(),
                    unperformed: ["The remaining lead was not read."],
                    readRequestIds: [f.readRequestId],
                },
            ],
        },
    });
    expect(outcome).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: {
            code: "documentary_need_examined",
            issues: expect.arrayContaining([
                expect.objectContaining({ path: "needs[0].gap" }),
            ]),
        },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("not_examined without unperformed work is refused", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "not-examined-without-unperformed",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap: unexaminedGapDeclaration(),
                    unperformed: [],
                },
            ],
        },
    });
    expect(outcome).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: {
            code: "sources_need_unresolved",
            issues: expect.arrayContaining([
                expect.objectContaining({ path: "needs[0]" }),
            ]),
        },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("none_identified on an empty need without unperformed work is unresolved", async () => {
    const f = await seedCapturedSources();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "empty-none-identified",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const outcome = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "complete",
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(),
                    unperformed: [],
                    readRequestIds: [f.readRequestId],
                },
            ],
        },
    });
    expect(outcome).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: { code: "sources_need_unresolved" },
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.result,
    ).toBeUndefined();
});

test("an unchanged observed contribution preserves version three and earlier qualification snapshots", async () => {
    const f = await qualifyObservedPassage();
    let before = f.qualification;
    const correctedStatement =
        "The source describes workflow context for the issuer.";
    for (const [cause, statement, expectedVersion] of [
        ["expand-context", "The source describes workflow context.", 2],
        ["issuer-context", correctedStatement, 3],
        ["unchanged-context", correctedStatement, 3],
    ] as const) {
        assert(before.output.kind === "documentary_qualification");
        const contribution = before.output.contributions[0];
        assert(contribution);
        const { id, version, evidence: _evidence, ...content } = contribution;
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause,
                input: {
                    kind: "submit_documentary_qualification",
                    sourceId: f.sourceId,
                    captureId: f.captureId,
                    expectedTaskId: before._id,
                    changes: [
                        {
                            contributionId: id,
                            expectedVersion: version,
                            contribution: {
                                ...content,
                                statement,
                                evidence: [
                                    {
                                        readRequestId: f.readRequestId,
                                        passageOrder: f.passage.order,
                                    },
                                ],
                            },
                        },
                    ],
                },
            },
        );
        expect(
            await dispatchSourcesOperation(f.t, {
                requestId,
                expectedGeneration: 4,
            }),
        ).toMatchObject({ kind: "success" });
        const after = await f.t.run(async (ctx) => {
            const preparation = await ctx.db.get(f.preparationId);
            const taskId = preparation?.sourcesMission?.qualifications[0];
            assert(taskId);
            return ctx.db.get(taskId);
        });
        assert(after?.output.kind === "documentary_qualification");
        expect(after.output.contributions).toEqual([
            {
                ...contribution,
                statement,
                version: expectedVersion,
            },
        ]);
        expect(await f.t.run((ctx) => ctx.db.get(before._id))).toEqual(before);
        if (cause === "unchanged-context") {
            expect(after.output.contributions).toEqual(
                before.output.contributions,
            );
            expect(after.output.controlTaskId).toBe(
                before.output.controlTaskId,
            );
        }
        before = after;
    }
    expect(await f.t.run((ctx) => ctx.db.get(f.qualification._id))).toEqual(
        f.qualification,
    );
    expect(examiner).toHaveBeenCalledTimes(3);
});
