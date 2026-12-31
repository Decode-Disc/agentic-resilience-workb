import { sourcesDefinition } from "@convex/domain/sourcesAgent";
import { qualificationSubmissionInput } from "@convex/domain/sourcesContracts";
import { getAgentAuthority } from "@convex/execution/agentAuthorityCatalog";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import {
    agentOperationInputSchema,
    piInputProfileKey,
} from "@convex/integrations/modelInput";
import {
    modelConfigurationKey,
    recommendedReasoningEffort,
} from "@convex/integrations/modelRouting";
import { piToolMetadata } from "@convex/integrations/piModelAdapter";
import { prepareNativeProfiles } from "@convex/integrations/piModelProfiles";
import {
    SOURCES_MAX_EVIDENCE_REFERENCES,
    SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS,
} from "@convex/resourcePolicy";
import type { Tool } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { assert, expect, test, vi } from "vitest";
import { fixtureModelDescriptor } from "@/__tests__/setup/model-configuration";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

test("Sources qualification tools expose semantic changes while canonical operations retain version guards", () => {
    const tool =
        agentToolSchemas(sourcesDefinition).submit_documentary_qualification;
    assert(tool?.inputValidator.kind === "object");
    expect(tool.inputValidator.fields).not.toHaveProperty("expectedTaskId");
    const changes = tool.inputValidator.fields.changes;
    assert(changes?.kind === "array" && changes.element.kind === "object");
    expect(changes.element.fields).not.toHaveProperty("expectedVersion");
    expect(changes.element.fields).toHaveProperty("contributionId");
    expect(qualificationSubmissionInput.fields).toHaveProperty(
        "expectedTaskId",
    );
    expect(
        qualificationSubmissionInput.fields.changes.element.fields,
    ).toHaveProperty("expectedVersion");
});

test("Sources selects the retained model contract from the admitted snapshot and rejects unknown formats", () => {
    const old = agentToolSchemas(sourcesDefinition, { activeWork: {} });
    expect(old.submit_documentary_qualification?.inputValidator).toBe(
        qualificationSubmissionInput,
    );
    const current = agentToolSchemas(sourcesDefinition, {
        contextRendering: "separated_v1",
        domain: { activeWork: { qualificationInputVersion: "observed_v1" } },
    }).submit_documentary_qualification;
    assert(current?.inputValidator.kind === "object");
    expect(current.inputValidator.fields).not.toHaveProperty("expectedTaskId");
    expect(() =>
        agentToolSchemas(sourcesDefinition, {
            activeWork: { qualificationInputVersion: "unrecognized" },
        }),
    ).toThrow(/qualification_input_version_unavailable/);
});

test("the offered Sources tool states the submission limit it enforces where contributions are chosen, and how to add more", async () => {
    for (const snapshot of [
        undefined,
        { activeWork: { qualificationInputVersion: "observed_v1" } },
        { activeWork: {} },
    ]) {
        const tool = agentToolSchemas(
            sourcesDefinition,
            snapshot,
        ).submit_documentary_qualification;
        assert(tool);
        const { properties } = (await agentOperationInputSchema(tool)
            .jsonSchema) as {
            properties: { changes: { description: string; maxItems: number } };
        };
        const { description, maxItems } = properties.changes;
        expect(description.match(/\d+/g)).toEqual([String(maxItems)]);
        expect(description).toMatch(/refused whole/);
        expect(description).toMatch(/later turn/);
        expect(tool.description).toMatch(
            /second one for the same document in that turn is refused/,
        );
    }
});

