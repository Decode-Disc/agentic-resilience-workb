import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { displayedQuestionCondition } from "@convex/domain/framingCondition";
import {
    framingEventBasis,
    framingEventBasisInput,
} from "@convex/domain/framingContracts";
import { framingBasisAfterEdit } from "@convex/domain/framingProvenance";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { modelOperationOutcome } from "@convex/execution/agentDefinition";
import { publishTurn } from "@convex/execution/conversationCore";
import { executionError } from "@convex/execution/errors";
import { runPiMission } from "@convex/integrations/piMission";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { type FunctionArgs, getFunctionName } from "convex/server";
import type { Infer } from "convex/values";
import { validate } from "convex-helpers/validators";
import { assert, expect, test, vi } from "vitest";
import { verifyFramingPublication } from "@/__tests__/setup/framing-chronology";
import {
    beginFixtureInvocation,
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    nativePiFixtureRoute,
    nativeTextReply,
    nativeToolReply,
} from "@/__tests__/setup/pi-native";
import { createAdmittedPreflight } from "@/__tests__/setup/research-launch";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
import { sourcesTestEnvelope } from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import {
    removeSeededOpeningMessage,
    seedWorkbench,
    workbenchAdmissionInput,
} from "@/__tests__/setup/workbench";

restoreTestGlobalsAfterEach();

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

