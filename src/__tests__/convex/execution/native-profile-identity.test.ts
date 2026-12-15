import { piInputProfileKey } from "@convex/integrations/modelInput";
import { v } from "convex/values";
import { expect, test } from "vitest";
import { z } from "zod";

test("native profile identity changes with the configured instruction bytes", async () => {
    const common = {
        prompt: "",
        operations: {},
        nativeConversation: true,
    };
    const first = "A";
    const second = "B";
    expect(new TextEncoder().encode(first).length).toBe(
        new TextEncoder().encode(second).length,
    );
    const nativeFirst = await piInputProfileKey({
        ...common,
        instructions: first,
    });
    const nativeSecond = await piInputProfileKey({
        ...common,
        instructions: second,
    });
    const legacyFirst = await piInputProfileKey({
        ...common,
        nativeConversation: false,
        instructions: first,
    });
    const legacySecond = await piInputProfileKey({
        ...common,
        nativeConversation: false,
        instructions: second,
    });
    expect(legacyFirst).not.toBe(legacySecond);
    expect(nativeFirst).not.toBe(nativeSecond);
});

test("native profile identity tracks tool schemas", async () => {
    const base = {
        prompt: "",
        operations: {},
        nativeConversation: true,
        instructions: "Measure me",
    };
    const withoutTool = await piInputProfileKey(base);
    const withTool = await piInputProfileKey({
        ...base,
        operations: {
            probe: {
                description: "Probe",
                inputValidator: v.object({ amount: v.number() }),
                inputZodSchema: z.object({ amount: z.number() }),
            },
        },
    });
    expect(withTool).not.toBe(withoutTool);
});
