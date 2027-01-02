import type { Doc } from "@convex/_generated/dataModel";
import {
    SPENDING_LIMIT_REACHED,
    type SpendingLimit,
} from "@convex/domain/spendingLimit";
import {
    type CoherenceScores,
    RESPONSE_CONTROL_LIMITS,
    validCoherenceScores,
} from "@convex/domain/workbenchResponseControlContracts";
import {
    BASE_APPROVED_MODEL_PRICES,
    RESPONSE_CONTROL_METADATA_TIMEOUT_MS,
    resolveGenerationAuthority,
} from "@convex/resourcePolicy";
import { createBoundedModelFetch } from "./modelTransport";
import { readReportedCost } from "./openRouterAccounting";
import { readOpenRouterApiKey } from "./openRouterConfiguration";

const DECISIONS_ENDPOINT = "https://openrouter.ai/api/alpha/decisions";
const DECISIONS_MODELS_CATALOGUE_URL =
    "https://openrouter.ai/api/v1/models/user?output_modalities=decisions";
const CONTROLLER_MODEL_PATTERN = /^[\w~.-]+\/[\w.-]+$/;
function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

/** Verifies a response-controller model against OpenRouter's Decisions catalogue without inference. */
export async function verifyResponseControlModel(args: {
    model: string;
    timeoutMs?: number;
    fetch?: typeof fetch;
}): Promise<
    | { ok: true; model: string; contextWindowTokens: number }
    | {
          ok: false;
          reason: "model_not_compatible" | "configuration_unavailable";
      }
> {
    if (!CONTROLLER_MODEL_PATTERN.test(args.model))
        return { ok: false, reason: "model_not_compatible" };
    const apiKey = readOpenRouterApiKey()?.trim();
    if (!apiKey) return { ok: false, reason: "configuration_unavailable" };
    try {
        const fetchCatalogue = createBoundedModelFetch(
            { fetch: args.fetch },
            { responseTooLarge: false },
        );
        const timeoutMs = Math.min(
            RESPONSE_CONTROL_METADATA_TIMEOUT_MS,
            args.timeoutMs ?? RESPONSE_CONTROL_METADATA_TIMEOUT_MS,
        );
        const response = await fetchCatalogue(DECISIONS_MODELS_CATALOGUE_URL, {
            signal: AbortSignal.timeout(timeoutMs),
            headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (!response.ok)
            return { ok: false, reason: "configuration_unavailable" };
        const catalogue: unknown = await response.json();
        const entries =
            catalogue &&
            typeof catalogue === "object" &&
            "data" in catalogue &&
            Array.isArray(catalogue.data)
                ? catalogue.data
                : [];
        const matched: unknown = entries.find(
            (m: unknown) =>
                m && typeof m === "object" && "id" in m && m.id === args.model,
        );
        const pricing =
            matched && typeof matched === "object" && "pricing" in matched
                ? matched.pricing
                : undefined;
        const contextWindow =
            matched &&
            typeof matched === "object" &&
            "context_length" in matched
                ? matched.context_length
                : undefined;
        if (
            typeof contextWindow !== "number" ||
            !Number.isSafeInteger(contextWindow) ||
            contextWindow < 1 ||
            !pricing ||
            typeof pricing !== "object" ||
            !("prompt" in pricing) ||
            !("completion" in pricing) ||
            !Number.isFinite(Number(pricing.prompt)) ||
            Number(pricing.prompt) < 0 ||
            Number(pricing.prompt) * 1e6 > BASE_APPROVED_MODEL_PRICES.input ||
            Number(pricing.completion) !== 0
        )
            return { ok: false, reason: "model_not_compatible" };
        return {
            ok: true,
            model: args.model,
            contextWindowTokens: contextWindow,
        };
    } catch {
        return { ok: false, reason: "configuration_unavailable" };
    }
}
/** One native request, using the shared bounded HTTP reader and no provider pin or retry. */
export async function checkResponseCoherence(args: {
    requestJson: string;
    authority?: Pick<Doc<"agentMissions">, "resourcePolicy" | "deadlineAt">;
    apiKey: string;
    signal?: AbortSignal;
    fetch?: typeof fetch;
}) {
    const authority = resolveGenerationAuthority(args.authority, Date.now());
    if (authority.kind === "blocked")
        return {
            status: "unavailable" as const,
            reason: authority.code,
            scores: undefined,
            rawResponseJson: undefined,
            model: undefined,
            reportedCost: undefined,
            usage: undefined,
            httpStatus: undefined,
            spendingLimit: undefined,
            latencyMs: 0,
        };
    const state: { responseTooLarge: boolean; spendingLimit?: SpendingLimit } =
        { responseTooLarge: false };
    const boundedFetch = createBoundedModelFetch({ fetch: args.fetch }, state);
    const deadline = AbortSignal.timeout(authority.timeoutMs);
    const signal = args.signal
        ? AbortSignal.any([args.signal, deadline])
        : deadline;
    const startedAt = Date.now();
    const response = await boundedFetch(DECISIONS_ENDPOINT, {
        method: "POST",
        signal,
        headers: {
            Authorization: `Bearer ${args.apiKey}`,
            "Content-Type": "application/json",
        },
        body: args.requestJson,
    });
    const raw = await response.text();
    const rawResponseJson = raw.replaceAll(args.apiKey, "[REDACTED]");
    if (
        state.responseTooLarge ||
        new TextEncoder().encode(rawResponseJson).length >
            RESPONSE_CONTROL_LIMITS.responseBytes
    )
        return {
            status: "unavailable" as const,
            reason: "response_capacity",
            rawResponseJson: undefined,
            model: undefined,
            reportedCost: undefined,
            usage: undefined,
            httpStatus: response.status,
            spendingLimit: undefined,
            latencyMs: Date.now() - startedAt,
        };
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawResponseJson);
    } catch {
        parsed = undefined;
    }
    const body = record(parsed);
    const usage = record(body?.usage);
    const receipt = {
        model: typeof body?.model === "string" ? body.model : undefined,
        rawResponseJson,
        reportedCost: readReportedCost(usage),
        usage,
        httpStatus: response.status,
        spendingLimit: state.spendingLimit,
        latencyMs: Date.now() - startedAt,
    };
    if (!response.ok)
        return {
            ...receipt,
            status: "unavailable" as const,
            reason: state.spendingLimit
                ? SPENDING_LIMIT_REACHED
                : "provider_http_error",
        };
    if (parsed === undefined)
        return {
            ...receipt,
            status: "unavailable" as const,
            reason: "response_invalid",
        };
    const assessment = record(record(body?.answers)?.assessment);
    const probabilities = record(assessment?.probabilities);
    const scores: CoherenceScores | undefined =
        probabilities &&
        Object.keys(probabilities).length === 3 &&
        typeof probabilities.supported === "number" &&
        typeof probabilities.contradicted === "number" &&
        typeof probabilities.insufficient_information === "number"
            ? {
                  supported: probabilities.supported,
                  contradicted: probabilities.contradicted,
                  insufficient_information:
                      probabilities.insufficient_information,
              }
            : undefined;
    const valid =
        assessment?.type === "choice" &&
        scores &&
        validCoherenceScores(scores) &&
        typeof assessment.choice === "string" &&
        Object.keys(scores).includes(assessment.choice) &&
        typeof assessment.confidence === "number" &&
        assessment.confidence >= 0 &&
        assessment.confidence <= 1;
    return valid && scores
        ? { ...receipt, status: "checked" as const, scores }
        : {
              ...receipt,
              status: "unavailable" as const,
              reason: "response_invalid",
          };
}
