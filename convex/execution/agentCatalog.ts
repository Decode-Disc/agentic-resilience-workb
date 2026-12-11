import type { Doc } from "@convex/_generated/dataModel";
import {
    conversationValidationV2Definition,
    conversationValidationV3Definition,
} from "@convex/domain/conversationValidation";
import {
    executionValidationV2Definition,
    executionValidationV3Definition,
} from "@convex/domain/executionValidationAgent";
import {
    documentaryInspectionDefinition,
    documentaryInspectionV5Definition,
    savedMaterialInspectionDefinition,
} from "@convex/domain/savedMaterialInspection";
import {
    sourcesDefinition,
    sourcesMethodControlDefinition,
    sourcesV4Definition,
    sourcesV5Definition,
    sourcesV7Definition,
    sourcesV9Definition,
    sourcesV10Definition,
} from "@convex/domain/sourcesAgent";
import {
    directedWorkbenchDefinition,
    workbenchDefinition,
    workbenchMethodControlDefinition,
    workbenchV6Definition,
    workbenchV7Definition,
    workbenchV9Definition,
    workbenchV10Definition,
    workbenchV11Definition,
    workbenchV14Definition,
    workbenchV15Definition,
    workbenchV16Definition,
    workbenchV17Definition,
    workbenchV18Definition,
    workbenchV19Definition,
    workbenchV20Definition,
    workbenchV21Definition,
} from "@convex/domain/workbenchAgent";
import { getFunctionName } from "convex/server";
import {
    currentVersions,
    getAgentAuthority,
    registeredAuthorityKeys,
} from "./agentAuthorityCatalog";
import {
    type AgentDefinition,
    agentMethodInstructions,
    SUBMIT_COMPLETION_TOOL,
    separatedContextInstructions,
} from "./agentDefinition";
import { readSkillOperation, skillCatalogue } from "./agentSkills";
import { commonOperations } from "./commonOperations";
import { executionError } from "./errors";
import type { AgentOperationDefinition } from "./executionProtocol";
import { operationResultSchema } from "./operationResults";

// Defer imported definition reads until module initialization has completed.
function definitions() {
    return {
        [sourcesDefinition.id]: sourcesDefinition,
        [workbenchV21Definition.id]: workbenchV21Definition,
        [conversationValidationV3Definition.id]:
            conversationValidationV3Definition,
        [executionValidationV3Definition.id]: executionValidationV3Definition,
        [documentaryInspectionV5Definition.id]:
            documentaryInspectionV5Definition,
    } satisfies Record<Doc<"agentMissions">["definitionId"], AgentDefinition>;
}

/** Reject incomplete or contradictory declarations before any callback is dispatched. */
export function assertOperationContract(
    name: string,
    operation: AgentOperationDefinition,
): void {
    if (
        !name ||
        !["read", "atomic_effect", "durable_effect", "delegation"].includes(
            operation.effectKind,
        ) ||
        (operation.scheduledAction !== undefined
            ? operation.effectKind !== "durable_effect" ||
              operation.execute !== undefined
            : typeof operation.execute !== "function") ||
        (operation.effectKind === "durable_effect" &&
            operation.scheduledAction !== undefined &&
            ((operation.scheduledRecovery !== undefined) !==
                (typeof operation.recoverScheduledResult === "function") ||
                (operation.scheduledRecovery === undefined &&
                    operation.unknownOutcome === undefined))) ||
        (operation.retryUnavailable !== undefined &&
            (typeof operation.retryUnavailable !== "function" ||
                operation.scheduledAction === undefined ||
                operation.scheduledRecovery !== undefined)) ||
        (operation.executeInTransaction !== undefined &&
            ((operation.effectKind !== "read" &&
                operation.effectKind !== "atomic_effect") ||
                typeof operation.executeInTransaction !== "function")) ||
        typeof operation.resultValidator?.safeParse !== "function" ||
        typeof operation.pin !== "function" ||
        typeof operation.identity !== "function" ||
        typeof operation.validateOutcome !== "function" ||
        !Number.isSafeInteger(operation.version) ||
        operation.version < 1 ||
        (operation.effectKind === "delegation") !==
            (typeof operation.childMission === "function")
    )
        throw executionError("operation_contract_invalid");
    if (operation.scheduledAction !== undefined) {
        try {
            getFunctionName(operation.scheduledAction);
        } catch {
            throw executionError("operation_contract_invalid");
        }
    }
    if (!closedResultObject(operationResultSchema(operation.resultValidator)))
        throw executionError("operation_contract_invalid");
}

