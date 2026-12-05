import { framingModelInputs } from "@convex/domain/framingModelSchema";
import { unresolvedAdjustFramingInput } from "@convex/domain/workbenchContracts";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import { agentOperationInputSchema } from "@convex/integrations/modelInput";
import { v } from "convex/values";
import { validate } from "convex-helpers/validators";
import { assert, expect, test } from "vitest";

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

test("Workbench v20 describes framing scope, candidate membership and the active message ID in the native tool", () => {
    const tool = agentToolSchemas(
        getAgentDefinition("workbench_v1", 20),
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

test("initial and established v20 framing projections bind one active message and preserve the canonical stored input fields", () => {
    const definition = getAgentDefinition("workbench_v1", 20);
    const previousDescription = agentToolSchemas(
        getAgentDefinition("workbench_v1", 19),
    ).adjust_framing?.description;
    expect(previousDescription).toContain(
        "Keep company and event claims out of the rationale.",
    );
    const q = {
        id: "control",
        text: "Who decides?",
        shortLabel: "Control",
        rationale: "Assess authority.",
        candidateIds: ["a", "b"],
    };
    for (const initial of [true, false])
        for (const single of [true, false]) {
            const messages = (single ? ["one"] : ["one", "two"]).map(
                (messageId) => ({ messageId, text: "Investigate." }),
            );
            const tool = agentToolSchemas(definition, {
                framing: {
                    revision: 1,
                    fixed: false,
                    scope: initial ? "" : "Ordering",
                },
                conversationInstructions: { messages },
            }).adjust_framing;
            assert(tool?.inputZodSchema);
            expect(tool.description).toBe(previousDescription);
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
                validate(unresolvedAdjustFramingInput, {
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
            ).toBe(!initial);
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
    const canonical = unresolvedAdjustFramingInput.omit("expectedRevision");
    assert("json" in canonical);
    expect(
        framingModelInputs.established.multiple.inputValidator.omit(
            "messageId",
        ),
    ).toHaveProperty("json", canonical.json);
});
