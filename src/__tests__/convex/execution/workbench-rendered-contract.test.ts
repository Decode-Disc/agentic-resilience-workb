import { api, internal } from "@convex/_generated/api";
import { agentName, phaseName } from "@convex/domain/agentIdentities";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import { buildMissionContext } from "@convex/execution/context";
import {
    piInstructionSection,
    piMissionMessages,
    preparePiModelPayload,
} from "@convex/integrations/modelInput";
import { piToolMetadata } from "@convex/integrations/piModelAdapter";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterEach, assert, expect, test, vi } from "vitest";
import { withoutListTotals } from "@/__tests__/setup/context-list-totals";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import {
    seedPausedWorkbench,
    seedWorkbench,
    startWorkbenchTurn,
} from "@/__tests__/setup/workbench";

const packageId = getAgentDefinition("workbench_v1").skills?.packageId;

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

function stableContract(value: unknown): unknown {
    return JSON.parse(
        JSON.stringify(value).replace(
            /\b\d{10,}([a-zA-Z][a-zA-Z0-9]*)\b/g,
            "<id:$1>",
        ),
    );
}

async function renderedContractFixture() {
    const f = await seedWorkbench(
        true,
        undefined,
        60000,
        undefined,
        undefined,
        currentVersions.workbench_v1,
    );
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(active);
    return { f, active };
}

test("renders phase-clean framing and post-Start contracts with frozen modern tools", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
    const { f, active } = await renderedContractFixture();
    const definition = getAgentDefinition("workbench_v1");
    const read = () =>
        f.t.run((ctx) => buildMissionContext(ctx, active.missionId, 1));
    const framing = await read();
    assert(framing.kind === "ready");
    const input = JSON.parse(framing.inputJson);
    expect(input.domain).not.toHaveProperty("modernSources");
    expect(Object.keys(input.domain.research).sort()).toEqual([
        "actions",
        "executionGeneration",
        "phase",
        "started",
        "status",
        "summary",
    ]);
    expect(Object.keys(input.domain.research.actions)).toEqual(["start"]);
    for (const postLaunchText of [
        "After launch",
        "Use consult_prepared_material",
        "A refused control",
        `${agentName("sources")}'s documentaryAssessment`,
        "documentaryPreparation.allowance",
        `retained ${phaseName("sourcePreparation")} outcome`,
        "executionStop",
        "Handoff time",
    ]) {
        expect(definition.instructions, postLaunchText).not.toContain(
            postLaunchText,
        );
    }
    expect(definition.instructions).toContain("research.summary");
    expect(definition.instructions).toContain(
        "does not establish documentary support",
    );
    expect(
        stableContract({
            instructions: definition.instructions,
            method: input.method,
            domain: input.domain,
        }),
    ).toMatchSnapshot("framing");

    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "v22-program",
        content: {
            scope: "Claims coordination",
            questions: [
                {
                    id: "control",
                    shortLabel: "Control",
                    text: "Who controls coordination?",
                    rationale: "Examine the workflow.",
                },
            ],
        },
    });
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "v22-start",
    });
    const launched = await read();
    assert(launched.kind === "ready");
    const postStart = JSON.parse(launched.inputJson);
    expect(postStart.domain).not.toHaveProperty("modernSources");
    expect(postStart.domain.research.controlAvailable).toBe(true);
    expect(postStart.method).toMatch(/After launch/);
    expect(postStart.method).toContain("Use consult_prepared_material");
    const operations = agentToolSchemas(
        definition,
        launched.workbenchOperationAdmission,
    );
    expect(
        operations.transmit_source_request?.inputValidator.fields,
    ).toHaveProperty("target");
    expect(
        stableContract({
            instructions: definition.instructions,
            method: postStart.method,
            domain: postStart.domain,
        }),
    ).toMatchSnapshot("post-Start");

    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.runId, { executionStatus: "idle" });
        const run = await ctx.db.get(f.runId),
            mission = await ctx.db.get(active.missionId);
        assert(run && mission);
        const { readResearchState, formatResearchSummary } = await import(
            "@convex/domain/researchState"
        );
        const research = await readResearchState(ctx, run);
        const facts = await definition.context(ctx, mission, run);
        assert(facts.kind === "ready");
        expect(research.started).toBe(true);
        expect(facts.context.research).toEqual({
            ...research,
            summary: formatResearchSummary(research),
        });
        await ctx.db.patch(f.runId, { executionStatus: "running" });
    });
    const provider = openrouterProvider();
    const model = provider
        .getModels()
        .find((m) => m.id === nativePiFixtureRoute.model);
    assert(model);
    for (const [label, admission] of [
        ["post-Start tools", launched.workbenchOperationAdmission],
        [
            "correction without tools",
            {
                ...launched.workbenchOperationAdmission,
                toolAvailability: null,
            },
        ],
    ] as const) {
        const schemas = agentToolSchemas(definition, admission);
        const tools = await Promise.all(
            Object.entries(schemas).map(([name, operation]) =>
                piToolMetadata(name, operation),
            ),
        );
        let captured: Record<string, unknown> | undefined;
        const network = vi.fn(() => {
            throw new Error("Offline contract must not dispatch");
        });
        await provider
            .streamSimple(
                model,
                normalizeContext({
                    messages: [
                        {
                            role: "system",
                            content: piInstructionSection(
                                definition.instructions,
                            ),
                            toolsAdded: tools,
                            timestamp: 0,
                        },
                        ...piMissionMessages(
                            definition.instructions,
                            launched.inputJson,
                            [],
                            0,
                            true,
                            definition.contextRendering,
                        ),
                    ],
                }),
                {
                    apiKey: "offline-contract",
                    fetch: network,
                    maxRetries: 0,
                    onPayload(payload) {
                        captured = JSON.parse(
                            preparePiModelPayload(
                                payload as object,
                                nativePiFixtureRoute,
                            ).json,
                        ).input;
                        throw new Error("Captured before dispatch");
                    },
                },
            )
            .result();
        expect(network).not.toHaveBeenCalled();
        assert(captured);
        expect(JSON.stringify(captured)).not.toContain('\\"modernSources\\"');
        expect(stableContract(captured.tools ?? [])).toMatchSnapshot(label);
    }
});

