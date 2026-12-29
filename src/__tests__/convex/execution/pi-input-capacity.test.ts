import { readFileSync, writeFileSync } from "node:fs";
import { api, internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import { projectWorkbenchOperationAdmission } from "@convex/domain/workbenchAgent";
import type { WorkbenchOperationAdmission } from "@convex/domain/workbenchContracts";
import {
    getAgentDefinition,
    registeredAgentDefinitions,
} from "@convex/execution/agentCatalog";
import {
    type AgentDefinition,
    agentToolSchemas,
} from "@convex/execution/agentDefinition";
import { skillPackage } from "@convex/execution/agentSkills";
import * as operationNames from "@convex/execution/operationNames";
import { SKILL_READ } from "@convex/execution/operationNames";
import {
    operationResultKey,
    operationResultValidator,
} from "@convex/execution/operationResults";
import {
    PI_MISSION_EXTENSION,
    PI_STATE_SECTION,
    piInputProfileKey,
    piMissionInput,
    piMissionMessages,
    piMissionStateText,
    preparePiModelPayload,
    preparePiSimulationRequest,
    requiredAnalystInput,
} from "@convex/integrations/modelInput";
import {
    type ModelRoute,
    nativeProfileCatalogueRevision,
    SIMULATION_MAX_OUTPUT_TOKENS,
    SIMULATION_MODEL_ROUTE,
} from "@convex/integrations/modelRouting";
import inputProfilesArtifact from "@convex/integrations/piInputProfiles.json";
import { piToolMetadata } from "@convex/integrations/piMission";
import { stateAfterConversation } from "@convex/integrations/piModelAdapter";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
    createModels,
    fauxAssistantMessage,
    fauxProvider,
    type TranscriptContext,
} from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import {
    createRegistry,
    defineExtension,
    defineTool,
    Harness,
    MemoryStorage,
} from "@earendil-works/pi-durable";
import { v } from "convex/values";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedConversation } from "@/__tests__/setup/agent-harness";
import { WORKBENCH_MODEL_ROUTE } from "@/__tests__/setup/model-configuration";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

test("runtime and prepared tools fingerprint their selected result contract", () => {
    const retained = getAgentDefinition("saved_material_inspection_v1");
    const operation = retained.operations.read_in_context;
    assert(operation);
    const resultValidator = operationResultValidator(
        v.object({ reference: v.string(), text: v.string() }),
    );
    const selected = {
        description: operation.description,
        inputValidator: v.object({
            kind: v.literal("read_in_context"),
            reference: v.string(),
        }),
        resultValidator,
    };
    const definition = {
        operations: { read_in_context: operation },
        modelOperation: () => selected,
    };
    const expected = {
        read_in_context: {
            description: selected.description,
            inputValidator: selected.inputValidator,
            resultContractKey: operationResultKey(resultValidator),
        },
    };
    expect(agentToolSchemas(definition)).toEqual(expected);
    expect(
        agentToolSchemas(definition, undefined, { read_in_context: selected }),
    ).toEqual(expected);
    expect(expected.read_in_context.resultContractKey).not.toBe(
        operationResultKey(operation.resultValidator),
    );
});

test("required mission state keeps the newline-delimited journal boundary", () => {
    expect(
        piMissionMessages(
            "Instructions",
            '{"question":"Exact original"}',
            [],
            0,
        ),
    ).toEqual([
        {
            role: "system",
            content:
                'Instructions\n\nThe state below is computed for this model call and already includes the effects of every operation and observation in the conversation above; do not count them again. A tool result\'s top-level requestId identifies that operation, and state entries recording an operation use the same requestId.\nRequired current mission state:\n{"question":"Exact original"}',
            timestamp: 0,
        },
    ]);
});

