import { z } from "zod";

const apiTokenCounter = z.number().int().nonnegative().safe();
// Validate provider counters before Pi normalizes absent/negative values; Pi still calculates cost.
const apiUsageEventSchema = z.object({
    type: z.enum([
        "response.completed",
        "response.done",
        "response.incomplete",
    ]),
    response: z.object({
        service_tier: z.string().optional(),
        usage: z
            .object({
                input_tokens: apiTokenCounter,
                output_tokens: apiTokenCounter,
                total_tokens: apiTokenCounter.optional(),
                input_tokens_details: z
                    .object({
                        cached_tokens: apiTokenCounter.optional(),
                        cache_write_tokens: apiTokenCounter.optional(),
                        cache_write_tokens_details: z
                            .object({
                                ttl_30m_tokens: apiTokenCounter.optional(),
                                ttl_12h_tokens: apiTokenCounter.optional(),
                            })
                            .nullish(),
                    })
                    .nullish(),
                output_tokens_details: z
                    .object({ reasoning_tokens: apiTokenCounter.optional() })
                    .nullish(),
            })
            .superRefine((usage, ctx) => {
                const cached =
                    (usage.input_tokens_details?.cached_tokens ?? 0) +
                    (usage.input_tokens_details?.cache_write_tokens ?? 0);
                if (
                    !Number.isSafeInteger(cached) ||
                    cached > usage.input_tokens ||
                    (usage.total_tokens !== undefined &&
                        usage.total_tokens !==
                            usage.input_tokens + usage.output_tokens) ||
                    (usage.output_tokens_details?.reasoning_tokens ?? 0) >
                        usage.output_tokens
                )
                    ctx.addIssue({
                        code: "custom",
                        message: "Inconsistent native API usage counters",
                    });
            }),
    }),
});

/** Raw provider counters normalized the way Pi's SDK usage reports them for the same wire shape. */
export type RawUsageCounters = {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning?: number;
    serviceTier?: string;
    /** Cache-write tokens priced outside the pinned single cacheWrite rate (Responses 12h TTL, Anthropic 1h ephemeral). */
    longTtlCacheWrite?: number;
};

export type WireShapeExtractor<Acc> = {
    /** False for shapes with no extractor: dispatch still proceeds, counters stay unverified. */
    readonly known: boolean;
    /** Terminal frames count as stream-complete even without a terminal event type. */
    readonly eofTerminal: boolean;
    createAccumulator(): Acc;
    inspect(
        accumulator: Acc,
        frame: unknown,
        verified: boolean,
    ): { terminal: boolean; errorCode?: string };
    rawUsage(accumulator: Acc): RawUsageCounters | null;
};

function shapeRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

function shapeCounter(value: unknown): number | undefined {
    return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0
        ? value
        : undefined;
}

type ResponsesAccumulator = { frame: unknown; conflict: boolean };
const responsesExtractor: WireShapeExtractor<ResponsesAccumulator> = {
    known: true,
    eofTerminal: false,
    createAccumulator: () => ({ frame: undefined, conflict: false }),
    inspect(accumulator, frame, verified) {
        const record = shapeRecord(frame);
        const response = shapeRecord(record?.response);
        const type = typeof record?.type === "string" ? record.type : undefined;
        let errorCode: string | undefined;
        if (verified && type === "response.done")
            errorCode = "invalid_request_error";
        else if (type === "response.failed") errorCode = "response_failed";
        else if (response) {
            const incomplete = shapeRecord(response.incomplete_details);
            const reason =
                typeof incomplete?.reason === "string"
                    ? incomplete.reason
                    : undefined;
            if (
                response.status === "failed" ||
                response.status === "cancelled" ||
                (reason !== undefined && reason !== "max_output_tokens")
            )
                errorCode =
                    reason === "content_filter"
                        ? "content_filter"
                        : "response_failed";
        }
        const terminal =
            type !== undefined &&
            apiUsageEventSchema.shape.type.safeParse(type).success &&
            response !== undefined;
        if (terminal && shapeRecord(response.usage)) {
            if (
                accumulator.frame !== undefined &&
                JSON.stringify(accumulator.frame) !== JSON.stringify(frame)
            )
                accumulator.conflict = true;
            accumulator.frame ??= frame;
        }
        return { terminal: Boolean(terminal), errorCode };
    },
    rawUsage(accumulator) {
        if (accumulator.conflict || accumulator.frame === undefined)
            return null;
        const parsed = apiUsageEventSchema.safeParse(accumulator.frame);
        if (!parsed.success) return null;
        const usage = parsed.data.response.usage;
        const details = usage.input_tokens_details;
        const ttl = details?.cache_write_tokens_details;
        const cacheWrite = details?.cache_write_tokens ?? 0;
        // Cache writes without a TTL breakdown are default-TTL writes at the
        // pinned cacheWrite rate; a present breakdown must not exceed them.
        if (
            ttl &&
            (ttl.ttl_30m_tokens ?? 0) + (ttl.ttl_12h_tokens ?? 0) > cacheWrite
        )
            return null;
        const cacheRead = details?.cached_tokens ?? 0;
        return {
            input: usage.input_tokens - cacheRead - cacheWrite,
            output: usage.output_tokens,
            cacheRead,
            cacheWrite,
            reasoning: usage.output_tokens_details?.reasoning_tokens,
            serviceTier: parsed.data.response.service_tier,
            longTtlCacheWrite: ttl?.ttl_12h_tokens ?? 0,
        };
    },
};