test("Sources matches acquire_document and qualification guidance to runtime acceptance", async () => {
    const v11 = getAgentDefinition("sources_v1");
    expect(v11.operations.acquire_document).toBeDefined();
    const v11AcquireDescription =
        agentToolSchemas(v11).acquire_document?.description;
    expect(v11AcquireDescription).toContain(
        "issued acquisition, refresh, or observed destination reference",
    );
    expect(v11AcquireDescription).not.toContain(
        "exact URL from the active analyst",
    );

    for (const snapshot of [
        undefined,
        { activeWork: { qualificationInputVersion: "observed_v1" } },
    ]) {
        const observedTool = agentToolSchemas(
            v11,
            snapshot,
        ).submit_documentary_qualification;
        assert(observedTool?.inputValidator.kind === "object");
        expect(observedTool.inputValidator.fields).not.toHaveProperty(
            "expectedTaskId",
        );
        expect(observedTool.description).toContain(
            "The harness binds versions from this invocation's observed qualification",
        );
    }

    const unmarkedTool = agentToolSchemas(v11, {
        activeWork: {},
    }).submit_documentary_qualification;
    assert(unmarkedTool?.inputValidator.kind === "object");
    expect(unmarkedTool.inputValidator.fields).toHaveProperty("expectedTaskId");
    const unmarkedChanges = unmarkedTool.inputValidator.fields.changes;
    assert(
        unmarkedChanges?.kind === "array" &&
            unmarkedChanges.element.kind === "object",
    );
    expect(unmarkedChanges.element.fields).toHaveProperty("expectedVersion");
    expect(unmarkedTool.description).not.toContain("expectedTaskId");
    expect(unmarkedTool.description).not.toContain("The harness binds");
    expect(
        await agentOperationInputSchema(unmarkedTool).jsonSchema,
    ).toMatchObject({
        properties: {
            expectedTaskId: {
                description: expect.stringContaining(
                    "or null for its first qualification",
                ),
            },
            changes: {
                items: {
                    properties: {
                        expectedVersion: {
                            description: expect.stringContaining(
                                "omit when adding a contribution",
                            ),
                        },
                    },
                },
            },
        },
    });

    expect(v11.instructions).toContain(
        "follow the version-field contract exposed by submit_documentary_qualification",
    );
    expect(v11.instructions).not.toContain(
        "The harness binds qualification and contribution versions",
    );
    expect(
        v11.operationDiagnostic?.("qualification_version_conflict"),
    ).toContain(
        "following the version-field contract exposed by submit_documentary_qualification",
    );
    expect(
        v11.operationDiagnostic?.("qualification_version_conflict"),
    ).not.toContain("do not supply bookkeeping fields");

    expect(getAgentAuthority("sources_v1").completionTransport).toBe(
        "native_tool",
    );
});

test("prepareNativeProfiles covers both observed_v1 and unmarked Sources qualification variants", async () => {
    vi.stubGlobal("fetch", () => {
        throw new Error("Profile preparation forbids network access");
    });
    const profiles = await prepareNativeProfiles(
        nativePiFixtureRoute,
        fixtureModelDescriptor,
    );
    const keySet = new Set(profiles.map((profile) => profile.key));
    const nativeRoute = {
        ...nativePiFixtureRoute,
        descriptor: fixtureModelDescriptor,
        profileKey: modelConfigurationKey(fixtureModelDescriptor),
        reasoningEffort: recommendedReasoningEffort(fixtureModelDescriptor),
    };

    const definition = getAgentDefinition("sources_v1");
    for (const snapshot of [
        { activeWork: { qualificationInputVersion: "observed_v1" } },
        { activeWork: {} },
    ]) {
        const key = await piInputProfileKey({
            instructions: definition.instructions,
            operations: agentToolSchemas(definition, snapshot),
            prompt: "",
            nativeConversation: definition.nativeConversation,
            contextRendering: definition.contextRendering,
            completionTransport: definition.completionTransport,
            nativeRoute,
        });
        expect(keySet.has(key), "current sources_v1").toBe(true);
    }
}, 120000);

