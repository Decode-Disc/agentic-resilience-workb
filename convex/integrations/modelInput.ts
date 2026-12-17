import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import type { CompletionTransport } from "@convex/execution/agentDefinition";
import { executionError } from "@convex/execution/errors";
import type { AgentOperationDefinition } from "@convex/execution/executionProtocol";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/operationNames";
import { operationResultKey } from "@convex/execution/operationResults";
import { nativeOutputPolicy } from "@convex/modelRequestPolicy";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { asSchema, type JSONSchema7, jsonSchema, type ToolSet, tool } from "ai";
import { convexToZod } from "convex-helpers/server/zod4";
import { z } from "zod";
import {
    type ModelRoute,
    modelCallSettings,
    SIMULATION_MODEL_ROUTE,
} from "./modelRouting";
import inputProfiles from "./piInputProfiles.json";

export const PI_MISSION_EXTENSION = "workbench";
export const PI_MISSION_INPUT =
    "Continue the authorized mission using its current required state. Return its domain completion JSON when its work is complete.";
export const PI_NATIVE_COMPLETION_MISSION_INPUT = `Continue the authorized mission using its current required state. Call ${SUBMIT_COMPLETION_TOOL} alone when its work is complete.`;

export function piMissionInput(completionTransport?: CompletionTransport) {
    return completionTransport === "native_tool"
        ? PI_NATIVE_COMPLETION_MISSION_INPUT
        : PI_MISSION_INPUT;
}

/** Pins the effective model tool declarations independently of object-key order and SDK metadata. */
export function modelToolSetKey(
    tools: readonly {
        name: string;
        description: string;
        parameters: unknown;
    }[],
) {
    const wireTools: unknown = JSON.parse(
        JSON.stringify(
            tools
                .map(({ name, description, parameters }) => {
                    if (
                        !parameters ||
                        typeof parameters !== "object" ||
                        Array.isArray(parameters)
                    )
                        throw executionError("model_tool_schema_invalid");
                    return {
                        name,
                        description,
                        parameters: { ...parameters, "~standard": undefined },
                    };
                })
                .sort((a, b) =>
                    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
                ),
        ),
    );
    return sha256Hex(stableStringify(wireTools));
}

/** Canonical counterpart of the declarations actually retained in Pi's request transcript. */
export async function agentToolSetKey(
    operations: Record<
        string,
        Pick<AgentOperationDefinition, "description" | "inputValidator"> &
            Partial<Pick<AgentOperationDefinition, "resultValidator">> & {
                resultContractKey?: string;
            }
    >,
) {
    return modelToolSetKey(
        await Promise.all(
            Object.entries(operations).map(async ([name, operation]) => ({
                name,
                description: operation.description,
                parameters: await asSchema(agentOperationInputSchema(operation))
                    .jsonSchema,
            })),
        ),
    );
}

/** One native user entry can carry an admitted FIFO lot; exact message references stay in its manifest. */
export function nativeAnalystInput(
    messages: readonly { text: string }[],
): string {
    return messages.map((message) => message.text).join("\n\n");
}

export function requiredAnalystInput(prompt: string): string {
    const snapshot: {
        conversationInstructions?: { messages: { text: string }[] } | null;
    } = JSON.parse(prompt);
    return nativeAnalystInput(
        snapshot.conversationInstructions?.messages ?? [],
    );
}

/** Pi's documented default section wrapper is part of the versioned native preparation contract. */
export function piInstructionSection(instructions: string) {
    return `<instructions>\n${instructions}\n</instructions>`;
}

export const PI_STATE_SECTION = "workbench_current_state";

/** The state section is rebuilt for each model call, after the history it summarizes. */
export const PI_MISSION_STATE_TIME_ORDER =
    "Current mission state, computed for this model call. It already includes the effects of every operation and observation in the conversation below; do not count them again.";

/** Shared native section rendering for runtime and offline wire calibration. */
export function piMissionStateText(
    instructions: string,
    prompt: string,
    nativeConversation = false,
    contextRendering?: "separated_v1",
) {
    return `${nativeConversation || contextRendering === "separated_v1" ? "" : `${instructions}\n\n`}${PI_MISSION_STATE_TIME_ORDER}\nRequired current mission state:\n${prompt}`;
}