type CompletionsAccumulator = {
    usage: RawUsageCounters | null;
    lastValid: boolean;
};
const completionsExtractor: WireShapeExtractor<CompletionsAccumulator> = {
    known: true,
    eofTerminal: true,
    createAccumulator: () => ({ usage: null, lastValid: false }),
    inspect(accumulator, frame) {
        if (frame === "[DONE]") return { terminal: true };
        const record = shapeRecord(frame);
        if (!record) return { terminal: false };
        const choices = Array.isArray(record.choices) ? record.choices : [];
        const choiceUsage = shapeRecord(shapeRecord(choices[0])?.usage);
        const raw = shapeRecord(record.usage) ?? choiceUsage;
        if (!raw) return { terminal: false };
        const prompt = shapeCounter(raw.prompt_tokens);
        const completion = shapeCounter(raw.completion_tokens);
        const details = shapeRecord(raw.prompt_tokens_details);
        const cachedRaw =
            details?.cached_tokens ??
            raw.prompt_cache_hit_tokens ??
            raw.cached_tokens;
        const cached = cachedRaw === undefined ? 0 : shapeCounter(cachedRaw);
        const writeRaw = details?.cache_write_tokens;
        const write = writeRaw === undefined ? 0 : shapeCounter(writeRaw);
        const reasoningRaw =
            shapeRecord(raw.completion_tokens_details)?.reasoning_tokens ??
            raw.reasoning_tokens;
        const reasoning =
            reasoningRaw === undefined ? 0 : shapeCounter(reasoningRaw);
        const totalRaw = raw.total_tokens;
        const total =
            totalRaw === undefined ? undefined : shapeCounter(totalRaw);
        if (
            prompt === undefined ||
            completion === undefined ||
            cached === undefined ||
            write === undefined ||
            reasoning === undefined ||
            (totalRaw !== undefined && total === undefined) ||
            cached + write > prompt ||
            reasoning > completion ||
            (total !== undefined && total !== prompt + completion)
        ) {
            // Pi overwrites usage per chunk; only the final frame must verify.
            accumulator.lastValid = false;
            return { terminal: false };
        }
        accumulator.lastValid = true;
        accumulator.usage = {
            input: prompt - cached - write,
            output: completion,
            cacheRead: cached,
            cacheWrite: write,
            reasoning,
        };
        return { terminal: false };
    },
    rawUsage(accumulator) {
        return accumulator.lastValid ? accumulator.usage : null;
    },
};

type AnthropicAccumulator = {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    reasoning?: number;
    longTtl?: number;
    seenStart: boolean;
    invalid: boolean;
};
const anthropicExtractor: WireShapeExtractor<AnthropicAccumulator> = {
    known: true,
    eofTerminal: true,
    createAccumulator: () => ({ seenStart: false, invalid: false }),
    inspect(accumulator, frame) {
        const record = shapeRecord(frame);
        if (!record) return { terminal: false };
        const merge = (
            usage: Record<string, unknown>,
            field: string,
            assign: (value: number) => void,
        ) => {
            const raw = usage[field];
            if (raw === undefined || raw === null) return;
            const value = shapeCounter(raw);
            if (value === undefined) accumulator.invalid = true;
            else assign(value);
        };
        if (record.type === "message_start") {
            const usage = shapeRecord(shapeRecord(record.message)?.usage);
            if (usage) {
                merge(usage, "input_tokens", (v) => {
                    accumulator.input = v;
                });
                merge(usage, "output_tokens", (v) => {
                    accumulator.output = v;
                });
                merge(usage, "cache_read_input_tokens", (v) => {
                    accumulator.cacheRead = v;
                });
                merge(usage, "cache_creation_input_tokens", (v) => {
                    accumulator.cacheWrite = v;
                });
                const creation = shapeRecord(usage.cache_creation);
                if (
                    creation &&
                    creation.ephemeral_1h_input_tokens !== undefined
                )
                    merge(creation, "ephemeral_1h_input_tokens", (v) => {
                        accumulator.longTtl = v;
                    });
                // Pi defaults message_start output to 0 and lets later deltas
                // overwrite it, so only input presence anchors the stream.
                if (accumulator.input !== undefined)
                    accumulator.seenStart = true;
            }
        } else if (record.type === "message_delta") {
            const usage = shapeRecord(record.usage);
            if (usage) {
                merge(usage, "input_tokens", (v) => {
                    accumulator.input = v;
                });
                merge(usage, "output_tokens", (v) => {
                    accumulator.output = v;
                });
                merge(usage, "cache_read_input_tokens", (v) => {
                    accumulator.cacheRead = v;
                });
                merge(usage, "cache_creation_input_tokens", (v) => {
                    accumulator.cacheWrite = v;
                });
                const creation = shapeRecord(usage.cache_creation);
                if (
                    creation &&
                    creation.ephemeral_1h_input_tokens !== undefined
                )
                    merge(creation, "ephemeral_1h_input_tokens", (v) => {
                        accumulator.longTtl = v;
                    });
                const thinking = shapeRecord(
                    usage.output_tokens_details,
                )?.thinking_tokens;
                if (thinking !== undefined)
                    merge(
                        { thinking_tokens: thinking },
                        "thinking_tokens",
                        (v) => {
                            accumulator.reasoning = v;
                        },
                    );
            }
        }
        return { terminal: record.type === "message_stop" };
    },
    rawUsage(accumulator) {
        if (!accumulator.seenStart || accumulator.invalid) return null;
        const cacheWrite = accumulator.cacheWrite ?? 0;
        const longTtl = accumulator.longTtl ?? 0;
        if (longTtl > cacheWrite) return null;
        const output = accumulator.output ?? 0;
        if (
            accumulator.reasoning !== undefined &&
            accumulator.reasoning > output
        )
            return null;
        return {
            input: accumulator.input ?? 0,
            output,
            cacheRead: accumulator.cacheRead ?? 0,
            cacheWrite,
            reasoning: accumulator.reasoning,
            longTtlCacheWrite: longTtl,
        };
    },
};

