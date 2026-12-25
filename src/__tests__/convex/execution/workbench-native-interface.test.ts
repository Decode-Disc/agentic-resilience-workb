import { api, internal } from "@convex/_generated/api";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { runPiMission } from "@convex/integrations/piMission";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { assert, expect, test, vi } from "vitest";
import { originalOperationArguments } from "@/__tests__/setup/agent-harness";
import { framingFilingDate } from "@/__tests__/setup/framing-date-capture";
import {
    ignoringFirstReply,
    nativePiFixtureRoute,
    nativeTextReply as reply,
    nativeToolReply as toolReply,
} from "@/__tests__/setup/pi-native";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";
import { seedWorkbenchMaterials } from "@/__tests__/setup/workbench-materials";

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    return { ...actual, default: { ...actual, lookup }, lookup };
});

restoreTestGlobalsAfterEach();

function issuedDocumentReference(body: string): string {
    const payload = JSON.parse(body);
    const stateMessage = payload.messages.find(
        (m: { content: unknown }) =>
            typeof m.content === "string" &&
            m.content.includes("Required current mission state:"),
    );
    assert(stateMessage && typeof stateMessage.content === "string");
    const state = JSON.parse(
        stateMessage.content
            .split("Required current mission state:\n")[1]
            ?.split("\n")[0] ?? "null",
    );
    return state.domain.availableMaterials[0].readingReferences[0].reference;
}

function latestInstructionMessageId(body: string): string {
    const payload = JSON.parse(body);
    const stateMessage = payload.messages.find(
        (m: { content: unknown }) =>
            typeof m.content === "string" &&
            m.content.includes("Required current mission state:"),
    );
    assert(stateMessage && typeof stateMessage.content === "string");
    const state = JSON.parse(
        stateMessage.content
            .split("Required current mission state:\n")[1]
            ?.split("\n")[0] ?? "null",
    );
    const messages = state.conversationInstructions.messages;
    return messages.at(-1).messageId;
}

function lastToolResult(body: string) {
    const payload = JSON.parse(body);
    const result = payload.messages
        .filter((m: { role: string }) => m.role === "tool")
        .at(-1);
    assert(result && typeof result.content === "string");
    return JSON.parse(result.content);
}

test("framing refusal guides a native correction of the scope without changing the questions", async () => {
    const excerpt =
        "Investigate estimate review after the latest announcement.";
    const content = {
        scope: excerpt,
        questions: [
            {
                id: "bypass",
                shortLabel: "Bypass",
                text: "Which dependencies constrain bypass?",
                rationale: "Examine workflow dependencies.",
            },
        ],
    };
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        excerpt,
        undefined,
        currentVersions.workbench_v1,
    );
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                requests.push(String(init.body));
                if (requests.length === 1)
                    return toolReply("adjust_framing", {
                        eventBasis: {
                            kind: "unresolved_event",
                            activityExcerpt: excerpt,
                            eventPhrase: "the latest announcement",
                            candidates: [],
                        },
                        content: {
                            ...content,
                            scope: "Estimate-review resilience following an announcement.",
                        },
                    });
                if (requests.length === 2) {
                    expect(requests[1]).toContain("content.scope");
                    expect(requests[1]).toContain("verbatim");
                    return toolReply("adjust_framing", {
                        eventBasis: {
                            kind: "unresolved_event",
                            activityExcerpt: excerpt,
                            eventPhrase: "the latest announcement",
                            candidates: [],
                        },
                        content,
                    });
                }
                if (requests.length === 3)
                    return reply(
                        "The provisional program is saved. Which announcement do you mean?",
                    );
                throw new Error(
                    "Unexpected generation after the framing correction",
                );
            }),
        ),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 120);
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        content,
    });
    const history = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        history.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([
        "The provisional program is saved. Which announcement do you mean?\n\nFraming saved. The event remains open. No public citation was recorded.",
    ]);
    const operations = await t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(
        operations
            .filter((operation) => operation.input.kind === "adjust_framing")
            .map((operation) => operation.outcome?.kind),
    ).toEqual(["refused", "success"]);
    expect(
        (await t.run((ctx) => ctx.db.get(runId)))?.researchStartedAt,
    ).toBeUndefined();
});

test.each([
    false,
    true,
])("initial prose refusal continues natively to one saved provisional program (lookup unavailable: %s)", async (unavailable) => {
    const original =
        "Investigate estimate review after the latest announcement.";
    const content = {
        scope: original,
        questions: [
            {
                id: "control",
                shortLabel: "Control",
                text: "Who can change validation rules?",
                rationale: "Locate workflow authority.",
            },
        ],
    };
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        original,
        undefined,
        currentVersions.workbench_v1,
        "balanced",
        false,
        { publicContextBudget: { searches: 1, readings: 1 } },
    );
    vi.stubEnv("EXA_API_KEY", "");
    const originalMessage = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .filter((q) => q.eq(q.field("runId"), runId))
            .first(),
    );
    assert(originalMessage);
    const before = await t.run((ctx) => ctx.db.get(runId));
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                requests.push(String(init.body));
                expect(requests[0]).toContain(
                    new Date(originalMessage.createdAt).toISOString(),
                );
                expect(requests[0]).toContain(
                    "An activityExcerpt must be copied verbatim",
                );
                expect(requests[0]).toContain(
                    "Never substitute the latest dated announcement",
                );
                expect(requests[0]).toContain('"focus"');
                if (unavailable && requests.length === 1)
                    return toolReply("search_public_context", {
                        query: "latest announcement",
                    });
                const step = requests.length - (unavailable ? 1 : 0);
                if (step === 1)
                    return reply(
                        "I propose investigating who controls validation. Which announcement do you mean?",
                    );
                if (step === 2) {
                    expect(requests.at(-1)).toContain(
                        "framing_program_required",
                    );
                    expect(requests.at(-1)).toContain("adjust_framing");
                    expect(requests.at(-1)).toContain(original);
                    return toolReply("adjust_framing", {
                        eventBasis: {
                            kind: "unresolved_event",
                            activityExcerpt: original,
                            eventPhrase: "the latest announcement",
                            candidates: [],
                        },
                        content,
                    });
                }
                if (step === 3)
                    return reply(
                        "The provisional program is saved. Which announcement do you mean?",
                    );
                throw new Error(
                    "Unexpected generation after initial completion correction",
                );
            }),
        ),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 120);
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        content,
    });
    const history = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        history.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([
        "The provisional program is saved. Which announcement do you mean?\n\nFraming saved. The event remains open. No public citation was recorded.",
    ]);
    if (unavailable) {
        const operations = await t.run((ctx) =>
            ctx.db.query("agentOperationRequests").collect(),
        );
        expect(operations).toContainEqual(
            expect.objectContaining({
                outcome: { kind: "unavailable", code: "missing_configuration" },
            }),
        );
    }
    const invocations = await t.run((ctx) =>
        ctx.db.query("agentInvocations").collect(),
    );
    expect(invocations).toContainEqual(
        expect.objectContaining({
            correction: expect.objectContaining({
                code: "framing_program_required",
            }),
        }),
    );
    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run?.reservationStatus).toBe(before?.reservationStatus);
    expect(run?.researchStartedAt).toBeUndefined();
    expect(run?.fixedFramingRevisionId).toBeUndefined();
});

