import type { QueryCtx } from "@convex/_generated/server";
import {
    FIRST_REPLY_OPERATION,
    FIRST_REPLY_SCHEMA_NAME,
} from "@convex/domain/firstReply";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

export const nativePiFixtureProvider = openrouterProvider();
export const nativePiFixtureModel = nativePiFixtureProvider
    .getModels()
    .find((model) => model.id === "z-ai/glm-5.3-flash");
if (!nativePiFixtureModel)
    throw new Error("Pinned Pi catalog lacks the fixture API");
export const nativePiFixtureRoute = {
    model: nativePiFixtureModel.id,
    provider: "test-provider",
    authorizedForAgent: true as const,
};

export function nativeTextReply(
    text: string,
    reasoningDetails?: readonly Record<string, unknown>[],
) {
    return new Response(
        [
            `data: ${JSON.stringify({ id: "native-workbench", choices: [{ index: 0, delta: { role: "assistant", content: text, ...(reasoningDetails ? { reasoning_details: reasoningDetails } : {}) }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ id: "native-workbench", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}`,
            "data: [DONE]",
            "",
        ].join("\n\n"),
        { headers: { "content-type": "text/event-stream" } },
    );
}

/** `text` and `promptTokens` let a test size the context that Pi measures for threshold compaction. */
export function nativeToolReply(
    name: string,
    input: object | string | undefined,
    { text = "I am updating the proposal.", promptTokens = 10 } = {},
) {
    return new Response(
        [
            `data: ${JSON.stringify({ id: "native-tool", choices: [{ index: 0, delta: { role: "assistant", content: text, tool_calls: [{ index: 0, id: "native-adjust", type: "function", function: { name, arguments: typeof input === "string" ? input : JSON.stringify(input) } }] }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ id: "native-tool", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: promptTokens, completion_tokens: 5 } })}`,
            "data: [DONE]",
            "",
        ].join("\n\n"),
        { headers: { "content-type": "text/event-stream" } },
    );
}

/**
 * Answers the provisional first reply, which runs beside the agent's first turn, with nothing to
 * say, so the wrapped provider sees only the calls its test is about. No note is stored.
 */
export function ignoringFirstReply(
    provider: (
        input: RequestInfo | URL,
        init?: RequestInit,
    ) => Response | Promise<Response>,
) {
    return async (input: RequestInfo | URL, init?: RequestInit) =>
        String(init?.body).includes(`"name":"${FIRST_REPLY_SCHEMA_NAME}"`)
            ? new Response(
                  [
                      `data: ${JSON.stringify({ id: "native-first-reply", choices: [{ index: 0, delta: { role: "assistant", content: '{"answer":"","uncertainty":"","firstCheck":""}' }, finish_reason: null }] })}`,
                      `data: ${JSON.stringify({ id: "native-first-reply", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 } })}`,
                      "data: [DONE]",
                      "",
                  ].join("\n\n"),
                  { headers: { "content-type": "text/event-stream" } },
              )
            : provider(input, init);
}

/** The provider receipts of the agent's own calls, without the first reply that runs beside them. */
export function agentProviderCalls(ctx: Pick<QueryCtx, "db">) {
    return ctx.db
        .query("providerCalls")
        .filter((q) => q.neq(q.field("operation"), FIRST_REPLY_OPERATION));
}