async function minimalTranscript(
    definition: AgentDefinition,
    projected = agentToolSchemas(definition),
) {
    const faux = fauxProvider({
        models: [
            {
                id: "controlled",
                contextWindow: 32000,
                maxTokens: SIMULATION_MAX_OUTPUT_TOKENS,
            },
        ],
    });
    let captured: TranscriptContext["messages"] | undefined;
    faux.setResponses([
        (context) => {
            captured = context.messages;
            return fauxAssistantMessage("Profile capture complete");
        },
    ]);
    const tools = await Promise.all(
        Object.entries(projected).map(async ([name, operation]) =>
            defineTool({
                ...(await piToolMetadata(name, operation)),
                async execute() {
                    throw new Error("Profile calibration cannot execute tools");
                },
            }),
        ),
    );
    const registry = createRegistry();
    registry.install(
        defineExtension({
            name: PI_MISSION_EXTENSION,
            tools,
            sections: [
                {
                    key: PI_STATE_SECTION,
                    tag: false,
                    render: () =>
                        piMissionStateText(
                            definition.instructions,
                            "",
                            definition.nativeConversation,
                            definition.contextRendering,
                        ),
                },
            ],
        }),
    );
    const models = createModels();
    models.setProvider(faux.provider);
    const harness = await Harness.open(
        new MemoryStorage(),
        { models, registry },
        BACKGROUND_CONTEXT,
    );
    try {
        const agent = {
            model: { provider: faux.provider.id, modelId: faux.getModel().id },
            thinkingLevel: "off" as const,
            instructions: definition.instructions,
        };
        const root = await harness.root(BACKGROUND_CONTEXT, { agent });
        await root.configure(agent, BACKGROUND_CONTEXT);
        const submitted = await root.submit(
            {
                type: "input",
                content: piMissionInput(definition.completionTransport),
                requestId: "profile",
            },
            BACKGROUND_CONTEXT,
        );
        await submitted.wait(BACKGROUND_CONTEXT);
        if (!captured)
            throw new Error("Pi did not produce the profile transcript");
        return captured;
    } finally {
        await harness.close(BACKGROUND_CONTEXT);
    }
}

async function nativeBytes(
    definition: AgentDefinition,
    history: TranscriptContext["messages"],
    prompt: string,
    route: ModelRoute,
    observe?: (request: string) => void,
) {
    history = history.map((message) =>
        message.role === "system" &&
        message.sections &&
        PI_STATE_SECTION in message.sections
            ? {
                  ...message,
                  sections: {
                      ...message.sections,
                      [PI_STATE_SECTION]: piMissionStateText(
                          definition.instructions,
                          prompt,
                          definition.nativeConversation,
                          definition.contextRendering,
                      ),
                  },
              }
            : message,
    );
    if (definition.nativeConversation && prompt)
        history = history.map((message) =>
            message.role === "user"
                ? { ...message, content: requiredAnalystInput(prompt) }
                : message,
        );
    const provider = openrouterProvider();
    const simulated =
        route.model === SIMULATION_MODEL_ROUTE.model &&
        route.provider === SIMULATION_MODEL_ROUTE.provider;
    // A simulation has no catalogue model; the layout of its messages does not depend on the one used here.
    const model = provider
        .getModels()
        .find((model) => simulated || model.id === route.model);
    if (!model)
        throw new Error(
            "Profile route is absent from the pinned native catalog",
        );
    const outgoing = stateAfterConversation(model, history);
    if (simulated)
        return new TextEncoder().encode(
            preparePiSimulationRequest(outgoing.messages).json,
        ).length;
    let bytes: number | undefined;
    const network = vi.fn(() => {
        throw new Error("Profile calibration prohibits network I/O");
    });
    const stream = provider.streamSimple(
        outgoing.model,
        normalizeContext({
            messages: outgoing.messages,
        }),
        {
            apiKey: "offline-profile-key",
            fetch: network,
            maxRetries: 0,
            onPayload(payload) {
                if (!payload || typeof payload !== "object")
                    throw new Error("Invalid profile payload");
                const request = preparePiModelPayload(payload, route).json;
                observe?.(request);
                bytes = new TextEncoder().encode(request).length;
                throw new Error("Payload measured before dispatch");
            },
        },
    );
    await stream.result();
    expect(network).not.toHaveBeenCalled();
    if (bytes === undefined)
        throw new Error("Native serialization did not reach onPayload");
    return bytes;
}

