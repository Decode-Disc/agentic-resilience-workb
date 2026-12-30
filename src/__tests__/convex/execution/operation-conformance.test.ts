import { internal } from "@convex/_generated/api";
import { initializeSources } from "@convex/domain/sources";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import {
    bindAgentDefinition,
    registeredAgentDefinitions,
} from "@convex/execution/agentCatalog";
import type {
    AgentDefinition,
    AgentScope,
} from "@convex/execution/agentDefinition";
import {
    agentMethodInstructions,
    agentToolSchemas,
    analystWritingInstructions,
    separatedContextInstructions,
} from "@convex/execution/agentDefinition";
import { commonOperations } from "@convex/execution/commonOperations";
import { validateOperationExecutionResult } from "@convex/execution/executionProtocol";
import { operationResultSchema } from "@convex/execution/operationResults";
import { undecidedToolParameters } from "@convex/execution/toolParameterGuidance";
import { readFramingCitationPolicy } from "@convex/framingCitationPolicy";
import { convexToZod } from "convex-helpers/server/zod4";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedHistoryMission } from "@/__tests__/setup/execution-history";
import {
    beginFixtureInvocation,
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";
import { workbenchAdmissionInput } from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function fixture(binding: AgentDefinition) {
    if (binding.executionScope === "conversation") {
        const f = await seedHistoryMission();
        await f.t.run((ctx) => ctx.db.patch(f.runId, { startMode: "framed" }));
        const scope = { kind: binding.id } as AgentScope;
        const initial = binding.initialState(scope);
        await f.t.run((ctx) =>
            ctx.db.patch(f.missionId, {
                definitionId: binding.id,
                definitionVersion: binding.version,
                scope,
                state: initial.state,
                obligations: initial.obligations,
            }),
        );
        if (binding.id === "workbench_v1")
            await f.t.run(async (ctx) => {
                const mission = await ctx.db.get(f.missionId);
                assert(mission?.conversationTurnId);
                await ctx.db.patch(mission.conversationTurnId, {
                    framingCitationPolicy: await readFramingCitationPolicy(ctx),
                });
            });
        return { ...f, generation: 1 };
    }
    const f = await seedInspectedEvidence();
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    await f.t.run((ctx) =>
        ctx.db.patch(f.invitationId, { slotKey: "analyst-4" }),
    );
    const contextId = await f.t.mutation(
        internal.runWorkspace.openBrowserTestContext,
        {
            slotKey: "analyst-4",
            contextKey: "operation-conformance",
            durationMs: 60_000,
        },
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            purpose: "browser_test",
            browserTestContextId: contextId,
        }),
    );
    let sourcesPreparationId:
        | import("@convex/_generated/dataModel").Id<"sourceSelectionProposalRebuilds">
        | undefined;
    if (binding.id === "sources_v1")
        sourcesPreparationId = await f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            if (!run?.sourcePreparationId)
                throw new Error("Missing preparation");
            await ctx.db.patch(f.runId, {
                sourcesProtocol: "sources_mission_v1",
                lifecycleState: "discovering_sources",
            });
            await ctx.db.patch(f.corpusRevisionId, { status: "draft" });
            await ctx.db.patch(run.sourcePreparationId, {
                status: "started",
                executionGeneration: 4,
                deadlineAt: Date.now() + 60_000,
                leaseExpiresAt: Date.now() + 60_000,
            });
            await initializeSources(ctx, run.sourcePreparationId, {
                version: 1,
                maxNeeds: 12,
                initialSearches: 4,
                complementSearches: 3,
                acquisitions: 10,
                controls: 20,
            });
            return run.sourcePreparationId;
        });
    const scope: AgentScope =
        binding.id === "sources_v1" && sourcesPreparationId
            ? { kind: "sources_v1", preparationId: sourcesPreparationId }
            : binding.id === "saved_material_inspection_v1"
              ? { kind: binding.id, corpusRevisionId: f.corpusRevisionId }
              : { kind: "execution_validation_v1", values: [3, 7] };
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        expectedGeneration: 4,
        definitionId: binding.id,
        scope,
        requestKey: "conformance",
    });
    await f.t.run((ctx) =>
        ctx.db.patch(missionId, { definitionVersion: binding.version }),
    );
    return { ...f, missionId, generation: 4 };
}

