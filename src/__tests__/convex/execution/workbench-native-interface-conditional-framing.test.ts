import { api, internal } from "@convex/_generated/api";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { assert, expect, test, vi } from "vitest";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import {
    nativePiFixtureRoute,
    nativeTextReply as reply,
    nativeToolReply as toolReply,
} from "@/__tests__/setup/pi-native";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";
import { nvidia } from "@/__tests__/setup/workbench-native-interface";

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    return { ...actual, default: { ...actual, lookup }, lookup };
});

restoreTestGlobalsAfterEach();

test.each([
    5, 6,
] as const)("independent read provenance saves two adopted passages and exposes the canonical draft before replying (v%s)", async (version) => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 3, readings: 3 }),
    );
    const scope =
        "Investigate insurer control over estimate review after the November validation-rights announcement.";
    const question = {
        id: "bypass",
        shortLabel: "Review control",
        text: "Can insurers move estimate review outside the platform while preserving validation rights?",
        rationale:
            "Identify which party can direct the workflow and retain its value.",
    };
    const secondPassage =
        "The November announcement permits exporting an estimate while preserving the insurer's validation decision.";
    const longText = `${"Background context. ".repeat(450)}\n${secondPassage}`;
    const errors: unknown[] = [];
    let generation = 0;
    let searches = 0;
    let searchId = "";
    let firstReadId = "";
    let secondReadId = "";
    let checkedSavedState = false;
    let fixture: Awaited<ReturnType<typeof seedWorkbench>>;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            if (String(url).endsWith("/search")) {
                searches++;
                return Response.json({
                    results:
                        searches === 1
                            ? [
                                  {
                                      id: "old",
                                      url: "https://example.com/april",
                                      title: "April event",
                                      publishedDate: "2025-04-09",
                                  },
                              ]
                            : [
                                  {
                                      id: "rights",
                                      url: "https://example.com/rights",
                                      title: "November validation rights",
                                      publishedDate: "2026-11-17",
                                  },
                                  {
                                      id: "export",
                                      url: "https://example.org/export",
                                      title: "Estimate export",
                                      publishedDate: "2026-11-18",
                                  },
                              ],
                });
            }
            if (String(url).endsWith("/contents")) {
                const requested = JSON.parse(String(init?.body)).urls[0];
                return Response.json({
                    results: [
                        {
                            id: "publication",
                            url: requested,
                            text: requested.endsWith("/rights")
                                ? "The insurer retains validation rights during estimate review."
                                : longText,
                        },
                    ],
                });
            }
            try {
                const request = JSON.parse(String(init?.body));
                if (generation++ === 0)
                    return toolReply("search_public_context", {
                        query: "recent validation rights",
                    });
                const lastTool = request.messages
                    .filter((m: { role: string }) => m.role === "tool")
                    .at(-1);
                expect(lastTool.content, lastTool.content).toMatch(/^\s*\{/u);
                const result = JSON.parse(lastTool.content);
                expect(result.kind).toBe("success");
                if (generation === 2)
                    return toolReply("search_public_context", {
                        query: "November validation announcement",
                    });
                if (generation === 3) {
                    searchId = result.value.searchId;
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 0 },
                    });
                }
                if (generation === 4) {
                    firstReadId = result.value.readId;
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 1 },
                    });
                }
                if (generation === 5)
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 1 },
                        continuation: result.value.continuation,
                    });
                if (generation === 6) {
                    secondReadId = result.value.readId;
                    expect(result.value.reference.excerpt).toContain(
                        secondPassage,
                    );
                    return toolReply("adjust_framing", {
                        content: { scope, questions: [question] },
                        eventBasis: {
                            kind: "public",
                            label: "November validation-rights announcement",
                            readIds: [firstReadId, secondReadId],
                        },
                    });
                }
                expect(result.value.revision).toBe(2);
                const section = request.messages.find(
                    (m: { content: string }) =>
                        m.content?.includes("Required current mission state:"),
                );
                assert(section);
                const state = JSON.parse(
                    section.content
                        .split("Required current mission state:\n")[1]
                        .split("\n")[0],
                );
                const framing = await fixture.client.query(api.framing.get, {
                    runId: fixture.runId,
                });
                assert(framing);
                expect(state.domain.framing).toMatchObject({
                    revision: framing.revision,
                    scope: framing.content.scope,
                    questions: framing.content.questions,
                    eventBasis: {
                        kind: "public",
                        readIds: [firstReadId, secondReadId],
                    },
                    eventReferences: [
                        expect.objectContaining({
                            url: "https://example.com/rights",
                            excerpt:
                                "The insurer retains validation rights during estimate review.",
                        }),
                        expect.objectContaining({
                            url: "https://example.org/export",
                            excerpt: expect.stringContaining(secondPassage),
                        }),
                    ],
                });
                expect(framing.content).toEqual({
                    scope,
                    questions: [question],
                });
                checkedSavedState = true;
                return reply(
                    "The saved program examines insurer control over estimate review, grounded in the two November publications. Research starts when you choose Start research.",
                );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate estimate review following the recent validation-rights announcement.",
        undefined,
        version,
    );
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        1000,
    );
    if (errors.length) throw errors[0];
    expect(checkedSavedState).toBe(true);
    expect(generation).toBe(7);
    expect(
        (await fixture.t.run((ctx) => ctx.db.get(fixture.runId)))
            ?.sourcePreparationId,
    ).toBeUndefined();

    const original = await fixture.client.query(api.framing.get, {
        runId: fixture.runId,
    });
    assert(original?.eventBasis?.kind === "public");
    const laterMessage = await fixture.client.mutation(
        api.execution.conversations.submit,
        {
            runId: fixture.runId,
            requestKey: "refine-with-retained-event",
            text: "Retain the scope and event. Clarify the rationale of the review-control question.",
            delivery: "queue",
        },
    );
    const later = await fixture.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: fixture.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(later);
    const unrelated = await fixture.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: later.missionId,
            expectedGeneration: 1,
            cause: "unrelated-search",
            input: {
                kind: "search_public_context",
                messageId: laterMessage,
                query: "unrelated company context",
            },
        },
    );
    expect(
        await dispatchFixtureOperation(fixture.t, {
            requestId: unrelated,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "success" });
    const refined = {
        scope,
        questions: [
            {
                ...question,
                rationale:
                    "Clarify the role of validation rights in controlling estimate review.",
            },
        ],
    };
    const refinementId = await fixture.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: later.missionId,
            expectedGeneration: 1,
            cause: "inherit-saved-event",
            input: {
                kind: "adjust_framing",
                messageId: laterMessage,
                expectedRevision: 2,
                content: refined,
                eventBasis: original.eventBasis,
            },
        },
    );
    const refinement = await dispatchFixtureOperation(fixture.t, {
        requestId: refinementId,
        expectedGeneration: 1,
    });
    expect(refinement).toMatchObject({ kind: "success" });
    const projected = await fixture.t.run(async (ctx) => {
        const run = await ctx.db.get(fixture.runId);
        const mission = await ctx.db.get(later.missionId);
        assert(run && mission);
        return getAgentDefinition("workbench_v1", 5).context(ctx, mission, run);
    });
    assert(projected.kind === "ready");
    expect(projected.context.framing).toMatchObject({
        revision: 3,
        eventBasis: original.eventBasis,
        eventReferences: [
            expect.objectContaining({ url: "https://example.com/rights" }),
            expect.objectContaining({
                url: "https://example.org/export",
                excerpt: expect.stringContaining(secondPassage),
            }),
        ],
    });
    const refinedQuestion = refined.questions[0];
    assert(refinedQuestion);
    const revisedByAnalyst = {
        ...refined,
        questions: [
            {
                ...refinedQuestion,
                rationale: "Analyst's newer rationale.",
            },
        ],
    };
    await fixture.client.mutation(api.framing.save, {
        runId: fixture.runId,
        expectedRevision: 3,
        requestKey: "later-analyst-edit",
        content: revisedByAnalyst,
    });
    await dispatchFixtureOperation(fixture.t, {
        requestId: refinementId,
        expectedGeneration: 1,
    });
    expect(
        await fixture.client.query(api.framing.get, { runId: fixture.runId }),
    ).toMatchObject({
        revision: 4,
        content: revisedByAnalyst,
        eventBasis: original.eventBasis,
    });
    const archived = await fixture.t.run(async (ctx) => {
        const run = await ctx.db.get(fixture.runId);
        assert(run);
        return ctx.db
            .query("framingRevisions")
            .withIndex("by_run_and_revision", (q) =>
                q.eq("runId", fixture.runId).eq("revision", 2),
            )
            .first();
    });
    expect(archived).toMatchObject({
        content: original.content,
        eventBasis: original.eventBasis,
    });
}, 30000);

