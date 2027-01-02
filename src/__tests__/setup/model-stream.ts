import { expect } from "vitest";
/** Encodes existing external model fixtures as the provider's native SSE protocol. */
export function providerFixtureResponse(
    value: unknown,
    init?: ResponseInit,
): Response {
    if (
        !value ||
        typeof value !== "object" ||
        !("choices" in value) ||
        !Array.isArray(value.choices)
    )
        return Response.json(value, init);
    const choices = value.choices.map(
        (choice: {
            index?: number;
            message?: unknown;
            finish_reason?: unknown;
        }) => ({
            index: choice.index ?? 0,
            delta: choice.message ?? {},
            finish_reason: choice.finish_reason ?? null,
        }),
    );
    return new Response(
        `data: ${JSON.stringify({ ...value, choices })}\n\ndata: [DONE]\n\n`,
        {
            ...init,
            headers: {
                ...Object.fromEntries(new Headers(init?.headers)),
                "content-type": "text/event-stream",
            },
        },
    );
}

/** Keeps HTTP failures/malformed bodies intact while successful model fixtures use SSE. */
export function streamingModelFetch(fetchFixture: typeof fetch): typeof fetch {
    return async (input, init) => {
        const response = await fetchFixture(input, init);
        if (
            !response.ok ||
            !response.headers.get("content-type")?.includes("application/json")
        )
            return response;
        const requestBody =
            typeof init?.body === "string" ? JSON.parse(init.body) : null;
        if (!requestBody?.stream) return response;
        const body = await response
            .clone()
            .json()
            .catch(() => null);
        if (!body || typeof body !== "object" || !("choices" in body))
            return response;
        return providerFixtureResponse(body, {
            status: response.status,
            headers: response.headers,
        });
    };
}

/** Writes a documentary control as the examiner answers it: findings and need uses are lists, not keyed records. */
export function examinerReply(
    control: import("@convex/domain/sourcesContracts").DocumentaryControlV3,
) {
    return {
        findings: Object.entries(control.findings).map(
            ([contributionId, { needs, ...finding }]) => ({
                contributionId,
                ...finding,
                needs: Object.entries(needs).map(([needId, use]) => ({
                    needId,
                    use,
                })),
            }),
        ),
        restrictions: control.restrictions,
    };
}

/** Supplies supported context findings at the external documentary-model boundary. */
export function documentaryReply(init?: RequestInit) {
    const wire = JSON.parse(String(init?.body));
    const contributions: { id: string; needIds: string[] }[] = JSON.parse(
        wire.messages.at(-1).content,
    ).contributions;
    return providerFixtureResponse({
        id: "offline-valid",
        model: "z-ai/glm-5.3-flash",
        choices: [
            {
                index: 0,
                message: {
                    role: "assistant",
                    content: JSON.stringify(
                        examinerReply(
                            scopedFixtureControl(
                                contributions,
                                contributions.map(({ id }) => ({
                                    contributionId: id,
                                    conclusion: "supported",
                                    permittedUse: "context_only",
                                    diagnostic:
                                        "The exact quotation supports this context.",
                                })),
                            ),
                        ),
                    ),
                },
                finish_reason: "stop",
            },
        ],
        usage: {
            prompt_tokens: 10,
            completion_tokens: 10,
            total_tokens: 20,
            cost: 0.00001,
        },
    });
}

/** Maps per-contribution fixture choices to the retained control shape. */
export function scopedFixtureControl(
    contributions: readonly Pick<
        import("@convex/domain/sourcesContracts").DocumentaryContribution,
        "id" | "needIds"
    >[],
    findings: readonly {
        contributionId: string;
        conclusion: "supported" | "documentary_conflict" | "not_established";
        permittedUse: import("@convex/domain/sourcesContracts").DocumentaryUse;
        diagnostic: string;
    }[],
): import("@convex/domain/sourcesContracts").DocumentaryControlV3 {
    return {
        findings: Object.fromEntries(
            findings.map(({ contributionId, ...finding }) => [
                contributionId,
                {
                    ...finding,
                    needs: Object.fromEntries(
                        (
                            contributions.find(
                                ({ id }) => id === contributionId,
                            )?.needIds ?? []
                        ).map((needId) => [needId, finding.permittedUse]),
                    ),
                },
            ]),
        ),
        restrictions: [],
    };
}

type JsonSchemaNode = {
    description?: unknown;
    properties?: Record<string, JsonSchemaNode>;
    [key: string]: unknown;
};

function schemaContract(
    node: unknown,
    names: Set<string>,
    descriptions: Set<string>,
) {
    if (Array.isArray(node)) {
        for (const item of node) schemaContract(item, names, descriptions);
        return;
    }
    if (!node || typeof node !== "object") return;
    const schema = node as JsonSchemaNode;
    if (typeof schema.description === "string")
        descriptions.add(schema.description);
    for (const [key, value] of Object.entries(schema)) {
        if (key === "properties" && value && typeof value === "object")
            for (const name of Object.keys(value)) names.add(name);
        schemaContract(value, names, descriptions);
    }
}

/**
 * Asserts that a dispatched structured request states its whole response contract in the system message. Many
 * providers only use `response_format` to constrain decoding, so field names and descriptions reach the model only
 * through the prompt. The expectations are read from the dispatched schema itself, so new fields stay covered.
 */
export function expectResponseContractInSystemMessage(wire: {
    response_format?: { json_schema?: { schema?: unknown } };
    messages?: Array<{ role: string; content: unknown }>;
}) {
    const schema = wire.response_format?.json_schema?.schema;
    const names = new Set<string>();
    const descriptions = new Set<string>();
    schemaContract(schema, names, descriptions);
    expect(names.size).toBeGreaterThan(0);
    const system = (wire.messages ?? [])
        .filter((message) => message.role === "system")
        .map((message) =>
            typeof message.content === "string"
                ? message.content
                : Array.isArray(message.content)
                  ? message.content
                        .map((part: { text?: unknown }) =>
                            typeof part.text === "string" ? part.text : "",
                        )
                        .join("")
                  : "",
        )
        .join("\n");
    for (const name of names) expect(system).toContain(JSON.stringify(name));
    for (const description of descriptions)
        expect(system).toContain(JSON.stringify(description).slice(1, -1));
}