/**
 * Render-time only: the canonical hashed input keeps `deadlineAt` alone, so the
 * freshness fence never compares two different instants. A timestamp of 0 is the
 * calibration sentinel and leaves the prompt untouched.
 */
function promptWithRemainingTime(prompt: string, now: number): string {
    if (!Number.isFinite(now) || now <= 0) return prompt;
    try {
        const parsed: unknown = JSON.parse(prompt);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            return prompt;
        const constraints = (parsed as { constraints?: unknown }).constraints;
        if (
            !constraints ||
            typeof constraints !== "object" ||
            Array.isArray(constraints)
        )
            return prompt;
        const deadlineAt = (constraints as { deadlineAt?: unknown }).deadlineAt;
        if (typeof deadlineAt !== "number" || !Number.isFinite(deadlineAt))
            return prompt;
        (constraints as { remainingMs: number }).remainingMs = Math.max(
            0,
            Math.floor(deadlineAt - now),
        );
        return JSON.stringify(parsed);
    } catch {
        return prompt;
    }
}

/** Keeps required state outside Pi's lossy summary; profile generation uses this exact rendering. */
export function piMissionMessages(
    instructions: string,
    prompt: string,
    history: TranscriptContext["messages"],
    timestamp = Date.now(),
    nativeConversation = false,
    contextRendering?: "separated_v1",
): TranscriptContext["messages"] {
    return [
        {
            role: "system",
            content: piMissionStateText(
                instructions,
                promptWithRemainingTime(prompt, timestamp),
                nativeConversation,
                contextRendering,
            ),
            timestamp,
        },
        ...history,
    ];
}

/** Simulation has its own complete input envelope; model-irrelevant clock metadata stays in the exact Pi log. */
export function preparePiSimulationRequest(
    messages: TranscriptContext["messages"],
) {
    const generation = modelCallSettings(SIMULATION_MODEL_ROUTE).generation;
    const normalized = messages.map((message) => ({
        ...message,
        timestamp: 0,
    }));
    return {
        messages: normalized,
        effectiveMaxOutputTokens: generation.maxOutputTokens,
        json: JSON.stringify({
            version: 1,
            backend: "pi-durable",
            route: SIMULATION_MODEL_ROUTE,
            messages: normalized,
            settings: {
                maxTokens: generation.maxOutputTokens,
                maxRetries: generation.maxRetries,
                temperature: generation.temperature,
            },
        }),
    };
}

/** Routing and the serialized journal envelope are shared with native preflight calibration. */
export function preparePiModelPayload(
    payload: object,
    route: ModelRoute,
    options?: { explicitMaxTokens?: number },
) {
    const { request, generation } = modelCallSettings(route);
    const native = payload as {
        max_tokens?: number;
        max_completion_tokens?: number;
        temperature?: number;
    };
    const prepared = { ...native, ...request };
    if (generation.temperature === undefined) delete prepared.temperature;
    else prepared.temperature = generation.temperature;
    const policy = nativeOutputPolicy(route, native, options);
    const effectiveMaxOutputTokens = policy.effectiveMaxOutputTokens;
    if (policy.wire !== "native") {
        delete prepared.max_tokens;
        delete prepared.max_completion_tokens;
        if (policy.wire !== "omit")
            prepared[policy.wire] = policy.effectiveMaxOutputTokens;
    }
    return {
        payload: prepared,
        effectiveMaxOutputTokens,
        json: JSON.stringify({
            version: 1,
            backend: "pi-durable",
            input: prepared,
        }),
    };
}

