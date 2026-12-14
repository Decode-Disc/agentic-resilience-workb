import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import { buildMissionContext } from "@convex/execution/context";
import { conversationInstructions } from "@convex/execution/conversations";
import { agentToolSetKey } from "@convex/integrations/modelInput";
import type { ModelRoute } from "@convex/integrations/modelRouting";
import schema from "@convex/schema";
import type { FunctionArgs } from "convex/server";
import { convexTest } from "convex-test";
import { assert, vi } from "vitest";
import workflowTest from "@/__tests__/convex/workflows/workflow-test-register.js";
import { installModel } from "./model-configuration";
import { nativePiFixtureRoute } from "./pi-native";
import { createAdmittedPreflight } from "./research-launch";
import {
    setDeploymentSettings,
    type DeploymentSettingsPatch,
} from "./deployment-settings";
import {
    sourcesTestEnvelope,
    SOURCES_TEST_WINDOW_MINUTES,
} from "./sources-mission";

/** A real admitted framing dossier, with scheduled execution controlled by each test. */
export async function seedWorkbench(
    local = false,
    route?: ModelRoute,
    contextDurationMs = 60000,
    researchAngle?: string,
    company?: Parameters<typeof createAdmittedPreflight>[1],
    definitionVersion: number | null = currentVersions.workbench_v1,
    coveragePreset:
        | "balanced"
        | "first_party_depth"
        | "independent_scrutiny" = "balanced",
    transactionLimits: NonNullable<
        Parameters<typeof convexTest>[0]["transactionLimits"]
    > = false,
    deploymentSettings?: DeploymentSettingsPatch,
) {
    vi.useFakeTimers();
    const t = convexTest({
        schema,
        modules: import.meta.glob("/convex/**/*.ts"),
        transactionLimits,
    });

    workflowTest.register(t);
    await setDeploymentSettings(t, {
        sourcesEnvelope: sourcesTestEnvelope,
        sourcesPreparationWindowMinutes: SOURCES_TEST_WINDOW_MINUTES,
        ...deploymentSettings,
    });
    const { userId, preflightId } = await createAdmittedPreflight(t, company);
    const client = t.withIdentity({ subject: userId });
    const { runId } = await client.mutation(api.framing.confirmCompany, {
        preflightId,
        idempotencyKey: "native-workbench",
        coveragePreset,
        ...(researchAngle ? { researchAngle } : {}),
    });
    if (definitionVersion) {
        await t.run(async (ctx) => {
            const conversation = await ctx.db
                .query("agentConversations")
                .withIndex("by_run", (q) => q.eq("runId", runId))
                .unique();
            assert(conversation);
            await ctx.db.patch(conversation._id, { definitionVersion });
            for (const mission of await ctx.db
                .query("agentMissions")
                .filter((q) => q.eq(q.field("runId"), runId))
                .collect()) {
                if (mission.definitionId === "workbench_v1")
                    await ctx.db.patch(mission._id, { definitionVersion });
            }
        });
    }
    if (local) {
        vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
        vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
        const run = await t.run((ctx) => ctx.db.get(runId));
        const ownerVisitorId = run?.ownerVisitorId;
        assert(ownerVisitorId);
        const visitor = await t.run((ctx) => ctx.db.get(ownerVisitorId));
        assert(visitor);
        await t.run((ctx) =>
            ctx.db.patch(visitor.invitationId, { slotKey: "analyst-4" }),
        );
        const contextId = await t.mutation(
            internal.runWorkspace.openBrowserTestContext,
            {
                slotKey: "analyst-4",
                contextKey: "native-workbench",
                durationMs: contextDurationMs,
            },
        );
        await t.run((ctx) =>
            ctx.db.patch(runId, {
                purpose: "browser_test",
                framingSecReads: undefined,
                browserTestContextId: contextId,
            }),
        );
    }
    if (route) {
        await installModel(t, route);
    }
    return { t, client, runId };
}

type SavedFramingProgramContent = FunctionArgs<
    typeof api.framing.save
>["content"];

/**
 * Saves a usable framing program through the public mutation.
 *
 * The current workbench definition refuses a plain-text completion until a
 * framing program with scope and questions exists, so tests that exercise a
 * first turn must save one first; this keeps that prerequisite in one place.
 */
export async function saveUsableFramingProgram(
    f: Pick<Awaited<ReturnType<typeof seedWorkbench>>, "client" | "runId">,
    options?: {
        content?: SavedFramingProgramContent;
        expectedRevision?: number;
        requestKey?: string;
    },
) {
    let expectedRevision = options?.expectedRevision;
    if (expectedRevision === undefined) {
        const framing = await f.client.query(api.framing.get, {
            runId: f.runId,
        });
        assert(framing);
        expectedRevision = framing.revision;
    }
    return f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision,
        requestKey: options?.requestKey ?? "saved-program",
        content: options?.content ?? {
            scope: "Claims coordination",
            questions: [
                {
                    id: "control",
                    shortLabel: "Control",
                    text: "Who controls validation?",
                    rationale: "Inspect the documented workflow.",
                },
            ],
        },
    });
}

/** Canonical manifest for lifecycle unit tests; Pi integration tests use actual retained submissions. */
export async function workbenchAdmissionInput(
    t: Awaited<ReturnType<typeof seedWorkbench>>["t"],
    missionId: Id<"agentMissions">,
    generation = 1,
) {
    return t.run(async (ctx) => {
        const mission = await ctx.db.get(missionId);
        assert(mission);
        const instructions = await conversationInstructions(ctx, mission);
        assert(instructions);
        const context = await buildMissionContext(ctx, mission._id, generation);
        assert(context.kind === "ready");
        return {
            messageIds: instructions.messages.map(
                (message) => message.messageId,
            ),
            toolSetKey: await agentToolSetKey(
                agentToolSchemas(
                    getAgentDefinition(
                        mission.definitionId,
                        mission.definitionVersion,
                    ),
                    context.workbenchOperationAdmission ??
                        JSON.parse(context.inputJson),
                ),
            ),
        };
    });
}

export async function removeSeededOpeningMessage({
    t,
    client,
    runId,
}: Awaited<ReturnType<typeof seedWorkbench>>) {
    const queued = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", runId).eq("status", "queued"),
            )
            .first(),
    );
    assert(queued);
    await client.mutation(api.execution.conversations.removeQueued, {
        runId,
        messageId: queued._id,
    });
}

/** Claims a real Workbench turn with its owned scope for executable harness fixtures. */
export async function startWorkbenchTurn(
    f: Pick<Awaited<ReturnType<typeof seedWorkbench>>, "t" | "runId">,
    simulation = false,
) {
    const active = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation,
        },
    );
    assert(active);
    return active;
}

/** Starts and pauses a real modern research run before testing its conversation boundary. */
export async function seedPausedWorkbench(contextWindow?: number) {
    const f = await seedWorkbench(
        false,
        undefined,
        60000,
        "Check insurer validation rights.",
        undefined,
        null,
    );
    await installModel(
        f.t,
        nativePiFixtureRoute,
        "workbench",
        contextWindow === undefined ? {} : { contextWindow },
    );
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "modern-program",
        content: {
            scope: "Claims coordination",
            questions: [
                {
                    id: "control",
                    shortLabel: "Control",
                    text: "Who controls validation?",
                    rationale: "Locate retained rights.",
                },
            ],
        },
    });
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "modern-start",
    });
    await f.client.mutation(api.execution.researchControl.pause, {
        runId: f.runId,
        expectedGeneration: 1,
    });
    await f.t.mutation(internal.execution.researchControl.checkpoint, {
        runId: f.runId,
    });
    return f;
}
