import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { internal } from "@convex/_generated/api";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/agentDefinition";
import { assert, expect, test, vi } from "vitest";
import { nativeToolReply } from "@/__tests__/setup/pi-native";
import { seedWorkflowOwnedSources } from "@/__tests__/setup/sources-workflow";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

type RenderedMessage = {
    role: string;
    content: string | Array<{ type: string; text: string }>;
};

function text(message: RenderedMessage): string {
    return typeof message.content === "string"
        ? message.content
        : message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("");
}

test("a Sources tool result carries the identity under which the next rendered state records that operation", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedWorkflowOwnedSources(900_000);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    const needs = preparation?.sourcesMission?.needs;
    assert(needs?.[0]);
    const bodies: string[] = [];
    vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const target = input instanceof Request ? input.url : String(input);
            if (target.startsWith("https://api.exa.ai/"))
                return Response.json({ results: [], searchTime: 1 });
            bodies.push(String(init?.body));
            return bodies.length === 1
                ? nativeToolReply("discover_sources_for_need", {
                      needId: needs[0]?.id,
                      query: "independent workflow evidence",
                  })
                : nativeToolReply(SUBMIT_COMPLETION_TOOL, {
                      kind: "complete",
                      needs: needs.map((need) => ({
                          needId: need.id,
                          unfinished: ["Preparation remains unfinished."],
                      })),
                  });
        },
    );
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.settle(300);

    expect(bodies.length).toBeGreaterThanOrEqual(2);
    const messages = (
        JSON.parse(bodies[1] ?? "{}") as { messages: RenderedMessage[] }
    ).messages;
    const toolResults = messages
        .filter((message) => message.role === "tool")
        .map((message) => JSON.parse(text(message)));
    expect(toolResults).toHaveLength(1);
    const stateText = messages
        .map(text)
        .find((content) => content.includes("Required current mission state:"));
    assert(stateText);
    const state = JSON.parse(
        stateText
            .split("Required current mission state:\n")[1]
            ?.split("\n")[0] ?? "null",
    );
    const work: Array<{ requestId: string }> = state.activeWork.work;
    expect(work).toHaveLength(1);
    expect(toolResults[0]).toMatchObject({
        kind: "success",
        requestId: work[0]?.requestId,
    });
    expect(stateText).toContain(
        "A tool result's requestId identifies the same operation wherever the state records a requestId.",
    );
}, 60_000);
