import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import {
    framingEventBasis,
    framingEventBasisInput,
} from "@convex/domain/framingContracts";
import { framingBasisAfterEdit } from "@convex/domain/framingProvenance";
import { displayedQuestionCondition } from "@convex/domain/framingCondition";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { modelOperationOutcome } from "@convex/execution/agentDefinition";
import type { FunctionArgs } from "convex/server";
import type { Infer } from "convex/values";
import { validate } from "convex-helpers/validators";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { sourcesTestEnvelope } from "@/__tests__/setup/sources-mission";
import {
    nativePiFixtureRoute,
    nativeTextReply,
    nativeToolReply,
} from "@/__tests__/setup/pi-native";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
import {
    seedWorkbench,
    workbenchAdmissionInput,
} from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

/**
 * Workbench v14 framing attribution and conditional containment.
 *
 * The v14 request contract classifies every question once, allows only public
 * condition bases, and unfolds grouped conditions into the per-question stored
 * shape. These tests drive the real tool boundary, operation dispatch, direct
 * analyst edits and the Start handoff.
 */

const excerpt =
    "Can insurers bypass CCC during estimate review after the latest announcement?";
const questions = [
    {
        id: "q1",
        shortLabel: "Review authority",
        text: "Who controls estimate review?",
        rationale: "Identify workflow authority.",
    },
    {
        id: "q2",
        shortLabel: "Bypass",
        text: "Could insurers bypass the platform for review?",
        rationale: "Test substitution.",
    },
];
const hypothesis =
    "The analyst means the July 2024 reinspection launch described in the adopted passage.";
type EventBasis = Infer<typeof framingEventBasisInput>;
type EnqueueInput = FunctionArgs<
    typeof internal.execution.operations.enqueue
>["input"];

async function attributionWorkbench(message: string) {
    const fixture = await seedWorkbench(
        true,
        undefined,
        60000,
        message,
        undefined,
        14,
    );
    const { t, client, runId } = fixture;
    const queued = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", runId).eq("status", "queued"),
            )
            .first(),
    );
    assert(queued);
    await client.mutation(api.execution.conversations.removeQueued, {
        runId,
        messageId: queued._id,
    });
    const messageId = await client.mutation(
        api.execution.conversations.submit,
        {
            runId,
            requestKey: "current-request",
            text: message,
            delivery: "queue",
        },
    );
    const active = await t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(active);
    const dispatch = async (cause: string, input: EnqueueInput) => {
        const id = await t.mutation(internal.execution.operations.enqueue, {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause,
            input,
        });
        return {
            id,
            outcome: await dispatchFixtureOperation(t, {
                requestId: id,
                expectedGeneration: 1,
            }),
        };
    };
    return { ...fixture, ...active, messageId, dispatch };
}

function openWrite(
    eventBasis: EventBasis,
    expectedRevision: number,
    messageId: Doc<"agentMessageDeliveries">["_id"],
): EnqueueInput {
    return {
        kind: "adjust_framing",
        messageId,
        expectedRevision,
        content: { scope: excerpt, questions },
        eventBasis,
    };
}

test("a v14 condition with an analyst basis is refused at projection with public-basis guidance", async () => {
    const f = await attributionWorkbench(excerpt);
    const definition = getAgentDefinition("workbench_v1", 14);
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 1,
        taskKey: "v14-analyst-condition",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, f.missionId),
    });
    assert(begun.kind === "ready");
    const finish = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 1,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "analyst-condition",
                    name: "adjust_framing",
                    inputJson: JSON.stringify({
                        content: { scope: excerpt, questions },
                        eventBasis: {
                            kind: "open",
                            activityExcerpt: excerpt,
                            commonQuestionIds: ["q1"],
                            conditions: [
                                {
                                    questionIds: ["q2"],
                                    hypothesis,
                                    basis: {
                                        kind: "analyst",
                                        excerpt: "the latest announcement",
                                    },
                                },
                            ],
                        },
                    }),
                },
            ],
        },
    });
    const [requestId] = finish.requestIds;
    assert(requestId);
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toMatchObject({
        kind: "refused",
        code: "invalid_operation_input",
        validation: {
            path: "eventBasis.conditions[0].basis.kind",
            expected: "public",
        },
    });
    expect(
        JSON.parse(modelOperationOutcome(definition, outcome)),
    ).toMatchObject({
        validation: {
            path: "eventBasis.conditions[0].basis.kind",
            expected: "public",
        },
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
});