test("live identical prose refusals continue natively instead of stopping", async () => {
    const original =
        "Investigate estimate review after the latest announcement.";
    const content = {
        scope: original,
        questions: [
            {
                id: "control",
                shortLabel: "Control",
                text: "Who can change validation rules?",
                rationale: "Locate workflow authority.",
            },
        ],
    };
    const prose =
        "I propose investigating who controls validation. Which announcement do you mean?";
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        original,
        undefined,
        currentVersions.workbench_v1,
        "balanced",
        false,
        { publicContextBudget: { searches: 1, readings: 1 } },
    );
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                requests.push(String(init.body));
                const step = requests.length;
                if (step === 1) return reply(prose);
                if (step === 2) {
                    expect(requests.at(-1)).toContain(
                        "framing_program_required",
                    );
                    return reply(prose);
                }
                if (step === 3) {
                    expect(requests.at(-1)).toContain(
                        "framing_program_required",
                    );
                    return toolReply("adjust_framing", {
                        eventBasis: {
                            kind: "unresolved_event",
                            activityExcerpt: original,
                            eventPhrase: "the latest announcement",
                            candidates: [],
                        },
                        content,
                    });
                }
                if (step === 4)
                    return reply(
                        "The provisional program is saved. Which announcement do you mean?",
                    );
                throw new Error(
                    "Unexpected generation after live identical refusals",
                );
            }),
        ),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(requests).toHaveLength(4);
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        content,
    });
    const mission = await t.run((ctx) =>
        ctx.db
            .query("agentMissions")
            .filter((q) => q.eq(q.field("runId"), runId))
            .first(),
    );
    expect(mission?.blockCode).not.toBe("repetition_stop");
});

test("exhausted cumulative work budget blocks initial correction without publishing prose", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        "Investigate insurer estimate review.",
        undefined,
        currentVersions.workbench_v1,
    );
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    const provider = vi.fn(async () => {
        await t.run(async (ctx) => {
            const mission = await ctx.db
                .query("agentMissions")
                .filter((q) => q.eq(q.field("runId"), runId))
                .first();
            const run = await ctx.db.get(runId);
            assert(mission && run?.sourcePreparationBudget);
            const budget = run.sourcePreparationBudget;
            assert(budget.reserved > 0);
            const priorWork =
                mission.modelLimits.work - budget.work - budget.reserved;
            await ctx.db.patch(runId, {
                sourcePreparationBudget: {
                    ...budget,
                    work: budget.work + priorWork,
                    dispatches: budget.dispatches + priorWork,
                },
            });
        });
        return reply("I propose examining insurer validation rights.");
    });
    vi.stubGlobal("fetch", ignoringFirstReply(provider));
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 120);
    const mission = await t.run((ctx) =>
        ctx.db
            .query("agentMissions")
            .filter((q) => q.eq(q.field("runId"), runId))
            .first(),
    );
    expect(mission).toMatchObject({
        status: "blocked",
        blockCode: "work_budget_exhausted",
    });
    expect(provider).toHaveBeenCalledTimes(1);
    const invocations = await t.run((ctx) =>
        ctx.db.query("agentInvocations").collect(),
    );
    expect(invocations).toContainEqual(
        expect.objectContaining({
            correction: expect.objectContaining({
                code: "framing_program_required",
            }),
        }),
    );
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 1,
        content: { scope: "", questions: [] },
    });
    expect(
        (
            await readConversationPageWithBodies(client, {
                runId,
                paginationOpts: { numItems: 20, cursor: null },
            })
        ).page.filter((message) => message.role === "assistant"),
    ).toEqual([]);
    expect(
        (await t.run((ctx) => ctx.db.get(runId)))?.researchStartedAt,
    ).toBeUndefined();
});

test("a direct analyst edit survives stale output and a fresh conflicting tool proposal in the same native conversation", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    const payloads: string[] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(init.body);
                if (payloads.length > 3)
                    throw new Error("Recovery repeated without progress");
                if (payloads.length === 1) {
                    const framing = await client.query(api.framing.get, {
                        runId,
                    });
                    assert(framing);
                    await client.mutation(api.framing.save, {
                        runId,
                        expectedRevision: framing.revision,
                        requestKey: "concurrent-direct-edit",
                        content: {
                            scope: "Analyst-defined repairer intake",
                            questions: [
                                {
                                    id: "switching",
                                    shortLabel: "Switching",
                                    text: "Which insurer relationships constrain repairer switching?",
                                    rationale:
                                        "Distinguish contractual dependencies.",
                                },
                            ],
                        },
                    });
                    return reply("The superseded broad program is ready.");
                }
                if (payloads.length === 2) {
                    const framing = await client.query(api.framing.get, {
                        runId,
                    });
                    assert(framing);
                    return toolReply("adjust_framing", {
                        eventBasis: { kind: "none" },
                        content: {
                            ...framing.content,
                            questions: framing.content.questions.map(
                                (question) => ({
                                    ...question,
                                    text: "Which repairer-specific relationships constrain repairer switching?",
                                }),
                            ),
                        },
                    });
                }
                return reply(
                    "The insurer-specific switching question is preserved.",
                );
            }),
        ),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 120);
    const messages = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        messages.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([
        "The insurer-specific switching question is preserved.\n\nThe proposed framing change was not saved. No framing change from this response is waiting to run.",
    ]);
    expect(payloads).toHaveLength(3);
    expect(payloads[1]).toContain("Analyst-defined repairer intake");
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        content: {
            scope: "Analyst-defined repairer intake",
            questions: [
                expect.objectContaining({
                    text: "Which insurer relationships constrain repairer switching?",
                }),
            ],
        },
    });
    expect(payloads[2]).toContain("analyst directly edited");
    const operations = await t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(operations).toEqual([
        expect.objectContaining({
            outcome: { kind: "refused", code: "framing_analyst_conflict" },
        }),
    ]);
    const sessions = await t.run((ctx) => ctx.db.query("piSessions").collect());
    expect(sessions).toHaveLength(1);
}, 30000);

test("new Workbench publishes native prose and the next response receives the original conversation", async () => {
    const payloads: Array<{
        messages: Array<{ role: string; content: unknown }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(JSON.parse(init.body));
                if (payloads.length === 1)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Workflow rules",
                            questions: [
                                {
                                    id: "rules",
                                    shortLabel: "Rules",
                                    text: "Who sets the workflow rules?",
                                    rationale: "Locate rule-setting authority.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                return reply(
                    payloads.length === 2
                        ? "The workflow owner sets the rules."
                        : "The earlier distinction still applies.",
                );
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const messages = () =>
        readConversationPageWithBodies(client, {
            runId,
            paginationOpts: { numItems: 20, cursor: null },
        });
    expect(
        (await messages()).page.find((m) => m.role === "assistant")?.text,
    ).toBe(
        "The workflow owner sets the rules.\n\nFraming saved. No public citation was recorded.",
    );
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "second",
        text: "Explain that distinction.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(payloads).toHaveLength(3);
    assert(payloads[2]);
    expect(payloads[2].messages).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                role: "assistant",
                content: expect.stringContaining(
                    "The workflow owner sets the rules.",
                ),
            }),
            expect.objectContaining({ role: "user" }),
        ]),
    );
    expect(JSON.stringify(payloads[2])).toContain("Explain that distinction.");
}, 30000);