test("native required-input profiles match the installed SDK and escaped JSON without provider I/O", async () => {
    const path = "convex/integrations/piInputProfiles.json";
    const versions = Object.fromEntries(
        ["pi-ai", "pi-durable", "chord"].map((name) => [
            name,
            (
                JSON.parse(
                    readFileSync(
                        `node_modules/@earendil-works/${name}/package.json`,
                        "utf8",
                    ),
                ) as { version: string }
            ).version,
        ]),
    );
    const previousProfiles = process.env.PI_INPUT_PROFILE_BASELINE
        ? JSON.parse(
              readFileSync(process.env.PI_INPUT_PROFILE_BASELINE, "utf8"),
          )
        : inputProfilesArtifact;
    const profiles: Record<string, number> = {};
    const samples = [];
    for (const canonical of registeredAgentDefinitions()) {
        const snapshots: unknown[] =
            canonical.id === "sources_v1"
                ? [
                      undefined,
                      { activeWork: {} },
                      {
                          activeWork: {
                              qualificationInputVersion: "observed_v1",
                          },
                      },
                  ]
                : [
                      undefined,
                      {
                          responseControl: {
                              reminder:
                                  "Review the preceding explanation without repeating actions.",
                          },
                      },
                  ];
        if (canonical.nativeConversation)
            for (const framing of [
                null,
                { revision: 1, fixed: false, scope: "" },
                { revision: 2, fixed: false, scope: "Existing workflow" },
                { revision: 1, fixed: true, scope: "Fixed workflow" },
            ])
                for (const controlAvailable of [false, true])
                    for (const single of [false, true])
                        for (const text of [
                            "",
                            "Pause research.",
                            "Resume research.",
                            "Keep the saved program unchanged.",
                        ])
                            for (const secondText of single
                                ? [""]
                                : [
                                      "",
                                      "Pause research.",
                                      "Resume research.",
                                      "Keep the saved program unchanged.",
                                  ])
                                snapshots.push({
                                    framing,
                                    research: { controlAvailable },
                                    availableMaterials: [],
                                    conversationInstructions: {
                                        messages: single
                                            ? [{ messageId: "one", text }]
                                            : [
                                                  {
                                                      messageId: "one",
                                                      text,
                                                  },
                                                  {
                                                      messageId: "two",
                                                      text: secondText,
                                                  },
                                              ],
                                    },
                                });
        if (canonical.id === "workbench_v1")
            for (const controlAvailable of [false, true])
                for (const fixed of [false, true])
                    for (const single of [false, true])
                        snapshots.push({
                            framing: fixed
                                ? {
                                      revision: 1,
                                      fixed: true,
                                      scope: "Fixed workflow",
                                  }
                                : null,
                            research: { controlAvailable },
                            availableMaterials: [],
                            conversationInstructions: {
                                messages: single
                                    ? [{ messageId: "one", text: "" }]
                                    : [],
                            },
                        });
        const runtimeTools = snapshots.map((snapshot) =>
            agentToolSchemas(
                canonical,
                canonical.id === "workbench_v1" && canonical.version >= 22
                    ? projectWorkbenchOperationAdmission(snapshot)
                    : snapshot,
            ),
        );
        const preparedTools =
            canonical
                .nativeToolSets?.(canonical.operations)
                .map((variant) =>
                    agentToolSchemas(canonical, undefined, variant),
                ) ?? [];
        const runtimeToolSignatures = new Set(
            runtimeTools.flatMap((variant) =>
                Object.entries(variant).map((entry) => JSON.stringify(entry)),
            ),
        );
        for (const variant of preparedTools)
            for (const [name, tool] of Object.entries(variant))
                expect(
                    runtimeToolSignatures.has(JSON.stringify([name, tool])),
                    `${canonical.id} v${canonical.version} ${name}`,
                ).toBe(true);
        if (canonical.id === "sources_v1") {
            const preparedSetSignatures = new Set(
                preparedTools.map((variant) => JSON.stringify(variant)),
            );
            for (const variant of runtimeTools)
                expect(
                    preparedSetSignatures.has(JSON.stringify(variant)),
                    `${canonical.id} v${canonical.version}`,
                ).toBe(true);
        }
        const seen = new Set<string>();
        for (const projected of [...runtimeTools, ...preparedTools]) {
            const signature = JSON.stringify(projected);
            if (seen.has(signature)) continue;
            seen.add(signature);
            const history = await minimalTranscript(canonical, projected);
            const routes = [
                SIMULATION_MODEL_ROUTE,
                nativePiFixtureRoute,
                ...(canonical.id === "workbench_v1"
                    ? [WORKBENCH_MODEL_ROUTE]
                    : []),
            ];
            for (const route of routes) {
                if (!route) continue;
                const input = {
                    instructions: canonical.instructions,
                    operations: projected,
                    nativeRoute: route,
                    nativeConversation: canonical.nativeConversation,
                    contextRendering: canonical.contextRendering,
                    completionTransport: canonical.completionTransport,
                };
                const overhead = await nativeBytes(
                    canonical,
                    history,
                    "",
                    route,
                );
                profiles[await piInputProfileKey({ ...input, prompt: "" })] =
                    overhead;
                for (const text of [
                    "plain ASCII",
                    'quoted "text" and \\ paths',
                    "Économie 日本語 🧭",
                    "x".repeat(64000),
                ]) {
                    const prompt = JSON.stringify(
                        canonical.nativeConversation
                            ? {
                                  conversationInstructions: {
                                      messages: [{ text }],
                                  },
                              }
                            : { text },
                    );
                    samples.push({
                        input: { ...input, prompt },
                        actual: await nativeBytes(
                            canonical,
                            history,
                            prompt,
                            route,
                        ),
                    });
                }
            }
        }
    }
    const expected = {
        profileCatalog: nativeProfileCatalogueRevision(
            previousProfiles,
            profiles,
        ),
        generatedBy:
            "UPDATE_PI_INPUT_PROFILES=1 pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1",
        versions,
        profiles,
    };
    if (process.env.UPDATE_PI_INPUT_PROFILES === "1") {
        writeFileSync(path, `${JSON.stringify(expected, null, 4)}\n`);
        writeFileSync(
            "convex/integrations/piInputProfileCatalog.json",
            `${JSON.stringify({ profileCatalog: expected.profileCatalog, generatedBy: expected.generatedBy, versions: expected.versions }, null, 4)}\n`,
        );
        Object.assign(inputProfilesArtifact, expected);
    }
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(expected);
    expect(
        JSON.parse(
            readFileSync(
                "convex/integrations/piInputProfileCatalog.json",
                "utf8",
            ),
        ),
    ).toEqual({
        profileCatalog: expected.profileCatalog,
        generatedBy: expected.generatedBy,
        versions: expected.versions,
    });
    const { agentInputByteLength } = await import(
        "@convex/integrations/modelInput"
    );
    for (const sample of samples)
        expect(
            await agentInputByteLength(sample.input),
            JSON.stringify({
                route: sample.input.nativeRoute,
                nativeConversation: sample.input.nativeConversation,
            }),
        ).toBe(sample.actual);
    const sample = samples[0];
    if (!sample) throw new Error("No native profile samples were generated");
    await expect(
        agentInputByteLength({
            ...sample.input,
            instructions: "Changed required instructions",
        }),
    ).rejects.toThrow("model_input_profile_unavailable");
    // Exhaustive SDK serialization across retained versions and four v20 projections.
}, 120000);