type PartitionCase = {
    cause: string;
    basis: EventBasis;
    code: string;
    path: string;
    expected?: string;
};
const partitionCases: readonly PartitionCase[] = [
    {
        cause: "partition-missing",
        basis: { kind: "open", activityExcerpt: excerpt, conditions: [] },
        code: "framing_event_basis_invalid",
        path: "eventBasis.commonQuestionIds",
    },
    {
        cause: "partition-conditions-missing",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: [],
        },
        code: "framing_event_basis_invalid",
        path: "eventBasis.conditions",
    },
    {
        cause: "partition-duplicate-common",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1", "q1"],
            conditions: [
                {
                    questionIds: ["q2"],
                    hypothesis,
                    basis: { kind: "public", references: ["missing"] },
                },
            ],
        },
        code: "framing_event_basis_invalid",
        path: "eventBasis.commonQuestionIds[1]",
    },
    {
        cause: "partition-empty-group",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1", "q2"],
            conditions: [
                {
                    questionIds: [],
                    hypothesis,
                    basis: { kind: "public", references: ["missing"] },
                },
            ],
        },
        code: "framing_event_basis_invalid",
        path: "eventBasis.conditions[0].questionIds",
    },
    {
        cause: "partition-unknown-group",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1"],
            conditions: [
                {
                    questionIds: ["q9"],
                    hypothesis,
                    basis: { kind: "public", references: ["missing"] },
                },
            ],
        },
        code: "framing_event_basis_invalid",
        path: "eventBasis.conditions[0].questionIds[0]",
    },
    {
        cause: "partition-unclassified",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1"],
            conditions: [],
        },
        code: "framing_event_basis_invalid",
        path: "eventBasis.conditions",
        expected: "q2",
    },
    {
        cause: "partition-blank-hypothesis",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1"],
            conditions: [
                {
                    questionIds: ["q2"],
                    hypothesis: " ",
                    basis: { kind: "public", references: ["missing"] },
                },
            ],
        },
        code: "framing_event_basis_invalid",
        path: "eventBasis.conditions[0].hypothesis",
    },
    {
        cause: "condition-duplicate-references",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1"],
            conditions: [
                {
                    questionIds: ["q2"],
                    hypothesis,
                    basis: { kind: "public", references: ["same", "same"] },
                },
            ],
        },
        code: "framing_event_basis_invalid",
        path: "eventBasis.conditions[0].basis.references",
    },
    {
        cause: "condition-unadopted-reference",
        basis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1"],
            conditions: [
                {
                    questionIds: ["q2"],
                    hypothesis,
                    basis: { kind: "public", references: ["unadopted"] },
                },
            ],
        },
        code: "framing_public_lookup_invalid",
        path: "eventBasis.conditions[0].basis.references[0]",
    },
];