function modelInputSchema<Schema extends z.ZodObject>(
    validator: Schema,
    convexIdPaths: readonly { path: string; table: string }[] = [],
) {
    const strictValidator = validator.description
        ? validator.strict().describe(validator.description)
        : validator.strict();
    type Input = z.output<typeof strictValidator>;
    let cachedSchema: JSONSchema7 | undefined;
    const createJsonSchema = () => {
        if (cachedSchema) return cachedSchema;
        const convertedIdPaths = new Set<string>();
        const schema = z.toJSONSchema(strictValidator, {
            target: "draft-7",
            unrepresentable: "any",
            override: ({ zodSchema, jsonSchema, path }) => {
                if (!(zodSchema instanceof z.ZodCustom)) return;
                const idPath = path.join(".");
                const fieldPath = idPath.replace(/^properties\./, "");
                const identity = convexIdPaths.find(
                    (id) => id.path === fieldPath,
                );
                if (!identity)
                    throw new Error(
                        `Unsupported custom model input schema at ${idPath}`,
                    );
                convertedIdPaths.add(fieldPath);
                jsonSchema.type = "string";
                jsonSchema.description =
                    zodSchema.description ??
                    `Id<${identity.table}>: copy an observed identifier of this type; identifiers from other tables are invalid.`;
            },
        });
        if (
            convertedIdPaths.size !== convexIdPaths.length ||
            convexIdPaths.some((id) => !convertedIdPaths.has(id.path))
        )
            throw new Error("Canonical Convex ID schema was not converted");
        // Zod declares a cross-draft union; the explicit target above produces draft-7.
        cachedSchema = schema as JSONSchema7;
        return cachedSchema;
    };

    return jsonSchema<Input>(createJsonSchema, {
        validate: (value) => {
            const parsed = strictValidator.safeParse(value);
            return parsed.success
                ? { success: true, value: parsed.data }
                : { success: false, error: parsed.error };
        },
    });
}

/** Walk the canonical validator so nested IDs retain the same narrow conversion as root fields. */
type CanonicalValidator = import("convex/values").Validator<
    unknown,
    "required" | "optional",
    string
>;
function convexIdPaths(
    validator: CanonicalValidator,
    path = "",
): { path: string; table: string }[] {
    if (validator.kind === "id" && "tableName" in validator)
        return [
            {
                path: path.replace(/^properties\./, ""),
                table: String(validator.tableName),
            },
        ];
    if (validator.kind === "object" && "fields" in validator)
        return Object.entries(
            validator.fields as Record<string, CanonicalValidator>,
        ).flatMap(([key, value]) =>
            convexIdPaths(
                value,
                path ? `${path}.properties.${key}` : `properties.${key}`,
            ),
        );
    if (validator.kind === "array" && "element" in validator)
        return convexIdPaths(
            validator.element as CanonicalValidator,
            `${path}.items`,
        );
    if (validator.kind === "union" && "members" in validator)
        return (validator.members as CanonicalValidator[]).flatMap(
            (member, index) => convexIdPaths(member, `${path}.anyOf.${index}`),
        );
    return [];
}

const canonicalInputSchemas = new WeakMap<
    AgentOperationDefinition["inputValidator"],
    ReturnType<typeof modelInputSchema>
>();
const authoredInputSchemas = new WeakMap<
    AgentOperationDefinition["inputValidator"],
    WeakMap<z.ZodObject, ReturnType<typeof modelInputSchema>>
>();

/** Immutable canonical validators share their converted schema across calibration and both generation engines. */
export function agentOperationInputSchema(
    operation: Pick<
        AgentOperationDefinition,
        "inputValidator" | "inputZodSchema"
    >,
) {
    if (!operation.inputZodSchema) {
        let schema = canonicalInputSchemas.get(operation.inputValidator);
        if (schema) return schema;
        schema = modelInputSchema(
            convexToZod(operation.inputValidator),
            convexIdPaths(operation.inputValidator),
        );
        canonicalInputSchemas.set(operation.inputValidator, schema);
        return schema;
    }
    let cache = authoredInputSchemas.get(operation.inputValidator);
    if (!cache) {
        cache = new WeakMap();
        authoredInputSchemas.set(operation.inputValidator, cache);
    }
    let schema = cache.get(operation.inputZodSchema);
    if (schema) return schema;
    schema = modelInputSchema(
        operation.inputZodSchema,
        convexIdPaths(operation.inputValidator),
    );
    cache.set(operation.inputZodSchema, schema);
    return schema;
}

export function createAgentTools(
    operations: Record<
        string,
        Pick<
            AgentOperationDefinition,
            "description" | "inputValidator" | "inputZodSchema"
        >
    >,
): ToolSet {
    return Object.fromEntries(
        Object.entries(operations).map(([name, operation]) => [
            name,
            tool({
                description: operation.description,
                inputSchema: agentOperationInputSchema(operation),
            }),
        ]),
    );
}