test.each(
    registeredAgentDefinitions().map((binding) => ({
        name: `${binding.id}@${binding.version}`,
        binding,
    })),
)("$name obeys shared refusal, replay, capacity and authority", async ({
    binding,
}) => {
    for (const [name, operation] of Object.entries(commonOperations))
        expect(binding.operations[name]).toBe(operation);
    const f = await fixture(binding);
    const piLease = await claimFixturePiLease(f.t, f.missionId, f.generation);
    const stateRequestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: f.generation,
            cause: "common-state-conformance",
            input: { kind: "consult_run_state" },
        },
    );
    const stateResult = await dispatchFixtureOperation(f.t, {
        requestId: stateRequestId,
        expectedGeneration: f.generation,
        piLease,
    });
    assert(stateResult.kind === "success");
    const state = JSON.parse(stateResult.valueJson);
    expect(state.research).toMatchObject({
        executionGeneration: expect.any(Number),
        actions: {
            resume: { applicable: expect.any(Boolean) },
            usePrepared: { applicable: expect.any(Boolean) },
        },
        approvals: { pending: expect.any(Array), grants: expect.any(Array) },
    });
    expect(state.research).not.toHaveProperty("passages");
    expect(stateResult.valueJson).not.toMatch(
        /protectedDiagnostic|providerException|hiddenReasoning|passageBody/,
    );
    const enqueue = (cursor?: string) =>
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: f.generation,
            cause: "conformance",
            input: { kind: "consult_mission_state", cursor },
        });
    const initialProgress = (await f.t.run((ctx) => ctx.db.get(f.missionId)))
        ?.progressKeys;
    const begun = await beginFixtureInvocation(f.t, {
        piLease,
        missionId: f.missionId,
        expectedGeneration: f.generation,
        taskKey: "conformance-unknown",
        provenance: "simulation",
        ...(binding.nativeConversation
            ? {
                  nativeInput: await workbenchAdmissionInput(
                      f.t,
                      f.missionId,
                      f.generation,
                  ),
              }
            : {}),
    });
    assert(begun.kind === "ready");
    const invalid = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: f.generation,
        response: {
            kind: "operations",
            requests: [
                { callId: "invalid", name: "not_registered", inputJson: "{}" },
            ],
        },
    });
    const invalidId = invalid.requestIds[0];
    assert(invalidId);
    expect(await f.t.run((ctx) => ctx.db.get(invalidId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "invalid_operation_input" },
    });
    expect(
        await dispatchFixtureOperation(f.t, {
            piLease,
            requestId: invalidId,
            expectedGeneration: f.generation,
        }),
    ).toEqual({ kind: "refused", code: "invalid_operation_input" });
    const requestId = await enqueue("history:invalid");
    const dispatch = (id: typeof requestId) =>
        dispatchFixtureOperation(f.t, {
            piLease,
            requestId: id,
            expectedGeneration: f.generation,
        });
    const refused = await dispatch(requestId);
    expect(refused).toEqual({
        kind: "refused",
        code: "history_cursor_invalid",
    });
    expect(
        await f.t.mutation(internal.execution.operations.recordResult, {
            requestId,
            expectedGeneration: f.generation,
            outcome: refused,
        }),
    ).toEqual(refused);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.missionId)))?.progressKeys,
    ).toEqual(initialProgress);
    const validId = await enqueue();
    const success = await dispatch(validId);
    assert(success.kind === "success");
    const retained = await f.t.run((ctx) => ctx.db.get(validId));
    assert(retained?.historyRead);
    const count = (await f.t.run((ctx) => ctx.db.get(f.missionId)))
        ?.progressKeys.length;
    expect(await dispatch(validId)).toEqual(success);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.missionId)))?.progressKeys,
    ).toHaveLength(count ?? -1);
    const domainOperation = Object.values(binding.operations).find(
        (operation) =>
            operation !== commonOperations.consult_mission_state &&
            operation !== commonOperations.consult_conversation &&
            operation !== commonOperations.consult_run_state,
    );
    assert(domainOperation);
    expect(() =>
        validateOperationExecutionResult(
            domainOperation,
            { outcome: success, historyRead: retained.historyRead },
            "domain_operation",
        ),
    ).toThrow("operation_contract_invalid");
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, {
            progressKeys: Array.from(
                { length: 256 },
                (_, i) => `existing:${i}`,
            ),
        }),
    );
    const capacityId = await enqueue();
    expect((await dispatch(capacityId)).kind).toBe("success");
    expect(await f.t.run((ctx) => ctx.db.get(capacityId))).toMatchObject({
        adoptionRefusalCode: "context_capacity",
    });
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.missionId, {
            status: "ready",
            blockCode: undefined,
        });
        await ctx.db.patch(f.visitorId, { status: "revoked" });
    });
    expect(await dispatch(validId)).toEqual({
        kind: "refused",
        code: "not_authorized",
    });
});