test.each(
    partitionCases,
)("v14 refuses $cause with the submitted group path", async ({
    basis,
    code,
    path,
    expected,
}) => {
    const f = await attributionWorkbench(excerpt);
    const refused = await f.dispatch(
        "partition-refusal",
        openWrite(basis, 1, f.messageId),
    );
    expect(refused.outcome).toMatchObject({
        kind: "refused",
        code,
        validation: {
            path,
            ...(expected
                ? { expected: expect.stringContaining(expected) }
                : {}),
        },
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
});

test("the v14 grouped open shape is a request contract, not a stored revision shape", () => {
    const grouped: EventBasis = {
        kind: "open",
        activityExcerpt: excerpt,
        commonQuestionIds: ["q1"],
        conditions: [
            {
                questionIds: ["q2"],
                hypothesis,
                basis: { kind: "public", references: ["passage-a"] },
            },
        ],
    };
    const unfolded = {
        kind: "open" as const,
        activityExcerpt: excerpt,
        conditions: [
            {
                questionId: "q2",
                hypothesis,
                basis: { kind: "public" as const, references: ["passage-a"] },
            },
        ],
    };
    expect(validate(framingEventBasisInput, grouped)).toBe(true);
    expect(validate(framingEventBasis, grouped)).toBe(false);
    expect(validate(framingEventBasis, unfolded)).toBe(true);
});

test("a direct edit drops only the condition of the question it changed", () => {
    const [reviewQuestion, bypassQuestion] = questions;
    assert(reviewQuestion && bypassQuestion);
    const content = {
        scope: excerpt,
        questions: [reviewQuestion, bypassQuestion],
    };
    const previous: Doc<"framingRevisions"> = {
        _id: "framingRevision" as Id<"framingRevisions">,
        _creationTime: 1,
        runId: "researchRun" as Id<"researchRuns">,
        revision: 2,
        content,
        eventBasis: {
            kind: "open",
            activityExcerpt: excerpt,
            conditions: [
                {
                    questionId: "q2",
                    hypothesis,
                    basis: { kind: "public", references: ["passage-a"] },
                },
            ],
        },
        requestKey: "previous",
        contentHash: "content-hash",
        origin: "workbench",
        createdAt: 1,
    };
    const unchanged = framingBasisAfterEdit(previous, previous.content);
    assert(unchanged?.kind === "open");
    expect(unchanged.conditions).toHaveLength(1);
    const edited = framingBasisAfterEdit(previous, {
        ...content,
        questions: [
            reviewQuestion,
            { ...bypassQuestion, text: "Could insurers bypass the platform?" },
        ],
    });
    assert(edited?.kind === "open");
    expect(edited.conditions).toEqual([]);
    expect(edited.activityExcerpt).toBe(excerpt);
    expect(
        framingBasisAfterEdit(previous, { ...content, scope: "A new scope." }),
    ).toBeUndefined();
});

test("an all-common v14 program carries its activity anchor and publishes its confirmation", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        excerpt,
        undefined,
        14,
    );
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
            requests.push(String(init?.body));
            const common = {
                kind: "open",
                activityExcerpt: excerpt,
                commonQuestionIds: ["q1"],
                conditions: [],
            };
            if (requests.length === 1)
                return nativeToolReply("adjust_framing", {
                    content: { scope: excerpt, questions: [questions[0]] },
                    eventBasis: common,
                });
            if (requests.length === 2)
                return nativeToolReply("adjust_framing", {
                    content: {
                        scope: excerpt,
                        questions: [
                            questions[0],
                            {
                                ...questions[1],
                                rationale: "Refined substitution inquiry.",
                            },
                        ],
                    },
                    eventBasis: { ...common, commonQuestionIds: ["q1", "q2"] },
                });
            return nativeTextReply(
                "The program covers estimate review without naming an announcement.",
            );
        }),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 200);
    expect(requests).toHaveLength(3);
    const saved = await client.query(api.framing.get, { runId });
    expect(saved).toMatchObject({
        revision: 3,
        content: {
            scope: excerpt,
            questions: [{ id: "q1" }, { id: "q2" }],
        },
        eventBasis: { kind: "open", activityExcerpt: excerpt },
    });
    const history = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    const reply = history.page.find(
        (entry) => entry.role === "assistant",
    )?.text;
    expect(reply).toContain("Framing saved.");
    expect(reply).toContain("The event remains open.");
    expect(reply).toContain("No public citation was recorded.");
});