test("model-visible text never names an operation absent from the same admission", () => {
    const run = {
        fixedFramingRevisionId: undefined,
    } as unknown as Doc<"researchRuns">;
    const allOperationNames = Object.values(operationNames);
    const mentionedOperations = (text: string): string[] => {
        const names = allOperationNames.filter(
            (name) =>
                name !== SKILL_READ &&
                new RegExp(`(?<![a-z0-9_])${name}(?![a-z0-9_])`).test(text),
        );
        if (/`read`|\bread tool\b/.test(text)) names.push(SKILL_READ);
        return names;
    };
    const boundSkillTexts = (definition: AgentDefinition): string[] => {
        if (!definition.skills) return [];
        const { pkg, skill } = skillPackage(definition.skills);
        return pkg.resources
            .filter((resource) => skill.paths.includes(resource.path))
            .map((resource) => resource.content);
    };
    const assertAvailable = (
        label: string,
        offered: ReadonlySet<string>,
        texts: readonly (readonly [string, string])[],
    ) => {
        for (const [source, text] of texts)
            for (const name of mentionedOperations(text))
                expect(
                    offered.has(name),
                    `${label}: ${source} mentions unoffered ${name}`,
                ).toBe(true);
    };

    const workbench = getAgentDefinition("workbench_v1");
    type Availability = NonNullable<
        WorkbenchOperationAdmission["toolAvailability"]
    >;
    const availabilities: (Availability | null)[] = [null];
    for (const single of [false, true]) {
        const framing: Availability = {
            single,
            approvals: false,
            framing: "established",
            sourceRequest: null,
        };
        const launched: Availability = { ...framing, framing: false };
        availabilities.push(
            framing,
            { ...framing, framing: "initial" },
            { ...launched, approvals: false },
            { ...launched, approvals: false, sourceRequest: "modern" },
            { ...launched, approvals: true },
            { ...launched, approvals: true, sourceRequest: "modern" },
        );
    }
    const nativeSignatures = new Set(
        (workbench.nativeToolSets?.(workbench.operations) ?? []).map(
            (variant) => JSON.stringify(Object.keys(variant).sort()),
        ),
    );
    for (const [index, toolAvailability] of availabilities.entries()) {
        const admission: WorkbenchOperationAdmission = {
            toolAvailability,
            messageIds: [],
            settledNeedIds: [],
        };
        const schemas = agentToolSchemas(workbench, admission);
        const offered = new Set(Object.keys(schemas));
        expect(
            nativeSignatures.has(JSON.stringify([...offered].sort())),
            `workbench variant ${index}`,
        ).toBe(true);
        assertAvailable(`workbench variant ${index}`, offered, [
            ["instructions", workbench.instructions],
            ["method", workbench.method?.(run, admission) ?? ""],
            ...Object.entries(schemas).map(
                ([name, schema]) =>
                    [`description:${name}`, schema.description] as const,
            ),
            ...(offered.has(SKILL_READ)
                ? boundSkillTexts(workbench).map(
                      (text, skillIndex) =>
                          [`skill:${skillIndex}`, text] as const,
                  )
                : []),
        ]);
    }

    const sources = getAgentDefinition("sources_v1");
    const sourcesSnapshots: unknown[] = [
        { activeWork: { qualificationInputVersion: "observed_v1" } },
        { activeWork: {} },
    ];
    const sourcesToolSets = sources.nativeToolSets?.(sources.operations) ?? [];
    expect(sourcesToolSets.length).toBe(sourcesSnapshots.length);
    for (const [index, variant] of sourcesToolSets.entries()) {
        const snapshot = sourcesSnapshots[index];
        const schemas = agentToolSchemas(sources, snapshot, variant);
        const offered = new Set(Object.keys(schemas));
        assertAvailable(`sources variant ${index}`, offered, [
            ["instructions", sources.instructions],
            ["method", sources.method?.(run, snapshot) ?? ""],
            ...Object.entries(schemas).map(
                ([name, schema]) =>
                    [`description:${name}`, schema.description] as const,
            ),
            ...(offered.has(SKILL_READ)
                ? boundSkillTexts(sources).map(
                      (text, skillIndex) =>
                          [`skill:${skillIndex}`, text] as const,
                  )
                : []),
        ]);
    }
});