test("every tool parameter offered to the model is described or explicitly evident", () => {
    const undecided = registeredAgentDefinitions().flatMap((definition) =>
        (definition.nativeToolSets?.(definition.operations) ?? [undefined])
            .flatMap((variant) =>
                Object.entries(
                    agentToolSchemas(definition, undefined, variant),
                ),
            )
            .flatMap(([name, tool]) =>
                undecidedToolParameters(
                    tool.inputZodSchema ?? convexToZod(tool.inputValidator),
                ).map((path) => `${definition.id} ${name} ${path}`),
            ),
    );
    expect([...new Set(undecided)]).toEqual([]);
});

type ResultSchema = {
    type?: string;
    anyOf?: ResultSchema[];
    items?: ResultSchema;
    properties?: Record<string, ResultSchema>;
    additionalProperties?: boolean | ResultSchema;
};

/** Paths of the lists a tool result can hold without a `<name>Total` beside them. */
function listsWithoutTotal(root: ResultSchema, name: string): string[] {
    const found = new Set<string>();
    const visit = (schema: ResultSchema, path: string) => {
        for (const member of schema.anyOf ?? []) visit(member, path);
        if (schema.items) visit(schema.items, `${path}[]`);
        if (typeof schema.additionalProperties === "object")
            visit(schema.additionalProperties, `${path}{}`);
        const properties = schema.properties ?? {};
        for (const [field, child] of Object.entries(properties)) {
            const isList = [child, ...(child.anyOf ?? [])].some(
                ({ type }) => type === "array",
            );
            if (isList && !(`${field}Total` in properties))
                found.add(`${path}.${field}`);
            visit(child, `${path}.${field}`);
        }
    };
    visit(root, name);
    return [...found];
}

const dateEvidence = (document: string) =>
    ["event", "filing", "publication"].map(
        (date) => `${document}.dates.${date}.evidence`,
    );

