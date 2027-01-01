import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { sourceCaptureScopeKey } from "@convex/domain/sourceRetrievalPolicy";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { modelOperationOutcome } from "@convex/execution/agentDefinition";
import { afterEach, assert, expect, test, vi } from "vitest";
import { documentaryControlFixture } from "@/__tests__/setup/documentary-control";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import { dispatchSourcesOperation } from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const PASSAGE =
    "EXAMPLE WIRE (Example Wire) - Example Co described workflow software for teams.";
const ORIGINAL_STATEMENT = "Example Co described workflow software for teams.";
const SECOND_PASSAGE =
    "Example Co also documented workflow approvals for team workspaces.";
const SECOND_STATEMENT =
    "Example Co also documented workflow approvals for team workspaces.";

const examiner = vi.hoisted(() => vi.fn());
vi.mock("@convex/integrations/documentaryControl", () => ({
    examineDocumentaryContributions: examiner,
}));
restoreTestGlobalsAfterEach();
afterEach(() => {
    examiner.mockReset();
});

type Fixture = Awaited<ReturnType<typeof seedMission>>;
type Outcome = Awaited<ReturnType<typeof dispatchSourcesOperation>>;

/** Supplies a controlled examiner so no paid provider is reached on the qualification path. */
function supportingExaminer() {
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
                    diagnostic: "Supported excerpt.",
                })),
            ),
        };
    });
}

async function seedMission() {
    const f = await documentaryControlFixture("context", PASSAGE);
    supportingExaminer();
    return f;
}

async function seedTwoPassageMission() {
    const f = await documentaryControlFixture(
        "context",
        `${PASSAGE}\n\n# Workflow approvals\n\n${SECOND_PASSAGE}`,
    );
    supportingExaminer();
    const secondPassage = await f.t.run(async (ctx) => {
        const passage = await ctx.db
            .query("sourceSearchPassages")
            .withIndex("by_scope_capture_order", (q) =>
                q
                    .eq("scopeKey", sourceCaptureScopeKey(f.runId))
                    .eq("captureId", f.captureId)
                    .eq("order", f.passage.order + 1),
            )
            .first();
        assert(passage, "Expected a second indexed passage");
        return passage;
    });
    return { ...f, secondPassage };
}

function statedProducer(f: Fixture) {
    return {
        state: "stated" as const,
        name: "Example Wire",
        nature: "news_organization",
        officialWebsite: null,
        evidence: {
            readRequestId: f.readRequestId,
            passageOrder: f.passage.order,
        },
    };
}

function contribution(
    f: Fixture,
    statement: string,
    extra: Record<string, unknown> = {},
) {
    return {
        needIds: ["common-context"],
        statement,
        period: "undated",
        modality: "description",
        attribution: "Publisher",
        kind: "context",
        evidence: [
            { readRequestId: f.readRequestId, passageOrder: f.passage.order },
        ],
        ...extra,
    };
}

/** Drives a submitted qualification through the real invocation finish and operation dispatch path. */
async function submitInTurn(
    f: Fixture,
    taskKey: string,
    input: Record<string, unknown>,
) {
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey,
        provenance: "simulation",
    });
    assert(begun.kind === "ready", JSON.stringify(begun));
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 4,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: taskKey,
                    name: "submit_documentary_qualification",
                    inputJson: JSON.stringify(input),
                },
            ],
        },
    });
    const requestId = finished.requestIds[0];
    assert(requestId);
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(
        (
            await f.t.mutation(internal.execution.invocations.settle, {
                invocationId: begun.invocationId,
                expectedGeneration: 4,
            })
        ).kind,
    ).toBe("ready");
    return { requestId, outcome };
}

async function storedQualification(f: Fixture) {
    return f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const taskId =
            preparation?.sourcesMission?.qualifications.at(-1) ?? null;
        const task = taskId ? await ctx.db.get(taskId) : null;
        assert(
            task?.output.kind === "documentary_qualification",
            JSON.stringify(task?.output),
        );
        return { taskId, output: task.output };
    });
}

async function qualifyOnce(
    f: Fixture,
    taskKey: string,
    producer: Record<string, unknown> = { state: "not_established" },
) {
    const first = await submitInTurn(f, taskKey, {
        sourceId: f.sourceId,
        captureId: f.captureId,
        producer,
        changes: [{ contribution: contribution(f, ORIGINAL_STATEMENT) }],
    });
    expect(first.outcome.kind).toBe("success");
    const stored = await storedQualification(f);
    const original = stored.output.contributions[0];
    assert(original);
    return { first, stored, original };
}

async function expectUnchangedQualification(
    f: Fixture,
    stored: Awaited<ReturnType<typeof storedQualification>>,
    calls: number,
) {
    expect(examiner).toHaveBeenCalledTimes(calls);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(calls);
    expect(await storedQualification(f)).toEqual(stored);
}

function refusalIssues(outcome: Outcome) {
    // The mission forwards non-domain refusals as unavailable outcomes so their issues reach the model.
    assert(outcome.kind === "unavailable", JSON.stringify(outcome));
    expect(outcome.code).toBe("qualification_overlap_refused");
    assert("issues" in outcome && outcome.issues);
    for (const issue of outcome.issues)
        expect(issue.expected.length).toBeLessThanOrEqual(400);
    return outcome.issues;
}

function modelRendering(
    requestId: Id<"agentOperationRequests">,
    outcome: Outcome,
) {
    return JSON.parse(
        modelOperationOutcome(
            getAgentDefinition("sources_v1"),
            requestId,
            outcome,
        ),
    ) as {
        code?: string;
        issues?: { path: string; expected: string }[];
        diagnostic?: string;
    };
}

