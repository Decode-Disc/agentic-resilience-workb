import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { internal } from "@convex/_generated/api";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/agentDefinition";
import { MAX_CONVEX_DOCUMENT_ID_CHARS } from "@convex/resourcePolicy";
import { assert, expect, test, vi } from "vitest";
import { nativeToolReply } from "@/__tests__/setup/pi-native";
import { seedWorkflowOwnedSources } from "@/__tests__/setup/sources-workflow";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

restoreTestGlobalsAfterEach();

const DISCOVERY_QUERIES = [
    "independent workflow evidence",
    "customer switching constraints",
];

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

test("each Sources tool result carries the identity under which the next rendered state records that operation", async () => {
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
            const query = DISCOVERY_QUERIES[bodies.length - 1];
            return query
                ? nativeToolReply("discover_sources_for_need", {
                      needId: needs[0]?.id,
                      query,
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

    // The request after both discoveries holds both results and the state that records them.
    expect(bodies.length).toBeGreaterThan(DISCOVERY_QUERIES.length);
    const messages = (
        JSON.parse(bodies[DISCOVERY_QUERIES.length] ?? "{}") as {
            messages: RenderedMessage[];
        }
    ).messages;
    const toolResults: Array<{ kind: string; requestId: string }> = messages
        .filter((message) => message.role === "tool")
        .map((message) => JSON.parse(text(message)));
    expect(toolResults).toHaveLength(DISCOVERY_QUERIES.length);
    const stateText = messages
        .map(text)
        .find((content) => content.includes("Required current mission state:"));
    assert(stateText);
    const state = JSON.parse(
        stateText
            .split("Required current mission state:\n")[1]
            ?.split("\n")[0] ?? "null",
    );
    const work: Array<{ requestId: string; discovery: { query: string } }> =
        state.activeWork.work;
    // Distinct identities in call order: a result rendered under another request's identity fails here.
    expect(toolResults.map(({ kind }) => kind)).toEqual(["success", "success"]);
    expect(toolResults.map(({ requestId }) => requestId)).toEqual(
        work.map(({ requestId }) => requestId),
    );
    expect(new Set(work.map(({ requestId }) => requestId)).size).toBe(2);
    expect(work.map(({ discovery }) => discovery.query)).toEqual(
        DISCOVERY_QUERIES,
    );
    for (const { requestId } of work)
        expect(requestId.length).toBeLessThanOrEqual(
            MAX_CONVEX_DOCUMENT_ID_CHARS,
        );
    expect(stateText).toContain("top-level requestId");
}, 60_000);