/** Lists without a `<name>Total`, grouped by the reason an agent cannot be misled about their number. */
const listsAllowedWithoutTotal: Record<string, string[]> = {
    "One page of a longer list: its length would be a false total, and the result carries a cursor or says it is partial.":
        [
            "consult_conversation.entries",
            "consult_mission_state.history.entries",
            "read_in_context.indexedPassages",
            "search_available_material.passages",
        ],
    "Links kept from one page up to a fixed limit: their number says nothing about the page.":
        ["read_in_context.observedDestinations"],
    "The true total is stated beside the list under another name.": [
        "adjust_framing.undatedResultsNotOpened.results",
        "consult_prepared_material.unreturnedContributions",
        "discover_sources_for_need.documents",
    ],
    "Detail of a single row, which no reply counts.": [
        ...dateEvidence("acquire_document.document"),
        ...dateEvidence("discover_sources_for_need.documents[]"),
        ...dateEvidence("read_in_context.document"),
        ...dateEvidence("search_available_material.document"),
        "consult_prepared_material.controlledDocuments[].contributions[].checkRestrictions",
        "consult_prepared_material.controlledDocuments[].contributions[].evidence",
        "consult_prepared_material.controlledDocuments[].contributions[].needIds",
        "consult_prepared_material.controlledDocuments[].contributions[].restrictions",
        "consult_prepared_material.controlledDocuments[].contributions[].restrictions[].needIds",
        "consult_prepared_material.controlledDocuments[].examination.recordedUses",
        "consult_prepared_material.controlledDocuments[].limitations",
        "read_in_context.examination.qualification.contributions[].restrictions",
        "read_in_context.examination.qualification.contributions[].restrictions[].needIndexes",
        "read_in_context.indexedPassages[].headingPath",
        "search_available_material.passages[].headingPath",
    ],
    "Column order or values aligned with it, not a collection.": [
        "read_in_context.examination.qualification.contributions[].usesByNeed",
        "read_in_context.examination.qualification.needOrder",
        "read_in_context.examination.qualification.useOrder",
        "request_documentary_check.effectiveContributions[].usesByNeed",
        "request_documentary_check.needOrder",
        "submit_documentary_qualification.effectiveContributions[].usesByNeed",
        "submit_documentary_qualification.needOrder",
    ],
    "Contributions of one document returned to the Source researcher; its state counts them across documents.":
        [
            "read_in_context.examination.qualification.contributions",
            "request_documentary_check.effectiveContributions",
            "submit_documentary_qualification.effectiveContributions",
        ],
    "Receipt of the references the same call has just written.": [
        "adjust_framing.publicCitations.candidates",
        "adjust_framing.publicCitations.candidates[].references",
        "adjust_framing.publicCitations.conditions",
        "adjust_framing.publicCitations.conditions[].references",
        "adjust_framing.publicCitations.event",
        "adjust_framing.undatedResultsNotOpened.setAsideReferences",
    ],
    "Candidate web pages, not dossier material.": [
        "search_public_context.searchResults",
    ],
};

test("every list a tool returns to an agent states its total or is declared with a reason", () => {
    const missing = registeredAgentDefinitions().flatMap((definition) =>
        Object.entries(definition.operations)
            .filter(([, operation]) => !operation.systemOnly)
            .flatMap(([name, operation]) =>
                listsWithoutTotal(
                    operationResultSchema(operation.resultValidator),
                    name,
                ),
            ),
    );
    // For a new list, return a `<name>Total` computed by code before any paging. Declare it above only
    // when its number cannot mislead. A declaration whose list is gone or now has a total must be removed.
    expect([...new Set(missing)].sort()).toEqual(
        Object.values(listsAllowedWithoutTotal).flat().sort(),
    );
});

test("registration rejects a definition overriding common operations", () => {
    const definition = registeredAgentDefinitions()[0];
    assert(definition);
    expect(() =>
        bindAgentDefinition({
            ...definition,
            operations: {
                consult_run_state: commonOperations.consult_run_state,
            },
        }),
    ).toThrow("operation_definition_conflict");
});

test("all current bindings install one autonomous recovery method and one rendering contract", () => {
    for (const definition of registeredAgentDefinitions()) {
        expect(
            definition.instructions.split(agentMethodInstructions),
        ).toHaveLength(2);
        expect(
            definition.instructions.split(separatedContextInstructions),
        ).toHaveLength(definition.contextRendering === "separated_v1" ? 2 : 1);
        expect(definition.compactionInstructions).toContain(
            "exact observation references",
        );
        expect(
            definition.operations.consult_mission_state?.inputValidator,
        ).toHaveProperty("fields.reference");
    }
});