test("Sources qualification tool schema declares minItems and maxItems on changes while keeping Convex IDs", async () => {
    const sampleChange = {
        contribution: {
            needIds: ["common-context"],
            statement: "The company sells workflow software.",
            period: "FY2025",
            modality: "description",
            attribution: "10-K filing",
            kind: "asserted_fact",
            evidence: [
                {
                    readRequestId: "request-id-1",
                    passageOrder: 0,
                },
            ],
        },
    };
    const snapshots: {
        variant: "observed_v1" | "unmarked";
        snapshot: { activeWork: Record<string, unknown> };
        baseArgs: Record<string, string | null>;
        expectedIdFields: string[];
    }[] = [
        {
            variant: "observed_v1",
            snapshot: {
                activeWork: { qualificationInputVersion: "observed_v1" },
            },
            baseArgs: {
                sourceId: "source-id-1",
                captureId: "capture-id-1",
            },
            expectedIdFields: ["sourceId", "captureId"],
        },
        {
            variant: "unmarked",
            snapshot: { activeWork: {} },
            baseArgs: {
                sourceId: "source-id-1",
                captureId: "capture-id-1",
                expectedTaskId: null,
            },
            expectedIdFields: ["sourceId", "captureId", "expectedTaskId"],
        },
    ];

    for (const entry of snapshots) {
        const tool = agentToolSchemas(
            sourcesDefinition,
            entry.snapshot,
        ).submit_documentary_qualification;
        assert(tool, `Missing tool schema for ${entry.variant}`);
        const jsonSchema = await agentOperationInputSchema(tool).jsonSchema;
        expect(jsonSchema).toMatchObject({
            properties: {
                changes: {
                    type: "array",
                    minItems: 1,
                    maxItems: SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS,
                },
            },
        });
        const properties = jsonSchema.properties as Record<
            string,
            Record<string, unknown>
        >;
        for (const field of entry.expectedIdFields)
            expect(properties[field]).toBeDefined();
        expect(properties.sourceId).toMatchObject({
            type: "string",
            description: expect.stringContaining("Id<sources>"),
        });
        expect(properties.captureId).toMatchObject({
            type: "string",
            description: expect.stringContaining("Id<sourceCaptures>"),
        });
        if (entry.variant === "unmarked") {
            expect(properties.expectedTaskId).toMatchObject({
                anyOf: expect.arrayContaining([
                    expect.objectContaining({
                        type: "string",
                        description:
                            expect.stringContaining("Id<aiTaskResults>"),
                    }),
                    { type: "null" },
                ]),
            });
        }

        const metadata = await piToolMetadata(
            "submit_documentary_qualification",
            tool,
        );
        const piTool: Tool = {
            name: metadata.name,
            description: metadata.description,
            parameters: await metadata.parameters,
        };
        expect(piTool.description).not.toContain("contributionId");
        expect(piTool.parameters).toMatchObject({
            properties: {
                changes: {
                    items: {
                        properties: {
                            contributionId: {
                                description: expect.stringContaining(
                                    "Omit for a new contribution",
                                ),
                            },
                        },
                    },
                },
            },
        });
        const callForCount = (count: number) => ({
            type: "toolCall" as const,
            id: `call-${entry.variant}-${count}`,
            name: "submit_documentary_qualification",
            arguments: {
                ...entry.baseArgs,
                changes: Array.from({ length: count }, () => sampleChange),
            },
        });
        expect(() => validateToolArguments(piTool, callForCount(0))).toThrow(
            /changes:/,
        );
        expect(() =>
            validateToolArguments(
                piTool,
                callForCount(SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS + 1),
            ),
        ).toThrow(/changes:/);
        expect(
            validateToolArguments(piTool, callForCount(1)).changes,
        ).toHaveLength(1);
        expect(
            validateToolArguments(
                piTool,
                callForCount(SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS),
            ).changes,
        ).toHaveLength(SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS);
    }
});

