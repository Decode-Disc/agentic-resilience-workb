import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
    qualificationReviewFromTemplate,
    qualificationReviewPayload,
    qualificationReviewReport,
} from "@/__tests__/setup/qualification-review";
import {
    createDiagnosticReviewHarness,
    runDiagnosticReviewStage,
} from "@/__tests__/setup/qualification-review-harness";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

function sseFrames(frames: string[]) {
    return new Response(frames.join(""), {
        headers: { "content-type": "text/event-stream" },
    });
}

function completionsChunk(
    delta: Record<string, unknown>,
    finishReason: string | null,
    usage?: Record<string, unknown>,
) {
    return `data: ${JSON.stringify({
        id: "chatcmpl-fixture",
        object: "chat.completion.chunk",
        created: 0,
        model: "deepseek-v4-pro",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(usage ? { usage } : {}),
    })}\n\n`;
}

const shapeUsage = {
    prompt_tokens: 1000,
    completion_tokens: 100,
    total_tokens: 1100,
    prompt_tokens_details: { cached_tokens: 200 },
};

async function settledAttempts(
    harness: Awaited<ReturnType<typeof createDiagnosticReviewHarness>>,
) {
    return harness.t.run((ctx) =>
        ctx.db
            .query("qualificationAnalysisAttempts")
            .withIndex("by_lot_and_attempt", (q) =>
                q.eq("lotId", harness.lotId),
            )
            .collect(),
    );
}

async function settledAttemptsFor(
    harness: Awaited<ReturnType<typeof createDiagnosticReviewHarness>>,
    requests: number,
) {
    const attempts = await settledAttempts(harness);
    expect(attempts).toHaveLength(requests);
    return attempts;
}

function expectSettledAttempts(
    attempts: Awaited<ReturnType<typeof settledAttempts>>,
    receipt: Record<string, unknown>,
    minCostMicros: number,
    maxCostMicros: number,
) {
    for (const attempt of attempts) {
        expect(attempt.status).toBe("settled");
        expect(attempt.receipt).toMatchObject(receipt);
        expect(attempt.costMicros).toBeGreaterThanOrEqual(minCostMicros);
        expect(attempt.costMicros).toBeLessThanOrEqual(maxCostMicros);
    }
}

function completionsTurn(
    request: number,
    finalReport: () => string,
    usage: Record<string, unknown> = shapeUsage,
    partialUsage?: Record<string, unknown>,
) {
    const usageFrame = (value: Record<string, unknown>) =>
        `data: ${JSON.stringify({
            id: "chatcmpl-fixture",
            choices: [],
            usage: value,
        })}\n\n`;
    const frames = [
        ...(partialUsage ? [usageFrame(partialUsage)] : []),
        usageFrame(usage),
    ];
    const toolCall = (
        id: string,
        name: string,
        args: Record<string, unknown>,
    ) =>
        completionsChunk(
            {
                tool_calls: [
                    {
                        index: 0,
                        id,
                        type: "function",
                        function: {
                            name,
                            arguments: JSON.stringify(args),
                        },
                    },
                ],
            },
            "tool_calls",
        );
    if (request === 1)
        return sseFrames([
            completionsChunk({ role: "assistant" }, null),
            toolCall("call_read", "read", { path: "published.json" }),
            ...frames,
            "data: [DONE]\n\n",
        ]);
    if (request === 2)
        return sseFrames([
            toolCall("call_write", "write", {
                path: "automated-review-report.md",
                content: "# Findings\n\nDraft findings.",
            }),
            ...frames,
            "data: [DONE]\n\n",
        ]);
    return sseFrames([
        completionsChunk({ content: finalReport() }, "stop"),
        ...frames,
        "data: [DONE]\n\n",
    ]);
}