function closedResultObject(schema: object): boolean {
    const value = schema as {
        type?: unknown;
        additionalProperties?: unknown;
        anyOf?: object[];
    };
    return value.anyOf
        ? value.anyOf.length > 0 && value.anyOf.every(closedResultObject)
        : value.type === "object" && value.additionalProperties === false;
}

/** Skill adoption is composed after all raw definitions have initialized. */
function definitionOperations(definition: AgentDefinition) {
    return definition.skills
        ? { ...definition.operations, read: readSkillOperation }
        : definition.operations;
}

/** Apply the same closed contract when validating or resolving a registered definition. */
export function bindAgentDefinition(
    definition: AgentDefinition,
): AgentDefinition {
    if (
        (definition.nativeConversation &&
            definition.executionScope !== "conversation") ||
        (definition.executionScope === "conversation" &&
            !definition.conversationReply) ||
        (definition.completionTransport === "native_tool" &&
            (!!definition.nativeConversation ||
                !!definition.textCompletion ||
                definition.completionValidator.kind !== "object"))
    )
        throw executionError("definition_contract_invalid");
    const admittedOperations = definitionOperations(definition);
    for (const [name, operation] of Object.entries(admittedOperations)) {
        assertOperationContract(name, operation);
        if (name in commonOperations || name === SUBMIT_COMPLETION_TOOL)
            throw executionError("operation_definition_conflict");
    }
    for (const [name, operation] of Object.entries(commonOperations)) {
        assertOperationContract(name, operation);
        if (name === SUBMIT_COMPLETION_TOOL)
            throw executionError("operation_definition_conflict");
    }
    return {
        ...definition,
        instructions: [
            agentMethodInstructions,
            ...(definition.contextRendering === "separated_v1"
                ? [separatedContextInstructions]
                : []),
            definition.instructions,
            ...(definition.skills && definition.skills.catalogue !== false
                ? [skillCatalogue(definition.skills)]
                : []),
        ].join("\n"),
        compactionInstructions: [
            "Preserve current objectives, active instructions, unresolved corrections and exact observation references. Distinguish authoritative state from historical proposals and untrusted evidence.",
            definition.compactionInstructions ?? "",
        ]
            .filter(Boolean)
            .join("\n"),
        operations: { ...admittedOperations, ...commonOperations },
    };
}

function supportedDefinitions(): readonly AgentDefinition[] {
    return [
        ...Object.values(definitions()),
        workbenchDefinition,
        directedWorkbenchDefinition,
        workbenchV6Definition,
        workbenchV7Definition,
        workbenchV9Definition,
        workbenchV10Definition,
        workbenchV11Definition,
        workbenchV14Definition,
        workbenchV16Definition,
        workbenchV17Definition,
        workbenchV18Definition,
        workbenchV19Definition,
        workbenchV20Definition,
        workbenchV15Definition,
        sourcesV4Definition,
        sourcesV5Definition,
        sourcesV7Definition,
        sourcesV9Definition,
        sourcesV10Definition,
        savedMaterialInspectionDefinition,
        documentaryInspectionDefinition,
        conversationValidationV2Definition,
        executionValidationV2Definition,
        workbenchMethodControlDefinition,
        sourcesMethodControlDefinition,
    ];
}