test.each([
    "Pause research.",
    "Start research now",
    "Please start the research.",
])("control-only confirmation follows actual state and replaces the model view while retaining the raw claim: %s", async (command) => {
    const payloads: Array<{
        messages: Array<{ role: string; content: unknown }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(JSON.parse(init.body));
                return reply(
                    payloads.length === 1
                        ? "Research is now paused."
                        : "We still need to start research.",
                );
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    const original = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", runId).eq("status", "queued"),
            )
            .first(),
    );
    assert(original);
    await client.mutation(api.execution.conversations.removeQueued, {
        runId,
        messageId: original._id,
    });
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "pause-only",
        text: command,
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const page = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    const published = page.page.find((m) => m.role === "assistant")?.text;
    expect(published).toBe("Research has not started.");
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "follow-up",
        text: "What happens next?",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    assert(payloads[1]);
    const prior = payloads[1].messages.filter((m) => m.role === "assistant");
    expect(JSON.stringify(prior)).toContain(published);
    expect(JSON.stringify(prior)).not.toContain("Research is now paused.");
    const commits = await t.run((ctx) => ctx.db.query("piCommits").collect());
    expect(
        commits.some((c) => c.payload?.includes("Research is now paused.")),
    ).toBe(true);
}, 30000);

test("an unavailable passage gives a recovery instruction and a searched passage can then be read", async () => {
    const { t, start } = await seedWorkbenchMaterials(
        1,
        1,
        nativePiFixtureRoute,
    );
    const active = await start();
    assert(active);
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    let calls = 0;
    let recovery = "";
    let passageReference = "";
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                calls++;
                if (calls === 1)
                    return toolReply("search_available_material", {
                        reference: issuedDocumentReference(String(init?.body)),
                        query: "workflow",
                    });
                if (calls === 2) {
                    const result = lastToolResult(String(init?.body));
                    expect(result.kind).toBe("success");
                    passageReference = result.value.passages[0].reference;
                    const tampered = JSON.parse(passageReference);
                    tampered.index = 999;
                    return toolReply("read_in_context", {
                        reference: JSON.stringify(tampered),
                    });
                }
                if (calls === 3) {
                    recovery = JSON.stringify(
                        lastToolResult(String(init?.body)),
                    );
                    return toolReply("read_in_context", {
                        reference: passageReference,
                    });
                }
                if (calls === 4)
                    return reply(
                        "The retained passage describes workflow software.",
                    );
                throw new Error("Unexpected reading continuation");
            }),
        ),
    );
    await t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: active.missionId, expectedGeneration: 1 },
            "passage-recovery",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(calls).toBe(4);
    expect(recovery).toContain(
        "Use a reference from an adopted observation in this mission.",
    );
    const requests = await t.run((ctx) =>
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_status", (q) =>
                q.eq("missionId", active.missionId),
            )
            .collect(),
    );
    expect(requests.map((request) => request.outcome?.kind)).toEqual([
        "success",
        "refused",
        "success",
    ]);
    const read = requests.at(-1)?.outcome;
    assert(read?.kind === "success");
    expect(JSON.parse(read.valueJson).text).toContain("workflow");
}, 30000);

test("native Workbench retains its active question and recorded document dates through a real saved read", async () => {
    const f = await seedWorkbenchMaterials(1, 0, nativePiFixtureRoute);
    const instruction =
        "Keep migration costs distinct from continuity of insurer-repairer relationships. Explain the retained material without changing the saved program.";
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            origin: "sec",
            title: "Annual filing",
            secForm: "10-K",
            dateEvidence: [framingFilingDate],
        }),
    );
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "conversational-answer",
        text: instruction,
        delivery: "queue",
    });
    const active = await f.start();
    assert(active);
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    let calls = 0;
    const requests: string[] = [];
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                requests.push(init.body);
                calls++;
                if (calls === 1)
                    return toolReply("search_available_material", {
                        reference: issuedDocumentReference(String(init?.body)),
                        query: "workflow",
                    });
                if (calls === 2) {
                    return reply(
                        "The filing describes workflow software; those passages do not establish the effects of changing platforms.",
                    );
                }
                throw new Error("Unexpected generation beyond the saved read");
            }),
        ),
    );
    await f.t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: active.missionId, expectedGeneration: 1 },
            "documentary-answer-input",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(calls).toBe(2);
    for (const request of requests) {
        const payload = JSON.parse(request);
        expect(payload.messages).toContainEqual(
            expect.objectContaining({ role: "user", content: instruction }),
        );
    }
    const payload = JSON.parse(requests[1] ?? "{}");
    const result = payload.messages
        .filter((message: { role: string }) => message.role === "tool")
        .at(-1);
    const value = JSON.parse(result.content).value;
    expect(value.document).toMatchObject({
        title: "Annual filing",
        publishedAt: 1771891200000,
        date: "2026-02-24T00:00:00.000Z",
        dateKind: "filing",
        form: "10-K",
    });
    expect(value.passages.length).toBeGreaterThan(0);
    const turn = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(active.missionId);
        assert(mission?.conversationTurnId);
        return ctx.db.get(mission.conversationTurnId);
    });
    expect(turn?.responseControl).toMatchObject({
        policy: { enabled: false },
        checks: [],
    });
});

test("native tools omit mechanical revisions, persist canonical arguments and return readable results before final prose", async () => {
    const payloads: Array<{
        tools: Array<{
            function: {
                name: string;
                parameters: { properties: Record<string, unknown> };
            };
        }>;
        messages: Array<{ role: string; content: unknown }>;
    }> = [];
    const content = {
        scope: "Workflow coordination",
        questions: [
            {
                id: "control",
                shortLabel: "Control",
                text: "Who controls coordination?",
                rationale: "Inspect rule-setting authority.",
            },
        ],
    };
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(JSON.parse(init.body));
                return payloads.length === 1
                    ? toolReply("adjust_framing", {
                          content,
                          eventBasis: { kind: "none" },
                      })
                    : reply("The research program is saved.");
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect((await client.query(api.framing.get, { runId }))?.content).toEqual(
        content,
    );
    assert(payloads[0]);
    assert(payloads[1]);
    const tools = payloads[0].tools.map((tool) => tool.function);
    expect(
        tools.find((tool) => tool.name.includes("search_public_context"))
            ?.parameters.properties,
    ).toEqual({ query: expect.any(Object), focus: expect.any(Object) });
    expect(
        tools.find((tool) => tool.name.includes("adjust_framing"))?.parameters
            .properties,
    ).not.toHaveProperty("expectedRevision");
    expect(
        tools.some((tool) => tool.name.includes("consult_prepared_material")),
    ).toBe(false);
    expect(tools.some((tool) => tool.name.includes("control_research"))).toBe(
        false,
    );
    const requests = await t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(
        requests.find((request) => request.input.kind === "adjust_framing")
            ?.input,
    ).toMatchObject({ expectedRevision: 1, content });
    const page = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        page.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([
        "The research program is saved.\n\nFraming saved. No public citation was recorded.",
    ]);
    const toolOutput = JSON.stringify(
        payloads[1].messages.filter((message) => message.role === "tool"),
    );
    expect(toolOutput).not.toContain("valueJson");
    expect(toolOutput).toContain("revision");
}, 30000);