test("a replayed first qualification with a stated producer is refused before another examiner call", async () => {
    const f = await seedMission();
    const { stored, original } = await qualifyOnce(
        f,
        "first-qualification",
        statedProducer(f),
    );
    expect(examiner).toHaveBeenCalledTimes(1);
    expect(stored.output.producer?.state).toBe("stated");

    const replay = await submitInTurn(f, "replayed-first-qualification", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        producer: statedProducer(f),
        changes: [
            {
                contribution: contribution(
                    f,
                    "Example Co offers workflow software for teams.",
                ),
            },
        ],
    });
    const issues = refusalIssues(replay.outcome);
    expect(issues.map((issue) => issue.path)).toEqual([
        "producer",
        "changes[0]",
    ]);
    const passageIssue = issues.find((issue) => issue.path === "changes[0]");
    assert(passageIssue);
    expect(passageIssue.expected).toContain(original.id);
    expect(passageIssue.expected).toContain("Example Co described workflow");
    expect(passageIssue.expected).toContain(`passage(s) ${f.passage.order}`);
    expect(passageIssue.expected).toContain("Skip");

    const rendered = modelRendering(replay.requestId, replay.outcome);
    expect(rendered.code).toBe("qualification_overlap_refused");
    expect(rendered.diagnostic).toContain("Skip");
    expect(rendered.diagnostic).toContain("Example Co described workflow");
    await expectUnchangedQualification(f, stored, 1);
});

test("reworded and normalized resubmissions on the same passage are refused without a distinctFromExisting mention", async () => {
    const f = await seedMission();
    const { stored, original } = await qualifyOnce(f, "initial-qualification");

    const reworded = await submitInTurn(f, "reworded-resubmission", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        changes: [
            {
                contribution: contribution(
                    f,
                    "Example Co provides workflow software for teams.",
                ),
            },
        ],
    });
    const rewordedIssues = refusalIssues(reworded.outcome);
    expect(rewordedIssues[0]?.path).toBe("changes[0]");
    assert(rewordedIssues[0]);
    expect(rewordedIssues[0].expected).toContain(original.id);
    expect(rewordedIssues[0].expected).toContain(
        `passage(s) ${f.passage.order}`,
    );
    expect(rewordedIssues[0].expected).toContain(
        "Example Co described workflow",
    );
    expect(rewordedIssues[0].expected).toContain("Skip");

    const normalized = await submitInTurn(f, "normalized-resubmission", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        changes: [
            {
                distinctFromExisting: true,
                contribution: contribution(
                    f,
                    "  EXAMPLE CO   described workflow software for teams. ",
                ),
            },
        ],
    });
    const normalizedIssues = refusalIssues(normalized.outcome);
    expect(normalizedIssues[0]?.path).toBe("changes[0]");
    assert(normalizedIssues[0]);
    expect(normalizedIssues[0].expected).toContain(original.id);
    expect(normalizedIssues[0].expected).not.toContain("distinctFromExisting");

    await expectUnchangedQualification(f, stored, 1);
});

test("two distinct facts on one passage persist together and a later explicitly distinct fact is added", async () => {
    const f = await seedMission();
    const first = await submitInTurn(f, "two-facts-in-one-turn", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        producer: { state: "not_established" },
        changes: [
            {
                contribution: contribution(
                    f,
                    "Example Co described workflow software.",
                ),
            },
            {
                distinctFromExisting: false,
                contribution: contribution(
                    f,
                    "Example Co sells workflow software to teams.",
                ),
            },
        ],
    });
    expect(first.outcome.kind).toBe("success");
    expect(examiner).toHaveBeenCalledTimes(1);
    const afterFirst = await storedQualification(f);
    expect(afterFirst.output.contributions).toHaveLength(2);
    for (const item of afterFirst.output.contributions)
        expect(item).not.toHaveProperty("distinctFromExisting");

    const second = await submitInTurn(f, "later-distinct-fact", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        changes: [
            {
                distinctFromExisting: true,
                contribution: contribution(
                    f,
                    "The example announcement named a workflow platform for teams.",
                ),
            },
        ],
    });
    expect(second.outcome.kind).toBe("success");
    expect(examiner).toHaveBeenCalledTimes(2);
    const afterSecond = await storedQualification(f);
    expect(afterSecond.output.contributions).toHaveLength(3);
    for (const item of afterSecond.output.contributions)
        expect(item).not.toHaveProperty("distinctFromExisting");
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(2);
});

test("a stated-producer document accepts a follow-up addition without producer on a new passage", async () => {
    const f = await seedTwoPassageMission();
    const { stored } = await qualifyOnce(
        f,
        "first-qualification",
        statedProducer(f),
    );
    expect(examiner).toHaveBeenCalledTimes(1);
    expect(stored.output.producer?.state).toBe("stated");

    const followUp = await submitInTurn(f, "follow-up-addition", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        changes: [
            {
                contribution: contribution(f, SECOND_STATEMENT, {
                    evidence: [
                        {
                            readRequestId: f.readRequestId,
                            passageOrder: f.secondPassage.order,
                        },
                    ],
                }),
            },
        ],
    });
    expect(followUp.outcome.kind).toBe("success");
    expect(examiner).toHaveBeenCalledTimes(2);
    const afterFollowUp = await storedQualification(f);
    expect(afterFollowUp.output.producer).toEqual(stored.output.producer);
    expect(afterFollowUp.output.contributions).toHaveLength(2);
    expect(afterFollowUp.output.contributions.map((c) => c.statement)).toEqual([
        ORIGINAL_STATEMENT,
        SECOND_STATEMENT,
    ]);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(2);
});
