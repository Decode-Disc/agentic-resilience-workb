import { INITIAL_MODEL_CATALOG } from "@convex/integrations/modelRouting";
import { localBrowserFixturesEnabled } from "@convex/runWorkspace";

/** A priced Anthropic route used to exercise price approval and host pinning without inference. */
const CLAUDE_HAIKU_METADATA = {
    model: "anthropic/claude-haiku-5.5",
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

/** Deterministic metadata for isolated browser runs; never inference or live qualification evidence. */
export function browserModelMetadata(url: string): unknown | undefined {
    if (process.env.E2E_MODEL_METADATA_FIXTURE !== "true") return undefined;
    if (!localBrowserFixturesEnabled())
        throw new Error(
            "Browser model metadata requires enabled loopback fixtures",
        );
    if (
        url ===
        `https://openrouter.ai/api/v1/models/${CLAUDE_HAIKU_METADATA.model}/endpoints`
    )
        return {
            data: {
                id: CLAUDE_HAIKU_METADATA.model,
                endpoints: [
                    {
                        tag: "anthropic",
                        status: 0,
                        context_length: CLAUDE_HAIKU_METADATA.context_length,
                        max_completion_tokens:
                            CLAUDE_HAIKU_METADATA.top_provider
                                .max_completion_tokens,
                    },
                ],
            },
        };
    const endpointModel = INITIAL_MODEL_CATALOG.find(
        (model) =>
            url ===
            `https://openrouter.ai/api/v1/models/${model.model.split("/").map(encodeURIComponent).join("/")}/endpoints`,
    );
    if (endpointModel)
        return {
            data: {
                id: endpointModel.model,
                endpoints: [
                    {
                        status: 0,
                        context_length: 131072,
                        max_completion_tokens: 8192,
                    },
                ],
            },
        };
    if (url !== "https://openrouter.ai/api/v1/models")
        throw new Error("No browser metadata fixture for this request");
    return {
        data: [
            ...INITIAL_MODEL_CATALOG.map((model, index) => ({
                id: model.model,
                context_length: 131072,
                top_provider: { max_completion_tokens: 8192 },
                pricing: {
                    prompt: "0.00000003",
                    completion: "0.0000001",
                    input_cache_read: "0.00000001",
                },
                supported_parameters: [
                    "tools",
                    "max_tokens",
                    "reasoning",
                    "structured_outputs",
                ],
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
                context_length: CLAUDE_HAIKU_METADATA.context_length,
                top_provider: CLAUDE_HAIKU_METADATA.top_provider,
                pricing: CLAUDE_HAIKU_METADATA.pricing,
                supported_parameters:
                    CLAUDE_HAIKU_METADATA.supported_parameters,
            },
        ],
    };
}