test.each([
    false,
    true,
])("native framing reports the written citation outcome with response control enabled=%s", async (controlEnabled) => {
    const angle = "Investigate estimate review after the latest announcement.";
    const explanation =
        "The saved scope leaves the announcement open. Which one do you mean?";
    const falseClaim = "I saved a public citation for the announcement.";
    const reviews: unknown[] = [];
    const confirmation =
        "Framing saved. The event remains open. No public citation was recorded.";
    const payloads: Array<Array<{ role: string; content: string }>> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn<typeof fetch>(async (url, init) => {
                if (String(url).includes("/models?"))
                    return Response.json({
                        data: [
                            {
                                id: "typesafe/jev-1.14",
                                context_length: 262144,
                                pricing: {
                                    prompt: "0.000000042",
                                    completion: "0",
                                },
                            },
                        ],
                    });
                const request = JSON.parse(String(init?.body));
                if (String(url).endsWith("/decisions")) {
                    reviews.push(request.state);
                    const first = reviews.length === 1;
                    return Response.json({
                        answers: {
                            assessment: {
                                type: "choice",
                                choice: first ? "contradicted" : "supported",
                                confidence: 0.96,
                                probabilities: {
                                    contradicted: first ? 0.96 : 0.02,
                                    supported: first ? 0.02 : 0.96,
                                    insufficient_information: 0.02,
                                },
                            },
                        },
                        usage: { cost: 0.00002 },
                    });
                }
                payloads.push(request.messages);
                if (payloads.length === 1)
                    return toolReply("adjust_framing", {
                        eventBasis: {
                            kind: "unresolved_event",
                            activityExcerpt: angle,
                            eventPhrase: "the latest announcement",
                            candidates: [],
                        },
                        content: {
                            scope: angle,
                            questions: [
                                {
                                    id: "review",
                                    shortLabel: "Review",
                                    text: "Who sets the validation rules?",
                                    rationale: "Locate approval authority.",
                                },
                            ],
                        },
                    });
                if (payloads.length === 2) return reply(falseClaim);
                if (controlEnabled && payloads.length === 3) {
                    expect(request.tools ?? []).toEqual([]);
                    return reply(explanation);
                }
                return reply("The announcement is still open.");
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        angle,
        undefined,
        null,
    );
    if (controlEnabled)
        await t.run((ctx) =>
            ctx.db.insert("responseControlSettings", {
                key: "global",
                revision: 1,
                updatedAt: Date.now(),
                enabled: true,
                model: "typesafe/jev-1.14",
                contradictionThreshold: 0.9,
                supportThreshold: 0.8,
            }),
        );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    if (controlEnabled)
        for (let checks = 0; checks < 2; checks++) {
            const mission = await t.run((ctx) =>
                ctx.db.query("agentMissions").first(),
            );
            assert(mission?.piWakeToken && mission.piWakeAt);
            vi.setSystemTime(Math.max(Date.now(), mission.piWakeAt) + 1);
            await t.action(internal.execution.piWorker.run, {
                missionId: mission._id,
                expectedGeneration: mission.generation,
                token: mission.piWakeToken,
            });
        }
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        eventBasis: { kind: "unresolved_event" },
    });
    const tool = payloads[1]
        ?.filter((message) => message.role === "tool")
        .at(-1);
    assert(tool);
    const framingRequests = await t.run(async (ctx) =>
        (await ctx.db.query("agentOperationRequests").collect()).filter(
            (request) => request.input.kind === "adjust_framing",
        ),
    );
    expect(framingRequests).toHaveLength(1);
    expect(JSON.parse(tool.content)).toEqual({
        kind: "success",
        requestId: framingRequests[0]?._id,
        value: {
            revision: 2,
            eventBasis: "unresolved_event",
            publicCitations: { event: [], candidates: [] },
        },
    });
    const published = `${controlEnabled ? explanation : falseClaim}\n\n${confirmation}`;
    const messages = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        messages.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([published]);
    expect(reviews).toHaveLength(controlEnabled ? 2 : 0);
    if (controlEnabled)
        expect(reviews[0]).toMatchObject({
            candidate_reply: falseClaim,
            authoritative_facts: {
                framingWrite: {
                    saved: { publicCitations: { event: [], candidates: [] } },
                },
            },
        });
    const savedRevisions = await t.run((ctx) =>
        ctx.db
            .query("framingRevisions")
            .withIndex("by_run_and_key", (q) => q.eq("runId", runId))
            .collect(),
    );
    expect(savedRevisions.map((row) => row.revision).sort()).toEqual([1, 2]);
    const subsequent = payloads.length;
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "recall-framing",
        text: "What is still open?",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(
        payloads[subsequent]?.filter(
            (message) =>
                message.role === "assistant" && message.content === published,
        ),
    ).toHaveLength(1);
}, 30000);

test("a documentary token copied into the framing scope is refused before it is saved", async () => {
    const angle = "Investigate estimate review after the announcement.";
    const token =
        '{"issuer":"operation","operationId":"k57872050bmfpf5b54cfeqnsa18jkq5b","item":"passage","index":0,"version":2}';
    let generations = 0;
    let refusal: unknown;
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn<typeof fetch>(async (_url, init) => {
                const request = JSON.parse(String(init?.body));
                generations++;
                if (generations === 2) {
                    refusal = JSON.parse(
                        request.messages.findLast(
                            (message: { role: string }) =>
                                message.role === "tool",
                        ).content,
                    );
                }
                if (generations === 3)
                    return reply("The corrected program is saved.");
                if (generations > 3)
                    throw new Error("Unexpected extra framing generation");
                return toolReply("adjust_framing", {
                    eventBasis: {
                        kind: "unresolved_event",
                        activityExcerpt: angle,
                        eventPhrase: "the announcement",
                        candidates: [],
                    },
                    content: {
                        scope:
                            generations === 1
                                ? `${angle} Passage: ${token}`
                                : angle,
                        questions: [
                            {
                                id: "review",
                                shortLabel: "Review",
                                text: "Who sets the validation rules?",
                                rationale: "Locate approval authority.",
                            },
                        ],
                    },
                });
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        undefined,
        angle,
        undefined,
        null,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(refusal).toMatchObject({
        kind: "refused",
        code: "framing_documentary_reference_in_text",
        issues: [{ path: "content.scope" }],
    });
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        content: { scope: angle },
    });
}, 30000);

