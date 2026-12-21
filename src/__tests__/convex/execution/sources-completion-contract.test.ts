import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { agentToolSchemas } from "@convex/execution/agentDefinition";
import { piToolMetadata } from "@convex/integrations/piModelAdapter";
import { expect, test } from "vitest";

// The Source researcher's completion schema is its gap-declaration contract with the model; any change must be a deliberate, versioned edit.
test("the Source researcher completion schema sent to the model is pinned", async () => {
    const operations = agentToolSchemas(getAgentDefinition("sources_v1"));
    const completion = Object.entries(operations).find(
        ([name]) => name === "submit_completion",
    );
    expect(completion).toBeDefined();
    if (!completion) return;
    expect(
        await piToolMetadata(completion[0], completion[1]),
    ).toMatchSnapshot();
});