test("native FIFO admission uses model context rather than the former 128 KiB envelope cap", async () => {
    const network = vi.fn(() => {
        throw new Error("Unexpected external I/O");
    });
    vi.stubGlobal("fetch", network);
    vi.useFakeTimers();
    const f = await seedConversation(true);
    for (const [key, length] of [
        ["first", 64000],
        ["second", 63800],
    ] as const)
        await f.client.mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: key,
            delivery: "queue",
            text: "x".repeat(length),
        });
    const started = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "conversation_validation_v1",
            scope: { kind: "conversation_validation_v1" },
            simulation: false,
        },
    );
    if (!started) throw new Error("Expected turn");
    expect(
        await f.client.query(api.execution.conversations.get, {
            runId: f.runId,
        }),
    ).toMatchObject({ queuedCount: 0, activeTurn: { messageCount: 2 } });
    expect(
        await f.t.query(internal.execution.context.build, {
            missionId: started.missionId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "ready" });
    expect(await f.t.run((ctx) => ctx.db.get(started.missionId))).toMatchObject(
        { provenance: "live" },
    );
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
    expect(network).not.toHaveBeenCalled();
}, 30000);

test("the installed native serializer receives stable method once for both execution scopes", async () => {
    for (const definition of registeredAgentDefinitions()) {
        const history = await minimalTranscript(definition);
        let request = "";
        await nativeBytes(
            definition,
            history,
            JSON.stringify({
                domain: { observation: "untrusted source data" },
                conversationInstructions: { messages: [{ text: "Question" }] },
            }),
            WORKBENCH_MODEL_ROUTE,
            (value) => {
                request = value;
            },
        );
        const messages = (
            JSON.parse(request) as {
                input: { messages: { content: string }[] };
            }
        ).input.messages;
        const content = messages.map((message) => message.content).join("\n");
        expect(content.split(definition.instructions).length - 1).toBe(1);
        expect(content).toContain("Required current mission state");
        if (definition.nativeConversation)
            expect(content).not.toContain("Return its domain completion JSON");
    }
});