test.each([
    "search ID",
    "duplicate",
    "unadopted",
    "foreign mission",
    "changed instructions",
    "undated",
] as const)("independent read provenance refuses %s associations and preserves the saved draft", async (failure) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 1, readings: 1 }),
    );
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url) =>
            Response.json({
                results: String(url).endsWith("/search")
                    ? [
                          {
                              id: "lead",
                              url: "https://example.com/rights",
                              title: "Validation rights",
                              ...(failure === "undated"
                                  ? {}
                                  : { publishedDate: "2026-11-17" }),
                          },
                      ]
                    : [
                          {
                              id: "lead",
                              url: "https://example.com/rights",
                              text: "The insurer retains validation rights.",
                          },
                      ],
            }),
        ),
    );
    const { t, runId, client } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate the latest validation-rights event.",
        undefined,
        5,
    );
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
    const message = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
            .first(),
    );
    assert(message);
    const searchId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "provenance-search",
        input: {
            kind: "search_public_context",
            messageId: message._id,
            query: "validation rights",
        },
    });
    assert(
        (
            await dispatchFixtureOperation(t, {
                requestId: searchId,
                expectedGeneration: 1,
            })
        ).kind === "success",
    );
    const readId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "provenance-read",
        input: {
            kind: "read_public_context",
            messageId: message._id,
            target: { kind: "candidate", searchId, index: 0 },
        },
    });
    assert(
        (
            await dispatchFixtureOperation(t, {
                requestId: readId,
                expectedGeneration: 1,
            })
        ).kind === "success",
    );
    if (failure === "unadopted")
        await t.run((ctx) => ctx.db.patch(readId, { adoptedAt: undefined }));
    if (failure === "foreign mission")
        await t.run(async (ctx) => {
            const mission = await ctx.db.get(active.missionId);
            assert(mission);
            const { _id, _creationTime, ...fields } = mission;
            const foreignId = await ctx.db.insert("agentMissions", fields);
            await ctx.db.patch(readId, { missionId: foreignId });
        });
    if (failure === "changed instructions")
        await t.run((ctx) => ctx.db.patch(readId, { instructionVersion: -1 }));
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "invalid-provenance-write",
        input: {
            kind: "adjust_framing",
            expectedRevision: 1,
            eventBasisRequired: true,
            messageId: message._id,
            content: {
                scope: "Insurer control over estimate review",
                questions: [],
            },
            eventBasis: {
                kind: "public",
                label: "Validation-rights event",
                readIds:
                    failure === "search ID"
                        ? [searchId]
                        : failure === "duplicate"
                          ? [readId, readId]
                          : [readId],
            },
        },
    });
    const outcome = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toMatchObject({
        kind: "refused",
        code:
            failure === "changed instructions"
                ? "framing_observation_stale"
                : failure === "duplicate"
                  ? "framing_event_basis_invalid"
                  : failure === "undated"
                    ? "framing_public_reference_undated"
                    : "framing_public_lookup_invalid",
    });
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 1,
        content: { scope: "", questions: [] },
    });
    if (failure === "search ID" || failure === "undated") {
        const diagnostic = getAgentDefinition(
            "workbench_v1",
            5,
        ).operationDiagnostic?.(
            failure === "search ID"
                ? "framing_public_lookup_invalid"
                : "framing_public_reference_undated",
        );
        expect(diagnostic).toContain("readIds");
        expect(diagnostic).not.toContain("lookupRequestId");
    }
});

