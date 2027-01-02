import { INITIAL_MODEL_CATALOG } from "@convex/integrations/modelRouting";
import { localBrowserFixturesEnabled } from "@convex/runWorkspace";

const DEFAULT_PARAMETERS = [
    "tools",
    "max_tokens",
    "reasoning",
    "structured_outputs",
] as const;
const DEFAULT_PRICING = {
    prompt: "0.00000003",
    completion: "0.0000001",
    input_cache_read: "0.00000001",
} as const;
const DEEPSEEK = "deepseek/deepseek-v4.1-flash-1017";
const DEEPSEEK_OFFERS = [
    {
        tag: "deepseek/fp8",
        pricing: {
            prompt: "0.00000004",
            completion: "0.0000003",
            input_cache_read: "0.00000001",
        },
    },
    {
        tag: "deepseek/base",
        pricing: {
            prompt: "0.000000135",
            completion: "0.00000023",
            input_cache_read: "0.00000001",
        },
    },
] as const;

/** A priced Anthropic route used to exercise price approval and host pinning without inference. */
const CLAUDE_HAIKU_METADATA = {
    model: "anthropic/claude-haiku-5.5",
    name: "Anthropic: Claude Haiku 5.5",
    context_length: 1_000_000,
    top_provider: { max_completion_tokens: 128_000 },
    pricing: {
        prompt: "0.0000001",
        completion: "0.0000005",
        input_cache_read: "0.00000001",
        input_cache_write: "0.000000125",
        overrides: [
            {
                min_prompt_tokens: 100000,
                prompt: "0.0000005",
                completion: "0.0000025",
                input_cache_read: "0.00000005",
                input_cache_write: "0.000000625",
            },
        ],
    },
    supported_parameters: [
        "tools",
        "max_tokens",
        "reasoning",
        "structured_outputs",
    ],
} as const;

function catalogRows() {
    return [
        ...INITIAL_MODEL_CATALOG.map((model, index) => ({
            id: model.model,
            name: `${model.model.split("/")[0]}: ${model.label}`,
            context_length: 131072,
            top_provider: { max_completion_tokens: 8192 },
            pricing: DEFAULT_PRICING,
            supported_parameters: DEFAULT_PARAMETERS,
            reasoning: {
                supported_efforts:
                    index === 0
                        ? ["none", "low", "medium", "high"]
                        : ["none", "high"],
                mandatory: false,
                default_effort: "none",
            },
        })),
        {
            id: CLAUDE_HAIKU_METADATA.model,
            name: CLAUDE_HAIKU_METADATA.name,
            context_length: CLAUDE_HAIKU_METADATA.context_length,
            top_provider: CLAUDE_HAIKU_METADATA.top_provider,
            pricing: CLAUDE_HAIKU_METADATA.pricing,
            supported_parameters: CLAUDE_HAIKU_METADATA.supported_parameters,
        },
    ];
}

function endpointsFor(model: string) {
    if (model === CLAUDE_HAIKU_METADATA.model)
        return [
            {
                tag: "anthropic",
                status: 0,
                context_length: CLAUDE_HAIKU_METADATA.context_length,
                max_completion_tokens:
                    CLAUDE_HAIKU_METADATA.top_provider.max_completion_tokens,
                pricing: CLAUDE_HAIKU_METADATA.pricing,
                supported_parameters:
                    CLAUDE_HAIKU_METADATA.supported_parameters,
            },
        ];
    const row = catalogRows().find((entry) => entry.id === model);
    if (!row) return [];
    const base = {
        status: 0,
        context_length: row.context_length,
        max_completion_tokens: row.top_provider.max_completion_tokens,
        supported_parameters: row.supported_parameters,
    };
    if (model === DEEPSEEK)
        return DEEPSEEK_OFFERS.map((offer) => ({
            ...base,
            tag: offer.tag,
            pricing: offer.pricing,
        }));
    return [{ ...base, pricing: row.pricing }];
}

/** Deterministic metadata for isolated browser runs; never inference or live qualification evidence. */
export function browserModelMetadata(url: string): unknown | undefined {
    if (process.env.E2E_MODEL_METADATA_FIXTURE !== "true") return undefined;
    if (!localBrowserFixturesEnabled())
        throw new Error(
            "Browser model metadata requires enabled loopback fixtures",
        );
    const encoded = url.match(
        /^https:\/\/openrouter\.ai\/api\/v1\/models\/([^/]+\/[^/]+)\/endpoints$/,
    )?.[1];
    if (encoded !== undefined) {
        const model = decodeURIComponent(encoded);
        return structuredClone({
            data: { id: model, endpoints: endpointsFor(model) },
        });
    }
    if (url !== "https://openrouter.ai/api/v1/models/user")
        throw new Error("No browser metadata fixture for this request");
    return structuredClone({ data: catalogRows() });
}