test("preparing every advertised effort retains all calibrated versioned profiles without provider dispatch", async () => {
    const { prepareNativeProfiles } = await import(
        "@convex/integrations/piModelProfiles"
    );
    const { reasoningEffortValues } = await import(
        "@convex/modelConfigurationValues"
    );
    const { fixtureModelDescriptor, installModel } = await import(
        "@/__tests__/setup/model-configuration"
    );
    const route = {
        ...nativePiFixtureRoute,
        reasoningEffort: "medium" as const,
    };
    const descriptor = {
        ...fixtureModelDescriptor,
        reasoning: true,
        reasoningEfforts: [...reasoningEffortValues],
    };
    const profiles = await prepareNativeProfiles(route, descriptor);
    const f = await seedConversation(true);
    const network = vi.fn(() => {
        throw new Error("Offline preparation must not dispatch");
    });
    vi.stubGlobal("fetch", network);
    await installModel(f.t, route, "workbench", {
        reasoningEfforts: [...reasoningEffortValues],
    });
    const retained = await f.t.run((ctx) =>
        ctx.db.query("nativeInputProfiles").collect(),
    );
    expect(
        retained
            .map(({ key, bytes, effectiveMaxOutputTokens }) => ({
                key,
                bytes,
                effectiveMaxOutputTokens,
            }))
            .sort((a, b) => a.key.localeCompare(b.key)),
    ).toEqual([...profiles].sort((a, b) => a.key.localeCompare(b.key)));
    expect(network).not.toHaveBeenCalled();
}, 120000);