test("provisional estimate review keeps the analyst's activity and saves explicit conditions with their read provenance", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 1, readings: 2 }),
    );
    const scope =
        "Investigate whether insurers can bypass CCC during estimate review while the announcement is clarified.";
    const questions = [
        {
            id: "common",
            shortLabel: "Bypass options",
            text: "Which steps of estimate review require CCC's platform?",
            rationale: "Locate control across both plausible announcements.",
        },
        {
            id: "validation",
            shortLabel: "Validation rights",
            text: "which validation decisions can insurers retain outside CCC?",
            rationale: "Test whether contractual control limits bypass.",
        },
        {
            id: "export",
            shortLabel: "Estimate export",
            text: "can exported estimates be reviewed through an alternative workflow?",
            rationale: "Test operational dependence on CCC.",
        },
    ];
    const hypotheses = [
        "the announcement changes contractual validation rights",
        "the announcement enables exporting an estimate",
    ];
    const reads: string[] = [];
    const errors: unknown[] = [];
    let searchId = "";
    let generation = 0;
    let fixture: Awaited<ReturnType<typeof seedWorkbench>>;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            if (String(url).endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            id: "validation",
                            url: "https://example.com/validation",
                            title: "Illustrative validation-rights announcement",
                            publishedDate: "2026-11-17",
                        },
                        {
                            id: "export",
                            url: "https://example.org/export",
                            title: "Illustrative estimate-export announcement",
                            publishedDate: "2026-11-18",
                        },
                    ],
                });
            if (String(url).endsWith("/contents")) {
                const selected = JSON.parse(String(init?.body)).urls[0];
                return Response.json({
                    results: [
                        {
                            id: "illustrative",
                            url: selected,
                            text: selected.endsWith("/validation")
                                ? "Illustrative fixture: insurers retain contractual validation rights."
                                : "Illustrative fixture: estimates can be exported for review.",
                        },
                    ],
                });
            }
            try {
                const request = JSON.parse(String(init?.body));
                if (generation++ === 0)
                    return toolReply("search_public_context", {
                        query: "latest estimate review announcement",
                    });
                const last = request.messages
                    .filter((m: { role: string }) => m.role === "tool")
                    .at(-1);
                expect(last.content, last.content).toMatch(/^\s*\{/u);
                const result = JSON.parse(last.content);
                expect(result.kind).toBe("success");
                if (generation === 2) {
                    searchId = result.value.searchId;
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 0 },
                    });
                }
                if (generation === 3) {
                    reads.push(result.value.readId);
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 1 },
                    });
                }
                if (generation === 4) {
                    reads.push(result.value.readId);
                    return toolReply("adjust_framing", {
                        content: { scope, questions },
                        eventBasis: {
                            kind: "open",
                            activityExcerpt: "estimate review",
                            conditions: [
                                {
                                    questionId: "validation",
                                    hypothesis: hypotheses[0],
                                    basis: {
                                        kind: "public",
                                        readIds: [reads[0]],
                                    },
                                },
                                {
                                    questionId: "export",
                                    hypothesis: hypotheses[1],
                                    basis: {
                                        kind: "public",
                                        readIds: [reads[1]],
                                    },
                                },
                            ],
                        },
                    });
                }
                const saved = await fixture.client.query(api.framing.get, {
                    runId: fixture.runId,
                });
                assert(saved);
                expect(saved.content.scope).toBe(scope);
                expect(saved.eventBasis).toMatchObject({
                    kind: "open",
                    activityExcerpt: "estimate review",
                });
                for (const [index, id] of ["validation", "export"].entries()) {
                    const text = saved.content.questions.find(
                        (question) => question.id === id,
                    )?.text;
                    expect(text).toBe(
                        `If ${hypotheses[index]}, ${questions[index + 1]?.text}`,
                    );
                }
                const section = request.messages.find(
                    (m: { content: string }) =>
                        m.content?.includes("Required current mission state:"),
                );
                assert(section);
                const state = JSON.parse(
                    section.content
                        .split("Required current mission state:\n")[1]
                        .split("\n")[0],
                );
                expect(state.domain.framing).toMatchObject({
                    revision: saved.revision,
                    scope: saved.content.scope,
                    questions: saved.content.questions,
                    eventBasis: saved.eventBasis,
                    conditionReferences: [
                        expect.objectContaining({
                            url: "https://example.com/validation",
                            readId: expect.any(String),
                        }),
                        expect.objectContaining({
                            url: "https://example.org/export",
                            readId: expect.any(String),
                        }),
                    ],
                });
                return reply(
                    "The provisional program keeps estimate review as the activity and separates both conditional checks. Which announcement did you mean?",
                );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Can insurers bypass CCC during estimate review after the latest announcement?",
        undefined,
        5,
    );
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        1000,
    );
    if (errors.length) throw errors[0];
    expect(generation).toBe(5);
    expect(
        (await fixture.t.run((ctx) => ctx.db.get(fixture.runId)))
            ?.sourcePreparationId,
    ).toBeUndefined();

    const published = await readConversationPageWithBodies(fixture.client, {
        runId: fixture.runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    const clarification = published.page
        .filter((message) => message.role === "assistant")
        .at(-1)?.text;
    expect(clarification).toContain("estimate review");
    expect(clarification).toContain("Which announcement did you mean?");
    const before = await fixture.client.query(api.framing.get, {
        runId: fixture.runId,
    });
    assert(before);
    const editedQuestions = before.content.questions.map((question) =>
        question.id === "validation"
            ? {
                  ...question,
                  text: "Which validation decisions does the analyst want to examine?",
              }
            : question,
    );
    await fixture.client.mutation(api.framing.save, {
        runId: fixture.runId,
        expectedRevision: before.revision,
        requestKey: "analyst-replaces-conditional-question",
        content: { scope: before.content.scope, questions: editedQuestions },
    });
    const edited = await fixture.client.query(api.framing.get, {
        runId: fixture.runId,
    });
    assert(
        edited?.eventBasis?.kind === "open" &&
            !("eventPhrase" in edited.eventBasis),
    );
    expect(
        edited.eventBasis.conditions?.map((condition) => condition.questionId),
    ).toEqual(["export"]);
    const archived = await fixture.t.run((ctx) =>
        ctx.db
            .query("framingRevisions")
            .withIndex("by_run_and_revision", (q) =>
                q.eq("runId", fixture.runId).eq("revision", before.revision),
            )
            .first(),
    );
    expect(archived?.eventBasis).toEqual(before.eventBasis);
}, 30000);