async function attributionWorkbench(
    message: string,
    version: 14 | 16 | 17 | 18 | 19 | 20 = 14,
) {
    const fixture = await seedWorkbench(
        true,
        undefined,
        60000,
        message,
        undefined,
        version,
    );
    const { t, client, runId } = fixture;
    await removeSeededOpeningMessage({ t, client, runId });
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
        issues: [
            {
                path: "eventBasis.conditions[0].basis.kind",
                expected: "public",
            },
            {
                path: "eventBasis.conditions[0].basis.references",
                expected: "array",
            },
            {
                path: "eventBasis.conditions[0].basis.excerpt",
                expected: "nothing",
            },
        ],
    });
    expect(
        JSON.parse(modelOperationOutcome(definition, outcome)),
    ).toMatchObject({
        issues: [
            {
                path: "eventBasis.conditions[0].basis.kind",
                expected: "public",
            },
            {
                path: "eventBasis.conditions[0].basis.references",
                expected: "array",
            },
            {
                path: "eventBasis.conditions[0].basis.excerpt",
                expected: "nothing",
            },
        ],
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
        issues: [
            {
                path,
                ...(expected
                    ? { expected: expect.stringContaining(expected) }
                    : {}),
            },
        ],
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
    assert(unchanged?.kind === "open" && !("eventPhrase" in unchanged));
    expect(unchanged.conditions).toHaveLength(1);
    const edited = framingBasisAfterEdit(previous, {
        ...content,
        questions: [
            reviewQuestion,
            { ...bypassQuestion, text: "Could insurers bypass the platform?" },
        ],
    });
    assert(edited?.kind === "open" && !("eventPhrase" in edited));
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

async function passagedAttributionWorkbench(
    message = excerpt,
    version: 14 | 16 | 17 | 18 | 19 | 20 = 14,
    limits: Parameters<typeof seedWorkbench>[7] = true,
) {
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
                        {
                            id: "later",
                            url: "https://example.com/quarter",
                            title: "Quarterly results",
                            publishedDate: "2026-12-01",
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
        version,
        "balanced",
        limits,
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
    const dispatch = async (
        cause: string,
        input: EnqueueInput,
        missionId = active.missionId,
    ) => {
        const id = await t.mutation(internal.execution.operations.enqueue, {
            missionId,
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
        issues: [
            {
                path: "eventBasis",
                expected: expect.stringContaining("full open write"),
            },
        ],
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
    assert(
        afterRationale?.eventBasis?.kind === "open" &&
            !("eventPhrase" in afterRationale.eventBasis),
    );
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
    assert(
        afterText?.eventBasis?.kind === "open" &&
            !("eventPhrase" in afterText.eventBasis),
    );
    expect(afterText.eventBasis.conditions).toEqual([]);
});

test.each([
    14, 16,
] as const)("Start forwards the pinned v%i question text to the research plan and Sources", async (version) => {
    const eventQuestion = "Does the product release change review authority?";
    const savedQuestions =
        version === 16
            ? questions.map((q) =>
                  q.id === "q2" ? { ...q, text: eventQuestion } : q,
              )
            : questions;
    const { t, client, runId } = await seedWorkbench(
        true,
        undefined,
        60000,
        excerpt,
        undefined,
        version,
    );
    const seeded = await t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        assert(run?.currentFramingRevisionId);
        const revision = await ctx.db.get(run.currentFramingRevisionId);
        assert(revision);
        await ctx.db.patch(revision._id, {
            content: { scope: excerpt, questions: savedQuestions },
            eventBasis:
                version === 16
                    ? {
                          kind: "open",
                          activityExcerpt: excerpt,
                          eventPhrase: "recent news",
                          candidates: [
                              {
                                  id: "release",
                                  label: "the product release",
                                  references: ["displayed-passage"],
                                  questionIds: ["q2"],
                              },
                          ],
                      }
                    : {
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
    const conditional =
        version === 16
            ? eventQuestion
            : `If ${hypothesis}, Could insurers bypass the platform for review?`;
    const stored = await client.query(api.framing.get, { runId });
    expect(stored?.content.questions.map(({ text }) => text)).toEqual([
        "Who controls estimate review?",
        version === 16
            ? eventQuestion
            : "Could insurers bypass the platform for review?",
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
    ).toBe(version === 16 ? undefined : hypothesis);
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
    assert(
        stored?.eventBasis?.kind === "open" &&
            !("eventPhrase" in stored.eventBasis),
    );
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
        issues: [
            {
                path: "eventBasis.conditions[1].questionIds[0]",
                expected: "Refer to an id present in content.questions.",
            },
        ],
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
        issues: [{ path: "eventBasis.activityExcerpt" }],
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
        issues: [
            {
                path: "eventBasis.activityExcerpt",
                expected: expect.stringContaining(
                    "Copy a nonblank activity excerpt",
                ),
            },
        ],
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
        issues: [
            {
                path: "content.scope",
                expected: expect.stringContaining(
                    "Include eventBasis.activityExcerpt verbatim",
                ),
            },
        ],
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
        issues: [
            {
                path: "content.questions",
                expected: "Use a distinct id for each question.",
            },
        ],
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
        issues: [
            {
                path: "content.scope",
                expected: expect.stringContaining(
                    "Preserve the authorized scope",
                ),
            },
        ],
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
        issues: [
            {
                path: "eventBasis.activityExcerpt",
                expected: expect.stringContaining(
                    "the saved scope has no anchor to carry forward",
                ),
            },
        ],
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
        issues: [
            {
                path: "eventBasis",
                expected: expect.stringContaining(
                    "Declare the event basis explicitly on an established write",
                ),
            },
        ],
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
    assert(
        stored?.eventBasis?.kind === "open" &&
            !("eventPhrase" in stored.eventBasis),
    );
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

test("an unchanged open repeat retains the candidate event and its adopted passage in Workbench context", async () => {
    const f = await passagedAttributionWorkbench();
    const reference = await adoptedPassage(f);
    const content = { scope: excerpt, questions };
    const eventBasis = {
        kind: "open" as const,
        activityExcerpt: excerpt,
        eventPhrase: "announcement",
        candidates: [
            {
                id: "release",
                label: "Product release",
                questionIds: ["q2"],
                references: [reference],
            },
        ],
    };
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        await ctx.db.patch(run.currentFramingRevisionId, {
            content,
            eventBasis,
        });
    });
    const repeated = await f.dispatch("repeat-candidates", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content,
        eventBasis: { kind: "open" },
    });
    assert(
        repeated.outcome.kind === "success",
        JSON.stringify(repeated.outcome),
    );
    const stored = await f.client.query(api.framing.get, { runId: f.runId });
    expect(stored?.eventBasis).toEqual(eventBasis);
    expect(
        displayedQuestionCondition(stored?.eventBasis, "q2", "What changes?"),
    ).toBeUndefined();
    const facts = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        const run = await ctx.db.get(f.runId);
        assert(run && mission);
        return getAgentDefinition(
            "workbench_v1",
            mission.definitionVersion,
        ).context(ctx, mission, run);
    });
    expect(facts).toMatchObject({
        kind: "ready",
        context: {
            framing: { eventBasis, conditionReferences: [{ reference }] },
        },
    });
});

test.each([
    { version: 16, limit: "none" },
    { version: 18, limit: "native" },
    { version: 17, limit: "none" },
    { version: 17, limit: "documents" },
    { version: 17, limit: "bytes" },
    { version: 17, limit: "oversize" },
    { version: 17, limit: "malformed" },
    { version: 17, limit: "exact" },
    { version: 17, limit: "write" },
] as const)("v$version saves a cited candidate under the $limit limit", async ({
    version,
    limit,
}) => {
    const f = await passagedAttributionWorkbench(
        `${excerpt} after the recent news`,
        version,
        limit === "documents"
            ? { documentsRead: 200 }
            : limit === "bytes"
              ? { bytesRead: 2 * 1024 * 1024 }
              : true,
    );
    const reference = await adoptedPassage(f);
    await f.t.run(async (ctx) => {
        const row = await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_input_kind", (q) =>
                q
                    .eq("missionId", f.missionId)
                    .eq("input.kind", "search_public_context"),
            )
            .first();
        assert(
            row?.input.kind === "search_public_context" &&
                row.outcome?.kind === "success",
        );
        const { _id, _creationTime, ...copy } = row;
        const count =
            limit === "native" || limit === "exact" || limit === "write"
                ? 0
                : limit === "documents"
                  ? 200
                  : 2;
        for (let index = 0; index < count; index++) {
            const url = `https://example.com/other-${index}`;
            const id = await ctx.db.insert("agentOperationRequests", {
                ...copy,
                instructionVersion:
                    limit === "none" && index === 1
                        ? 0
                        : copy.instructionVersion,
                adoptedAt:
                    limit === "none" && index === 0
                        ? undefined
                        : copy.adoptedAt,
                input: {
                    ...row.input,
                    query:
                        limit === "bytes"
                            ? "x".repeat(750_000)
                            : "another lead",
                },
            });
            if (limit === "documents" || limit === "bytes") continue;
            const value = {
                searchId: id,
                candidates: [
                    {
                        title:
                            limit === "oversize"
                                ? "long title ".repeat(3600)
                                : "Distinct lead",
                        url,
                        publisher: "example.com",
                        reference: url,
                        publishedAt: null,
                    },
                ],
            };
            await ctx.db.patch(id, {
                outcome: {
                    kind: "success",
                    valueJson:
                        limit === "malformed" ? "{" : JSON.stringify(value),
                },
            });
        }
    });
    const candidate = {
        id: "release",
        label: "Product release",
        questionIds: ["q2"],
    };
    const input = {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content: { scope: excerpt, questions },
        eventBasis: {
            kind: "open",
            activityExcerpt: excerpt,
            eventPhrase: "recent news",
            commonQuestionIds: ["q1"],
            candidates: [
                {
                    ...candidate,
                    basis: { kind: "public", references: [reference] },
                },
            ],
        },
    } as const satisfies EnqueueInput;
    if (limit === "native") {
        vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
        const requests: string[] = [];
        vi.stubGlobal("fetch", async (_target: unknown, init: RequestInit) => {
            requests.push(String(init.body));
            if (requests.length === 1)
                return nativeToolReply("adjust_framing", {
                    eventBasis: input.eventBasis,
                    content: input.content,
                });
            if (requests.length === 2)
                return nativeToolReply("read", {
                    path: "/agent-skills/research-methods-v9/workbench-framing/references/event-chronology.md",
                });
            if (requests.length === 3)
                return nativeTextReply("The provisional program is saved.");
            throw new Error("Unexpected additional generation");
        });
        let retained = false;
        let yielded = false;
        await f.t.action((ctx) =>
            runPiMission(
                {
                    ...ctx,
                    runMutation: async (fn, ...args) => {
                        const name = getFunctionName(fn);
                        if (
                            retained &&
                            !yielded &&
                            name === "execution/invocations:begin"
                        ) {
                            yielded = true;
                            throw executionError("pi_slice_complete");
                        }
                        const result = await ctx.runMutation(fn, ...args);
                        if (name === "execution/operations:executeLocal")
                            retained = true;
                        return result;
                    },
                },
                { missionId: f.missionId, expectedGeneration: 1 },
                "save-before-worker-yield",
                nodeActionGenerationDeadline(Date.now()),
            ),
        );
        expect(yielded).toBe(true);
        expect(requests).toHaveLength(1);
        const wake = await f.t.run(
            async (ctx) => (await ctx.db.get(f.missionId))?.piWakeAt,
        );
        assert(wake !== undefined);
        vi.advanceTimersByTime(Math.max(0, wake - Date.now()));
        await f.t.finishAllScheduledFunctions(
            () => vi.advanceTimersByTime(10),
            120,
        );
        expect(requests).toHaveLength(3);
        expect(requests[1]).toContain("unread_competing_leads");
        expect(requests[1]).toContain("https://example.com/quarter");
        const resumed = requests[2];
        assert(resumed);
        const messages: { role: string; content: string }[] =
            JSON.parse(resumed).messages;
        const methodRead = messages
            .filter((message) => message.role === "tool")
            .at(-1);
        assert(methodRead);
        expect(JSON.parse(methodRead.content).value).toMatchObject({
            packageId: "research-methods-v9",
            text: expect.stringContaining("Compare competing events"),
        });
        const row = await f.t.run((ctx) =>
            ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission_and_input_kind", (q) =>
                    q
                        .eq("missionId", f.missionId)
                        .eq("input.kind", "adjust_framing"),
                )
                .unique(),
        );
        expect(row?.effect?.outcome).toEqual(row?.outcome);
        expect(row?.outcome).toMatchObject({
            kind: "success",
            advisories: [{ code: "unread_competing_leads" }],
        });
        return;
    }
    let saved: Awaited<ReturnType<typeof f.dispatch>>;
    if (limit === "exact" || limit === "write") {
        const id = await f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "save-candidates",
            input,
        });
        const piLease = await claimFixturePiLease(f.t, f.missionId, 1);
        const args = { requestId: id, expectedGeneration: 1, piLease };
        let baseline: import("convex/server").TransactionLimits = {};
        // Measure the same save without advice and roll back the probe before the real dispatch.
        await expect(
            f.t.run(async (ctx) => {
                const bare = await ctx.runMutation(
                    internal.execution.operations.executeLocal,
                    args,
                    { transactionLimits: { bytesRead: 1024 * 1024 } },
                );
                expect(bare).toMatchObject({ kind: "success" });
                expect(bare).not.toHaveProperty("advisories");
                const metrics = await ctx.meta.getTransactionMetrics();
                baseline =
                    limit === "write"
                        ? { bytesWritten: metrics.bytesWritten.used }
                        : {
                              documentsRead: metrics.documentsRead.used,
                              bytesRead: metrics.bytesRead.used,
                              databaseQueries: metrics.databaseQueries.used,
                              bytesWritten: metrics.bytesWritten.used,
                              documentsWritten: metrics.documentsWritten.used,
                          };
                throw new Error("rollback measurement");
            }),
        ).rejects.toThrow("rollback measurement");
        const outcome = await f.t.run((ctx) =>
            ctx.runMutation(internal.execution.operations.executeLocal, args, {
                transactionLimits: baseline,
            }),
        );
        saved = { outcome, id };
    } else saved = await f.dispatch("save-candidates", input);
    assert(saved.outcome.kind === "success", JSON.stringify(saved.outcome));
    expect(JSON.parse(saved.outcome.valueJson).publicCitations).toEqual({
        event: [],
        candidates: [{ candidateId: "release", references: [reference] }],
    });
    const definition = getAgentDefinition("workbench_v1", version);
    const rendered = JSON.parse(
        modelOperationOutcome(definition, saved.outcome),
    );
    if (version === 17 && limit === "none") {
        expect(rendered.advisories).toMatchObject([
            {
                code: "unread_competing_leads",
                facts: { leads: [{ url: "https://example.com/quarter" }] },
                method: expect.stringContaining("Compare competing events"),
            },
        ]);
        const replay = await dispatchFixtureOperation(f.t, {
            requestId: saved.id,
            expectedGeneration: 1,
        });
        expect(replay).toEqual(saved.outcome);
        // A steer can advance the instruction version within the same mission.
        await f.t.run(async (ctx) => {
            const earlier = await ctx.db.get(saved.id);
            assert(earlier?.instructionVersion !== undefined);
            await ctx.db.patch(saved.id, {
                instructionVersion: earlier.instructionVersion - 1,
            });
        });
        const repeated = await f.dispatch("save-candidates-again", {
            ...input,
            expectedRevision: 2,
        });
        expect(repeated.outcome).toMatchObject({ kind: "success" });
        expect(repeated.outcome).not.toHaveProperty("advisories");
    } else expect(rendered).not.toHaveProperty("advisories");
    if (limit === "oversize" || limit === "malformed") {
        const row = await f.t.run((ctx) => ctx.db.get(saved.id));
        expect(row?.effect?.outcome).toEqual(saved.outcome);
        expect(saved.outcome).not.toHaveProperty("advisories");
        if (limit === "malformed") {
            const events = await f.t.run((ctx) =>
                ctx.db.query("agentExecutionEvents").collect(),
            );
            expect(
                events.find(
                    (event) =>
                        event.requestId === saved.id &&
                        event.kind === "operation_effect_applied",
                )?.protectedDiagnostic,
            ).toMatchObject({ phase: "effect_callback" });
        }
    }
    const snapshot = await f.client.query(api.workbench.snapshot, {
        runId: f.runId,
    });
    expect(snapshot.framingUncertainty).toEqual({
        eventPhrase: "recent news",
        sentence:
            'Your request mentions "recent news". It could refer to Product release. Until you confirm, the program keeps the event open.',
        candidates: [
            {
                id: "release",
                questions: [
                    {
                        id: "q2",
                        text: "Could insurers bypass the platform for review?",
                    },
                ],
                label: "Product release",
                passages: [
                    {
                        originalUrl: "https://example.com/first",
                        readerReference: reference,
                        publisher: "example.com",
                        publishedAt: expect.any(Number),
                        excerpt: expect.stringContaining("validation rights"),
                    },
                ],
            },
        ],
    });
    if (version === 17) return;
    assert(snapshot.framing);
    const readerArgs = {
        runId: f.runId,
        revisionId: snapshot.framing._id,
        reference,
    };
    const reading = await f.client.query(
        api.workbench.framingSource,
        readerArgs,
    );
    expect(reading?.excerpt).toBe(
        snapshot.framingUncertainty?.candidates[0]?.passages[0]?.excerpt,
    );
    expect([reading?.before, reading?.after].some(Boolean)).toBe(true);
    expect(
        await f.client.query(api.workbench.framingSource, {
            ...readerArgs,
            reference: "unrelated",
        }),
    ).toBeNull();
    const declaration = {
        ...candidate,
        basis: { kind: "public" as const, references: [reference] },
    };
    for (const [cause, candidates, index] of [
        ["blank-id", [{ ...declaration, id: " " }], 0],
        ["duplicate-id", [declaration, { ...declaration, questionIds: [] }], 1],
    ] as const) {
        const rejected = await f.dispatch(
            cause,
            openWrite(
                {
                    kind: "open",
                    eventPhrase: "recent news",
                    commonQuestionIds: ["q1"],
                    candidates: candidates.map((c) => ({
                        ...c,
                        questionIds: [...c.questionIds],
                    })),
                },
                2,
                f.messageId,
            ),
        );
        expect(rejected.outcome).toMatchObject({
            kind: "refused",
            issues: [{ path: `eventBasis.candidates[${index}].id` }],
        });
    }
    const other = await createAdmittedPreflight(f.t);
    await expect(
        f.t
            .withIdentity({ subject: other.userId })
            .query(api.workbench.snapshot, { runId: f.runId }),
    ).rejects.toThrow("Unauthorized");
    const stored = await f.client.query(api.framing.get, { runId: f.runId });
    expect(stored?.eventBasis).toEqual({
        kind: "open",
        activityExcerpt: excerpt,
        eventPhrase: "recent news",
        candidates: [{ ...candidate, references: [reference] }],
    });
    const outsider = f.t.withIdentity({ subject: other.userId });
    const foreign = await outsider.mutation(api.framing.confirmCompany, {
        preflightId: other.preflightId,
        idempotencyKey: "foreign-dossier",
        coveragePreset: "balanced",
    });
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(foreign.runId);
        assert(run?.currentFramingRevisionId && stored?.eventBasis);
        await ctx.db.patch(run.currentFramingRevisionId, {
            eventBasis: stored.eventBasis,
        });
    });
    const foreignSnapshot = await outsider.query(api.workbench.snapshot, {
        runId: foreign.runId,
    });
    assert(foreignSnapshot.framing);
    expect(
        await outsider.query(api.workbench.framingSource, {
            ...readerArgs,
            runId: foreign.runId,
            revisionId: foreignSnapshot.framing._id,
        }),
    ).toBeNull();
    expect(foreignSnapshot.framingUncertainty?.candidates).toEqual([
        {
            id: "release",
            questions: [],
            label: "Product release",
            passages: [],
        },
    ]);
    await f.t.run(async (ctx) => {
        const capture = await ctx.db
            .query("sourceCaptures")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "committed"),
            )
            .unique();
        assert(capture);
        await ctx.db.patch(capture._id, { status: "unavailable" });
    });
    expect(
        await f.client.query(api.workbench.framingSource, readerArgs),
    ).toBeNull();
    const degraded = await f.client.query(api.workbench.snapshot, {
        runId: f.runId,
    });
    expect(degraded.framingUncertainty?.candidates[0]?.passages[0]).toEqual({
        originalUrl: "https://example.com/first",
        publisher: "example.com",
        publishedAt: expect.any(Number),
        excerpt: reading?.excerpt,
    });
});

