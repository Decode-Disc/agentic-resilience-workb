import { framingModelInputs } from "@convex/domain/framingModelSchema";
import { adjustFramingInput } from "@convex/domain/workbenchContracts";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import { agentOperationInputSchema } from "@convex/integrations/modelInput";
import { piToolMetadata } from "@convex/integrations/piModelAdapter";
import { v } from "convex/values";
import { zid } from "convex-helpers/server/zod4";
import { validate } from "convex-helpers/validators";
import { assert, expect, test } from "vitest";
import { z } from "zod";

test("canonical nested and nullable Convex IDs serialize for every agent without a custom-schema allowlist", () => {
    const inputValidator = v.object({
        changes: v.array(
            v.object({
                captureId: v.id("sourceCaptures"),
                previous: v.union(v.id("aiTaskResults"), v.null()),
            }),
        ),
    });
    const schema = agentOperationInputSchema({ inputValidator }).jsonSchema;
    expect(schema).toMatchObject({
        type: "object",
        required: ["changes"],
        additionalProperties: false,
        properties: {
            changes: {
                type: "array",
                items: {
                    type: "object",
                    required: ["captureId", "previous"],
                    additionalProperties: false,
                    properties: {
                        captureId: {
                            type: "string",
                            description:
                                expect.stringContaining("Id<sourceCaptures>"),
                        },
                        previous: {
                            anyOf: expect.arrayContaining([
                                {
                                    type: "string",
                                    description:
                                        expect.stringContaining(
                                            "Id<aiTaskResults>",
                                        ),
                                },
                                { type: "null" },
                            ]),
                        },
                    },
                },
            },
        },
    });
});

test("Workbench v21 describes framing scope, candidate membership and the active message ID in the native tool", () => {
    const tool = agentToolSchemas(
        getAgentDefinition("workbench_v1"),
    ).adjust_framing;
    expect(tool).toBeDefined();
    if (!tool) throw new Error("adjust_framing unavailable");
    expect(agentOperationInputSchema(tool).jsonSchema).toMatchObject({
        properties: {
            messageId: {
                type: "string",
                description: expect.stringMatching(/active.*message/i),
            },
            content: {
                properties: {
                    scope: { description: expect.any(String) },
                    questions: {
                        items: {
                            properties: {
                                candidateIds: {
                                    description: expect.any(String),
                                },
                            },
                        },
                    },
                },
            },
            eventBasis: { description: expect.any(String) },
        },
    });
});

