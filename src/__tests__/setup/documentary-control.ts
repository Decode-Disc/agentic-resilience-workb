import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import type {
    DocumentaryContribution,
    DocumentaryControlV3,
    documentarySubmissionValue,
    qualificationSubmissionInput,
} from "@convex/domain/sourcesContracts";
import { pinMissionModel } from "@convex/modelConfiguration";
import { SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { afterEach, assert, expect, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import {
    providerFixtureResponse,
    scopedFixtureControl,
} from "@/__tests__/setup/model-stream";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import {
    dispatchSourcesOperation,
    seedCapturedSources,
    seedLargeDocumentarySubmission,
} from "@/__tests__/setup/sources-mission";

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]);
    return { ...actual, default: { ...actual, lookup }, lookup };
});

/** Resolves the mocked resolver at call time; a static re-export of the builtin binding is undefined after hoisting. */
export async function lookup(hostname: string) {
    const dns = await import("node:dns/promises");
    return dns.lookup(hostname);
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function readyForDocumentaryControl<
    F extends Awaited<ReturnType<typeof seedCapturedSources>>,
>(f: F, capabilities: { contextWindow?: number; maxTokens?: number } = {}) {
    vi.stubEnv("OPENROUTER_API_KEY", "offline-only");
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash" },
        "sources",
        capabilities,
    );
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
    return f;
}