test.each([
    ["unquoted phrase", "eventBasis.eventPhrase"],
    ["ambiguous label", "eventBasis.candidates[0].label"],
    ["rationale repeats phrase", "content.questions[0].rationale"],
    ["rationale repeats label", "content.questions[0].rationale"],
    ["unknown question", "eventBasis.commonQuestionIds[0]"],
    ["repeated question", "eventBasis.commonQuestionIds[1]"],
    ["missing question", "eventBasis.commonQuestionIds"],
    ["historical conditions", "eventBasis"],
] as const)("v16 refuses %s without advancing the revision", async (variant, path) => {
    const f = await attributionWorkbench(
        `${excerpt} after the recent news`,
        16,
    );
    const phrase = "recent news";
    const label = "Product release";
    const input: Extract<EventBasis, { eventPhrase: string }> = {
        kind: "open" as const,
        activityExcerpt: excerpt,
        eventPhrase: variant === "unquoted phrase" ? "the deal" : phrase,
        commonQuestionIds:
            variant === "unknown question"
                ? ["unknown"]
                : variant === "repeated question"
                  ? ["q1", "q1"]
                  : variant === "missing question"
                    ? ["q1"]
                    : ["q1", "q2"],
        candidates:
            variant === "ambiguous label"
                ? [
                      {
                          id: "release",
                          label: phrase,
                          basis: { kind: "public" as const, references: [] },
                          questionIds: [],
                      },
                  ]
                : [],
    };
    if (variant === "rationale repeats label") {
        const ref = await f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            assert(run?.currentFramingRevisionId);
            return run.currentFramingRevisionId;
        });
        await f.t.run((ctx) =>
            ctx.db.patch(ref, {
                content: { scope: excerpt, questions },
                eventBasis: {
                    kind: "open",
                    activityExcerpt: excerpt,
                    eventPhrase: phrase,
                    candidates: [
                        {
                            id: "release",
                            label,
                            references: ["retained"],
                            questionIds: [],
                        },
                    ],
                },
            }),
        );
        input.candidates.push({
            id: "release",
            label,
            basis: { kind: "public", references: ["retained"] },
            questionIds: [],
        });
    }
    const result = await f.dispatch("candidate-guard", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        eventBasis:
            variant === "historical conditions"
                ? {
                      kind: "open",
                      activityExcerpt: excerpt,
                      commonQuestionIds: ["q1", "q2"],
                      conditions: [],
                  }
                : input,
        content: {
            scope: excerpt,
            questions: questions.map((q, i) =>
                i === 0 && variant.startsWith("rationale")
                    ? {
                          ...q,
                          rationale:
                              variant === "rationale repeats phrase"
                                  ? phrase
                                  : label,
                      }
                    : q,
            ),
        },
    });
    expect(result.outcome).toMatchObject({
        kind: "refused",
        issues: [{ path }],
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
});