test("dated framing context keeps initial and steering dates separate while queued text waits", async () => {
    const payloads: unknown[] = [];
    let entered!: () => void;
    const dispatched = new Promise<void>((resolve) => {
        entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(JSON.parse(init.body));
                if (payloads.length === 1) {
                    entered();
                    await gate;
                    return reply("Stale scope.");
                }
                if (payloads.length === 2)
                    return toolReply("adjust_framing", {
                        messageId: latestInstructionMessageId(
                            JSON.stringify(payloads.at(-1)),
                        ),
                        content: {
                            scope: "Pricing authority",
                            questions: [
                                {
                                    id: "pricing",
                                    shortLabel: "Pricing",
                                    text: "Who controls pricing authority?",
                                    rationale: "Locate pricing control.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                return reply(
                    payloads.length === 3
                        ? "The new direction is included."
                        : "The queued question is now active.",
                );
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        undefined,
        undefined,
        currentVersions.workbench_v1,
    );
    await t.run(async (ctx) => {
        for (const message of await ctx.db
            .query("agentMessageDeliveries")
            .collect()) {
            if (message.runId === runId && message.role === "user")
                await ctx.db.patch(message._id, {
                    createdAt: Date.UTC(2026, 10, 18),
                });
        }
    });
    const running = t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    try {
        await dispatched;
        const active = await client.query(api.execution.conversations.get, {
            runId,
        });
        assert(active.activeTurn);
        await client.mutation(api.execution.conversations.submit, {
            runId,
            requestKey: "native-steer",
            text: "NEW DIRECTION: inspect pricing authority.",
            delivery: "steer",
            turnId: active.activeTurn._id,
        });
        await t.run(async (ctx) => {
            for (const message of await ctx.db
                .query("agentMessageDeliveries")
                .collect()) {
                if (message.runId === runId && message.delivery === "steer")
                    await ctx.db.patch(message._id, {
                        createdAt: Date.UTC(2026, 11, 2),
                    });
            }
        });
        await client.mutation(api.execution.conversations.submit, {
            runId,
            requestKey: "native-queued",
            text: "WAIT FOR NEXT RESPONSE",
            delivery: "queue",
        });
    } finally {
        release();
    }
    await running;
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(payloads).toHaveLength(4);
    const wire = payloads[1] as {
        messages: Array<{ role: string; content: string }>;
    };
    const section = wire.messages.find((m) =>
        m.content.includes("Required current mission state:"),
    );
    assert(section);
    const state = JSON.parse(
        section.content
            .split("Required current mission state:\n")[1]
            ?.split("\n")[0] ?? "null",
    );
    const activeMessages = state.conversationInstructions.messages;
    expect(activeMessages).toHaveLength(2);
    expect(
        activeMessages.map(
            (message: { receivedAt?: string }) => message.receivedAt,
        ),
    ).toEqual(["2026-11-18T00:00:00.000Z", "2026-12-02T00:00:00.000Z"]);

    expect(JSON.stringify(payloads[1])).toContain("NEW DIRECTION");
    expect(JSON.stringify(payloads[1])).not.toContain("WAIT FOR NEXT RESPONSE");
    const page = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        page.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([
        "The new direction is included.\n\nFraming saved. No public citation was recorded.",
        "The queued question is now active.",
    ]);
}, 30000);

test("stopping a native response settles its cancelled tasks and reuses the conversation after an explicit queue resume", async () => {
    let entered!: () => void;
    const dispatched = new Promise<void>((resolve) => {
        entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let count = 0;
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async () => {
                count++;
                if (count === 1) {
                    entered();
                    await gate;
                    return reply("Cancelled answer.");
                }
                return reply("The requested continuation is ready.");
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    const running = t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    try {
        await dispatched;
        const active = await client.query(api.execution.conversations.get, {
            runId,
        });
        await client.mutation(api.execution.conversations.submit, {
            runId,
            requestKey: "after-stop",
            text: "Continue from the retained conversation.",
            delivery: "queue",
        });
        assert(active.activeTurn);
        await client.mutation(api.execution.conversations.stopResponse, {
            runId,
            turnId: active.activeTurn._id,
        });
    } finally {
        release();
    }
    await running;
    expect(count).toBe(1);
    expect(
        (await t.run((ctx) => ctx.db.query("piSessions").first()))
            ?.settlementFailureCode,
    ).toBeUndefined();
    await client.mutation(api.execution.conversations.resumeQueue, { runId });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(count).toBe(2);
    const page = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        page.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual(["The requested continuation is ready."]);
    const sessions = await t.run((ctx) => ctx.db.query("piSessions").collect());
    expect(sessions).toHaveLength(1);
    assert(sessions[0]);
    expect(sessions[0].settledSequence).toBe(sessions[0].sequence);
}, 30000);

test("superseded conversations retain readable history but cannot generate through the current definition", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    const provider = vi.fn(async () =>
        reply('{"kind":"complete","text":"Legacy response."}'),
    );
    vi.stubGlobal("fetch", ignoringFirstReply(provider));
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.run(async (ctx) => {
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .unique();
        assert(conversation);
        await ctx.db.patch(conversation._id, {
            definitionId: undefined,
            definitionVersion: undefined,
        });
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "legacy-second",
        text: "Continue this historical conversation.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const sessions = await t.run((ctx) => ctx.db.query("piSessions").collect());
    expect(sessions).toHaveLength(0);
    expect(provider).not.toHaveBeenCalled();
    const page = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        page.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([]);
    expect(
        page.page.filter((message) => message.role === "user").length,
    ).toBeGreaterThan(0);
}, 30000);

test("successive steers retain their native submission identity across instruction versions", async () => {
    const arrivals: Array<() => void> = [];
    const entered = [0, 1].map(
        (index) =>
            new Promise<void>((resolve) => {
                arrivals[index] = resolve;
            }),
    );
    const releases: Array<() => void> = [];
    const gates = [0, 1].map(
        (index) =>
            new Promise<void>((resolve) => {
                releases[index] = resolve;
            }),
    );
    let count = 0;
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                const index = count++;
                if (index < 2) {
                    arrivals[index]?.();
                    await gates[index];
                }
                if (index === 2)
                    return toolReply("adjust_framing", {
                        messageId: latestInstructionMessageId(
                            String(init?.body),
                        ),
                        content: {
                            scope: "Workflow refinements",
                            questions: [
                                {
                                    id: "control",
                                    shortLabel: "Control",
                                    text: "Who controls the workflow?",
                                    rationale: "Locate workflow authority.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                return reply(
                    index < 2
                        ? "Outdated response."
                        : "Both refinements are included.",
                );
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    const running = t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        500,
    );
    try {
        for (const index of [0, 1]) {
            await entered[index];
            const active = await client.query(api.execution.conversations.get, {
                runId,
            });
            assert(active.activeTurn);
            await client.mutation(api.execution.conversations.submit, {
                runId,
                requestKey: `steer-${index}`,
                text: `Additional direction ${index}.`,
                delivery: "steer",
                turnId: active.activeTurn._id,
            });
            releases[index]?.();
        }
    } finally {
        for (const release of releases) release();
    }
    await running;
    const page = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        page.page
            .filter((message) => message.role === "assistant")
            .map((message) => message.text),
    ).toEqual([
        "Both refinements are included.\n\nFraming saved. No public citation was recorded.",
    ]);
    expect(count).toBe(4);
}, 30000);

test("a malformed conversation continuation returns a refusal and the same response completes after a corrected read", async () => {
    const payloads: string[] = [];
    const providerErrors: unknown[] = [];
    const initialReply = "I acknowledged the initial request.";
    let continuation = "";
    const finalReply =
        "The original exchange is retained. The saved program is unchanged.";
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn<typeof fetch>(async (_url, init) => {
                try {
                    const body = String(init?.body);
                    payloads.push(body);
                    if (payloads.length === 1)
                        return toolReply("adjust_framing", {
                            content: {
                                scope: "Original exchange",
                                questions: [
                                    {
                                        id: "exchange",
                                        shortLabel: "Exchange",
                                        text: "What did the original exchange establish?",
                                        rationale:
                                            "Recall the retained exchange.",
                                    },
                                ],
                            },
                            eventBasis: { kind: "none" },
                        });
                    if (payloads.length === 2) return reply(initialReply);
                    if (payloads.length === 3)
                        return toolReply("consult_conversation", {});
                    const payload = JSON.parse(body);
                    const lastTool = payload.messages
                        .filter(
                            (message: { role: string }) =>
                                message.role === "tool",
                        )
                        .at(-1);
                    assert(lastTool && typeof lastTool.content === "string");
                    const result = JSON.parse(lastTool.content);
                    if (payloads.length === 4) {
                        expect(result.kind).toBe("success");
                        continuation = result.value.continueCursor;
                        assert(typeof continuation === "string");
                        expect(continuation).toMatch(/^history:/);
                        return toolReply("consult_conversation", {
                            cursor: "not-a-history-cursor",
                        });
                    }
                    if (payloads.length === 5) {
                        expect(result).toMatchObject({
                            kind: "refused",
                            code: "history_cursor_invalid",
                            diagnostic: expect.stringContaining(
                                "copy only continueCursor returned by the same history operation",
                            ),
                        });
                        return toolReply("consult_conversation", {
                            cursor: continuation,
                        });
                    }
                    if (payloads.length === 6) {
                        expect(result.kind).toBe("success");
                        expect(JSON.stringify(result.value.entries)).toContain(
                            initialReply,
                        );
                        return reply(finalReply);
                    }
                    throw new Error("Unexpected conversation recovery loop");
                } catch (error) {
                    providerErrors.push(error);
                    throw error;
                }
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const framing = await client.query(api.framing.get, { runId });
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "conversation-pagination-recovery",
        text: "Read our original exchange. Keep the saved program unchanged.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    if (providerErrors.length) throw providerErrors[0];
    const messages = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    const requests = await t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(
        await t.run((ctx) => ctx.db.query("agentMissions").collect()),
    ).toEqual([
        expect.objectContaining({ status: "completed" }),
        expect.objectContaining({ status: "completed" }),
    ]);
    expect(requests.map((request) => request.outcome?.kind)).toEqual([
        "success",
        "success",
        "refused",
        "success",
    ]);
    expect(
        messages.page.filter((m) => m.role === "assistant").map((m) => m.text),
    ).toEqual([
        `${initialReply}\n\nFraming saved. No public citation was recorded.`,
        finalReply,
    ]);
    expect(payloads).toHaveLength(6);
    expect(requests.every((request) => request.status === "completed")).toBe(
        true,
    );
    expect(
        (await client.query(api.execution.conversations.get, { runId }))
            .activeTurn,
    ).toBeNull();
    expect(await client.query(api.framing.get, { runId })).toEqual(framing);
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        lifecycleState: "framing",
        executionStatus: "idle",
    });
    expect(
        await t.run((ctx) => ctx.db.query("piSessions").collect()),
    ).toHaveLength(1);
});

test("an invalid history cursor gives exact recovery guidance and permits reading prior conversation", async () => {
    const payloads: string[] = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(init.body);
                if (payloads.length === 1)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Requested boundary",
                            questions: [
                                {
                                    id: "boundary",
                                    shortLabel: "Boundary",
                                    text: "What boundary was requested?",
                                    rationale: "Recall the requested boundary.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                if (payloads.length === 2)
                    return reply("The requested boundary is retained.");
                if (payloads.length === 3)
                    return toolReply("consult_mission_state", {
                        cursor: "invented-turn-id",
                    });
                if (payloads.length === 4)
                    return toolReply("consult_conversation", {});
                if (payloads.length === 5)
                    return reply(
                        "I can read our earlier exchange without changing the program.",
                    );
                throw new Error("Unexpected history recovery loop");
            }),
        ),
    );
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const history = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    const original = history.page.find((message) => message.role === "user");
    assert(original);
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "history-recovery",
        text: "Recall my previous request. Keep the saved program unchanged.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(payloads).toHaveLength(5);
    expect(payloads[3]).toContain("Omit cursor to start at the first page");
    expect(payloads[3]).toContain(
        "Use consult_conversation for prior analyst exchanges",
    );
    const finalPayload = JSON.parse(payloads[4] ?? "{}");
    const toolResults = finalPayload.messages
        .filter((message: { role: string }) => message.role === "tool")
        .flatMap(
            (message: {
                content: string | Array<{ type: string; text: string }>;
            }) =>
                typeof message.content === "string"
                    ? [message.content]
                    : message.content
                          .filter((part) => part.type === "text")
                          .map((part) => part.text),
        )
        .map((content: string) => JSON.parse(content));
    expect(toolResults).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                kind: "refused",
                code: "history_cursor_invalid",
            }),
            expect.objectContaining({
                kind: "success",
                value: expect.objectContaining({
                    entries: expect.arrayContaining([
                        expect.objectContaining({
                            role: "user",
                            content: original.text,
                        }),
                    ]),
                }),
            }),
        ]),
    );
    const requests = await t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(requests.map((request) => request.outcome?.kind)).toEqual([
        "success",
        "refused",
        "success",
    ]);
    expect(
        (await client.query(api.execution.conversations.get, { runId }))
            .activeTurn,
    ).toBeNull();
    expect(
        await t.run((ctx) => ctx.db.query("piSessions").collect()),
    ).toHaveLength(1);
}, 30000);

test.each([
    "{",
    "[]",
    "",
])("a complete native tool reply with invalid original arguments becomes an operation refusal and completes the conversation (%j)", async (original) => {
    const network = vi.fn(async () => {
        if (network.mock.calls.length === 1)
            return toolReply("adjust_framing", original);
        if (network.mock.calls.length === 2)
            return toolReply("adjust_framing", {
                eventBasis: { kind: "none" },
                content: {
                    scope: "Corrected proposal",
                    questions: [
                        {
                            id: "switching",
                            shortLabel: "Switching",
                            text: "What constrains switching?",
                            rationale: "Inspect dependencies.",
                        },
                    ],
                },
            });
        if (network.mock.calls.length === 3)
            return reply("I will correct the proposed change.");
        throw new Error("Unexpected native malformed-argument loop");
    });
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal("fetch", ignoringFirstReply(network));
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const requests = await t.run((ctx) =>
        ctx.db.query("agentOperationRequests").collect(),
    );
    expect(requests).toEqual([
        expect.objectContaining({
            input: {
                kind: "invalid",
                name: "adjust_framing",
                inputReference: expect.objectContaining({
                    callId: expect.any(String),
                    responseHash: expect.any(String),
                    invocationId: expect.any(String),
                }),
                issues: [{ path: "", expected: "object" }],
            },
            status: "completed",
            outcome: expect.objectContaining({ kind: "refused" }),
        }),
        expect.objectContaining({
            input: expect.objectContaining({ kind: "adjust_framing" }),
            outcome: expect.objectContaining({ kind: "success" }),
        }),
    ]);
    assert(requests[0]);
    expect(await originalOperationArguments(t, requests[0])).toBe(original);
    const messages = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        messages.page.filter((m) => m.role === "assistant").map((m) => m.text),
    ).toEqual([
        "I will correct the proposed change.\n\nFraming saved. No public citation was recorded.",
    ]);
    expect(
        (await client.query(api.execution.conversations.get, { runId }))
            .activeTurn,
    ).toBeNull();
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        content: {
            scope: "Corrected proposal",
            questions: [expect.objectContaining({ id: "switching" })],
        },
    });
    const payloads = await t.run((ctx) =>
        ctx.db.query("agentInvocationPayloads").collect(),
    );
    expect(
        payloads
            .filter((p) => p.part === "reply")
            .some(
                (p) =>
                    p.json?.includes(
                        `"rawArguments":${JSON.stringify(original)}`,
                    ) && p.json.includes('"argumentsError"'),
            ),
    ).toBe(true);
    expect(network).toHaveBeenCalledTimes(3);
}, 30000);

test("missing native argument evidence blocks generation and a fresh analyst request can continue safely", async () => {
    const network = vi.fn(async () => {
        if (network.mock.calls.length === 1)
            return toolReply("adjust_framing", undefined);
        if (network.mock.calls.length === 2)
            return reply("The saved program is unchanged.");
        throw new Error("Unexpected missing-argument retry");
    });
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal("fetch", ignoringFirstReply(network));
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(
        await t.run((ctx) => ctx.db.query("agentMissions").collect()),
    ).toEqual([
        expect.objectContaining({
            status: "blocked",
            blockCode: "invalid_output",
        }),
    ]);
    expect(
        await t.run((ctx) => ctx.db.query("agentOperationRequests").collect()),
    ).toEqual([]);
    expect(network).toHaveBeenCalledTimes(1);
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "continue-after-missing-arguments",
        text: "Continue our conversation. Keep the saved program unchanged.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(
        (await client.query(api.execution.conversations.get, { runId }))
            .activeTurn,
    ).toBeNull();
    expect(
        (
            await readConversationPageWithBodies(client, {
                runId,
                paginationOpts: { numItems: 20, cursor: null },
            })
        ).page
            .filter((m) => m.role === "assistant")
            .map((m) => m.text),
    ).toEqual(["The saved program is unchanged."]);
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 1,
        content: { scope: "", questions: [] },
    });
    expect(network).toHaveBeenCalledTimes(2);
}, 30000);