test("runner reconciles an api_cost openai-completions review and sends no service_tier", async () => {
    const { qualificationReviewShapeAnalysis } = await import(
        "@/__tests__/setup/qualification-review"
    );
    let requests = 0;
    const bodies: Record<string, unknown>[] = [];
    const harness = await createDiagnosticReviewHarness({
        analysis: qualificationReviewShapeAnalysis({
            model: "deepseek-v4-pro",
            api: "openai-completions",
            contextWindow: 1000000,
            maxTokens: 384000,
            cost: {
                input: 0.66,
                output: 1.98,
                cacheRead: 0.022,
                cacheWrite: 0,
            },
        }) as never,
        runtimeProvider: "opencode-go",
        fetchImpl: async (_input, init) => {
            void _input;
            requests++;
            bodies.push(await qualificationReviewPayload(init));
            return completionsTurn(requests, () =>
                qualificationReviewReport(
                    qualificationReviewFromTemplate(harness.template),
                ),
            );
        },
    });
    await runDiagnosticReviewStage(harness, "high");
    expect(requests).toBeGreaterThanOrEqual(3);
    for (const body of bodies) expect(body).not.toHaveProperty("service_tier");
    const attempts = await settledAttemptsFor(harness, requests);
    // 800*0.66 + 100*1.98 + 200*0.022 = 730.4 micros.
    expectSettledAttempts(
        attempts,
        {
            accounting: "api_cost",
            costBasis: "sdk_estimate",
            input: 800,
            output: 100,
            cacheRead: 200,
            cacheWrite: 0,
        },
        730,
        732,
    );
}, 60000);

function anthropicEvent(event: string, data: unknown) {
    return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

test("runner reconciles an api_cost anthropic-messages review", async () => {
    const { qualificationReviewShapeAnalysis } = await import(
        "@/__tests__/setup/qualification-review"
    );
    let requests = 0;
    const usage = {
        input_tokens: 1000,
        cache_read_input_tokens: 200,
        cache_creation_input_tokens: 100,
        cache_creation: {
            ephemeral_5m_input_tokens: 100,
            ephemeral_1h_input_tokens: 0,
        },
    };
    const frames = (turn: number, finalText = "FINAL_TEXT") => {
        const start = anthropicEvent("message_start", {
            type: "message_start",
            message: {
                id: `msg_${turn}`,
                type: "message",
                role: "assistant",
                model: "claude-haiku-5-5",
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage,
            },
        });
        const delta = (stopReason: string) =>
            anthropicEvent("message_delta", {
                type: "message_delta",
                delta: { stop_reason: stopReason, stop_sequence: null },
                usage: { output_tokens: 100 },
            });
        const stop = anthropicEvent("message_stop", {
            type: "message_stop",
        });
        if (turn === 3)
            return [
                start,
                anthropicEvent("content_block_start", {
                    type: "content_block_start",
                    index: 0,
                    content_block: { type: "text", text: "" },
                }),
                anthropicEvent("content_block_delta", {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "text_delta", text: finalText },
                }),
                anthropicEvent("content_block_stop", {
                    type: "content_block_stop",
                    index: 0,
                }),
                delta("end_turn"),
                stop,
            ];
        const tool =
            turn === 1
                ? { name: "read", input: { path: "published.json" } }
                : {
                      name: "write",
                      input: {
                          path: "automated-review-report.md",
                          content: "# Findings\n\nDraft findings.",
                      },
                  };
        return [
            start,
            anthropicEvent("content_block_start", {
                type: "content_block_start",
                index: 0,
                content_block: {
                    type: "tool_use",
                    id: `toolu_${turn}`,
                    name: tool.name,
                    input: {},
                },
            }),
            anthropicEvent("content_block_delta", {
                type: "content_block_delta",
                index: 0,
                delta: {
                    type: "input_json_delta",
                    partial_json: JSON.stringify(tool.input),
                },
            }),
            anthropicEvent("content_block_stop", {
                type: "content_block_stop",
                index: 0,
            }),
            delta("tool_use"),
            stop,
        ];
    };
    const harness = await createDiagnosticReviewHarness({
        analysis: qualificationReviewShapeAnalysis({
            model: "claude-haiku-5-5",
            api: "anthropic-messages",
            contextWindow: 1000000,
            maxTokens: 128000,
            cost: {
                input: 0.1,
                output: 0.5,
                cacheRead: 0.01,
                cacheWrite: 0.125,
                tiers: [
                    {
                        inputTokensAbove: 100000,
                        input: 0.5,
                        output: 2.5,
                        cacheRead: 0.05,
                        cacheWrite: 0.625,
                    },
                ],
            },
        }) as never,
        runtimeProvider: "opencode-go",
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            if (requests <= 2) return sseFrames(frames(requests));
            const review = qualificationReviewFromTemplate(harness.template);
            return sseFrames(frames(3, qualificationReviewReport(review)));
        },
    });
    await runDiagnosticReviewStage(harness, "xhigh");
    expect(requests).toBeGreaterThanOrEqual(3);
    const attempts = await settledAttemptsFor(harness, requests);
    // 1000*0.1 + 100*0.5 + 200*0.01 + 100*0.125 = 164.5 micros.
    expectSettledAttempts(
        attempts,
        {
            accounting: "api_cost",
            input: 1000,
            output: 100,
            cacheRead: 200,
            cacheWrite: 100,
        },
        164,
        166,
    );
}, 60000);