test.each([
    true,
    false,
])("Start shows an analyst quotation only when its message followed the open revision (later %s)", async (later) => {
    const f = await attributionWorkbench(
        `${excerpt} after the November service withdrawal`,
        16,
    );
    const quote = "November service withdrawal";
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        const message = await ctx.db.get(f.messageId);
        assert(run?.currentFramingRevisionId && message);
        await ctx.db.patch(run.currentFramingRevisionId, {
            createdAt: message.createdAt + (later ? -1 : 1),
            content: { scope: excerpt, questions },
            eventBasis: {
                kind: "open",
                activityExcerpt: excerpt,
                eventPhrase: "recent news",
                candidates: [],
            },
        });
    });
    const saved = await f.dispatch(
        "named-analyst-event",
        openWrite({ kind: "analyst", excerpt: quote }, 1, f.messageId),
    );
    assert(saved.outcome.kind === "success", JSON.stringify(saved.outcome));
    const snapshot = await f.client.query(api.workbench.snapshot, {
        runId: f.runId,
    });
    expect(snapshot.framingClarification).toEqual(later ? quote : undefined);
});

test("a focus reply revises common questions before an explicit analyst clarification closes the event", async () => {
    const f = await passagedAttributionWorkbench(
        `${excerpt} after the recent news`,
        16,
    );
    const reference = await adoptedPassage(f);
    const basis = {
        kind: "open" as const,
        activityExcerpt: excerpt,
        eventPhrase: "recent news",
        commonQuestionIds: ["q1"],
        candidates: [
            {
                id: "release",
                label: "Product release",
                questionIds: ["q2"],
                basis: { kind: "public" as const, references: [reference] },
            },
        ],
    };
    const first = await f.dispatch("initial", openWrite(basis, 1, f.messageId));
    assert(first.outcome.kind === "success");
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        const turn = await ctx.db.get(f.turnId);
        assert(mission && turn);
        await publishTurn(
            ctx,
            mission,
            "The event remains open.",
            turn.instructionVersion,
        );
    });
    const focus = await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "focus",
        text: "Focus on the insurer’s perspective.",
        delivery: "queue",
    });
    const next = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(next && next.turnId !== f.turnId);
    const dispatch = (cause: string, input: EnqueueInput) =>
        f.dispatch(cause, input, next.missionId);
    const content = {
        scope: excerpt,
        questions: questions.map((q) =>
            q.id === "q1"
                ? {
                      ...q,
                      text: "Who controls estimate review from the insurer’s perspective?",
                  }
                : q,
        ),
    };
    const input = {
        kind: "adjust_framing" as const,
        messageId: focus,
        expectedRevision: 2,
        content,
    };
    const minimal = await dispatch("minimal", {
        ...input,
        eventBasis: { kind: "open" },
    });
    expect(minimal.outcome).toMatchObject({
        kind: "refused",
        issues: [{ expected: expect.stringContaining("candidates") }],
    });
    const previousRevision = await f.client.query(api.framing.get, {
        runId: f.runId,
    });
    assert(previousRevision);
    const changed = await dispatch("changed", { ...input, eventBasis: basis });
    assert(changed.outcome.kind === "success", JSON.stringify(changed.outcome));
    expect(
        await f.client.query(api.workbench.framingSource, {
            runId: f.runId,
            revisionId: previousRevision._id,
            reference,
        }),
    ).toBeNull();
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({
        revision: 3,
        content,
        eventBasis: {
            eventPhrase: "recent news",
            candidates: [{ references: [reference] }],
        },
    });
    expect(
        (await f.client.query(api.workbench.snapshot, { runId: f.runId }))
            .framingClarification,
    ).toBeUndefined();
    const stale = await dispatch("stale", {
        ...input,
        expectedRevision: 3,
        eventBasis: basis,
        content: {
            ...content,
            questions: content.questions.map((q) =>
                q.id === "q2"
                    ? { ...q, text: "How does the release affect pricing?" }
                    : q,
            ),
        },
    });
    expect(stale.outcome).toMatchObject({
        kind: "refused",
        issues: [{ path: "eventBasis.candidates[0].basis.references[0]" }],
    });
    const quote = "November service withdrawal";
    vi.setSystemTime(Date.now() + 1);
    const named = await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        turnId: next.turnId,
        delivery: "steer",
        requestKey: "identify",
        text: "I meant the November service withdrawal.",
    });
    const resolved = await dispatch("resolved", {
        ...input,
        messageId: named,
        expectedRevision: 3,
        eventBasis: { kind: "analyst", excerpt: quote },
    });
    assert(
        resolved.outcome.kind === "success",
        JSON.stringify(resolved.outcome),
    );
    expect(
        (await f.client.query(api.workbench.snapshot, { runId: f.runId }))
            .framingClarification,
    ).toBe(quote);
    const history = await readConversationPageWithBodies(f.client, {
        runId: f.runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(history.page.map((entry) => entry.text)).toContain(
        "Focus on the insurer’s perspective.",
    );
    const omitted = await dispatch("missing-event-basis", {
        ...input,
        messageId: named,
        expectedRevision: 4,
    });
    expect(omitted.outcome).toMatchObject({
        kind: "refused",
        issues: [{ expected: expect.stringContaining("candidates") }],
    });
    const repeated = await dispatch("repeat-named-event", {
        ...input,
        messageId: named,
        expectedRevision: 4,
        eventBasis: { kind: "analyst", excerpt: quote },
    });
    assert(
        repeated.outcome.kind === "success",
        JSON.stringify(repeated.outcome),
    );
    expect(
        (await f.client.query(api.workbench.snapshot, { runId: f.runId }))
            .framingClarification,
    ).toBe(quote);
});