async function passagedAttributionWorkbench(message = excerpt) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 3, readings: 3 }),
    );
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            const endpoint = String(url);
            if (endpoint.endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            id: "first",
                            url: "https://example.com/first",
                            title: "First announcement",
                            publishedDate: "2026-11-17",
                        },
                    ],
                });
            if (endpoint.endsWith("/contents")) {
                const selected = JSON.parse(String(init?.body)).urls[0];
                return Response.json({
                    results: [
                        {
                            id: selected,
                            url: selected,
                            publishedDate: "2026-11-17",
                            text: "The insurer retains validation rights. ".repeat(
                                400,
                            ),
                        },
                    ],
                });
            }
            throw new Error(`Unexpected external boundary: ${endpoint}`);
        }),
    );
    const fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        message,
        undefined,
        14,
    );
    const { t, runId } = fixture;
    const active = await t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const messageId = await t.run(async (ctx) => {
        const sent = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
            .first();
        assert(sent);
        return sent._id;
    });
    const dispatch = async (cause: string, input: EnqueueInput) => {
        const id = await t.mutation(internal.execution.operations.enqueue, {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause,
            input,
        });
        return {
            id,
            outcome: await dispatchFixtureOperation(t, {
                requestId: id,
                expectedGeneration: 1,
            }),
        };
    };
    return { ...fixture, ...active, messageId, dispatch };
}

/** Reads one displayed passage from the stubbed public document and returns its reference. */
async function adoptedPassage(
    f: Awaited<ReturnType<typeof passagedAttributionWorkbench>>,
) {
    const search = await f.dispatch("attribution-search", {
        kind: "search_public_context",
        messageId: f.messageId,
        query: "validation rights",
    });
    assert(search.outcome.kind === "success", JSON.stringify(search.outcome));
    const acquire = await f.dispatch("attribution-acquire", {
        kind: "acquire_document",
        reference: JSON.parse(search.outcome.valueJson).candidates[0].reference,
    });
    const acquired = await f.t.action(
        internal.sourceCaptureActions.acquireDocument,
        { epoch: 1, requestId: acquire.id, expectedGeneration: 1 },
    );
    assert(acquired?.kind === "success");
    const document = JSON.parse(acquired.valueJson);
    const found = await f.dispatch("attribution-search-material", {
        kind: "search_available_material",
        reference: document.readingReference,
        query: "validation rights",
    });
    assert(found.outcome.kind === "success");
    const match = JSON.parse(found.outcome.valueJson).passages[0];
    const opened = await f.dispatch("attribution-read", {
        kind: "read_in_context",
        reference: match.reference,
    });
    assert(opened.outcome.kind === "success");
    return JSON.parse(opened.outcome.valueJson).reference as string;
}