type AgentInput = {
    instructions: string;
    prompt: string;
    operations: Record<
        string,
        Pick<
            AgentOperationDefinition,
            "description" | "inputValidator" | "inputZodSchema"
        > &
            Partial<Pick<AgentOperationDefinition, "resultValidator">> & {
                resultContractKey?: string;
            }
    >;
    nativeRoute?: ModelRoute;
    nativeConversation?: boolean;
    contextRendering?: "separated_v1";
    completionTransport?: CompletionTransport;
};

/** Fingerprints every application-owned part of the required native request. SDK versions are checked by calibration. */
export async function piInputProfileKey(args: AgentInput): Promise<string> {
    return sha256Hex(
        stableStringify({
            ...(args.contextRendering
                ? {
                      contextRendering: args.contextRendering,
                      rootInstructions: args.instructions,
                  }
                : {}),
            ...(args.nativeConversation
                ? { nativeInstructions: args.instructions }
                : {}),
            ...(args.completionTransport
                ? { completionTransport: args.completionTransport }
                : {}),
            requiredMessage: piMissionMessages(
                args.instructions,
                "",
                [],
                0,
                args.nativeConversation,
                args.contextRendering,
            ),
            tools: await serializedTools(args.operations),
            resultContracts: Object.fromEntries(
                Object.entries(args.operations)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([name, operation]) => [
                        name,
                        operation.resultContractKey ??
                            (operation.resultValidator
                                ? operationResultKey(operation.resultValidator)
                                : null),
                    ]),
            ),
            resultRendering: 2,
            continuation: piMissionInput(args.completionTransport),
            extension: PI_MISSION_EXTENSION,
            route: args.nativeRoute
                ? {
                      model: args.nativeRoute.model,
                      provider: args.nativeRoute.provider,
                  }
                : undefined,
            ...(args.nativeRoute?.profileKey
                ? { configuration: args.nativeRoute.profileKey }
                : {}),
            settings: args.nativeRoute
                ? modelCallSettings(args.nativeRoute).request
                : null,
            temperature: args.nativeRoute
                ? (modelCallSettings(args.nativeRoute).generation.temperature ??
                  null)
                : null,
            verifiedRouteMaxOutputTokens:
                args.nativeRoute?.descriptor?.verifiedRouteMaxOutputTokens ??
                null,
            nativeOutputPolicy: "model_context_v2",
            maxTokens: args.nativeRoute?.descriptor?.maxTokens ?? null,
            simulationEnvelope:
                args.nativeRoute?.model === SIMULATION_MODEL_ROUTE.model &&
                args.nativeRoute.provider === SIMULATION_MODEL_ROUTE.provider
                    ? preparePiSimulationRequest(
                          piMissionMessages(
                              args.instructions,
                              "",
                              [],
                              0,
                              args.nativeConversation,
                              args.contextRendering,
                          ),
                      ).json
                    : undefined,
        }),
    );
}

async function serializedTools(operations: AgentInput["operations"]) {
    const tools = await Promise.all(
        Object.entries(createAgentTools(operations)).map(
            async ([name, operation]) => ({
                name,
                description: operation.description,
                inputSchema: await asSchema<unknown>(operation.inputSchema)
                    .jsonSchema,
            }),
        ),
    );
    return tools;
}

/** Native profiles count the exact fixed envelope plus the once-escaped required JSON; other engines keep their canonical input. */
export async function agentInputByteLength(
    args: AgentInput,
    lookupProfile?: (key: string) => Promise<number | undefined>,
): Promise<number> {
    if (args.nativeRoute) {
        const profiles: Record<string, number> = inputProfiles.profiles;
        const key = await piInputProfileKey(args);
        const overhead = args.nativeRoute.profileKey
            ? await lookupProfile?.(key)
            : profiles[key];
        if (overhead === undefined)
            throw executionError("model_input_profile_unavailable");
        return (
            overhead +
            new TextEncoder().encode(JSON.stringify(args.prompt)).length -
            2 +
            (args.nativeConversation
                ? new TextEncoder().encode(
                      JSON.stringify(requiredAnalystInput(args.prompt)),
                  ).length -
                  new TextEncoder().encode(
                      JSON.stringify(piMissionInput(args.completionTransport)),
                  ).length
                : 0)
        );
    }
    const tools = await serializedTools(args.operations);
    return new TextEncoder().encode(
        JSON.stringify({
            instructions: args.instructions,
            prompt: args.prompt,
            tools,
        }),
    ).length;
}