test("v20 collects independent repairs and persists a corrected unresolved framing revision", async () => {
    const f = await attributionWorkbench(excerpt, 20);
    const submit = (cause: string, phrase: string, questionIds?: string[]) =>
        f.dispatch(cause, {
            kind: "adjust_framing",
            expectedRevision: 1,
            messageId: f.messageId,
            content: {
                scope: excerpt,
                questions: questions.map((q) => ({
                    ...q,
                    ...(questionIds ? { candidateIds: questionIds } : {}),
                })),
            },
            eventBasis: {
                kind: "unresolved_event",
                activityExcerpt: excerpt,
                eventPhrase: phrase,
                candidates: [],
            },
        });
    const refused = await submit("invalid-unresolved", "missing phrase", [
        "absent",
    ]);
    expect(refused.outcome).toMatchObject({
        kind: "refused",
        issues: [
            { path: "eventBasis.eventPhrase" },
            { path: "content.questions[0].candidateIds" },
            { path: "content.questions[1].candidateIds" },
        ],
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
    const accepted = await submit(
        "corrected-unresolved",
        "latest announcement",
    );
    assert(accepted.outcome.kind === "success");
    expect(JSON.parse(accepted.outcome.valueJson)).toMatchObject({
        revision: 2,
        eventBasis: "unresolved_event",
        publicCitations: { candidates: [] },
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({
        revision: 2,
        eventBasis: {
            kind: "unresolved_event",
            eventPhrase: "latest announcement",
        },
        content: { questions },
    });
});

test("v20 stores candidate membership on a shared question and retains both citation associations", async () => {
    const f = await passagedAttributionWorkbench(excerpt, 20);
    const reference = await adoptedPassage(f);
    const candidates = ["release", "partnership"].map((id) => ({
        id,
        label: id,
        basis: { kind: "public" as const, references: [reference] },
    }));
    const content = {
        scope: excerpt,
        questions: questions.map((q) =>
            q.id === "q2"
                ? { ...q, candidateIds: ["release", "partnership"] }
                : q,
        ),
    };
    const written = await f.dispatch("multi-candidate", {
        kind: "adjust_framing",
        content,
        expectedRevision: 1,
        messageId: f.messageId,
        eventBasis: {
            kind: "unresolved_event",
            activityExcerpt: excerpt,
            eventPhrase: "latest announcement",
            candidates,
        },
    });
    assert(written.outcome.kind === "success", JSON.stringify(written.outcome));
    expect(JSON.parse(written.outcome.valueJson)).toMatchObject({
        eventBasis: "unresolved_event",
        publicCitations: {
            event: [],
            candidates: candidates.map((c) => ({
                candidateId: c.id,
                references: [reference],
            })),
        },
    });
    const persisted = await f.client.query(api.framing.get, { runId: f.runId });
    expect(persisted?.eventBasis).toEqual({
        kind: "unresolved_event",
        activityExcerpt: excerpt,
        eventPhrase: "latest announcement",
        candidates: candidates.map(({ id, label }) => ({
            id,
            label,
            references: [reference],
        })),
    });
    expect(persisted?.content).toEqual(content);
});

test("v20 reports a missing public event label and each invalid passage in one refusal", async () => {
    const f = await attributionWorkbench(excerpt, 20);
    const result = await f.dispatch("invalid-public-fields", {
        kind: "adjust_framing",
        expectedRevision: 1,
        messageId: f.messageId,
        content: {
            scope: excerpt,
            questions: questions.map((q) => ({
                ...q,
                candidateIds: ["unknown"],
            })),
        },
        eventBasis: {
            kind: "public",
            label: "",
            references: ["unknown-a", "unknown-b"],
        },
    });
    expect(result.outcome).toMatchObject({
        kind: "refused",
        issues: [
            { path: "eventBasis.label" },
            { path: "eventBasis.references[0]" },
            { path: "eventBasis.references[1]" },
            { path: "content.questions[0].candidateIds" },
            { path: "content.questions[1].candidateIds" },
        ],
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1 });
});

test("v20 requires a full unresolved event when the saved revision uses the historical open partition", async () => {
    const f = await attributionWorkbench(excerpt, 20);
    const content = { scope: excerpt, questions };
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        await ctx.db.patch(run.currentFramingRevisionId, {
            content,
            eventBasis: {
                kind: "open",
                activityExcerpt: excerpt,
                eventPhrase: "latest announcement",
                candidates: [],
            },
        });
    });
    const result = await f.dispatch("repeat-historical-open", {
        kind: "adjust_framing",
        messageId: f.messageId,
        expectedRevision: 1,
        content,
        eventBasis: { kind: "unresolved_event" },
    });
    expect(result.outcome).toMatchObject({
        kind: "refused",
        issues: [
            {
                path: "eventBasis",
                expected: expect.stringContaining("unresolved_event"),
            },
        ],
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1, eventBasis: { kind: "open" } });
});

test.each([
    "historical_public",
    "public",
    "unresolved_event",
] as const)("saved %s reconciles competing leads according to its pinned version", async (kind) => {
    const version = kind === "historical_public" ? 19 : 20;
    const f = await passagedAttributionWorkbench(excerpt, version);
    const reference = await adoptedPassage(f);
    const basis = { kind: "public" as const, references: [reference] };
    const result = await f.dispatch("save-with-advisory", {
        kind: "adjust_framing",
        expectedRevision: 1,
        messageId: f.messageId,
        content: { scope: excerpt, questions },
        eventBasis:
            kind !== "unresolved_event"
                ? { ...basis, label: "Release" }
                : {
                      kind,
                      activityExcerpt: excerpt,
                      eventPhrase: "latest announcement",
                      candidates: [{ id: "release", label: "Release", basis }],
                  },
    });
    assert(result.outcome.kind === "success", JSON.stringify(result.outcome));
    const definition = getAgentDefinition("workbench_v1", version);
    const receipt = JSON.parse(
        modelOperationOutcome(definition, result.outcome),
    );
    if (version === 20)
        expect(receipt.advisories).toMatchObject([
            {
                code: "unread_competing_leads",
                facts: {
                    leads: [
                        {
                            url: "https://example.com/quarter",
                            reason: "unread",
                        },
                    ],
                },
            },
        ]);
    await verifyFramingPublication(f, version === 19 ? null : 0);
});