type AgentDefinitionSelection =
    | {
          kind: "new";
          definitionId: AgentDefinition["id"];
          comparisonVersion?: number;
      }
    | {
          kind: "conversation";
          definitionId: AgentDefinition["id"];
          conversation: Doc<"agentConversations">;
          comparisonVersion?: number;
      }
    | { kind: "mission"; mission: Doc<"agentMissions"> };

/** Admission keeps persisted definitions pinned and uses the named binding for new work. */
export function resolveAgentDefinition(
    selection: AgentDefinitionSelection,
): AgentDefinition {
    if (selection.kind === "mission") {
        const { definitionId, definitionVersion } = selection.mission;
        return getAgentDefinition(definitionId, definitionVersion);
    }
    const { definitionId, comparisonVersion } = selection;
    if (selection.kind === "conversation") {
        const conversation = selection.conversation;
        if (
            conversation.definitionId === undefined &&
            conversation.definitionVersion === undefined
        ) {
            const definition = getAgentDefinition(
                definitionId,
                comparisonVersion,
            );
            if (!definition.nativeConversation) return definition;
        }
        if (
            conversation.definitionId !== definitionId ||
            conversation.definitionVersion === undefined
        )
            throw executionError("definition_version_conflict");
        return getAgentDefinition(definitionId, conversation.definitionVersion);
    }
    return getAgentDefinition(definitionId, comparisonVersion);
}

/** Enumerates the exact versioned bindings accepted by runtime resolution. */
export function registeredAgentDefinitions(): readonly AgentDefinition[] {
    const supported = supportedDefinitions();
    const authority = registeredAuthorityKeys();
    if (
        supported.length !== authority.size ||
        supported.some(
            ({ id, version }) => !authority.delete(`${id}:${version}`),
        ) ||
        Object.values(definitions()).some(
            ({ id, version }) => currentVersions[id] !== version,
        )
    )
        throw executionError("definition_version_conflict");
    return supported.map(({ id, version }) => getAgentDefinition(id, version));
}

let nativeOperations: Map<string, AgentOperationDefinition> | undefined;

function registeredNativeOperations() {
    if (nativeOperations) return nativeOperations;
    const entries = new Map<string, AgentOperationDefinition>();
    const declarations = [
        ...Object.entries(commonOperations),
        ...supportedDefinitions().flatMap((definition) =>
            Object.entries(definitionOperations(definition)),
        ),
    ];
    for (const [name, operation] of declarations) {
        if (!operation.nativeAuthority) continue;
        assertOperationContract(name, operation);
        const existing = entries.get(name);
        if (existing && existing !== operation)
            throw executionError("operation_definition_conflict");
        entries.set(name, operation);
    }
    nativeOperations = entries;
    return entries;
}

/** Only missionless operations use the native catalogue. Missions resolve their pinned definition. */
export function getNativeOperation(name: string) {
    return registeredNativeOperations().get(name);
}

/** Resolves the static domain binding; routing and execution mechanics remain separate owners. */
export function getAgentDefinition(
    id: Doc<"agentMissions">["definitionId"],
    version?: number,
): AgentDefinition {
    const current = definitions();
    const selectedVersion = version ?? current[id].version;
    const definition = supportedDefinitions().find(
        (definition) =>
            definition.id === id && definition.version === selectedVersion,
    );
    if (!definition) throw executionError("definition_version_conflict");
    const authority = getAgentAuthority(definition.id, definition.version);
    if (
        authority.executionScope !== definition.executionScope ||
        authority.nativeConversation !== definition.nativeConversation ||
        authority.completionTransport !== definition.completionTransport ||
        authority.hasConversationReply !==
            Boolean(definition.conversationReply) ||
        authority.scopeValidator !== definition.scopeValidator ||
        authority.stateValidator !== definition.stateValidator ||
        authority.requireAuthority !== definition.requireAuthority
    )
        throw executionError("definition_contract_invalid");
    return bindAgentDefinition(definition);
}
