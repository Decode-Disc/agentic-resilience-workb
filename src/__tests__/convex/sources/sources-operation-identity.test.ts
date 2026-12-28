import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { internal } from "@convex/_generated/api";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/agentDefinition";
import { MAX_CONVEX_DOCUMENT_ID_CHARS } from "@convex/resourcePolicy";
import { assert, expect, test, vi } from "vitest";
import { nativeTextReply, nativeToolReply } from "@/__tests__/setup/pi-native";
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

function renderedState(messages: RenderedMessage[]) {
    const stateText = messages
        .map(text)
        .find((content) => content.includes("Required current mission state:"));
    assert(stateText);
    return {
        stateText,
        state: JSON.parse(
            stateText
                .split("Required current mission state:\n")[1]
                ?.split("\n")[0] ?? "null",
        ),
    };
}

/** Where the messages of a request carry the required state. */
function statePositions(messages: RenderedMessage[]) {
    return messages.flatMap((message, index) =>
        text(message).includes("Required current mission state:")
            ? [index]
            : [],
    );
}

function renderedToolResults(
    messages: RenderedMessage[],
): Array<{ kind: string; requestId: string }> {
    return messages
        .filter((message) => message.role === "tool")
        .map((message) => JSON.parse(text(message)));
}

type RenderedRequest = { tools?: unknown; messages: RenderedMessage[] };

/**
 * Runs the workflow-owned Sources mission through scripted discoveries, then a completion. A request without tools is
 * Pi's compaction summary request; `discoveryReply` sizes a discovery turn.
 */
async function runScriptedDiscoveries(
    summary: string,
    discoveryReply: (
        turn: number,
    ) => Parameters<typeof nativeToolReply>[2] = () => ({}),
) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await seedWorkflowOwnedSources(900_000);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    const needs = preparation?.sourcesMission?.needs;
    assert(needs?.[0]);
    const bodies: RenderedRequest[] = [];
    vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const target = input instanceof Request ? input.url : String(input);
            if (target.startsWith("https://api.exa.ai/"))
                return Response.json({ results: [], searchTime: 1 });
            const body: RenderedRequest = JSON.parse(String(init?.body));
            bodies.push(body);
            if (!body.tools) return nativeTextReply(summary);
            const turn = bodies.filter((request) => request.tools).length;
            const query = DISCOVERY_QUERIES[turn - 1];
            return query
                ? nativeToolReply(
                      "discover_sources_for_need",
                      { needId: needs[0]?.id, query },
                      discoveryReply(turn),
                  )
                : nativeToolReply(SUBMIT_COMPLETION_TOOL, {
                      kind: "complete",
                      needs: needs.map((need) => ({
                          needId: need.id,
                          unperformed: ["Preparation remains unfinished."],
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
    return { f, bodies };
}

test("each Sources tool result carries the identity under which the next rendered state records that operation", async () => {
    const { bodies } = await runScriptedDiscoveries("No compaction expected.");

    // The request after both discoveries holds both results and the state that records them.
    expect(bodies.length).toBeGreaterThan(DISCOVERY_QUERIES.length);
    expect(bodies.every((body) => body.tools)).toBe(true);
    const messages = bodies[DISCOVERY_QUERIES.length]?.messages ?? [];
    const toolResults = renderedToolResults(messages);
    expect(toolResults).toHaveLength(DISCOVERY_QUERIES.length);
    const { stateText, state } = renderedState(messages);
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

    // A provider reuses a request only up to its first change, so everything but the state must repeat unchanged.
    for (const [index, body] of bodies.entries()) {
        expect(statePositions(body.messages)).toEqual([
            body.messages.length - 1,
        ]);
        const next = bodies[index + 1];
        if (!next) continue;
        const repeated = body.messages.slice(0, -1);
        expect(repeated.length).toBeGreaterThan(0);
        expect(next.messages.slice(0, repeated.length)).toEqual(repeated);
        expect(next.tools).toEqual(body.tools);
    }
    expect(stateText).toContain("in the conversation above");
}, 60_000);

test("after threshold compaction summarizes a discovery result, the next request keeps the state's identities and served allowance", async () => {
    const summary = "Scripted summary of the earlier documentary work.";
    // The second turn alone exceeds keepRecentTokens and reports a context above the blocking threshold, so compaction
    // keeps that turn and summarizes everything before it, including the first discovery result.
    const { f, bodies } = await runScriptedDiscoveries(summary, (turn) =>
        turn === DISCOVERY_QUERIES.length
            ? {
                  text: "Planning the next documentary check. ".repeat(2_800),
                  promptTokens: 120_000,
              }
            : {},
    );

    const compactions = bodies.filter((body) => !body.tools);
    expect(compactions).toHaveLength(1);
    const compactionIndex = bodies.findIndex((body) => !body.tools);
    expect(compactionIndex).toBe(DISCOVERY_QUERIES.length);
    const after = bodies[compactionIndex + 1];
    assert(after?.tools);
    const { state } = renderedState(after.messages);
    expect(statePositions(after.messages)).toEqual([after.messages.length - 1]);
    expect(compactions[0] && statePositions(compactions[0].messages)).toEqual(
        [],
    );
    const work: Array<{ requestId: string; discovery: { query: string } }> =
        state.activeWork.work;
    const [first, second] = work;
    assert(first && second);
    expect(work.map(({ discovery }) => discovery.query)).toEqual(
        DISCOVERY_QUERIES,
    );
    // The summarizer receives the first result under the identity the state uses; the kept turn is not summarized.
    const summarized = JSON.stringify(compactions[0]?.messages);
    expect(summarized).toContain(first.requestId);
    expect(summarized).not.toContain(second.requestId);
    // After compaction the only rendered result is the kept one, under the state's identity, beside the summary.
    expect(JSON.stringify(after.messages)).toContain(summary);
    expect(renderedToolResults(after.messages)).toEqual([
        expect.objectContaining({
            kind: "success",
            requestId: second.requestId,
        }),
    ]);
    // The served allowance counts each discovery once, whatever the transcript retains.
    expect(state.activeWork.allowance.searches).toMatchObject({
        used: DISCOVERY_QUERIES.length,
        exhaustedCode: null,
    });
    const discoveries = await f.t.run(async (ctx) =>
        (await ctx.db.query("agentOperationRequests").collect()).filter(
            (request) => request.input.kind === "discover_sources_for_need",
        ),
    );
    expect(discoveries.map(({ _id }) => _id)).toEqual([
        first.requestId,
        second.requestId,
    ]);
}, 60_000);