test("every agent that writes for the analyst installs the shared writing rule and its reading place", () => {
    const technicalIds: string[] = [];
    for (const definition of registeredAgentDefinitions()) {
        if (definition.analystReading.kind === "read") {
            expect(
                definition.instructions.split(analystWritingInstructions),
            ).toHaveLength(2);
            expect(
                definition.instructions.split(definition.analystReading.where),
            ).toHaveLength(2);
        } else {
            technicalIds.push(definition.id);
            expect(
                definition.instructions.split(analystWritingInstructions),
            ).toHaveLength(1);
        }
    }
    expect(technicalIds.sort()).toEqual([
        "conversation_validation_v1",
        "execution_validation_v1",
        "saved_material_inspection_v1",
    ]);
});

test("current documentary definitions preserve native completion and referenced material", async () => {
    const { getAgentDefinition } = await import(
        "@convex/execution/agentCatalog"
    );
    const { SUBMIT_COMPLETION_TOOL, agentToolSchemas } = await import(
        "@convex/execution/agentDefinition"
    );
    // Sources and inspection use native completion, while Workbench publishes text.
    for (const id of [
        "sources_v1",
        "saved_material_inspection_v1",
        "conversation_validation_v1",
        "execution_validation_v1",
    ] as const)
        expect(getAgentDefinition(id).completionTransport).toBe("native_tool");
    const workbench = getAgentDefinition("workbench_v1");
    expect(workbench.completionTransport).toBeUndefined();
    expect(typeof workbench.textCompletion).toBe("function");

    // Reserved name collisions and contradictory capabilities are rejected without any allowlist bypass.
    const latestInspection = getAgentDefinition("saved_material_inspection_v1");
    expect(agentToolSchemas(latestInspection)).toHaveProperty(
        SUBMIT_COMPLETION_TOOL,
    );
    expect(() =>
        bindAgentDefinition({
            ...workbench,
            completionTransport: "native_tool",
        }),
    ).toThrow("definition_contract_invalid");
    expect(() =>
        bindAgentDefinition({
            ...latestInspection,
            operations: {
                [SUBMIT_COMPLETION_TOOL]: commonOperations.consult_run_state,
            },
        }),
    ).toThrow("operation_definition_conflict");
});

test("native completion cannot be bound to a native conversation", async () => {
    const { getAgentDefinition } = await import(
        "@convex/execution/agentCatalog"
    );
    expect(() =>
        bindAgentDefinition({
            ...getAgentDefinition("saved_material_inspection_v1"),
            executionScope: "conversation",
            conversationReply: () => "",
            nativeConversation: true,
        }),
    ).toThrow("definition_contract_invalid");
});

test("an explicitly pinned native-tool conversation refuses a historical backend", async () => {
    const { seedConversation } = await import(
        "@/__tests__/setup/agent-harness"
    );
    const f = await seedConversation(true);
    await f.client.mutation(
        (await import("@convex/_generated/api")).api.execution.conversations
            .submit,
        {
            runId: f.runId,
            requestKey: "pinned-native",
            text: "Inspect the current request",
            delivery: "queue",
        },
    );
    const turnId = await f.t.mutation(
        internal.execution.conversations.claimTurn,
        { runId: f.runId },
    );
    assert(turnId);
    await f.t.run(async (ctx) => {
        const turn = await ctx.db.get(turnId);
        assert(turn);
        await ctx.db.patch(turn.conversationId, {
            definitionId: "conversation_validation_v1",
            definitionVersion: currentVersions.conversation_validation_v1,
        });
    });
    await expect(
        f.t.mutation(internal.execution.missions.start, {
            runId: f.runId,
            conversationTurnId: turnId,
            definitionId: "conversation_validation_v1",
            scope: { kind: "conversation_validation_v1" },
            requestKey: "pinned-native-historical",
            expectedGeneration: 1,
            generationBackend: { id: "convex-agent", version: 2 },
        }),
    ).rejects.toThrow("generation_backend_unknown");
});
