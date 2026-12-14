import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { readPreparationLimits } from "@convex/domain/sourcePreparationAuthority";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { RESOURCE_POLICY_VERSION } from "@convex/resourcePolicy";

/** Inserts one completed persisted mission carrying the shape its operation requests need. */
export async function insertAgentMission(
    ctx: Pick<MutationCtx, "db">,
    args: {
        runId: Id<"researchRuns">;
        ownerVisitorId: Id<"visitors">;
        definitionId: Doc<"agentMissions">["definitionId"];
        scope: Doc<"agentMissions">["scope"];
        state: Doc<"agentMissions">["state"];
        requestKey: string;
        objectiveKey: string;
        generation: number;
        status?: Doc<"agentMissions">["status"];
        executionScope?: Doc<"agentMissions">["executionScope"];
        deadlineAt?: number;
    },
): Promise<Id<"agentMissions">> {
    return ctx.db.insert("agentMissions", {
        runId: args.runId,
        ownerVisitorId: args.ownerVisitorId,
        definitionId: args.definitionId,
        definitionVersion: currentVersions[args.definitionId],
        protocolVersion: 3,
        executionScope: args.executionScope ?? "research",
        executionRuntime: "pi-durable",
        generationBackend: { id: "pi-durable", version: 1 },
        resourcePolicy: RESOURCE_POLICY_VERSION,
        scope: args.scope,
        state: args.state,
        requestKey: args.requestKey,
        objectiveKey: args.objectiveKey,
        generation: args.generation,
        status: args.status ?? "completed",
        deadlineAt: args.deadlineAt ?? Date.now() - 1,
        modelLimits: readPreparationLimits(undefined),
        noProgressTurns: 0,
        progressKeys: [],
        workingNotes: "",
        obligations: [],
        nextEventSequence: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    });
}