test("provisional estimate review refusal also protects the original unnamed Nvidia crisis from fabricated analyst attribution", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    let calls = 0;
    const errors: unknown[] = [];
    let fixture: Awaited<ReturnType<typeof seedWorkbench>>;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            try {
                if (++calls === 1)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Investigate NVIDIA's resilience after the recent crisis",
                            questions: [
                                {
                                    id: "licensing",
                                    shortLabel: "Licensing",
                                    text: "how would licensing affect value capture?",
                                    rationale: "Investigate the claimed event.",
                                },
                            ],
                        },
                        eventBasis: {
                            kind: "open",
                            activityExcerpt: "recent crisis",
                            conditions: [
                                {
                                    questionId: "licensing",
                                    hypothesis:
                                        "the crisis concerns H20 export licensing",
                                    basis: {
                                        kind: "analyst",
                                        excerpt: "H20 export licensing",
                                    },
                                },
                            ],
                        },
                    });
                const request = JSON.parse(String(init?.body));
                const result = JSON.parse(
                    request.messages
                        .filter((m: { role: string }) => m.role === "tool")
                        .at(-1).content,
                );
                if (calls === 2) {
                    expect(result).toMatchObject({
                        kind: "refused",
                        code: "framing_event_basis_invalid",
                    });
                    expect(
                        await fixture.client.query(api.framing.get, {
                            runId: fixture.runId,
                        }),
                    ).toMatchObject({
                        revision: 1,
                        content: { scope: "", questions: [] },
                    });
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Investigate NVIDIA's operating resilience",
                            questions: [
                                {
                                    id: "resilience",
                                    shortLabel: "Resilience",
                                    text: "Which dependencies matter for operating resilience?",
                                    rationale: "Keep the event unresolved.",
                                },
                            ],
                        },
                        eventBasis: { kind: "open" },
                    });
                }
                expect(result.kind).toBe("success");
                const saved = await fixture.client.query(api.framing.get, {
                    runId: fixture.runId,
                });
                expect(saved).toMatchObject({
                    revision: 2,
                    eventBasis: { kind: "open" },
                });
                expect(JSON.stringify(saved?.content)).not.toContain("H20");
                return reply(
                    "The provisional program examines operating resilience while leaving the event open. Which recent event did you mean?",
                );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "will it survive after the recent crisis ?",
        nvidia,
        5,
    );
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    if (errors.length) throw errors[0];
    expect(calls).toBe(3);
    expect(
        (await fixture.t.run((ctx) => ctx.db.get(fixture.runId)))
            ?.sourcePreparationId,
    ).toBeUndefined();
}, 30000);

