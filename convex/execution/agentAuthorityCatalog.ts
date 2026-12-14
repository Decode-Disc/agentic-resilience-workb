import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import {
    requireBrowserFixtureContext,
    requireBrowserTestRunOwner,
} from "@convex/domain/browserFixtureAccess";
import { requireFixtureScope } from "@convex/domain/conversationFixtureAuthority";
import { conversationValidationSchemas } from "@convex/domain/conversationValidationContracts";
import { validationSchemas } from "@convex/domain/executionValidationContracts";
import { requireSavedMaterialScope } from "@convex/domain/savedMaterialAuthority";
import {
    savedMaterialScopeValidator,
    savedMaterialStateValidator,
} from "@convex/domain/savedMaterialScope";
import { requireSourcesPreparation } from "@convex/domain/sourcesAuthority";
import {
    sourcesScopeValidator,
    sourcesStateValidator,
} from "@convex/domain/sourcesScope";
import {
    workbenchScopeValidator,
    workbenchStateValidator,
} from "@convex/domain/workbenchScope";
import type { AgentDefinition } from "./agentDefinition";
import { executionError } from "./errors";

type Authority = Pick<
    AgentDefinition,
    | "executionScope"
    | "nativeConversation"
    | "completionTransport"
    | "scopeValidator"
    | "stateValidator"
    | "requireAuthority"
> & { hasConversationReply: boolean };

const workbench = {
    executionScope: "conversation",
    nativeConversation: true,
    hasConversationReply: true,
    scopeValidator: workbenchScopeValidator,
    stateValidator: workbenchStateValidator,
    async requireAuthority(_ctx, _mission, run) {
        if (run.startMode !== "framed")
            throw executionError("workbench_not_available");
    },
} satisfies Authority;

const sources = {
    executionScope: "research",
    completionTransport: "native_tool",
    hasConversationReply: false,
    scopeValidator: sourcesScopeValidator,
    stateValidator: sourcesStateValidator,
    async requireAuthority(ctx, mission) {
        if (!("scope" in mission) || mission.scope.kind !== "sources_v1")
            throw executionError("sources_scope_invalid");
        if (mission.provenance === "simulation")
            await ctx.runQuery(internal.sourcesSimulation.enabled, {
                runId: mission.runId,
            });
        const { run } = await requireSourcesPreparation(
            ctx,
            mission.scope.preparationId,
            "observation",
        );
        if (run._id !== mission.runId)
            throw executionError("sources_scope_invalid");
    },
} satisfies Authority;

const savedMaterial: Authority = {
    executionScope: "research",
    completionTransport: "native_tool",
    hasConversationReply: false,
    scopeValidator: savedMaterialScopeValidator,
    stateValidator: savedMaterialStateValidator,
    async requireAuthority(ctx, mission, run) {
        await requireSavedMaterialScope(ctx, mission, run);
    },
};

const conversationValidation: Authority = {
    executionScope: "conversation",
    completionTransport: "native_tool",
    hasConversationReply: true,
    scopeValidator: conversationValidationSchemas.scope,
    stateValidator: conversationValidationSchemas.state,
    async requireAuthority(ctx, _mission, run) {
        await requireFixtureScope(ctx, run._id);
    },
};

const executionValidation: Authority = {
    executionScope: "research",
    completionTransport: "native_tool",
    hasConversationReply: false,
    scopeValidator: validationSchemas.scope,
    stateValidator: validationSchemas.state,
    async requireAuthority(ctx, mission, run) {
        const visitor = await requireBrowserTestRunOwner(ctx, run);
        const contextId = await requireBrowserFixtureContext(ctx, visitor);
        if (
            run.purpose !== "browser_test" ||
            mission.ownerVisitorId !== visitor._id ||
            run.browserTestContextId !== contextId
        )
            throw executionError("simulation_not_authorized");
    },
};

export const currentVersions = {
    workbench_v1: 21,
    sources_v1: 11,
    saved_material_inspection_v1: 5,
    conversation_validation_v1: 3,
    execution_validation_v1: 3,
} as const;

const authorities: Record<keyof typeof currentVersions, Authority> = {
    workbench_v1: workbench,
    sources_v1: sources,
    saved_material_inspection_v1: savedMaterial,
    conversation_validation_v1: conversationValidation,
    execution_validation_v1: executionValidation,
};

export function registeredAuthorityKeys() {
    return new Set(
        Object.keys(authorities).map((id) => {
            const definitionId = id as keyof typeof currentVersions;
            return `${definitionId}:${currentVersions[definitionId]}`;
        }),
    );
}

/**
 * Read paths resolve authority by definition so stored pins stay readable.
 * Execution admission resolves the exact definition version separately.
 */
export function getAgentAuthority(
    id: Doc<"agentMissions">["definitionId"],
    _version?: number,
) {
    const authority = authorities[id];
    if (!authority) throw executionError("definition_version_conflict");
    return { id, ...authority };
}