test("the framing save keeps one strict declaration before and after the first saved program", async () => {
    const definition = getAgentDefinition("workbench_v1");
    const q = {
        id: "control",
        text: "Who decides?",
        shortLabel: "Control",
        rationale: "Assess authority.",
        candidateIds: ["a", "b"],
    };
    for (const single of [true, false]) {
        const declarations = [];
        for (const scope of ["", "Ordering"]) {
            const messages = (single ? ["one"] : ["one", "two"]).map(
                (messageId) => ({ messageId, text: "Investigate." }),
            );
            const tool = agentToolSchemas(definition, {
                framing: {
                    revision: 1,
                    fixed: false,
                    scope,
                },
                conversationInstructions: { messages },
            }).adjust_framing;
            assert(tool?.inputZodSchema);
            declarations.push({
                description: tool.description,
                schema: await agentOperationInputSchema(tool).jsonSchema,
            });
            expect(tool.description).not.toContain("rationale");
            expect(
                await agentOperationInputSchema(tool).jsonSchema,
            ).toMatchObject({
                properties: {
                    content: {
                        properties: {
                            questions: {
                                items: {
                                    properties: {
                                        rationale: {
                                            description:
                                                expect.stringContaining(
                                                    "Keep company and event claims out of it.",
                                                ),
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            });
            const candidate = {
                kind: "unresolved_event",
                activityExcerpt: "Ordering",
                eventPhrase: "the release",
                candidates: [
                    {
                        id: "a",
                        label: "Dispatch",
                        basis: { kind: "public", references: ["p"] },
                    },
                ],
            };
            const input = {
                content: { scope: "Ordering", questions: [q] },
                eventBasis: candidate,
                ...(single ? {} : { messageId: "one" }),
            };
            expect(tool.inputZodSchema.safeParse(input).success).toBe(true);
            expect(
                validate(adjustFramingInput, {
                    content: input.content,
                    eventBasis: candidate,
                    expectedRevision: 1,
                }),
            ).toBe(true);
            expect(
                tool.inputZodSchema.safeParse({
                    ...input,
                    eventBasis: { kind: "unresolved_event" },
                }).success,
            ).toBe(false);
            expect(
                tool.inputZodSchema.safeParse({
                    ...input,
                    eventBasis: undefined,
                }).success,
            ).toBe(false);
            expect(
                tool.inputZodSchema.safeParse({
                    ...input,
                    eventBasis: { kind: "saved" },
                }).success,
            ).toBe(true);
            expect(
                tool.inputZodSchema.safeParse({
                    ...input,
                    messageId: single ? "two" : undefined,
                }).success,
            ).toBe(false);
            if (!single)
                expect(
                    agentOperationInputSchema(tool).jsonSchema,
                ).toMatchObject({
                    properties: {
                        messageId: {
                            description:
                                expect.stringMatching(/active.*message/i),
                        },
                    },
                });
        }
        expect(declarations[1]).toEqual(declarations[0]);
    }
    const canonical = adjustFramingInput.omit("expectedRevision");
    assert("json" in canonical);
    expect(
        framingModelInputs.multiple.inputValidator.omit("messageId"),
    ).toHaveProperty("json", canonical.json);
});

test("default agentToolSchemas preserves authored inputZodSchema descriptions into JSON Schema and Pi metadata", async () => {
    const inputZodSchema = z.strictObject({
        target: z.string().describe("Identifier for the target capture."),
    });
    const tools = agentToolSchemas({
        operations: {
            inspect_target: {
                version: 1,
                effectKind: "read",
                description: "Inspect target.",
                inputValidator: v.object({ target: v.string() }),
                inputZodSchema,
                resultValidator: z.strictObject({ ok: z.literal(true) }),
                pin: async () => ({
                    kind: "unavailable",
                    code: "operation_not_allowed",
                }),
                identity: () => "inspect_target",
                validateOutcome: (_request, outcome) => outcome,
                execute: async () => ({
                    outcome: { kind: "success", value: { ok: true } },
                }),
            },
        },
    });
    assert(tools.inspect_target);
    expect(tools.inspect_target.inputZodSchema).toBe(inputZodSchema);
    expect(
        agentOperationInputSchema(tools.inspect_target).jsonSchema,
    ).toMatchObject({
        properties: {
            target: {
                type: "string",
                description: "Identifier for the target capture.",
            },
        },
    });
    expect(
        (await piToolMetadata("inspect_target", tools.inspect_target))
            .parameters,
    ).toMatchObject({
        properties: {
            target: {
                type: "string",
                description: "Identifier for the target capture.",
            },
        },
    });
});

test("agentOperationInputSchema preserves root object description with strict validation", async () => {
    const inputValidator = v.object({ note: v.string() });
    const inputZodSchema = z
        .object({ note: z.string().describe("Summary note.") })
        .describe("Root schema guidance.");
    const schema = agentOperationInputSchema({
        inputValidator,
        inputZodSchema,
    });
    expect(schema.jsonSchema).toMatchObject({
        type: "object",
        description: "Root schema guidance.",
        additionalProperties: false,
        properties: {
            note: {
                type: "string",
                description: "Summary note.",
            },
        },
    });
    expect(schema.validate).toBeDefined();
    expect(await schema.validate?.({ note: "valid" })).toMatchObject({
        success: true,
    });
    expect(
        await schema.validate?.({ note: "valid", unexpected: true }),
    ).toMatchObject({
        success: false,
    });
});

test("authored schema cache isolates canonical validators in both fill orders", () => {
    const capturesValidator = v.object({ id: v.id("sourceCaptures") });
    const tasksValidator = v.object({ id: v.id("aiTaskResults") });

    const forwardZod = z.strictObject({ id: zid("sourceCaptures") });
    const capturesFirst = agentOperationInputSchema({
        inputValidator: capturesValidator,
        inputZodSchema: forwardZod,
    }).jsonSchema;
    const tasksSecond = agentOperationInputSchema({
        inputValidator: tasksValidator,
        inputZodSchema: forwardZod,
    }).jsonSchema;
    expect(capturesFirst).toMatchObject({
        properties: {
            id: { description: expect.stringContaining("Id<sourceCaptures>") },
        },
    });
    expect(tasksSecond).toMatchObject({
        properties: {
            id: { description: expect.stringContaining("Id<aiTaskResults>") },
        },
    });

    const reverseZod = z.strictObject({ id: zid("sourceCaptures") });
    const tasksFirst = agentOperationInputSchema({
        inputValidator: tasksValidator,
        inputZodSchema: reverseZod,
    }).jsonSchema;
    const capturesSecond = agentOperationInputSchema({
        inputValidator: capturesValidator,
        inputZodSchema: reverseZod,
    }).jsonSchema;
    expect(tasksFirst).toMatchObject({
        properties: {
            id: { description: expect.stringContaining("Id<aiTaskResults>") },
        },
    });
    expect(capturesSecond).toMatchObject({
        properties: {
            id: { description: expect.stringContaining("Id<sourceCaptures>") },
        },
    });
});