test("a corrected native framing operation succeeds after malformed original JSON without a stale failure receipt", async () => {
    const network = vi.fn(async () => {
        if (network.mock.calls.length === 1)
            return toolReply("adjust_framing", "{");
        if (network.mock.calls.length === 2)
            return toolReply("adjust_framing", {
                eventBasis: { kind: "none" },
                content: {
                    scope: "Photo-led claims coordination",
                    questions: [
                        {
                            id: "switching",
                            shortLabel: "Switching",
                            text: "What constrains repairer switching?",
                            rationale: "Examine dependencies.",
                        },
                    ],
                },
            });
        if (network.mock.calls.length === 3)
            return reply("The corrected question is saved.");
        throw new Error("Unexpected corrected-argument loop");
    });
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal("fetch", ignoringFirstReply(network));
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(await client.query(api.framing.get, { runId })).toMatchObject({
        revision: 2,
        content: {
            scope: "Photo-led claims coordination",
            questions: [
                expect.objectContaining({
                    text: "What constrains repairer switching?",
                }),
            ],
        },
    });
    expect(
        (
            await readConversationPageWithBodies(client, {
                runId,
                paginationOpts: { numItems: 20, cursor: null },
            })
        ).page
            .filter((m) => m.role === "assistant")
            .map((m) => m.text),
    ).toEqual([
        "The corrected question is saved.\n\nFraming saved. No public citation was recorded.",
    ]);
    expect(
        await t.run((ctx) => ctx.db.query("agentOperationRequests").collect()),
    ).toEqual([
        expect.objectContaining({
            input: {
                kind: "invalid",
                name: "adjust_framing",
                inputReference: expect.objectContaining({
                    callId: expect.any(String),
                    responseHash: expect.any(String),
                    invocationId: expect.any(String),
                }),
                issues: [{ path: "", expected: "object" }],
            },
            outcome: expect.objectContaining({ kind: "refused" }),
        }),
        expect.objectContaining({
            input: expect.objectContaining({ kind: "adjust_framing" }),
            outcome: expect.objectContaining({ kind: "success" }),
        }),
    ]);
    expect(
        (await client.query(api.execution.conversations.get, { runId }))
            .activeTurn,
    ).toBeNull();
    expect(network).toHaveBeenCalledTimes(3);
}, 30000);