test.each([
    "max_tokens",
    "max_completion_tokens",
] as const)("native preparation exposes the effective %s cap independently of its wire representation", (field) => {
    const prepared = preparePiModelPayload(
        { [field]: 12000 },
        {
            ...WORKBENCH_MODEL_ROUTE,
            descriptor: {
                contextWindow: 131072,
                maxTokens: 8192,
                inputPrice: 0.03,
                outputPrice: 0.1,
                cacheReadPrice: 0.01,
                reasoning: false,
                structuredOutputs: true,
            },
        },
    );
    expect(prepared).toMatchObject({
        payload: { [field]: 8192 },
        effectiveMaxOutputTokens: 8192,
    });
    expect(preparePiSimulationRequest([])).toMatchObject({
        effectiveMaxOutputTokens: 6144,
    });
});

test("consuming lookup refuses an unmeasured changed schema", async () => {
    const { agentInputByteLength } = await import(
        "@convex/integrations/modelInput"
    );
    const definition = getAgentDefinition("sources_v1");
    const operations = agentToolSchemas(definition);
    const consultRunState = operations.consult_run_state;
    assert(consultRunState);
    const changedOperations = {
        ...operations,
        consult_run_state: {
            ...consultRunState,
            resultContractKey: "unmeasured-changed-schema-key",
        },
    };
    await expect(
        agentInputByteLength({
            instructions: definition.instructions,
            prompt: "{}",
            operations: changedOperations,
            nativeRoute: SIMULATION_MODEL_ROUTE,
            contextRendering: definition.contextRendering,
        }),
    ).rejects.toThrow("model_input_profile_unavailable");
});

test("V8 routing's resolved module graph excludes full calibration data", async () => {
    const { createServer } = await import("vite");
    const server = await createServer({
        configFile: false,
        resolve: { tsconfigPaths: true },
        server: { middlewareMode: true, watch: null, hmr: false },
        appType: "custom",
    });
    try {
        await server.ssrLoadModule("/convex/integrations/modelRouting.ts");
        const ids = [
            ...server.environments.ssr.moduleGraph.idToModuleMap.keys(),
        ];
        expect(ids.some((id) => id.endsWith("/modelRouting.ts"))).toBe(true);
        expect(
            ids.some((id) => id.endsWith("/piInputProfileCatalog.json")),
        ).toBe(true);
        expect(ids.some((id) => id.endsWith("/piInputProfiles.json"))).toBe(
            false,
        );
    } finally {
        await server.close();
    }
});

test("offline input sizing uses the active calibrated profile only", async () => {
    const { agentInputByteLength } = await import(
        "@convex/integrations/modelInput"
    );
    const input = {
        instructions: "offline-lookup-fixture",
        operations: {},
        prompt: "é",
        nativeRoute: {
            ...nativePiFixtureRoute,
            model: "fixture/offline-lookup",
        },
    };
    const key = await piInputProfileKey(input);
    const active: Record<string, number> = inputProfilesArtifact.profiles;
    const oldActive = active[key];
    try {
        // Only the external calibration artifact is supplied; the consuming module stays real.
        active[key] = 321;
        expect(await agentInputByteLength(input)).toBe(323);
        delete active[key];
        await expect(agentInputByteLength(input)).rejects.toThrow(
            "model_input_profile_unavailable",
        );
    } finally {
        if (oldActive === undefined) delete active[key];
        else active[key] = oldActive;
    }
});

test("native analyst-input sizing subtracts the selected completion transport envelope", async () => {
    const { agentInputByteLength } = await import(
        "@convex/integrations/modelInput"
    );
    const prompt = JSON.stringify({
        conversationInstructions: { messages: [{ text: "évidence" }] },
    });
    const input = {
        instructions: "transport-envelope-fixture",
        operations: {},
        prompt,
        nativeConversation: true,
        completionTransport: "native_tool" as const,
        nativeRoute: {
            ...nativePiFixtureRoute,
            profileKey: "fixture:transport",
        },
    };
    // Independent UTF-8 example: quoted snapshot 74 bytes (minus its 2 outer
    // quotes), quoted "évidence" 11 bytes, quoted native completion envelope 123.
    // The 1000-byte measured baseline therefore becomes 1000 + 72 + 11 - 123.
    expect(await agentInputByteLength(input, async () => 1000)).toBe(960);
});