test("a v14 conditional save unfolds, replays exactly and keeps clean question text", async () => {
    const f = await passagedAttributionWorkbench();
    const reference = await adoptedPassage(f);
    const groupedBasis: EventBasis = {
        kind: "open",
        activityExcerpt: excerpt,
        commonQuestionIds: ["q1"],
        conditions: [
            {
                questionIds: ["q2"],
                hypothesis,
                basis: { kind: "public", references: [reference] },
            },
        ],
    };
    const saved = await f.dispatch(
        "v14-grouped-save",
        openWrite(groupedBasis, 1, f.messageId),
    );
    assert(saved.outcome.kind === "success", JSON.stringify(saved.outcome));
    expect(JSON.parse(saved.outcome.valueJson)).toEqual({
        revision: 2,
        eventBasis: "open",
        publicCitations: {
            event: [],
            conditions: [{ questionId: "q2", references: [reference] }],
        },
    });
    const stored = await f.client.query(api.framing.get, { runId: f.runId });
    assert(stored);
    expect(stored.content.questions.map(({ text }) => text)).toEqual([
        "Who controls estimate review?",
        "Could insurers bypass the platform for review?",
    ]);
    expect(stored.eventBasis).toEqual({
        kind: "open",
        activityExcerpt: excerpt,
        conditions: [
            {
                questionId: "q2",
                hypothesis,
                basis: { kind: "public", references: [reference] },
            },
        ],
    });
    const request = await f.t.run((ctx) => ctx.db.get(saved.id));
    expect(request?.input).toMatchObject({
        kind: "adjust_framing",
        eventBasis: {
            commonQuestionIds: ["q1"],
            conditions: [{ questionIds: ["q2"] }],
        },
    });
    const replay = await dispatchFixtureOperation(f.t, {
        requestId: saved.id,
        expectedGeneration: 1,
    });
    expect(replay).toEqual(saved.outcome);
    expect(
        (await f.client.query(api.framing.get, { runId: f.runId }))?.revision,
    ).toBe(2);

    const carried = await f.dispatch(
        "v14-carry-anchor",
        openWrite(
            {
                kind: "open",
                commonQuestionIds: ["q1"],
                conditions: [
                    {
                        questionIds: ["q2"],
                        hypothesis,
                        basis: { kind: "public", references: [reference] },
                    },
                ],
            },
            2,
            f.messageId,
        ),
    );
    assert(carried.outcome.kind === "success", JSON.stringify(carried.outcome));
    const afterCarry = await f.client.query(api.framing.get, {
        runId: f.runId,
    });
    expect(afterCarry?.eventBasis).toMatchObject({
        kind: "open",
        activityExcerpt: excerpt,
    });

    const roundtrip = await f.dispatch(
        "v14-minimal-roundtrip",
        openWrite({ kind: "open" }, 3, f.messageId),
    );
    expect(roundtrip.outcome).toMatchObject({ kind: "success" });

    const [first, second] = stored.content.questions;
    assert(first && second);
    const minimalId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "v14-minimal-with-change",
            input: {
                kind: "adjust_framing",
                messageId: f.messageId,
                expectedRevision: 4,
                content: {
                    ...stored.content,
                    questions: [
                        first,
                        { ...second, rationale: "A changed rationale." },
                    ],
                },
                eventBasis: { kind: "open" },
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: minimalId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "eventBasis",
            expected: expect.stringContaining("full open write"),
        },
    });
    const rationaleEdit = await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 4,
        requestKey: "rationale-only",
        content: {
            ...stored.content,
            questions: [first, { ...second, rationale: "Refined rationale." }],
        },
    });
    expect(rationaleEdit).toBe(5);
    const afterRationale = await f.client.query(api.framing.get, {
        runId: f.runId,
    });
    assert(afterRationale?.eventBasis?.kind === "open");
    expect(afterRationale.eventBasis.conditions).toHaveLength(1);

    const textEdit = await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 5,
        requestKey: "text-edit",
        content: {
            ...stored.content,
            questions: [
                first,
                {
                    ...second,
                    text: "Could insurers bypass the platform entirely?",
                },
            ],
        },
    });
    expect(textEdit).toBe(6);
    const afterText = await f.client.query(api.framing.get, {
        runId: f.runId,
    });
    assert(afterText?.eventBasis?.kind === "open");
    expect(afterText.eventBasis.conditions).toEqual([]);
});