test("runner reconciles an api_cost google-generative-ai review", async () => {
    const { qualificationReviewShapeAnalysis } = await import(
        "@/__tests__/setup/qualification-review"
    );
    let requests = 0;
    const usageMetadata = {
        promptTokenCount: 1000,
        candidatesTokenCount: 50,
        cachedContentTokenCount: 200,
        thoughtsTokenCount: 10,
        totalTokenCount: 1060,
    };
    const chunk = (part: Record<string, unknown>) =>
        `data: ${JSON.stringify({
            candidates: [
                {
                    content: { parts: [part], role: "model" },
                    finishReason: "STOP",
                },
            ],
            usageMetadata,
        })}\n\n`;
    const harness = await createDiagnosticReviewHarness({
        analysis: qualificationReviewShapeAnalysis({
            model: "gemini-4-argon",
            api: "google-generative-ai",
            contextWindow: 1048576,
            maxTokens: 65536,
            cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
            maxRequestCostMicros: 6000000,
        }) as never,
        runtimeProvider: "opencode-go",
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            if (requests === 1)
                return sseFrames([
                    chunk({
                        functionCall: {
                            name: "read",
                            args: { path: "published.json" },
                        },
                    }),
                ]);
            if (requests === 2)
                return sseFrames([
                    chunk({
                        functionCall: {
                            name: "write",
                            args: {
                                path: "automated-review-report.md",
                                content: "# Findings\n\nDraft findings.",
                            },
                        },
                    }),
                ]);
            const review = qualificationReviewFromTemplate(harness.template);
            return sseFrames([
                chunk({ text: qualificationReviewReport(review) }),
            ]);
        },
    });
    await runDiagnosticReviewStage(harness, "high");
    expect(requests).toBeGreaterThanOrEqual(3);
    const attempts = await settledAttemptsFor(harness, requests);
    // 800*4 + 60*20 + 200*0.2 = 4440 micros.
    expectSettledAttempts(
        attempts,
        {
            accounting: "api_cost",
            input: 800,
            output: 60,
            cacheRead: 200,
            cacheWrite: 0,
        },
        4439,
        4441,
    );
}, 60000);

test("wire-shape extractors reject inconsistent counters for every known shape", async () => {
    const { extractorForShape } = await import(
        "@evaluations/qualification/wire-shape-extractors"
    );
    expect(extractorForShape).toBeTypeOf("function");
    // openai-completions: cached tokens exceed prompt tokens.
    const completions = extractorForShape("openai-completions");
    const completionsAcc = completions.createAccumulator();
    for (const frame of [
        {
            choices: [],
            usage: {
                prompt_tokens: 100,
                completion_tokens: 10,
                prompt_tokens_details: { cached_tokens: 200 },
            },
        },
        "[DONE]",
    ])
        completions.inspect(completionsAcc, frame, true);
    expect(completions.rawUsage(completionsAcc)).toBeNull();
    // anthropic-messages: 1h cache write exceeds total cache creation.
    const anthropic = extractorForShape("anthropic-messages");
    const anthropicAcc = anthropic.createAccumulator();
    anthropic.inspect(
        anthropicAcc,
        {
            type: "message_start",
            message: {
                usage: {
                    input_tokens: 100,
                    output_tokens: 1,
                    cache_creation_input_tokens: 10,
                    cache_creation: { ephemeral_1h_input_tokens: 50 },
                },
            },
        },
        true,
    );
    expect(anthropic.rawUsage(anthropicAcc)).toBeNull();
    // google-generative-ai: cached content exceeds prompt tokens.
    const google = extractorForShape("google-generative-ai");
    const googleAcc = google.createAccumulator();
    google.inspect(
        googleAcc,
        {
            candidates: [{ finishReason: "STOP" }],
            usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 10,
                cachedContentTokenCount: 200,
            },
        },
        true,
    );
    expect(google.rawUsage(googleAcc)).toBeNull();
    // openai-responses: cached tokens exceed input tokens.
    const responses = extractorForShape("openai-responses");
    const responsesAcc = responses.createAccumulator();
    responses.inspect(
        responsesAcc,
        {
            type: "response.completed",
            response: {
                usage: {
                    input_tokens: 100,
                    output_tokens: 10,
                    input_tokens_details: { cached_tokens: 200 },
                },
            },
        },
        true,
    );
    expect(responses.rawUsage(responsesAcc)).toBeNull();
    // Unknown shapes carry no extractor and never produce raw counters.
    const unknown = extractorForShape("mystery-wire");
    expect(unknown.known).toBe(false);
    expect(unknown.rawUsage(unknown.createAccumulator())).toBeNull();
});