test("Sources tool schemas bound evidence selections to the documented domain capacity", async () => {
    const selections = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
            readRequestId: `request-id-${index}`,
            passageOrder: index,
        }));

    const qualificationSnapshots = [
        { activeWork: { qualificationInputVersion: "observed_v1" } },
        { activeWork: {} },
    ];
    for (const snapshot of qualificationSnapshots) {
        const tool = agentToolSchemas(
            sourcesDefinition,
            snapshot,
        ).submit_documentary_qualification;
        assert(
            tool,
            `Missing qualification tool for ${JSON.stringify(snapshot)}`,
        );
        const jsonSchema = await agentOperationInputSchema(tool).jsonSchema;
        expect(jsonSchema).toMatchObject({
            properties: {
                changes: {
                    items: {
                        properties: {
                            contribution: {
                                properties: {
                                    evidence: {
                                        type: "array",
                                        minItems: 1,
                                        maxItems:
                                            SOURCES_MAX_EVIDENCE_REFERENCES,
                                        items: {
                                            properties: {
                                                readRequestId: {
                                                    type: "string",
                                                    description:
                                                        expect.stringContaining(
                                                            "Id<agentOperationRequests>",
                                                        ),
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
    }

    const [observedSnapshot] = qualificationSnapshots;
    assert(observedSnapshot, "Missing observed_v1 qualification snapshot");
    const qualification = agentToolSchemas(
        sourcesDefinition,
        observedSnapshot,
    ).submit_documentary_qualification;
    assert(qualification);
    const qualificationMetadata = await piToolMetadata(
        "submit_documentary_qualification",
        qualification,
    );
    const qualificationTool: Tool = {
        name: qualificationMetadata.name,
        description: qualificationMetadata.description,
        parameters: await qualificationMetadata.parameters,
    };
    const qualificationCall = (count: number) => ({
        type: "toolCall" as const,
        id: `qualification-evidence-${count}`,
        name: "submit_documentary_qualification",
        arguments: {
            sourceId: "source-id-1",
            captureId: "capture-id-1",
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: "The company sells workflow software.",
                        period: "FY2025",
                        modality: "description",
                        attribution: "10-K filing",
                        kind: "asserted_fact",
                        evidence: selections(count),
                    },
                },
            ],
        },
    });
    expect(() =>
        validateToolArguments(qualificationTool, qualificationCall(0)),
    ).toThrow(/evidence:/);
    expect(() =>
        validateToolArguments(
            qualificationTool,
            qualificationCall(SOURCES_MAX_EVIDENCE_REFERENCES + 1),
        ),
    ).toThrow(/evidence:/);
    expect(
        validateToolArguments(qualificationTool, qualificationCall(1))
            .changes[0]?.contribution.evidence,
    ).toHaveLength(1);
    expect(
        validateToolArguments(
            qualificationTool,
            qualificationCall(SOURCES_MAX_EVIDENCE_REFERENCES),
        ).changes[0]?.contribution.evidence,
    ).toHaveLength(SOURCES_MAX_EVIDENCE_REFERENCES);

    const check = agentToolSchemas(sourcesDefinition).request_documentary_check;
    assert(check, "Missing documentary check tool");
    const checkSchema = await agentOperationInputSchema(check).jsonSchema;
    expect(checkSchema).toMatchObject({
        properties: {
            sourceId: {
                type: "string",
                description: expect.stringContaining("Id<sources>"),
            },
            evidence: {
                type: "array",
                minItems: 1,
                maxItems: SOURCES_MAX_EVIDENCE_REFERENCES,
                items: {
                    properties: {
                        readRequestId: {
                            type: "string",
                            description: expect.stringContaining(
                                "Id<agentOperationRequests>",
                            ),
                        },
                    },
                },
            },
        },
    });
    const checkMetadata = await piToolMetadata(
        "request_documentary_check",
        check,
    );
    const checkTool: Tool = {
        name: checkMetadata.name,
        description: checkMetadata.description,
        parameters: await checkMetadata.parameters,
    };
    const checkCall = (count: number) => ({
        type: "toolCall" as const,
        id: `check-evidence-${count}`,
        name: "request_documentary_check",
        arguments: {
            needId: "common-context",
            sourceId: "source-id-1",
            proposition: "The company sells workflow software.",
            evidence: selections(count),
        },
    });
    expect(() => validateToolArguments(checkTool, checkCall(0))).toThrow(
        /evidence:/,
    );
    expect(() =>
        validateToolArguments(
            checkTool,
            checkCall(SOURCES_MAX_EVIDENCE_REFERENCES + 1),
        ),
    ).toThrow(/evidence:/);
    expect(
        validateToolArguments(checkTool, checkCall(1)).evidence,
    ).toHaveLength(1);
    expect(
        validateToolArguments(
            checkTool,
            checkCall(SOURCES_MAX_EVIDENCE_REFERENCES),
        ).evidence,
    ).toHaveLength(SOURCES_MAX_EVIDENCE_REFERENCES);
});
