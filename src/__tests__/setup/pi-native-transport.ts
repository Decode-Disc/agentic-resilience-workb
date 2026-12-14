import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import type { Doc } from "@convex/_generated/dataModel";
import type { ModelRoute } from "@convex/integrations/modelRouting";
import type { FunctionReturnType } from "convex/server";
import { assert, expect, vi } from "vitest";
import { installModel } from "./model-configuration";
import { dispatchFixtureOperation } from "./pi-mission";
import { nativePiFixtureRoute } from "./pi-native";
import {
    seedInspectedEvidence,
    startRetainedInspection,
} from "./source-preparation";

export function reply(
    completion: object | string,
    finishReason = "stop",
    usage: Record<string, unknown> = {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
    },
    metadata: Record<string, unknown> = {},
) {
    const nativeCompletion =
        typeof completion !== "string" &&
        "kind" in completion &&
        completion.kind === "complete" &&
        "captureIds" in completion;
    const delta = nativeCompletion
        ? {
              role: "assistant",
              content: "Inspection complete.",
              tool_calls: [
                  {
                      index: 0,
                      id: "native-complete",
                      type: "function",
                      function: {
                          name: "submit_completion",
                          arguments: JSON.stringify(completion),
                      },
                  },
              ],
          }
        : {
              role: "assistant",
              content:
                  typeof completion === "string"
                      ? completion
                      : JSON.stringify(completion),
          };
    return new Response(
        `data: ${JSON.stringify({ ...metadata, id: "fixture-native", choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ ...metadata, id: "fixture-native", choices: [{ index: 0, delta: {}, finish_reason: nativeCompletion ? "tool_calls" : finishReason }], usage })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
    );
}
export async function inspectReplies(
    fixture: Awaited<ReturnType<typeof seedInspectedEvidence>>,
    replies: Doc<"agentInvocationPayloads">[],
) {
    const { t, visitorId, userId } = fixture;
    await t.run((ctx) => ctx.db.patch(visitorId, { role: "admin" }));
    const admin = t.withIdentity({ subject: `${userId}|native-journal` });
    return Promise.all(
        replies.map(async ({ invocationId, runId }) => {
            const args = { invocationId, runId, part: "reply" as const };
            const detail = await admin.query(
                api.adminOperations.readInvocationJournalPayload,
                args,
            );
            assert(
                detail.kind === "recorded" &&
                    detail.payload.state === "complete",
            );
            if (detail.payload.json !== undefined) return detail.payload.json;
            const parts: string[] = [];
            let cursor: string | null = null;
            while (true) {
                const page: FunctionReturnType<
                    typeof api.adminOperations.listInvocationPayloadFragmentsPage
                > = await admin.query(
                    api.adminOperations.listInvocationPayloadFragmentsPage,
                    {
                        ...args,
                        paginationOpts: { numItems: 1, cursor },
                    },
                );
                parts.push(...page.page.map(({ content }) => content));
                if (page.isDone) return parts.join("");
                cursor = page.continueCursor;
            }
        }),
    );
}
export async function fixture(
    reasoningEffort?: ModelRoute["reasoningEffort"],
    verifiedRouteMaxOutputTokens?: number,
) {
    vi.useFakeTimers();
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-key");
    const f = await seedInspectedEvidence();
    await installModel(
        f.t,
        {
            ...nativePiFixtureRoute,
            ...(verifiedRouteMaxOutputTokens === undefined
                ? {}
                : { provider: undefined }),
            reasoningEffort,
        },
        "saved_material_inspection",
        {
            ...(verifiedRouteMaxOutputTokens === undefined
                ? {}
                : { verifiedRouteMaxOutputTokens }),
            ...(reasoningEffort
                ? {
                      reasoningEfforts: [reasoningEffort],
                      reasoningDefault: reasoningEffort,
                  }
                : {}),
        },
    );
    const missionId = await startRetainedInspection(f.t, {
        runId: f.args.runId,
        corpusRevisionId: f.args.corpusRevisionId,
        expectedGeneration: 4,
        requestKey: "native-transport",
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "retained-reading",
            input: {
                kind: "read_in_context",
                reference: documentaryReference({
                    issuer: "capture",
                    captureId: f.captureId,
                }),
            },
        },
    );
    expect(
        (
            await dispatchFixtureOperation(f.t, {
                requestId,
                expectedGeneration: 4,
            })
        ).kind,
    ).toBe("success");
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    return { ...f, missionId };
}
export function sseToolCalls(
    id: string,
    calls: { callId: string; name: string; rawArgs: string }[],
    content?: string,
) {
    return new Response(
        [
            `data: ${JSON.stringify({
                id,
                choices: [
                    {
                        index: 0,
                        delta: {
                            role: "assistant",
                            ...(content !== undefined ? { content } : {}),
                            tool_calls: calls.map((call, index) => ({
                                index,
                                id: call.callId,
                                type: "function",
                                function: {
                                    name: call.name,
                                    arguments: call.rawArgs,
                                },
                            })),
                        },
                        finish_reason: null,
                    },
                ],
            })}`,
            `data: ${JSON.stringify({
                id,
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
                usage: {
                    prompt_tokens: 12,
                    completion_tokens: 6,
                    total_tokens: 18,
                },
            })}`,
            "data: [DONE]",
            "",
        ].join("\n\n"),
        { headers: { "content-type": "text/event-stream" } },
    );
}