test("runner dispatches an unknown wire shape and settles at the full reservation", async () => {
    const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
    const { createProvider, envApiKeyAuth } = await import(
        "@earendil-works/pi-ai"
    );
    const { openAICompletionsApi } = await import(
        "@earendil-works/pi-ai/api/openai-completions.lazy"
    );
    const root = mkdtempSync(join(tmpdir(), "pi-mystery-fixture-"));
    const runtime = await ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
    const cost = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 };
    const model = {
        id: "mystery-1",
        name: "Mystery 1",
        api: "mystery-wire",
        provider: "mystery",
        baseUrl: "https://example.com/v1",
        reasoning: false,
        input: ["text"] as ("text" | "image")[],
        cost,
        contextWindow: 100000,
        maxTokens: 10000,
    };
    runtime.registerNativeProvider(
        createProvider({
            id: "mystery",
            name: "Mystery",
            auth: {
                apiKey: envApiKeyAuth("Mystery API key", ["MYSTERY_API_KEY"]),
            },
            models: [model],
            api: { "mystery-wire": openAICompletionsApi() },
        }),
    );
    await runtime.setRuntimeApiKey("mystery", "sk-synthetic-mystery-key");
    let requests = 0;
    const harness = await createDiagnosticReviewHarness({
        analysis: {
            scope: "evidence_review" as const,
            accounting: "api_cost" as const,
            settlementPolicy: "verified_usage_v1" as const,
            routes: [{ provider: "mystery", model: "mystery-1" }],
            perLot: { requests: 4, costMicros: 1000000 },
            total: { requests: 4, costMicros: 1000000 },
            maxRequestCostMicros: 250000,
            timeoutMs: 10000,
            pricing: {
                provider: "mystery",
                model: "mystery-1",
                api: "mystery-wire",
                contextWindow: 100000,
                maxTokens: 10000,
                cost,
                sourceUrl: "https://example.com/pricing",
                verifiedAt: Date.now(),
            },
        } as never,
        modelRuntime: runtime as never,
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            return completionsTurn(requests, () =>
                qualificationReviewReport(
                    qualificationReviewFromTemplate(harness.template),
                ),
            );
        },
    });
    await runDiagnosticReviewStage(harness, "off");
    expect(requests).toBeGreaterThanOrEqual(3);
    const attempts = await settledAttemptsFor(harness, requests);
    for (const attempt of attempts) {
        expect(attempt.status).toBe("settled");
        expect(attempt.receipt?.costBasis).toBe("unverified_reservation");
        expect(attempt.receipt?.unverifiedReason).toBe("unknown_wire_shape");
        expect(attempt.costMicros).toBe(250000);
    }
    const lot = await harness.t.run((ctx) => ctx.db.get(harness.lotId));
    expect(lot?.analysisAllocated?.costMicros).toBe(250000 * requests);
}, 60000);

