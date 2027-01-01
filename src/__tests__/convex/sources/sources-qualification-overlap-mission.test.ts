import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { modelOperationOutcome } from "@convex/execution/agentDefinition";
import { pinMissionModel } from "@convex/execution/modelConfigurationCore";
import { afterEach, assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import {
    dispatchSourcesOperation,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const PASSAGE =
    "EXAMPLE WIRE (Example Wire) - Example Co described workflow software for teams.";
const ORIGINAL_STATEMENT = "Example Co described workflow software for teams.";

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
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await seedCapturedSources({ text: PASSAGE });
    await installModel(f.t, { model: "z-ai/glm-5.3-flash" }, "sources");
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        await pinMissionModel(ctx, mission);
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.preparationId, {
            executionPlanVersion: "source_actions_v4",
        }),
    );
    supportingExaminer();
    return f;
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
    const first = await submitInTurn(f, "first-qualification", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        producer: statedProducer(f),
        changes: [{ contribution: contribution(f, ORIGINAL_STATEMENT) }],
    });
    expect(first.outcome.kind).toBe("success");
    expect(examiner).toHaveBeenCalledTimes(1);
    const stored = await storedQualification(f);
    expect(stored.output.producer?.state).toBe("stated");
    expect(stored.output.contributions).toHaveLength(1);
    const original = stored.output.contributions[0];
    assert(original);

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
    expect(passageIssue.expected).toContain(String(f.passage.order));
    expect(passageIssue.expected).toContain("Skip");

    const rendered = modelRendering(replay.requestId, replay.outcome);
    expect(rendered.code).toBe("qualification_overlap_refused");
    expect(rendered.diagnostic).toContain("Skip");
    expect(rendered.diagnostic).toContain("Example Co described workflow");
    expect(examiner).toHaveBeenCalledTimes(1);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(1);
    expect(await storedQualification(f)).toEqual(stored);
});

test("reworded and normalized resubmissions on the same passage are refused without a distinctFromExisting mention", async () => {
    const f = await seedMission();
    const first = await submitInTurn(f, "initial-qualification", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        producer: { state: "not_established" },
        changes: [{ contribution: contribution(f, ORIGINAL_STATEMENT) }],
    });
    expect(first.outcome.kind).toBe("success");
    const stored = await storedQualification(f);
    const original = stored.output.contributions[0];
    assert(original);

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
    expect(rewordedIssues[0].expected).toContain(String(f.passage.order));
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

    expect(examiner).toHaveBeenCalledTimes(1);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.preparationId)))?.sourcesMission
            ?.controls,
    ).toBe(1);
    expect(await storedQualification(f)).toEqual(stored);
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

test("a correction naming the observed contributionId on the same passage succeeds with version 2", async () => {
    const f = await seedMission();
    const first = await submitInTurn(f, "correction-base", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        producer: { state: "not_established" },
        changes: [{ contribution: contribution(f, ORIGINAL_STATEMENT) }],
    });
    expect(first.outcome.kind).toBe("success");
    const stored = await storedQualification(f);
    const original = stored.output.contributions[0];
    assert(original);

    const correction = await submitInTurn(f, "observed-correction", {
        sourceId: f.sourceId,
        captureId: f.captureId,
        changes: [
            {
                contributionId: original.id,
                contribution: contribution(
                    f,
                    "Example Co clarified its workflow software offering for teams.",
                ),
            },
        ],
    });
    expect(correction.outcome.kind).toBe("success");
    expect(examiner).toHaveBeenCalledTimes(2);
    const updated = await storedQualification(f);
    expect(updated.output.contributions).toHaveLength(1);
    expect(updated.output.contributions[0]).toMatchObject({
        id: original.id,
        version: 2,
        statement:
            "Example Co clarified its workflow software offering for teams.",
    });
});