test("Start forwards structured v14 conditions to the research plan and Sources", async () => {
    const { t, client, runId } = await seedWorkbench(
        true,
        undefined,
        60000,
        excerpt,
        undefined,
        14,
    );
    const seeded = await t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        assert(run?.currentFramingRevisionId);
        const revision = await ctx.db.get(run.currentFramingRevisionId);
        assert(revision);
        await ctx.db.patch(revision._id, {
            content: { scope: excerpt, questions },
            eventBasis: {
                kind: "open",
                activityExcerpt: excerpt,
                conditions: [
                    {
                        questionId: "q2",
                        hypothesis,
                        basis: {
                            kind: "public",
                            references: ["displayed-passage"],
                        },
                    },
                ],
            },
        });
        return revision._id;
    });
    assert(seeded);
    vi.stubEnv("SOURCES_MISSION_ENABLED", "true");
    vi.stubEnv("SOURCES_MISSION_ENVELOPE", JSON.stringify(sourcesTestEnvelope));
    await client.mutation(api.framing.startResearch, {
        runId,
        expectedRevision: 1,
        requestKey: "seeded-attribution-start",
    });
    // Drive the documented planning and Sources initialization path without the
    // external company revalidation action, which this handoff does not exercise.
    const started = await t.run((ctx) => ctx.db.get(runId));
    assert(started?.activeCorpusRevisionId);
    for (const state of [
        {
            lifecycleState: "checking_public_evidence",
            stepKey: "check_public_evidence",
        },
        { lifecycleState: "discovering_sources", stepKey: "prepare_sources" },
    ] as const) {
        await t.mutation(internal.researchRuns.transition, {
            runId,
            expectedExecutionGeneration: started.executionGeneration,
            executionStatus: "running",
            ...state,
        });
    }
    await t.mutation(internal.researchPlanning.createForRun, {
        runId,
        expectedExecutionGeneration: started.executionGeneration,
    });
    const preparationId = await t.mutation(internal.sourcesMission.claim, {
        runId,
        corpusRevisionId: started.activeCorpusRevisionId,
        expectedGeneration: started.executionGeneration,
        envelope: sourcesTestEnvelope,
    });
    expect(preparationId).toBeTruthy();
    const conditional = `If ${hypothesis}, Could insurers bypass the platform for review?`;
    const stored = await client.query(api.framing.get, { runId });
    expect(stored?.content.questions.map(({ text }) => text)).toEqual([
        "Who controls estimate review?",
        "Could insurers bypass the platform for review?",
    ]);
    const planned = await t.run(async (ctx) => {
        const plan = await ctx.db
            .query("researchPlans")
            .withIndex("by_run_and_version", (q) => q.eq("runId", runId))
            .first();
        assert(plan);
        return ctx.db
            .query("researchPlanQuestions")
            .withIndex("by_plan_and_key", (q) =>
                q.eq("researchPlanId", plan._id),
            )
            .collect();
    });
    expect(
        planned.find(({ questionKey }) => questionKey === "framing:q2")?.prompt,
    ).toBe(conditional);
    const handoff = await t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        assert(run?.sourcePreparationId);
        return ctx.db.get(run.sourcePreparationId);
    });
    const needs = handoff?.sourcesMission?.needs ?? [];
    expect(needs).toHaveLength(3);
    expect(
        needs.find(({ questionIds }) => questionIds.includes("q2"))
            ?.information,
    ).toBe(conditional);
    const sourcesMissionId = await t.mutation(
        internal.execution.missions.start,
        {
            runId,
            expectedGeneration: started.executionGeneration,
            definitionId: "sources_v1",
            scope: { kind: "sources_v1", preparationId },
            requestKey: "attribution-sources-context",
        },
    );
    const sourcesContext = await t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        const mission = await ctx.db.get(sourcesMissionId);
        assert(run && mission);
        return getAgentDefinition(
            "sources_v1",
            mission.definitionVersion,
        ).context(ctx, mission, run);
    });
    assert(sourcesContext.kind === "ready");
    const sourcesFraming = (
        sourcesContext.context as {
            framing?: {
                questions: { id: string; condition?: string }[];
            } | null;
        }
    ).framing;
    assert(sourcesFraming);
    expect(
        sourcesFraming.questions.find((question) => question.id === "q2")
            ?.condition,
    ).toBe(hypothesis);
    expect(
        sourcesFraming.questions.find((question) => question.id === "q1")
            ?.condition,
    ).toBeUndefined();
});

test("a v14 condition group covers several questions and records each member", async () => {
    const f = await passagedAttributionWorkbench();
    const reference = await adoptedPassage(f);
    const third = {
        id: "q3",
        shortLabel: "Switching",
        text: "What must insurers rebuild to switch?",
        rationale: "Test switching cost.",
    };
    const grouped: EventBasis = {
        kind: "open",
        activityExcerpt: excerpt,
        commonQuestionIds: ["q1"],
        conditions: [
            {
                questionIds: ["q2", "q3"],
                hypothesis,
                basis: { kind: "public", references: [reference] },
            },
        ],
    };
    const saved = await f.dispatch("v14-multi-member-group", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: excerpt, questions: [...questions, third] },
        eventBasis: grouped,
    });
    assert(saved.outcome.kind === "success", JSON.stringify(saved.outcome));
    expect(JSON.parse(saved.outcome.valueJson)).toEqual({
        revision: 2,
        eventBasis: "open",
        publicCitations: {
            event: [],
            conditions: [
                { questionId: "q2", references: [reference] },
                { questionId: "q3", references: [reference] },
            ],
        },
    });
    const stored = await f.client.query(api.framing.get, { runId: f.runId });
    assert(stored?.eventBasis?.kind === "open");
    expect(stored.eventBasis.conditions).toEqual([
        {
            questionId: "q2",
            hypothesis,
            basis: { kind: "public", references: [reference] },
        },
        {
            questionId: "q3",
            hypothesis,
            basis: { kind: "public", references: [reference] },
        },
    ]);
});

