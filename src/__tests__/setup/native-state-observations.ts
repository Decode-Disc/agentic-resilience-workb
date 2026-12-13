import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import {
    openMissionPiStorage,
    type PiConvexStorage,
} from "@convex/integrations/piStorage";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
    createModels,
    fauxAssistantMessage,
    fauxProvider,
} from "@earendil-works/pi-ai";
import {
    type Conversation,
    createRegistry,
    Harness,
} from "@earendil-works/pi-durable";
import { vi } from "vitest";
import { readRetainedBody } from "@/__tests__/setup/retained-history";
import type { seedWorkbench } from "@/__tests__/setup/workbench";

/** SSE reply used by the native provider stub across the state-observation suites. */
export function response(text: string) {
    return new Response(
        `data: ${JSON.stringify({ id: "state-observation", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "state-observation", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
    );
}

export type NativeWireRequest = {
    messages: Array<{
        role: string;
        content: string | null;
        tool_calls?: Array<{ function: { name: string } }>;
    }>;
};

/** SSE tool-call reply used by the native provider stub across the state-observation suites. */
export function toolResponse(name: string, args: unknown, callId: string) {
    return new Response(
        `data: ${JSON.stringify({ id: "settled-operation", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "settled-operation", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
    );
}

/** Deterministic saved research program shared by the state-observation suites. */
export function program(count: number) {
    return {
        scope: "Claims coordination",
        questions: Array.from({ length: count }, (_, index) => ({
            id: `question-${index}`,
            shortLabel: `Question ${index}`,
            text: `What establishes workflow role ${index}?`,
            rationale: "Separate observed facts and hypotheses.",
        })),
    };
}

type WorkbenchHarness = Awaited<ReturnType<typeof seedWorkbench>>;

/** Reads ordered, fully reconstructed application observations for a run. */
export async function observations(
    t: WorkbenchHarness["t"],
    runId: Id<"researchRuns">,
) {
    const rows = await t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_run_and_native_input_sequence", (q) =>
                q.eq("runId", runId).gt("nativeInputSequence", 0),
            )
            .collect(),
    );
    return Promise.all(
        rows.map(async (row) => ({
            ...row,
            value: row.contextObservation
                ? JSON.parse(
                      await readRetainedBody(t, row.contextObservation.textId),
                  )
                : null,
        })),
    );
}

/** Opens a controlled native session whose harness close is driven by fake timers. */
export async function nativeSession<Result>(
    f: WorkbenchHarness,
    missionId: Id<"agentMissions">,
    run: (
        ctx: ActionCtx,
        root: Conversation,
        storage: PiConvexStorage,
    ) => Promise<Result>,
) {
    return f.t.action(async (ctx) => {
        const storage = await openMissionPiStorage(
            ctx,
            missionId,
            1,
            "state-observation-regression",
            BACKGROUND_CONTEXT,
        );
        const models = createModels();
        const provider = fauxProvider({
            tokensPerSecond: 1,
            tokenSize: { min: 1, max: 1 },
            models: [
                { id: "controlled", contextWindow: 32000, maxTokens: 6144 },
            ],
        });
        provider.setResponses([
            fauxAssistantMessage(
                "Waiting for the current generation. ".repeat(1000),
            ),
        ]);
        models.setProvider(provider.provider);
        const harness = await Harness.open(
            storage,
            { models, registry: createRegistry() },
            BACKGROUND_CONTEXT,
        );
        try {
            return await run(
                ctx,
                await harness.root(BACKGROUND_CONTEXT, {
                    agent: {
                        model: {
                            provider: provider.provider.id,
                            modelId: "controlled",
                        },
                    },
                }),
                storage,
            );
        } finally {
            const closing = harness.close(BACKGROUND_CONTEXT);
            await vi.advanceTimersByTimeAsync(1000);
            await closing;
        }
    });
}
