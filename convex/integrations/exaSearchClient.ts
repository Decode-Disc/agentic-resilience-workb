import {
    isTransientProviderHttpStatus,
    type ObserveProviderDispatch,
    providerRetryAfterAt,
} from "@convex/domain/sourcePreparationAuthority";
import { SOURCE_SELECTION_PROPOSAL_TIMEOUT_MS as PROVIDER_TIMEOUT_MS } from "@convex/resourcePolicy";
import {
    createExaDiscoveryAdapter,
    type ExaSearchClient,
    readExaResponseJson,
} from "./exa";
import { readExaApiKey } from "./exaConfiguration";

/** A typed Exa search failure with its retry classification. */
export class DiscoveryRequestError extends Error {
    constructor(
        readonly code: string,
        readonly retryable: boolean,
        readonly retryAfterAt?: number,
        readonly httpStatus?: number,
    ) {
        super(code);
        this.name = "DiscoveryRequestError";
    }
}

export async function fetchExaSearch(
    apiKey: string,
    query: string,
    options: Parameters<ExaSearchClient["search"]>[1],
    requestSignal?: AbortSignal,
    observeDispatch?: ObserveProviderDispatch,
) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
    try {
        const signal = requestSignal
            ? AbortSignal.any([controller.signal, requestSignal])
            : controller.signal;
        signal.throwIfAborted();
        observeDispatch?.("unknown");
        const response = await fetch("https://api.exa.ai/search", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-api-key": apiKey,
            },
            // `false` opts out in the SDK; the HTTP API expects this field omitted.
            body: JSON.stringify({
                query,
                ...options,
                contents: options.contents || undefined,
            }),
            signal,
            redirect: "error",
        });
        observeDispatch?.("response_received");
        if (!response.ok) {
            const retryAfterAt = providerRetryAfterAt(
                response.headers.get("retry-after"),
                Date.now(),
            );
            await response.body?.cancel();
            throw new DiscoveryRequestError(
                `http_${response.status}`,
                isTransientProviderHttpStatus(response.status),
                retryAfterAt,
                response.status,
            );
        }
        const payload: unknown = await readExaResponseJson(response, signal);
        if (!payload || typeof payload !== "object") {
            throw new DiscoveryRequestError("invalid_response", false);
        }
        const record = payload as Record<string, unknown>;
        if (!Array.isArray(record.results)) {
            throw new DiscoveryRequestError("invalid_response", false);
        }
        const results = record.results.flatMap((value) => {
            if (!value || typeof value !== "object") return [];
            const result = value as Record<string, unknown>;
            if (
                typeof result.id !== "string" ||
                typeof result.url !== "string"
            ) {
                return [];
            }
            return [
                {
                    id: result.id,
                    url: result.url,
                    title:
                        typeof result.title === "string" ? result.title : null,
                    publishedDate:
                        typeof result.publishedDate === "string"
                            ? result.publishedDate
                            : undefined,
                    highlights:
                        Array.isArray(result.highlights) &&
                        result.highlights.every(
                            (highlight): highlight is string =>
                                typeof highlight === "string",
                        )
                            ? result.highlights
                            : undefined,
                },
            ];
        });
        const costDollars =
            record.costDollars && typeof record.costDollars === "object"
                ? (record.costDollars as Record<string, unknown>)
                : undefined;
        return {
            results,
            rejectedResults: record.results.length - results.length,
            searchTime:
                typeof record.searchTime === "number"
                    ? record.searchTime
                    : undefined,
            costDollars:
                typeof costDollars?.total === "number"
                    ? { total: costDollars.total }
                    : undefined,
        };
    } finally {
        clearTimeout(timeout);
    }
}

/** Configures HTTP discovery without dispatching a search. It reads metadata only unless excerpts are asked for. */
export function configuredExaHttpDiscovery() {
    const apiKey = readExaApiKey();
    if (!apiKey) return undefined;
    return (
        query: string,
        limit: number,
        {
            signal,
            observeDispatch,
            ...search
        }: {
            includeDomains?: ReadonlyArray<string>;
            excerpts?: true;
            signal?: AbortSignal;
            observeDispatch?: ObserveProviderDispatch;
        } = {},
    ) =>
        createExaDiscoveryAdapter({
            search: (text, options) =>
                fetchExaSearch(apiKey, text, options, signal, observeDispatch),
        }).search(query, limit, search);
}