test("a refusal in a later condition group reports the submitted group index", async () => {
    const f = await passagedAttributionWorkbench();
    const reference = await adoptedPassage(f);
    const third = {
        id: "q3",
        shortLabel: "Switching",
        text: "What must insurers rebuild to switch?",
        rationale: "Test switching cost.",
    };
    const grouped: EventBasis = {
        kind: "open",
        activityExcerpt: excerpt,
        commonQuestionIds: ["q1"],
        conditions: [
            {
                questionIds: ["q2"],
                hypothesis,
                basis: { kind: "public", references: [reference] },
            },
            {
                questionIds: ["q9"],
                hypothesis,
                basis: { kind: "public", references: [reference] },
            },
        ],
    };
    const refused = await f.dispatch("v14-second-group", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: excerpt, questions: [...questions, third] },
        eventBasis: grouped,
    });
    expect(refused.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "eventBasis.conditions[1].questionIds[0]",
            expected: "Refer to an id present in content.questions.",
        },
    });
});

test("v14 refuses an open write whose activity anchor is missing or ungrounded", async () => {
    const f = await attributionWorkbench(excerpt);
    const initialMissing = await f.dispatch("v14-anchor-missing", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: excerpt, questions },
        eventBasis: {
            kind: "open",
            commonQuestionIds: ["q1", "q2"],
            conditions: [],
        },
    });
    expect(initialMissing.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: { path: "eventBasis.activityExcerpt" },
    });
    const notVerbatim = await f.dispatch("v14-anchor-not-verbatim", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: "An invented anchor.", questions },
        eventBasis: {
            kind: "open",
            activityExcerpt: "An invented anchor.",
            commonQuestionIds: ["q1", "q2"],
            conditions: [],
        },
    });
    expect(notVerbatim.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "eventBasis.activityExcerpt",
            expected: expect.stringContaining(
                "Copy a nonblank activity excerpt",
            ),
        },
    });
    const notInScope = await f.dispatch("v14-anchor-not-in-scope", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: "A scope that omits the anchor.", questions },
        eventBasis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1", "q2"],
            conditions: [],
        },
    });
    expect(notInScope.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "content.scope",
            expected: expect.stringContaining(
                "Include eventBasis.activityExcerpt verbatim",
            ),
        },
    });
    const first = questions[0];
    assert(first);
    const duplicateIds = await f.dispatch("v14-duplicate-question-ids", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: excerpt, questions: [first, { ...first }] },
        eventBasis: {
            kind: "open",
            activityExcerpt: excerpt,
            commonQuestionIds: ["q1"],
            conditions: [],
        },
    });
    expect(duplicateIds.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "content.questions",
            expected: "Use a distinct id for each question.",
        },
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
});

test("v14 refuses a changed scope without an anchor and a saved scope with no anchor", async () => {
    const f = await attributionWorkbench(excerpt);
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        await ctx.db.patch(run.currentFramingRevisionId, {
            content: { scope: excerpt, questions },
            eventBasis: { kind: "open", activityExcerpt: excerpt },
        });
    });
    const changedScope = await f.dispatch("v14-changed-scope-no-anchor", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: "A materially different scope.", questions },
        eventBasis: {
            kind: "open",
            commonQuestionIds: ["q1", "q2"],
            conditions: [],
        },
    });
    expect(changedScope.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "content.scope",
            expected: expect.stringContaining("Preserve the authorized scope"),
        },
    });
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        await ctx.db.patch(run.currentFramingRevisionId, {
            content: { scope: excerpt, questions },
            eventBasis: { kind: "open" },
        });
    });
    const noSavedAnchor = await f.dispatch("v14-no-saved-anchor", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: excerpt, questions },
        eventBasis: {
            kind: "open",
            commonQuestionIds: ["q1", "q2"],
            conditions: [],
        },
    });
    expect(noSavedAnchor.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "eventBasis.activityExcerpt",
            expected: expect.stringContaining(
                "the saved scope has no anchor to carry forward",
            ),
        },
    });
});

