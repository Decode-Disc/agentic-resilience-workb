import {
    savedMaterialBinding,
    supportsScopedDocumentaryExamination,
} from "@convex/domain/savedMaterialOperations";
import { sourcesDefinition } from "@convex/domain/sourcesAgent";
import { qualificationSubmissionInput } from "@convex/domain/sourcesContracts";
import { getAgentAuthority } from "@convex/execution/agentAuthorityCatalog";
import {
    getAgentDefinition,
    getNativeOperation,
} from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import { piInputProfileKey } from "@convex/integrations/modelInput";
import {
    modelConfigurationKey,
    recommendedReasoningEffort,
} from "@convex/integrations/modelRouting";
import { prepareNativeProfiles } from "@convex/integrations/piModelProfiles";
import { SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS } from "@convex/resourcePolicy";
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

test("the offered Sources tool states its existing contribution capacity before submission", () => {
    const tool =
        agentToolSchemas(sourcesDefinition).submit_documentary_qualification;
    expect(tool?.description).toMatch(
        new RegExp(
            `1[–-]${SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS}\\b.*contributions or corrections`,
        ),
    );
    expect(tool?.description).toMatch(
        new RegExp(
            `at most ${SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS} contributions.*resulting qualification`,
        ),
    );
});

test("Sources v11 matches acquire_document and qualification guidance to runtime acceptance while preserving v10", () => {
    expect(sourcesDefinition.version).toBe(11);
    expect(getNativeOperation("acquire_document")).toBe(
        sourcesDefinition.operations.acquire_document,
    );
    const v11AcquireDescription =
        agentToolSchemas(sourcesDefinition).acquire_document?.description;
    expect(v11AcquireDescription).toContain(
        "issued acquisition, refresh, or observed destination reference",
    );
    expect(v11AcquireDescription).not.toContain(
        "exact URL from the active analyst",
    );

    const v10 = getAgentDefinition("sources_v1", 10);
    expect(agentToolSchemas(v10).acquire_document?.description).toContain(
        "exact URL from the active analyst",
    );

    for (const snapshot of [
        undefined,
        { activeWork: { qualificationInputVersion: "observed_v1" } },
    ]) {
        const observedTool = agentToolSchemas(
            sourcesDefinition,
            snapshot,
        ).submit_documentary_qualification;
        assert(observedTool?.inputValidator.kind === "object");
        expect(observedTool.inputValidator.fields).not.toHaveProperty(
            "expectedTaskId",
        );
        expect(observedTool.description).toContain(
            "Omit expectedTaskId and expectedVersion; the harness binds versions",
        );
    }

    const unmarkedTool = agentToolSchemas(sourcesDefinition, {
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
    expect(unmarkedTool.description).toContain(
        "Supply expectedTaskId as the observed task ID or null for the first qualification; supply the observed expectedVersion when correcting a contribution and omit it when adding one",
    );
    expect(unmarkedTool.description).not.toContain("The harness binds");

    expect(sourcesDefinition.instructions).toContain(
        "follow the version-field contract exposed by submit_documentary_qualification",
    );
    expect(sourcesDefinition.instructions).not.toContain(
        "The harness binds qualification and contribution versions",
    );
    expect(
        sourcesDefinition.operationDiagnostic?.(
            "qualification_version_conflict",
        ),
    ).toContain(
        "following the version-field contract exposed by submit_documentary_qualification",
    );
    expect(
        sourcesDefinition.operationDiagnostic?.(
            "qualification_version_conflict",
        ),
    ).not.toContain("do not supply bookkeeping fields");

    expect(v10.instructions).toContain(
        "The harness binds qualification and contribution versions",
    );
    expect(
        v10.operationDiagnostic?.("qualification_version_conflict"),
    ).toContain("do not supply bookkeeping fields");

    expect(savedMaterialBinding("sources_v1", 11)).toBe("referenced");
    expect(supportsScopedDocumentaryExamination("sources_v1", 11)).toBe(true);
    expect(getAgentAuthority("sources_v1", 11).completionTransport).toBe(
        "native_tool",
    );
});

test("prepareNativeProfiles covers both observed_v1 and unmarked Sources qualification variants for v10 and v11", async () => {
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

    for (const version of [10, 11] as const) {
        const definition = getAgentDefinition("sources_v1", version);
        for (const snapshot of [
            { activeWork: { qualificationInputVersion: "observed_v1" } },
            { activeWork: {} },
        ]) {
            const key = await piInputProfileKey({
                instructions: definition.instructions,
                operations: agentToolSchemas(definition, snapshot),
                prompt: "",
                definitionVersion: definition.version,
                nativeConversation: definition.nativeConversation,
                contextRendering: definition.contextRendering,
                completionTransport: definition.completionTransport,
                nativeRoute,
            });
            expect(keySet.has(key), `sources_v1 v${version}`).toBe(true);
        }
    }
}, 120000);