test("independent read provenance inherits conditional A while adding B across turns and refuses reassignment after deletion", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 2, readings: 2 }),
    );
    const scope = "Investigate insurer control over estimate review.";
    const common = {
        id: "common",
        shortLabel: "Workflow",
        text: "Which steps require the platform?",
        rationale: "Locate workflow control.",
    };
    const questionA = {
        id: "a",
        shortLabel: "Validation",
        text: "can insurers validate estimates outside the platform?",
        rationale: "Test validation control.",
    };
    const questionB = {
        id: "b",
        shortLabel: "Export",
        text: "can exported estimates support another review workflow?",
        rationale: "Test operational dependence.",
    };
    const hypothesisA = "the announcement changes validation rights";
    const hypothesisB = "the announcement enables estimate export";
    let phase: "A" | "B" | "invalid" = "A";
    let call = 0;
    let searchId = "";
    let firstReadId = "";
    let secondReadId = "";
    let acquisitions = 0;
    const errors: unknown[] = [];
    let fixture: Awaited<ReturnType<typeof seedWorkbench>>;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            if (String(url).endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            id: phase,
                            url: `https://example.com/${phase}`,
                            title: `Illustrative ${phase} publication`,
                            publishedDate: "2026-11-17",
                        },
                    ],
                });
            if (String(url).endsWith("/contents")) {
                acquisitions++;
                const selected = JSON.parse(String(init?.body)).urls[0];
                return Response.json({
                    results: [
                        {
                            id: phase,
                            url: selected,
                            text:
                                phase === "A"
                                    ? "Illustrative fixture: insurers retain validation rights."
                                    : "Illustrative fixture: estimates can be exported.",
                        },
                    ],
                });
            }
            try {
                const request = JSON.parse(String(init?.body));
                call++;
                if (phase === "invalid") {
                    const before = await fixture.client.query(api.framing.get, {
                        runId: fixture.runId,
                    });
                    assert(
                        before?.eventBasis?.kind === "open" &&
                            !("eventPhrase" in before.eventBasis),
                    );
                    if (call === 1)
                        return toolReply("adjust_framing", {
                            content: {
                                scope,
                                questions: [
                                    ...before.content.questions,
                                    { ...questionA, id: "c" },
                                ],
                            },
                            eventBasis: {
                                ...before.eventBasis,
                                conditions: [
                                    ...(before.eventBasis.conditions ?? []),
                                    {
                                        questionId: "c",
                                        hypothesis: hypothesisA,
                                        basis: {
                                            kind: "public",
                                            readIds: [firstReadId],
                                        },
                                    },
                                ],
                            },
                        });
                    const result = JSON.parse(
                        request.messages
                            .filter((m: { role: string }) => m.role === "tool")
                            .at(-1).content,
                    );
                    expect(result).toMatchObject({
                        kind: "refused",
                        code: "framing_public_lookup_invalid",
                    });
                    expect(before.revision).toBe(5);
                    return reply(
                        "The earlier passage remains attached to its historical question. This new association needs a current reading.",
                    );
                }
                if (call === 1)
                    return toolReply("search_public_context", {
                        query: `estimate review ${phase}`,
                    });
                const result = JSON.parse(
                    request.messages
                        .filter((m: { role: string }) => m.role === "tool")
                        .at(-1).content,
                );
                expect(result.kind).toBe("success");
                if (call === 2) {
                    searchId = result.value.searchId;
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 0 },
                    });
                }
                if (call === 3) {
                    if (phase === "A") {
                        firstReadId = result.value.readId;
                        return toolReply("adjust_framing", {
                            content: { scope, questions: [common, questionA] },
                            eventBasis: {
                                kind: "open",
                                activityExcerpt: "estimate review",
                                conditions: [
                                    {
                                        questionId: "a",
                                        hypothesis: hypothesisA,
                                        basis: {
                                            kind: "public",
                                            readIds: [firstReadId],
                                        },
                                    },
                                ],
                            },
                        });
                    }
                    secondReadId = result.value.readId;
                    const before = await fixture.client.query(api.framing.get, {
                        runId: fixture.runId,
                    });
                    assert(
                        before?.eventBasis?.kind === "open" &&
                            !("eventPhrase" in before.eventBasis),
                    );
                    return toolReply("adjust_framing", {
                        content: {
                            scope,
                            questions: [...before.content.questions, questionB],
                        },
                        eventBasis: {
                            ...before.eventBasis,
                            conditions: [
                                ...(before.eventBasis.conditions ?? []),
                                {
                                    questionId: "b",
                                    hypothesis: hypothesisB,
                                    basis: {
                                        kind: "public",
                                        readIds: [secondReadId],
                                    },
                                },
                            ],
                        },
                    });
                }
                const saved = await fixture.client.query(api.framing.get, {
                    runId: fixture.runId,
                });
                expect(
                    saved?.content.questions.find(
                        (question) => question.id === "a",
                    )?.text,
                ).toBe(`If ${hypothesisA}, ${questionA.text}`);
                if (phase === "B") {
                    expect(
                        saved?.content.questions.find(
                            (question) => question.id === "b",
                        )?.text,
                    ).toBe(`If ${hypothesisB}, ${questionB.text}`);
                    expect(saved).toMatchObject({
                        revision: 4,
                        eventBasis: {
                            conditions: [
                                {
                                    questionId: "a",
                                    basis: { readIds: [firstReadId] },
                                },
                                {
                                    questionId: "b",
                                    basis: { readIds: [secondReadId] },
                                },
                            ],
                        },
                    });
                }
                return reply(
                    "The provisional questions are saved with their conditions. Which announcement should research investigate?",
                );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate estimate review after the latest announcement.",
        undefined,
        5,
    );
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        1000,
    );
    if (errors.length) throw errors[0];
    const first = await fixture.client.query(api.framing.get, {
        runId: fixture.runId,
    });
    assert(first);
    await fixture.client.mutation(api.framing.save, {
        runId: fixture.runId,
        expectedRevision: 2,
        requestKey: "unrelated-analyst-rationale",
        content: {
            scope,
            questions: first.content.questions.map((question) =>
                question.id === "common"
                    ? {
                          ...question,
                          rationale:
                              "The analyst's more precise common rationale.",
                      }
                    : question,
            ),
        },
    });
    phase = "B";
    call = 0;
    await fixture.client.mutation(api.execution.conversations.submit, {
        runId: fixture.runId,
        requestKey: "add-b",
        delivery: "queue",
        text: "Keep the existing question and scope. Add a conditional check about exporting an estimate.",
    });
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        1000,
    );
    if (errors.length) throw errors[0];
    const both = await fixture.client.query(api.framing.get, {
        runId: fixture.runId,
    });
    assert(both);
    await fixture.client.mutation(api.framing.save, {
        runId: fixture.runId,
        expectedRevision: 4,
        requestKey: "delete-a",
        content: {
            scope,
            questions: both.content.questions.filter(
                (question) => question.id !== "a",
            ),
        },
    });
    const deleted = await fixture.client.query(api.framing.get, {
        runId: fixture.runId,
    });
    expect(deleted).toMatchObject({
        revision: 5,
        eventBasis: { conditions: [{ questionId: "b" }] },
    });
    const oldWrite = await fixture.t.run(async (ctx) =>
        (await ctx.db.query("agentOperationRequests").collect()).find(
            (request) =>
                request.input.kind === "adjust_framing" &&
                request.outcome?.kind === "success" &&
                JSON.parse(request.outcome.valueJson).revision === 4,
        ),
    );
    assert(oldWrite);
    await expect(
        fixture.t.action(internal.execution.operations.dispatch, {
            requestId: oldWrite._id,
            expectedGeneration: 1,
        }),
    ).rejects.toThrow("pi_writer_fenced");
    expect(
        await fixture.client.query(api.framing.get, { runId: fixture.runId }),
    ).toEqual(deleted);
    phase = "invalid";
    call = 0;
    await fixture.client.mutation(api.execution.conversations.submit, {
        runId: fixture.runId,
        requestKey: "new-condition",
        delivery: "queue",
        text: "Add another conditional question without changing the current scope.",
    });
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        1000,
    );
    if (errors.length) throw errors[0];
    expect(
        await fixture.client.query(api.framing.get, { runId: fixture.runId }),
    ).toEqual(deleted);
    const archived = await fixture.t.run((ctx) =>
        ctx.db
            .query("framingRevisions")
            .withIndex("by_run_and_revision", (q) =>
                q.eq("runId", fixture.runId).eq("revision", 2),
            )
            .first(),
    );
    expect(archived?.content).toEqual(first.content);
    expect(archived?.eventBasis).toEqual(first.eventBasis);
    expect(acquisitions).toBe(2);
}, 30000);