test("a slash command's exact receipt enters the next native request once, without its own generation", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    const payloads: Array<{
        messages: Array<{ role: string; content: unknown }>;
    }> = [];
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(JSON.parse(init.body));
                if (payloads.length === 1)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Research control state",
                            questions: [
                                {
                                    id: "control",
                                    shortLabel: "Control",
                                    text: "Who controls the research state?",
                                    rationale:
                                        "Locate research control authority.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                return reply("The current research state is available.");
            }),
        ),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const originalSession = await t.run((ctx) =>
        ctx.db.query("piSessions").first(),
    );
    const command = await client.mutation(api.workbench.command, {
        runId,
        requestKey: "native-command",
        command: "/pause",
        expectedGeneration: 1,
    });
    expect(payloads).toHaveLength(2);
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "after-command",
        text: "Explain the current research control state.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(payloads).toHaveLength(3);
    expect(
        payloads[2]?.messages.filter(
            (m) => m.role === "user" && m.content === "/pause",
        ),
    ).toHaveLength(1);
    expect(
        payloads[2]?.messages.filter(
            (m) => m.role === "assistant" && m.content === command.text,
        ),
    ).toHaveLength(1);
    expect(
        await t.run((ctx) => ctx.db.query("piSessions").first()),
    ).toMatchObject({ _id: originalSession?._id });
    expect(await t.run((ctx) => ctx.db.get(command.messageId))).toMatchObject({
        nativeControlStatus: "recorded",
    });
    expect(
        await t.run((ctx) => ctx.db.query("agentInvocations").collect()),
    ).toHaveLength(3);
});

test("a command received during a tool reply does not deadlock the native response or trigger another generation", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    let calls = 0;
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async () => {
                calls++;
                if (calls === 1) {
                    await client.mutation(api.workbench.command, {
                        runId,
                        requestKey: "during-tool",
                        command: "/pause",
                        expectedGeneration: 1,
                    });
                    return toolReply("consult_run_state", {});
                }
                if (calls === 2)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Research state",
                            questions: [
                                {
                                    id: "state",
                                    shortLabel: "State",
                                    text: "What is the current research state?",
                                    rationale:
                                        "Establish whether research started.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                return reply("Research has not started.");
            }),
        ),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(calls).toBe(3);
    const messages = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        messages.page.filter((m) => m.role === "assistant").map((m) => m.text),
    ).toContain("Research has not started.");
    expect(
        await t.run((ctx) =>
            ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_run_and_native_control", (q) =>
                    q.eq("runId", runId).eq("nativeControlStatus", "pending"),
                )
                .collect(),
        ),
    ).toEqual([]);
}, 5000);