export async function documentaryControlFixture(
    kind: DocumentaryContribution["kind"],
    text?: string,
) {
    vi.useFakeTimers();
    const f = await readyForDocumentaryControl(
        await seedCapturedSources({ text }),
    );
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
                    statement: "The source describes workflow software.",
                    period: "undated",
                    modality: "description",
                    attribution: "Publisher",
                    kind,
                    evidence: [
                        {
                            readRequestId: f.readRequestId,
                            passageOrder: f.passage.order,
                        },
                    ],
                },
            },
        ],
    };
    return { ...f, input };
}
/** `aboveOneDocument` submits the domain maximum of contributions, whose examination exceeds one Convex document. */
export async function fixture(
    kind: DocumentaryContribution["kind"] = "context",
    aboveOneDocument = false,
) {
    if (aboveOneDocument) vi.useFakeTimers();
    const f = aboveOneDocument
        ? await readyForDocumentaryControl(
              await seedLargeDocumentarySubmission(
                  SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS,
                  3900,
              ),
              // The routed model's advertised window, large enough for the examination's tokens.
              { contextWindow: 1_048_576 },
          )
        : await documentaryControlFixture(kind);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "real-documentary-examiner",
            input: f.input,
        },
    );
    return { ...f, requestId };
}
/** One long document whose contributions reach the examiner over several submissions. */
export async function longDocumentFixture(
    contributions: number,
    blockCharacters = 1000,
    capabilities: { contextWindow?: number; maxTokens?: number } = {
        contextWindow: 1_048_576,
    },
) {
    vi.useFakeTimers();
    const f = await readyForDocumentaryControl(
        await seedLargeDocumentarySubmission(contributions, blockCharacters),
        capabilities,
    );
    const submit = async (
        changes: Infer<typeof qualificationSubmissionInput>["changes"],
        repeat = 0,
    ) => {
        const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
        const expectedTaskId =
            preparation?.sourcesMission?.qualifications[0] ?? null;
        const { producer, ...input } = f.input;
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause: `long-document-${expectedTaskId}-${changes.length}-${repeat}`,
                input: {
                    ...input,
                    ...(expectedTaskId ? {} : { producer }),
                    expectedTaskId,
                    changes,
                },
            },
        );
        return dispatchSourcesOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        });
    };
    /** The stored qualification, its control and the provider calls made so far. */
    const retained = () =>
        f.t.run(async (ctx) => {
            const preparation = await ctx.db.get(f.preparationId);
            const taskId = preparation?.sourcesMission?.qualifications[0];
            const task = taskId ? await ctx.db.get(taskId) : null;
            assert(!task || task.output.kind === "documentary_qualification");
            const output =
                task?.output.kind === "documentary_qualification"
                    ? task.output
                    : null;
            const control = output
                ? await ctx.db.get(output.controlTaskId)
                : null;
            const calls = await ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect();
            return {
                preparation,
                taskId,
                task,
                output,
                control,
                calls: calls.filter(
                    (call) => call.operation === "source_documentary_control",
                ),
            };
        });
    return { ...f, submit, retained };
}
export function mockControlReply(
    permittedUse: "documentary" | "context_only",
    finishReason: "stop" | "unknown-provider-reason" | null = "stop",
    generationId?: string,
    diagnostic = "The passage supports the reported statement.",
) {
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            const wire = JSON.parse(String(init?.body));
            const input = JSON.parse(wire.messages.at(-1).content);
            const response = providerFixtureResponse({
                id: "offline-permission-control",
                model: "z-ai/glm-5.3-flash",
                choices: [
                    {
                        index: 0,
                        message: {
                            role: "assistant",
                            content: JSON.stringify({
                                restrictions: [],
                                findings: Object.fromEntries(
                                    input.contributions.map(
                                        (c: {
                                            id: string;
                                            needIds: string[];
                                        }) => [
                                            c.id,
                                            {
                                                conclusion: "supported",
                                                permittedUse,
                                                needs: Object.fromEntries(
                                                    c.needIds.map((needId) => [
                                                        needId,
                                                        permittedUse,
                                                    ]),
                                                ),
                                                diagnostic,
                                            },
                                        ],
                                    ),
                                ),
                            }),
                        },
                        finish_reason: finishReason,
                    },
                ],
                usage: {
                    prompt_tokens: 10,
                    completion_tokens: 10,
                    total_tokens: 20,
                    cost: 0.00001,
                },
            });
            if (generationId)
                response.headers.set("x-generation-id", generationId);
            if (finishReason !== null) return response;
            const body = (await response.text()).replace(
                "data: [DONE]\n\n",
                "",
            );
            return new Response(body, { headers: response.headers });
        }),
    );
}
export async function settleUnusableExaminations(
    f: Awaited<ReturnType<typeof fixture>>,
) {
    const args = { requestId: f.requestId, expectedGeneration: 4 };
    expect(await dispatchSourcesOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    await f.t.mutation(internal.execution.operations.wakeStructuredExecution, {
        ...args,
        epoch: 1,
    });
    expect(
        await f.t.action(internal.sourcesMissionActions.execute, {
            ...args,
            epoch: 2,
        }),
    ).toMatchObject({ kind: "waiting" });
    await f.t.mutation(internal.execution.operations.wakeStructuredExecution, {
        ...args,
        epoch: 2,
    });
    return dispatchFixtureOperation(f.t, args);
}
export async function registeredSourcesWorker() {
    const { execute } = await import("@convex/sourcesMissionActions");
    return execute as typeof execute & {
        _handler(
            ctx: ActionCtx,
            args: import("@convex/execution/executionProtocol").ScheduledOperationArgs,
        ): Promise<
            import("convex/server").FunctionReturnType<
                typeof internal.sourcesMissionActions.execute
            >
        >;
    };
}
export function fixtureExaminationReply(
    init: RequestInit | undefined,
    makeControl: (
        contributions: DocumentaryContribution[],
    ) => DocumentaryControlV3,
) {
    const wire = JSON.parse(String(init?.body));
    const input = JSON.parse(wire.messages.at(-1).content);
    const control = makeControl(input.contributions);
    return providerFixtureResponse({
        id: "offline-examination",
        model: "z-ai/glm-5.3-flash",
        choices: [
            {
                index: 0,
                message: {
                    role: "assistant",
                    content: JSON.stringify({
                        findings: control.findings,
                        restrictions: control.restrictions,
                    }),
                },
                finish_reason: "stop",
            },
        ],
        usage: {
            prompt_tokens: 10,
            completion_tokens: 10,
            total_tokens: 20,
            cost: 0.00001,
        },
    });
}
/** Submits a revision through the real scheduled qualification path with a controlled examiner reply. */
export async function submitDocumentaryRevision(
    f: Awaited<ReturnType<typeof documentaryControlFixture>>,
    input: {
        expectedTaskId: Id<"aiTaskResults"> | null;
        changes: Infer<typeof qualificationSubmissionInput>["changes"];
    },
    makeControl: (
        contributions: DocumentaryContribution[],
    ) => DocumentaryControlV3,
) {
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "controlled documentary revision",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: input.expectedTaskId,
                // A correction keeps the statement its first qualification recorded.
                ...(input.expectedTaskId
                    ? {}
                    : { producer: { state: "not_established" as const } }),
                changes: input.changes,
            },
        },
    );
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
        fixtureExaminationReply(init, makeControl),
    );
    const receipt = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    assert(receipt.kind === "success", JSON.stringify(receipt));
    return JSON.parse(receipt.valueJson) as Infer<
        typeof documentarySubmissionValue
    >;
}
export async function qualifiedContribution(
    f: Awaited<ReturnType<typeof documentaryControlFixture>>,
    taskId: Id<"aiTaskResults">,
    id?: string,
) {
    const task = await f.t.run((ctx) => ctx.db.get(taskId));
    assert(task?.output.kind === "documentary_qualification");
    const contribution = id
        ? task.output.contributions.find((item) => item.id === id)
        : task.output.contributions[0];
    assert(contribution);
    return contribution;
}
export function attributedControl(diagnostic: string, exceptId?: string) {
    return (contributions: DocumentaryContribution[]) => {
        const target = contributions.find((item) => item.id !== exceptId);
        assert(target);
        return scopedFixtureControl(contributions, [
            {
                contributionId: target.id,
                conclusion: "supported",
                permittedUse: "attributed_argument_only",
                diagnostic,
            },
        ]);
    };
}
export async function revisionReader(
    f: Awaited<ReturnType<typeof documentaryControlFixture>>,
) {
    const reader = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.sourcesWorkspace.getSource, {
            runId: f.runId,
            sourceId: f.sourceId,
        });
    assert(reader);
    return reader;
}
export async function twoRevisionFixture(
    options: {
        attributedStatement?: string;
        revisedUse?: "context_only" | "attributed_argument_only";
        revisedDiagnostic?: string;
    } = {},
) {
    const f = await documentaryControlFixture(
        options.attributedStatement ? "attributed_argument" : "context",
        options.attributedStatement,
    );
    const [change] = f.input.changes;
    assert(change);
    const base = options.attributedStatement
        ? { ...change.contribution, statement: options.attributedStatement }
        : change.contribution;
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: options.attributedStatement
                        ? "The passage reports a claim without measures."
                        : "The passage describes the product.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    const second = await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra, distinctFromExisting: true },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse:
                        options.revisedUse ?? "attributed_argument_only",
                    diagnostic: options.revisedDiagnostic ?? "exact_support",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );
    return { ...f, first, second, firstContribution };
}