test("provisional estimate review refuses a missing conditional basis before any draft is saved", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    let calls = 0;
    const errors: unknown[] = [];
    let fixture: Awaited<ReturnType<typeof seedWorkbench>>;
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            try {
                if (++calls === 1)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Investigate estimate review",
                            questions: [
                                {
                                    id: "check",
                                    shortLabel: "Rights",
                                    text: "who controls validation?",
                                    rationale: "Check control.",
                                },
                            ],
                        },
                        eventBasis: {
                            kind: "open",
                            activityExcerpt: "estimate review",
                            conditions: [
                                {
                                    questionId: "check",
                                    hypothesis: "validation rights change",
                                },
                            ],
                        },
                    });
                const request = JSON.parse(String(init?.body));
                const diagnostic = request.messages
                    .filter(
                        (message: { role: string }) => message.role === "tool",
                    )
                    .at(-1).content;
                expect(diagnostic).toContain("basis");
                expect(
                    await fixture.client.query(api.framing.get, {
                        runId: fixture.runId,
                    }),
                ).toMatchObject({
                    revision: 1,
                    content: { scope: "", questions: [] },
                });
                return reply(
                    "The conditional proposal was not saved because its supporting reference was missing.",
                );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate estimate review.",
        undefined,
        5,
    );
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    if (errors.length) throw errors[0];
    expect(calls).toBe(2);
    expect(
        await fixture.client.query(api.framing.get, { runId: fixture.runId }),
    ).toMatchObject({ revision: 1 });
}, 30000);