test("terminal recovery preserves a code-owned receipt instead of rewriting it as the previous model answer", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
    );
    const payloads: Array<{
        messages: Array<{ role: string; content: unknown }>;
    }> = [];
    let controlText = "";
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn(async (_url, init) => {
                payloads.push(JSON.parse(init.body));
                if (payloads.length === 1)
                    controlText = (
                        await client.mutation(api.workbench.command, {
                            runId,
                            requestKey: "during-final",
                            command: "/pause",
                            expectedGeneration: 1,
                        })
                    ).text;
                if (payloads.length === 1)
                    return toolReply("adjust_framing", {
                        content: {
                            scope: "Command outcome",
                            questions: [
                                {
                                    id: "outcome",
                                    shortLabel: "Outcome",
                                    text: "What was the command outcome?",
                                    rationale:
                                        "Recall the recorded control outcome.",
                                },
                            ],
                        },
                        eventBasis: { kind: "none" },
                    });
                return reply(
                    "A model explanation, separate from the control receipt.",
                );
            }),
        ),
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    const session = await t.run((ctx) => ctx.db.query("piSessions").first());
    assert(session);
    await t.run((ctx) =>
        ctx.db.patch(session._id, {
            settledSequence: undefined,
            leaseUntil: 0,
        }),
    );
    await t.action((ctx) =>
        runPiMission(
            ctx,
            { missionId: session.missionId, expectedGeneration: 1 },
            "recover-after-control",
            nodeActionGenerationDeadline(Date.now()),
        ),
    );
    expect(payloads).toHaveLength(2);
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "after-control-recovery",
        text: "Recall the command outcome.",
        delivery: "queue",
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    expect(payloads).toHaveLength(3);
    expect(
        payloads[2]?.messages.filter(
            (m) => m.role === "assistant" && m.content === controlText,
        ),
    ).toHaveLength(1);
}, 30000);

test("native restoration after compaction preserves dated analyst fragments", async () => {
    const original =
        "Analyst boundary: switching cost remains a question, never a finding. ".repeat(
            180,
        );
    const restored: string[] = [];
    const errors: unknown[] = [];
    let stage = "initial";
    let initialSaved = false;
    let cursor: string | undefined;
    vi.stubEnv("OPENROUTER_API_KEY", "local-fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            vi.fn<typeof fetch>(async (_url, init) => {
                try {
                    if (stage === "compacting") {
                        stage = "invalid";
                        return reply(
                            "Earlier exchanges are retained in history. Consult the original analyst boundary before attributing it.",
                        );
                    }
                    if (stage === "initial") {
                        if (!initialSaved) {
                            initialSaved = true;
                            return toolReply("adjust_framing", {
                                content: {
                                    scope: "Switching cost boundary",
                                    questions: [
                                        {
                                            id: "switching",
                                            shortLabel: "Switching",
                                            text: "What constrains switching?",
                                            rationale:
                                                "Identify switching costs.",
                                        },
                                    ],
                                },
                                eventBasis: { kind: "none" },
                            });
                        }
                        return reply("Ready to discuss the question.");
                    }
                    if (stage === "retain")
                        return reply(
                            "Your original boundary is retained. ".repeat(260),
                        );
                    if (stage === "invalid") {
                        const payload = JSON.parse(String(init?.body));
                        const required = payload.messages.find(
                            (m: { content: string }) =>
                                m.content?.includes(
                                    "Required current mission state:",
                                ),
                        );
                        assert(required);
                        const state = JSON.parse(
                            required.content
                                .split("Required current mission state:\n")[1]
                                .split("\n")[0],
                        );
                        expect(
                            state.conversationInstructions.messages[0]
                                .receivedAt,
                        ).toBe("2026-12-02T12:00:00.000Z");

                        stage = "repair";
                        return toolReply("consult_conversation", {
                            cursor: JSON.stringify({
                                cursor: "invalid",
                                offset: 1,
                            }),
                        });
                    }
                    const payload = JSON.parse(String(init?.body));
                    const tool = payload.messages
                        .filter(
                            (message: { role: string }) =>
                                message.role === "tool",
                        )
                        .at(-1);
                    assert(tool);
                    const result = JSON.parse(tool.content);
                    if (stage === "repair") {
                        expect(result.kind).toBe("refused");
                        stage = "read";
                        return toolReply("consult_conversation", {});
                    }
                    expect(result.kind).toBe("success");
                    for (const entry of result.value.entries) {
                        if (entry.role === "user")
                            expect(entry.receivedAt).toBe(
                                "2026-11-18T00:00:00.000Z",
                            );
                        restored.push(entry.content);
                    }
                    cursor = result.value.continueCursor;
                    if (cursor)
                        return toolReply("consult_conversation", { cursor });
                    stage = "done";
                    return reply(
                        "Switching cost remains your research question. The saved program is unchanged.",
                    );
                } catch (error) {
                    errors.push(error);
                    throw error;
                }
            }),
        ),
    );
    // Pin the start: seeding otherwise begins at the wall clock, so after the fixed date below the later jump moved
    // backwards and the first turn's Pi writer lease was still live (`pi_writer_busy`).
    vi.setSystemTime(new Date("2026-11-18T09:00:00.000Z"));
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        undefined,
        undefined,
        currentVersions.workbench_v1,
    );
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    stage = "retain";
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "original-material",
        delivery: "queue",
        text: original,
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 500);
    await t.run(async (ctx) => {
        for (const message of await ctx.db
            .query("agentMessageDeliveries")
            .collect()) {
            if (message.runId === runId && message.role === "user")
                await ctx.db.patch(message._id, {
                    createdAt: Date.UTC(2026, 10, 18),
                });
        }
    });
    const framing = await client.query(api.framing.get, { runId });
    vi.setSystemTime(new Date("2026-12-02T12:00:00.000Z"));
    stage = "invalid";
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "restore-original",
        delivery: "queue",
        text: "Read the original exchange without changing the program.",
    });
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
    const { seedPiHistory } = await import("@/__tests__/setup/pi-mission");
    await seedPiHistory(t, active.missionId, 1, 8, 56000);
    stage = "compacting";
    await t.mutation(internal.execution.missions.resume, {
        missionId: active.missionId,
        expectedGeneration: 1,
        simulation: false,
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10), 1000);
    expect(
        await t.run(async (ctx) =>
            (await ctx.db.query("agentInvocations").collect()).some(
                (invocation) =>
                    invocation.purpose === "compaction" &&
                    invocation.status === "returned",
            ),
        ),
    ).toBe(true);
    if (errors.length) throw errors[0];
    expect(stage).toBe("done");
    expect(restored.join("")).toContain(original);
    expect(restored.length).toBeGreaterThanOrEqual(3);
    expect(await client.query(api.framing.get, { runId })).toEqual(framing);
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        executionStatus: "idle",
        lifecycleState: "framing",
    });
    expect(
        await t.run((ctx) => ctx.db.query("piSessions").collect()),
    ).toHaveLength(1);
    const messages = await readConversationPageWithBodies(client, {
        runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    const final = messages.page
        .filter((message) => message.role === "assistant")
        .at(-1)?.text;
    expect(final).toBe(
        "Switching cost remains your research question. The saved program is unchanged.",
    );
    expect(final).not.toContain("history_cursor_invalid");
}, 60000);