test("v14 refuses an omitted basis on an established ordinary program with explicit guidance", async () => {
    const f = await attributionWorkbench(excerpt);
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        await ctx.db.patch(run.currentFramingRevisionId, {
            content: { scope: excerpt, questions },
            eventBasis: { kind: "none" },
        });
    });
    const refused = await f.dispatch("v14-omitted-basis-none", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: excerpt, questions },
    });
    expect(refused.outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        validation: {
            path: "eventBasis",
            expected: expect.stringContaining(
                "Declare the event basis explicitly on an established write",
            ),
        },
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
});

test("historical prefixed condition text is disclosed once", () => {
    const basis = {
        kind: "open" as const,
        activityExcerpt: excerpt,
        conditions: [
            {
                questionId: "q2",
                hypothesis,
                basis: {
                    kind: "public" as const,
                    references: ["passage-a"],
                },
            },
        ],
    };
    const clean = questions[1]?.text;
    assert(clean);
    expect(displayedQuestionCondition(basis, "q2", clean)).toEqual({
        hypothesis,
    });
    expect(
        displayedQuestionCondition(basis, "q2", `If ${hypothesis}, ${clean}`),
    ).toBeUndefined();
    expect(
        displayedQuestionCondition(basis, "q1", questions[0]?.text ?? ""),
    ).toBeUndefined();
});

test("an unchanged condition survives a later analyst message without re-reading its passage", async () => {
    const f = await passagedAttributionWorkbench();
    const reference = await adoptedPassage(f);
    const grouped: EventBasis = {
        kind: "open",
        activityExcerpt: excerpt,
        commonQuestionIds: ["q1"],
        conditions: [
            {
                questionIds: ["q2"],
                hypothesis,
                basis: { kind: "public", references: [reference] },
            },
        ],
    };
    const first = await f.dispatch(
        "v14-inherit-first-message",
        openWrite(grouped, 1, f.messageId),
    );
    assert(first.outcome.kind === "success", JSON.stringify(first.outcome));
    // End the first turn the same way the continuity tests do, then authorize a
    // second analyst message whose adopted passages do not include this one.
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.missionId, { status: "completed" });
        await ctx.db.patch(f.turnId, { status: "published" });
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .unique();
        assert(conversation);
        await ctx.db.patch(conversation._id, { activeTurnId: undefined });
    });
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "inheritance-second-message",
        text: excerpt,
        delivery: "queue",
    });
    const second = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(second);
    const secondMessageId = await f.t.run(async (ctx) => {
        const sent = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", second.turnId))
            .first();
        assert(sent);
        return sent._id;
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: second.missionId,
            expectedGeneration: 1,
            cause: "v14-inherit-second-message",
            input: {
                kind: "adjust_framing",
                messageId: secondMessageId,
                expectedRevision: 2,
                content: { scope: excerpt, questions },
                eventBasis: {
                    kind: "open",
                    commonQuestionIds: ["q1"],
                    conditions: [
                        {
                            questionIds: ["q2"],
                            hypothesis,
                            basis: { kind: "public", references: [reference] },
                        },
                    ],
                },
            },
        },
    );
    const carried = await dispatchFixtureOperation(f.t, {
        requestId,
        expectedGeneration: 1,
    });
    assert(carried.kind === "success", JSON.stringify(carried));
    const stored = await f.client.query(api.framing.get, { runId: f.runId });
    assert(stored?.eventBasis?.kind === "open");
    expect(stored.eventBasis).toMatchObject({
        kind: "open",
        activityExcerpt: excerpt,
        conditions: [
            {
                questionId: "q2",
                hypothesis,
                basis: { kind: "public", references: [reference] },
            },
        ],
    });
});
