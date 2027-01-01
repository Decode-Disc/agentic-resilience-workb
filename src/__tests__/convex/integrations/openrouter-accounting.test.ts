import {
    readGenerationCost,
    readReportedCost,
    readSpendingLimit,
} from "@convex/integrations/openRouterAccounting";
import { expect, test } from "vitest";

const byok = {
    cost: 0,
    is_byok: true,
    cost_details: { upstream_inference_cost: 0.0000041 },
};

test.each([
    ["the operator's key", byok, 0.0000041],
    [
        "a fee added to the operator's key",
        { ...byok, cost: 0.0000002 },
        0.0000043,
    ],
    ["OpenRouter credits", { cost: 0.0002, is_byok: false }, 0.0002],
    ["no payer reported", { cost: 0.0002 }, 0.0002],
    [
        "the operator's key without an upstream cost",
        { cost: 0, is_byok: true },
        undefined,
    ],
])("the recorded cost with %s", (_name, usage, expected) => {
    const cost = readReportedCost(usage);
    if (expected === undefined) expect(cost).toBeUndefined();
    else expect(cost).toBeCloseTo(expected, 12);
});

test.each([
    ["null", null],
    ["an array", [byok]],
    ["a string", "0.0000041"],
    ["negative cost", { ...byok, cost: -1 }],
    ["malformed cost details", { ...byok, cost_details: [] }],
    [
        "malformed upstream cost",
        { ...byok, cost_details: { upstream_inference_cost: "0.0000041" } },
    ],
])("untrusted usage %s records an unknown cost", (_name, usage) => {
    expect(readReportedCost(usage)).toBeUndefined();
});

test.each([
    [
        "an interrupted call paid with the operator's key",
        {
            id: "gen-billing",
            total_cost: 0,
            is_byok: true,
            upstream_inference_cost: 0.0000041,
        },
        0.0000041,
    ],
    [
        "an interrupted call with OpenRouter credits",
        { id: "gen-billing", total_cost: 0.0002, is_byok: false },
        0.0002,
    ],
    [
        "an interrupted call without an upstream cost",
        { id: "gen-billing", total_cost: 0, is_byok: true },
        undefined,
    ],
    ["a malformed generation", null, undefined],
])("the generation lookup with %s", (_name, data, expected) => {
    const cost = readGenerationCost(data);
    if (expected === undefined) expect(cost).toBeUndefined();
    else expect(cost).toBeCloseTo(expected, 12);
});

const refusal = (metadata: object) =>
    JSON.stringify({ error: { code: 403, message: "any text", metadata } });

test("a spending refusal is read from its limit source", () => {
    expect(
        readSpendingLimit(
            refusal({
                limit_source: "openrouter_workspace_budget",
                limit_usd: 30,
                spend_usd: 30.02,
                resets_at: "2027-01-04T00:00:00Z",
            }),
        ),
    ).toEqual({
        limit: "workspace",
        limitUsd: 30,
        spentUsd: 30.02,
        resetsAt: Date.UTC(2027, 0, 4),
    });
    expect(
        readSpendingLimit(
            refusal({ limit_source: "openrouter_key_limit", resets_at: null }),
        ),
    ).toEqual({ limit: "key" });
});

test("budget wording without a known limit source is not a spending refusal", () => {
    expect(
        readSpendingLimit(
            JSON.stringify({ error: { message: "Workspace budget exceeded" } }),
        ),
    ).toBeUndefined();
    expect(readSpendingLimit("<html>")).toBeUndefined();
});