test.each([
    "idle",
    "running",
    "paused",
    "completed",
    "failed",
    "cancelled",
] as const)("generation and response review share the versioned research facts (%s)", async (status) => {
    const { f, active } = await renderedContractFixture();
    const { readResponseFacts } = await import("@convex/responseControlCore");
    const { readPreparedTurnWording, conversationInstructions } = await import(
        "@convex/execution/conversationCore"
    );
    const { projectAnalystWording } = await import(
        "@convex/domain/preparedAnalystWording"
    );
    const { readWorkbenchFacts } = await import(
        "@convex/domain/workbenchContext"
    );
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.runId, { executionStatus: status });
        const run = await ctx.db.get(f.runId),
            mission = await ctx.db.get(active.missionId);
        assert(run && mission);
        const instructions = await conversationInstructions(ctx, mission);
        assert(instructions);
        const wording = await readPreparedTurnWording(
            ctx,
            mission,
            projectAnalystWording(instructions.messages),
        );
        assert(wording);
        const facts = await readWorkbenchFacts(
            ctx,
            run,
            mission,
            undefined,
            wording,
            { phaseCleanModelResearch: true },
        );
        const review = await readResponseFacts(
            ctx,
            mission,
            run,
            undefined,
            undefined,
            wording,
        );
        const generated = await getAgentDefinition("workbench_v1").context(
            ctx,
            mission,
            run,
        );
        assert(
            facts.kind === "ready" &&
                review.kind === "ready" &&
                generated.kind === "ready",
        );
        expect(
            withoutListTotals(JSON.parse(review.factsJson).research),
        ).toEqual(withoutListTotals(facts.context.research));
        expect(generated.context.research).toEqual(facts.context.research);
        expect(review.factsRevisionHash).toBe(facts.context.factsRevisionHash);
        expect(generated.context.factsRevisionHash).toBe(
            facts.context.factsRevisionHash,
        );
        expect("controlAvailable" in (facts.context.research as object)).toBe(
            status !== "idle",
        );
        if (status !== "idle") {
            const { readResearchState, formatResearchSummary } = await import(
                "@convex/domain/researchState"
            );
            const state = await readResearchState(ctx, run);
            expect(facts.context.research).toEqual({
                ...state,
                summary: formatResearchSummary(state),
            });
        }

        expect(JSON.parse(review.factsJson).activeAnalystMessages).toEqual(
            wording.messages.map((message) => ({
                messageId: message.messageId,
                delivery: message.delivery,
                receivedAt: message.receivedAt,
                ...(message.text === undefined
                    ? { contentHash: message.contentHash }
                    : { text: message.text }),
            })),
        );
    });
});