test("runner settles a known-shape inconsistent-counter stream as unverified reservation", async () => {
    const { qualificationReviewShapeAnalysis } = await import(
        "@/__tests__/setup/qualification-review"
    );
    let requests = 0;
    const harness = await createDiagnosticReviewHarness({
        analysis: qualificationReviewShapeAnalysis({
            model: "deepseek-v4-pro",
            api: "openai-completions",
            contextWindow: 1000000,
            maxTokens: 384000,
            cost: {
                input: 0.66,
                output: 1.98,
                cacheRead: 0.022,
                cacheWrite: 0,
            },
            // Every unverified attempt consumes its full 4,000,000 reservation.
            costMicros: 16000000,
        }) as never,
        runtimeProvider: "opencode-go",
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            return completionsTurn(
                requests,
                () =>
                    qualificationReviewReport(
                        qualificationReviewFromTemplate(harness.template),
                    ),
                {
                    prompt_tokens: 1000,
                    completion_tokens: 100,
                    prompt_tokens_details: { cached_tokens: 2000 },
                },
            );
        },
    });
    await runDiagnosticReviewStage(harness, "high");
    expect(requests).toBeGreaterThanOrEqual(3);
    const attempts = await settledAttemptsFor(harness, requests);
    for (const attempt of attempts) {
        expect(attempt.status).toBe("settled");
        expect(attempt.receipt?.costBasis).toBe("unverified_reservation");
        expect(attempt.receipt?.unverifiedReason).toBe("usage_unverified");
        expect(attempt.costMicros).toBe(4000000);
    }
    const lot = await harness.t.run((ctx) => ctx.db.get(harness.lotId));
    expect(lot?.analysisAllocated?.costMicros).toBe(4000000 * requests);
}, 60000);

test("runner reconciles completions partial-invalid then final-valid usage", async () => {
    const { qualificationReviewShapeAnalysis } = await import(
        "@/__tests__/setup/qualification-review"
    );
    let requests = 0;
    const harness = await createDiagnosticReviewHarness({
        analysis: qualificationReviewShapeAnalysis({
            model: "deepseek-v4-pro",
            api: "openai-completions",
            contextWindow: 1000000,
            maxTokens: 384000,
            cost: {
                input: 0.66,
                output: 1.98,
                cacheRead: 0.022,
                cacheWrite: 0,
            },
        }) as never,
        runtimeProvider: "opencode-go",
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            return completionsTurn(
                requests,
                () =>
                    qualificationReviewReport(
                        qualificationReviewFromTemplate(harness.template),
                    ),
                shapeUsage,
                {
                    prompt_tokens: 10,
                    completion_tokens: 5,
                    prompt_tokens_details: { cached_tokens: 999 },
                },
            );
        },
    });
    await runDiagnosticReviewStage(harness, "high");
    const attempts = await settledAttemptsFor(harness, requests);
    for (const attempt of attempts) {
        expect(attempt.status).toBe("settled");
        expect(attempt.receipt).toMatchObject({
            costBasis: "sdk_estimate",
            input: 800,
            output: 100,
            cacheRead: 200,
        });
    }
}, 60000);

