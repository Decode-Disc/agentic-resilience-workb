import { operationInputValidator } from "@convex/execution/agentSchemas";
import { convexToZod } from "convex-helpers/server/zod";
import { expect, test } from "vitest";

const operationSchema = convexToZod(operationInputValidator);

test("accepts only the canonical saved-material operation inputs", () => {
    const operations = [
        { kind: "consult_mission_state" },
        { kind: "consult_mission_state", cursor: "history-cursor" },
        {
            kind: "search_available_material",
            reference:
                '{"version":2,"issuer":"capture","captureId":"sourceCaptures:approved"}',
            query: "pricing pressure",
        },
        {
            kind: "read_in_context",
            reference:
                '{"version":2,"issuer":"capture","captureId":"sourceCaptures:approved"}',
        },
    ];

    expect(
        operations.map((operation) => operationSchema.parse(operation)),
    ).toEqual(operations);
    expect(
        operationSchema.safeParse({
            kind: "search_available_material",
            reference:
                '{"version":2,"issuer":"capture","captureId":"sourceCaptures:approved"}',
        }).success,
    ).toBe(false);
    expect(
        operationSchema.safeParse({ kind: "invented_operation" }).success,
    ).toBe(false);
});