test("the native worker persists modern post-Start admission and adopts a source request", async () => {
    const { nativeToolReply, nativeTextReply } = await import(
        "@/__tests__/setup/pi-native"
    );
    const { MAX_OPERATION_RESULT_BYTES, RESPONSE_CONTROL_MAX_INPUT_BYTES } =
        await import("@convex/resourcePolicy");
    const chunkBytes = 48 * 1024;
    expect(chunkBytes).toBeLessThanOrEqual(MAX_OPERATION_RESULT_BYTES);
    expect(chunkBytes * 3).toBeGreaterThan(RESPONSE_CONTROL_MAX_INPUT_BYTES);
    const requestText = "Check insurer validation rights. ".padEnd(
        chunkBytes,
        "x",
    );
    const f = await seedPausedWorkbench();
    await f.t.run((ctx) =>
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
    const followup = await f.client.mutation(
        api.execution.conversations.submit,
        {
            runId: f.runId,
            requestKey: "large-followup",
            text: requestText,
            delivery: "queue",
        },
    );
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "large-followup-2",
        text: "Preserve existing framing constraints. ".padEnd(chunkBytes, "y"),
        delivery: "queue",
    });
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "large-followup-3",
        text: "Focus on filing dates. ".padEnd(chunkBytes, "z"),
        delivery: "queue",
    });
    const active = await startWorkbenchTurn(f);
    const mission = await f.t.run((ctx) => ctx.db.get(active.missionId));
    assert(mission?.piWakeToken);
    const requests: Array<Record<string, unknown>> = [];
    let preparedObservation: unknown;
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            requests.push(body);
            if (requests.length === 1)
                return nativeToolReply("read", {
                    path: `/agent-skills/${packageId}/workbench-framing/SKILL.md`,
                });
            if (requests.length === 2) {
                const offered = body.tools.find(
                    (tool: { function: { name: string } }) =>
                        tool.function.name === "transmit_source_request",
                );
                return nativeToolReply("transmit_source_request", {
                    interpretedNeed: "Check insurer validation rights.",
                    ...("messageId" in offered.function.parameters.properties
                        ? { messageId: followup }
                        : {}),
                    target: { kind: "new_need", questionId: "control" },
                });
            }
            try {
                await f.t.run(async (ctx) => {
                    const {
                        conversationInstructions,
                        readPreparedTurnWording,
                    } = await import("@convex/execution/conversationCore");
                    const { projectAnalystWording } = await import(
                        "@convex/domain/preparedAnalystWording"
                    );
                    const { readResponseFacts } = await import(
                        "@convex/responseControlCore"
                    );
                    const { readWorkbenchFacts } = await import(
                        "@convex/domain/workbenchContext"
                    );
                    const current = await ctx.db.get(mission._id),
                        run = await ctx.db.get(f.runId);
                    assert(current && run, "live mission and run");
                    const instructions = await conversationInstructions(
                        ctx,
                        current,
                    );
                    assert(instructions, "active instructions");
                    const { analystTurnDeliveries, readConversationWording } =
                        await import("@convex/execution/conversationBodies");
                    const { workbenchInstructionMessageIds } = await import(
                        "@convex/domain/workbenchInstructions"
                    );
                    assert(current.conversationTurnId);
                    const deliveries = await analystTurnDeliveries(
                        ctx,
                        current.conversationTurnId,
                    ).collect();
                    for (const id of await workbenchInstructionMessageIds(
                        ctx,
                        run._id,
                    )) {
                        if (
                            !deliveries.some((delivery) => delivery._id === id)
                        ) {
                            const delivery = await ctx.db.get(id);
                            assert(delivery);
                            deliveries.push(delivery);
                        }
                    }
                    const texts = await readConversationWording(
                        ctx,
                        deliveries,
                    );
                    const rawMessages = deliveries.map((delivery, index) => ({
                        messageId: delivery._id,
                        text: texts[index] ?? "",
                    }));
                    const hashOnly = projectAnalystWording(rawMessages);
                    const wording = await readPreparedTurnWording(
                        ctx,
                        current,
                        hashOnly,
                    );
                    assert(
                        wording,
                        "hash-only wording verifies active and transmitted identities",
                    );
                    const facts = await readWorkbenchFacts(
                        ctx,
                        run,
                        current,
                        undefined,
                        wording,
                        { phaseCleanModelResearch: true },
                    );
                    const review = await readResponseFacts(
                        ctx,
                        current,
                        run,
                        undefined,
                        undefined,
                        wording,
                    );
                    assert(
                        facts.kind === "ready" && review.kind === "ready",
                        "versioned facts ready",
                    );
                    const { materializeWordingRevision } = await import(
                        "@convex/domain/preparedAnalystWording"
                    );
                    const exact = await readWorkbenchFacts(
                        ctx,
                        run,
                        current,
                        undefined,
                        undefined,
                        { phaseCleanModelResearch: true },
                    );
                    assert(exact.kind === "ready", "exact facts ready");
                    preparedObservation = {
                        omitted: review.wordingOmitted,
                        hashMatches:
                            review.factsRevisionHash ===
                            facts.context.factsRevisionHash,
                        templateMatches:
                            review.factsRevisionTemplate ===
                            facts.factsRevisionTemplate,
                        exactRevision: facts.factsRevisionTemplate
                            ? materializeWordingRevision(
                                  facts.factsRevisionTemplate,
                                  new Map(
                                      rawMessages.map((m) => [
                                          m.messageId,
                                          m.text,
                                      ]),
                                  ),
                              )
                            : undefined,
                        expectedExactRevision: exact.context.factsRevisionHash,
                        projected: JSON.parse(review.factsJson),
                    };
                });
            } catch (error) {
                preparedObservation = { error: String(error) };
            }
            return nativeTextReply(
                "I recorded the validation-rights check. Research remains paused; its execution waits for Resume.",
            );
        }),
    );
    await f.t.action(internal.execution.piWorker.run, {
        missionId: mission._id,
        expectedGeneration: mission.generation,
        token: mission.piWakeToken,
    });
    const state = await f.t.run(async (ctx) => ({
        mission: await ctx.db.get(mission._id),
        turn: mission.conversationTurnId
            ? await ctx.db.get(mission.conversationTurnId)
            : null,
        invocations: await ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
            .collect(),
        operations: await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
            .collect(),
        instructions: await ctx.db
            .query("workbenchInstructions")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
    }));
    expect(requests).toHaveLength(3);
    const wire = requests[1] as {
        tools: Array<{
            function: {
                name: string;
                parameters: { required: string[]; properties: object };
            };
        }>;
    };
    const sourceTool = wire.tools.find(
        (t) => t.function.name === "transmit_source_request",
    );
    expect(sourceTool?.function.parameters.required).toContain("target");
    expect(sourceTool?.function.parameters.properties).not.toHaveProperty(
        "coverageRole",
    );
    expect(JSON.stringify(requests)).not.toContain('\\"modernSources\\"');
    expect(preparedObservation).toMatchObject({
        omitted: true,
        hashMatches: true,
        templateMatches: true,
        exactRevision: expect.any(String),
        projected: {
            analystRequests: [
                expect.objectContaining({
                    originalTextHash: expect.any(String),
                }),
            ],
            activeAnalystMessages: expect.arrayContaining([
                expect.objectContaining({ contentHash: expect.any(String) }),
            ]),
        },
    });
    const exact = preparedObservation as {
        exactRevision: string;
        expectedExactRevision: string;
    };
    expect(exact.exactRevision).toBe(exact.expectedExactRevision);
    expect(state.turn?.responseControl?.factsRevisionHash).toBe(
        exact.expectedExactRevision,
    );
    expect(state.turn?.responseControl).toMatchObject({
        publicationReason: "review_capacity",
        summary: { status: "unavailable" },
        checks: [],
    });

    expect(
        state.mission?.status,
        JSON.stringify({
            code: state.mission?.blockCode,
            operations: state.operations,
        }),
    ).toBe("completed");
    const transmitted = state.operations.find(
        (operation) => operation.input.kind === "transmit_source_request",
    );
    expect(transmitted).toMatchObject({
        status: "completed",
        adoptedAt: expect.any(Number),
        outcome: { kind: "success" },
    });
    expect(state.instructions).toContainEqual(
        expect.objectContaining({
            interpretedNeed: "Check insurer validation rights.",
            status: "waiting",
            messageId: followup,
            target: { kind: "new_need", questionId: "control" },
        }),
    );
    expect(
        state.invocations.find(
            (invocation) => invocation._id === transmitted?.invocationId,
        )?.workbenchOperationAdmission?.toolAvailability?.sourceRequest,
    ).toBe("modern");
    expect(
        state.invocations.some(
            (invocation) =>
                invocation.workbenchOperationAdmission?.toolAvailability
                    ?.sourceRequest === "modern",
        ),
    ).toBe(true);
});