type GoogleAccumulator = {
    usage: RawUsageCounters | null;
    lastValid: boolean;
};
const googleExtractor: WireShapeExtractor<GoogleAccumulator> = {
    known: true,
    eofTerminal: true,
    createAccumulator: () => ({ usage: null, lastValid: false }),
    inspect(accumulator, frame) {
        const record = shapeRecord(frame);
        if (!record) return { terminal: false };
        const candidates = Array.isArray(record.candidates)
            ? record.candidates
            : [];
        const finishReason = shapeRecord(candidates[0])?.finishReason;
        const metadata = shapeRecord(record.usageMetadata);
        if (metadata) {
            const prompt = shapeCounter(metadata.promptTokenCount);
            const candidatesCount = shapeCounter(metadata.candidatesTokenCount);
            const cachedRaw = metadata.cachedContentTokenCount;
            const cached =
                cachedRaw === undefined ? 0 : shapeCounter(cachedRaw);
            const thoughtsRaw = metadata.thoughtsTokenCount;
            const thoughts =
                thoughtsRaw === undefined ? 0 : shapeCounter(thoughtsRaw);
            const totalRaw = metadata.totalTokenCount;
            const total =
                totalRaw === undefined ? undefined : shapeCounter(totalRaw);
            // Pi overwrites usage per chunk and bills from components, never
            // from totalTokenCount. A total below the component sum would
            // contradict the billed basis; a larger total cannot hide an
            // undercount of the independently reconciled components.
            if (
                prompt === undefined ||
                candidatesCount === undefined ||
                cached === undefined ||
                thoughts === undefined ||
                (totalRaw !== undefined && total === undefined) ||
                cached > prompt ||
                (total !== undefined &&
                    total < prompt + candidatesCount + thoughts)
            )
                accumulator.lastValid = false;
            else {
                accumulator.lastValid = true;
                accumulator.usage = {
                    input: prompt - cached,
                    output: candidatesCount + thoughts,
                    cacheRead: cached,
                    cacheWrite: 0,
                    reasoning: thoughts,
                };
            }
        }
        return {
            terminal:
                typeof finishReason === "string" && finishReason.length > 0,
        };
    },
    rawUsage(accumulator) {
        return accumulator.lastValid ? accumulator.usage : null;
    },
};

const unknownWireShapeExtractor: WireShapeExtractor<unknown> = {
    known: false,
    eofTerminal: true,
    createAccumulator: () => undefined,
    inspect: () => ({ terminal: false }),
    rawUsage: () => null,
};

/**
 * The single extractor table the stream observer and settlement ask for terminal
 * detection, provider errors and raw counters. Unknown shapes are never refused;
 * they simply never produce verifiable counters.
 *
 * The wire is re-parsed here instead of trusting Pi's `onProviderStreamEvent`
 * callback because verification must stay independent of SDK parsing choices:
 * the `[DONE]` sentinel never reaches Pi events as data, retained response
 * bytes replay through this same observer, and HTTP error bodies that never
 * become SDK events are still classified.
 */
export const wireShapeExtractors: Record<
    string,
    WireShapeExtractor<unknown>
> = {
    "openai-responses": responsesExtractor,
    "openai-codex-responses": responsesExtractor,
    "azure-openai-responses": responsesExtractor,
    "openai-completions": completionsExtractor,
    "anthropic-messages": anthropicExtractor,
    "google-generative-ai": googleExtractor,
    "google-vertex": googleExtractor,
};

export function extractorForShape(api: string): WireShapeExtractor<unknown> {
    return wireShapeExtractors[api] ?? unknownWireShapeExtractor;
}