test("malformed public readId feedback guides v6 native recovery without dropping public reading associations", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv(
        "WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE",
        JSON.stringify({ searches: 2, readings: 2 }),
    );
    const scope =
        "Can insurers bypass CCC during estimate review after the latest announcement?";
    const common = {
        id: "common",
        shortLabel: "Review control",
        text: "Which estimate-review dependencies bind insurers to CCC?",
        rationale: "Check common workflow control.",
    };
    const conditional = {
        id: "deal",
        shortLabel: "Take-private effect",
        text: "could ownership changes alter insurer switching incentives?",
        rationale: "Check announcement impact.",
    };
    const hypothesis = "the latest announcement is the October 15 deal";
    let call = 0;
    let searchId = "";
    let readId = "";
    const errors: unknown[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            if (String(url).endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            id: "deal-lead",
                            url: "https://example.com/deal",
                            title: "CCC take-private coverage",
                            publishedDate: "2026-10-15",
                        },
                    ],
                });
            if (String(url).endsWith("/contents"))
                return Response.json({
                    results: [
                        {
                            id: "deal-lead",
                            url: "https://example.com/deal",
                            text: "Illustrative passage: CCC announced a take-private transaction on October 15, 2026.",
                        },
                    ],
                });
            try {
                const request = JSON.parse(String(init?.body));
                call++;
                if (call === 1)
                    return toolReply("search_public_context", {
                        query: "CCC estimate review announcement",
                    });
                const lastTool = JSON.parse(
                    request.messages
                        .filter((m: { role: string }) => m.role === "tool")
                        .at(-1).content,
                );
                if (call === 2) {
                    expect(lastTool.kind).toBe("success");
                    searchId = lastTool.value.searchId;
                    return toolReply("read_public_context", {
                        target: { kind: "candidate", searchId, index: 0 },
                    });
                }
                if (call === 3) {
                    expect(lastTool.kind).toBe("success");
                    readId = lastTool.value.readId;
                    return toolReply("adjust_framing", {
                        content: {
                            scope,
                            questions: [common, conditional],
                        },
                        eventBasis: {
                            kind: "open",
                            activityExcerpt: "estimate review",
                            conditions: [
                                {
                                    questionId: conditional.id,
                                    hypothesis,
                                    basis: {
                                        kind: "public",
                                        readIds: [readId.slice(0, 18)],
                                    },
                                },
                            ],
                        },
                    });
                }
                if (call === 4) {
                    expect(lastTool).toMatchObject({
                        kind: "refused",
                        code: "invalid_operation_input",
                        issues: [
                            {
                                path: "eventBasis.conditions[0].basis.readIds[0]",
                                expected: "Id<agentOperationRequests>",
                            },
                        ],
                    });
                    expect(lastTool.diagnostic).toContain("readIds");
                    return toolReply("adjust_framing", {
                        content: {
                            scope,
                            questions: [common, conditional],
                        },
                        eventBasis: {
                            kind: "open",
                            activityExcerpt: "estimate review",
                            conditions: [
                                {
                                    questionId: conditional.id,
                                    hypothesis,
                                    basis: {
                                        kind: "public",
                                        readIds: [readId],
                                    },
                                },
                            ],
                        },
                    });
                }
                expect(lastTool.kind).toBe("success");
                return reply(
                    "The provisional estimate-review program is saved with the cited reading. Which announcement did you mean?",
                );
            } catch (error) {
                errors.push(error);
                throw error;
            }
        }),
    );
    const fixture = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        scope,
        undefined,
        6,
    );
    await fixture.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    if (errors.length) throw errors[0];
    expect(call).toBe(5);
    const saved = await fixture.client.query(api.framing.get, {
        runId: fixture.runId,
    });
    expect(saved).toMatchObject({
        revision: 2,
        content: {
            scope,
            questions: [
                common,
                {
                    ...conditional,
                    text: `If ${hypothesis}, ${conditional.text}`,
                },
            ],
        },
        eventBasis: {
            kind: "open",
            activityExcerpt: "estimate review",
            conditions: [
                {
                    questionId: conditional.id,
                    hypothesis,
                    basis: { kind: "public", readIds: [readId] },
                },
            ],
        },
    });
}, 30000);