test("runner settles a non-fetch transport as unobserved unverified reservation", async () => {
    const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
    const { createProvider, envApiKeyAuth } = await import(
        "@earendil-works/pi-ai"
    );
    const { streamSimple: completionsStreamSimple } = await import(
        "@earendil-works/pi-ai/api/openai-completions"
    );
    const root = mkdtempSync(join(tmpdir(), "pi-stealth-fixture-"));
    const runtime = await ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
    let harness: Awaited<ReturnType<typeof createDiagnosticReviewHarness>>;
    let turns = 0;
    const syntheticFetch = async () => {
        turns++;
        return completionsTurn(turns, () =>
            qualificationReviewReport(
                qualificationReviewFromTemplate(harness.template),
            ),
        );
    };
    const cost = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 };
    const model = {
        id: "stealth-1",
        name: "Stealth 1",
        api: "openai-completions",
        provider: "stealth",
        baseUrl: "https://example.com/v1",
        reasoning: false,
        input: ["text"] as ("text" | "image")[],
        cost,
        contextWindow: 100000,
        maxTokens: 10000,
    };
    runtime.registerNativeProvider(
        createProvider({
            id: "stealth",
            name: "Stealth",
            auth: {
                apiKey: envApiKeyAuth("Stealth API key", ["STEALTH_API_KEY"]),
            },
            models: [model],
            api: {
                "openai-completions": {
                    stream: (m: never, c: never, o: never) =>
                        completionsStreamSimple(m, c, {
                            ...(o as object),
                            fetch: syntheticFetch,
                        } as never),
                    streamSimple: (m: never, c: never, o: never) =>
                        completionsStreamSimple(m, c, {
                            ...(o as object),
                            fetch: syntheticFetch,
                        } as never),
                } as never,
            },
        }),
    );
    await runtime.setRuntimeApiKey("stealth", "sk-synthetic-stealth-key");
    let requests = 0;
    harness = await createDiagnosticReviewHarness({
        analysis: {
            scope: "evidence_review" as const,
            accounting: "api_cost" as const,
            settlementPolicy: "verified_usage_v1" as const,
            routes: [{ provider: "stealth", model: "stealth-1" }],
            perLot: { requests: 4, costMicros: 1000000 },
            total: { requests: 4, costMicros: 1000000 },
            maxRequestCostMicros: 250000,
            timeoutMs: 10000,
            pricing: {
                provider: "stealth",
                model: "stealth-1",
                api: "openai-completions",
                contextWindow: 100000,
                maxTokens: 10000,
                cost,
                sourceUrl: "https://example.com/pricing",
                verifiedAt: Date.now(),
            },
        } as never,
        modelRuntime: runtime as never,
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            throw new Error("Injected transport must not be called");
        },
    });
    await runDiagnosticReviewStage(harness, "off");
    expect(turns).toBeGreaterThanOrEqual(3);
    expect(requests).toBe(0);
    const attempts = await settledAttemptsFor(harness, turns);
    for (const attempt of attempts) {
        expect(attempt.status).toBe("settled");
        expect(attempt.receipt?.costBasis).toBe("unverified_reservation");
        expect(attempt.receipt?.unverifiedReason).toBe("unobserved_transport");
        expect(attempt.receipt?.observationHash).toBeUndefined();
        expect(attempt.costMicros).toBe(250000);
    }
    const lot = await harness.t.run((ctx) => ctx.db.get(harness.lotId));
    expect(lot?.analysisAllocated?.costMicros).toBe(250000 * turns);
}, 60000);

test("extractors take the last valid usage frame and Pi fallback placements", async () => {
    const { extractorForShape } = await import(
        "@evaluations/qualification/wire-shape-extractors"
    );
    const completions = extractorForShape("openai-completions");
    const completionsAcc = completions.createAccumulator();
    completions.inspect(
        completionsAcc,
        {
            choices: [],
            usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                prompt_cache_hit_tokens: 999,
            },
        },
        true,
    );
    completions.inspect(
        completionsAcc,
        {
            choices: [],
            usage: {
                prompt_tokens: 1000,
                completion_tokens: 100,
                prompt_cache_hit_tokens: 200,
            },
        },
        true,
    );
    expect(completions.rawUsage(completionsAcc)).toMatchObject({
        input: 800,
        output: 100,
        cacheRead: 200,
    });
    // choice.usage placement (some providers nest usage on the choice).
    const choiceAcc = completions.createAccumulator();
    completions.inspect(
        choiceAcc,
        {
            choices: [
                {
                    usage: {
                        prompt_tokens: 500,
                        completion_tokens: 50,
                        cached_tokens: 100,
                    },
                },
            ],
        },
        true,
    );
    expect(completions.rawUsage(choiceAcc)).toMatchObject({
        input: 400,
        output: 50,
        cacheRead: 100,
    });
    const google = extractorForShape("google-generative-ai");
    const googleAcc = google.createAccumulator();
    google.inspect(
        googleAcc,
        {
            candidates: [{ finishReason: "STOP" }],
            usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 10,
                cachedContentTokenCount: 200,
            },
        },
        true,
    );
    google.inspect(
        googleAcc,
        {
            candidates: [{ finishReason: "STOP" }],
            usageMetadata: {
                promptTokenCount: 1000,
                candidatesTokenCount: 50,
                cachedContentTokenCount: 200,
                thoughtsTokenCount: 10,
                totalTokenCount: 1060,
            },
        },
        true,
    );
    expect(google.rawUsage(googleAcc)).toMatchObject({
        input: 800,
        output: 60,
        cacheRead: 200,
    });
});
