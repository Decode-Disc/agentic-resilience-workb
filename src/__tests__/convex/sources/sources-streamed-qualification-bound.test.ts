import "@/__tests__/setup/public-dns";
import { internal } from "@convex/_generated/api";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/agentDefinition";
import { assert, expect, test, vi } from "vitest";
import {
    documentaryControlFixture,
    fixtureExaminationReply,
} from "@/__tests__/setup/documentary-control";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import { nativeToolReply } from "@/__tests__/setup/pi-native";
import { seedWorkflowOwnedSources } from "@/__tests__/setup/sources-workflow";

type Fixture = Awaited<ReturnType<typeof documentaryControlFixture>>;

function modelSubmission(f: Fixture, count: number) {
    const [change] = f.input.changes;
    assert(change);
    return {
        sourceId: f.sourceId,
        captureId: f.captureId,
        changes: Array.from({ length: count }, (_, index) => ({
            contribution: {
                ...change.contribution,
                statement: `The source describes workflow software aspect ${index}.`,
            },
        })),
    };
}

/** Streams one tool call's arguments in many provider chunks so delivery can stop mid-call. */
function streamedToolCallResponse(name: string, input: object) {
    const encoder = new TextEncoder();
    const argumentsJson = JSON.stringify(input);
    const slices: string[] = [];
    for (let offset = 0; offset < argumentsJson.length; offset += 41)
        slices.push(argumentsJson.slice(offset, offset + 41));
    const state = { delivered: 0, total: slices.length };
    let cursor = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            const slice = slices[cursor++];
            if (slice === undefined) {
                const finish = {
                    id: "streamed-qualification-generation",
                    choices: [
                        { index: 0, delta: {}, finish_reason: "tool_calls" },
                    ],
                    usage: {
                        prompt_tokens: 10,
                        completion_tokens: 5,
                        total_tokens: 15,
                    },
                };
                controller.enqueue(
                    encoder.encode(`data: ${JSON.stringify(finish)}\n\n`),
                );
                controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                controller.close();
                return;
            }
            state.delivered++;
            const chunk = {
                id: "streamed-qualification-generation",
                choices: [
                    {
                        index: 0,
                        delta: {
                            tool_calls: [
                                {
                                    index: 0,
                                    id: "streamed-qualification-call",
                                    type: "function",
                                    function: { name, arguments: slice },
                                },
                            ],
                        },
                        finish_reason: null,
                    },
                ],
            };
            controller.enqueue(
                encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
            );
        },
    });
    return {
        state,
        response: new Response(body, {
            headers: { "content-type": "text/event-stream" },
        }),
    };
}

async function runSourcesMission(count: number, streamed: boolean) {
    const base = await documentaryControlFixture("context");
    const f = await seedWorkflowOwnedSources(600_000, base);
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, {
            definitionVersion: currentVersions.sources_v1,
        }),
    );
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    const completion = JSON.stringify({
        kind: "complete",
        needs: preparation.sourcesMission.needs.map((need) => ({
            needId: need.id,
            unfinished: ["Further research remains necessary."],
        })),
    });
    const submission = modelSubmission(base, count);
    const agentBodies: string[] = [];
    let controls = 0;
    let streamedState = { delivered: 0, total: 0 };
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body);
        if (body.includes('"documentary_control"')) {
            controls++;
            return fixtureExaminationReply(init, (contributions) =>
                scopedFixtureControl(
                    contributions,
                    contributions.map((c) => ({
                        contributionId: c.id,
                        conclusion: "supported" as const,
                        permittedUse: "context_only" as const,
                        diagnostic: "The passage describes the workflow.",
                    })),
                ),
            );
        }
        if (body.includes('"messages"')) agentBodies.push(body);
        if (agentBodies.length === 1) {
            if (!streamed)
                return nativeToolReply(
                    "submit_documentary_qualification",
                    submission,
                );
            const result = streamedToolCallResponse(
                "submit_documentary_qualification",
                submission,
            );
            streamedState = result.state;
            return result.response;
        }
        return nativeToolReply(SUBMIT_COMPLETION_TOOL, completion);
    });
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: 4,
        simulation: false,
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(10),
        10_000,
    );
    return { f, agentBodies, controls: () => controls, streamedState };
}

test("a streamed qualification beyond the contribution bound is aborted and refused without adoption", async () => {
    const { f, agentBodies, controls, streamedState } = await runSourcesMission(
        20,
        true,
    );
    // The generation was cancelled while streaming, before the provider sent the rest.
    expect(streamedState.delivered).toBeLessThan(streamedState.total);
    // Nothing was examined or adopted from the oversized submission.
    expect(controls()).toBe(0);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.qualifications).toEqual([]);
    const requests = await f.t.run((ctx) =>
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_status", (q) =>
                q.eq("missionId", f.missionId),
            )
            .collect(),
    );
    const submission = requests.find(
        (request) =>
            request.input.kind === "submit_documentary_qualification" ||
            (request.input.kind === "invalid" &&
                request.input.name === "submit_documentary_qualification"),
    );
    expect(submission?.outcome).toMatchObject({
        kind: "refused",
        code: "qualification_invalid",
    });
    // The aborted call is a settled receipt, not an unknown outcome.
    const calls = (await f.read()).calls;
    expect(calls[0]).toMatchObject({
        dispatchOutcome: "response_received",
    });
    expect(calls[0]?.status).not.toBe("unknown");
    // The model received the corrective refusal and the mission continued to completion.
    expect(agentBodies).toHaveLength(2);
    const refusalBody = JSON.parse(agentBodies[1] ?? "");
    const toolMessages = refusalBody.messages.filter(
        (message: { role: string }) => message.role === "tool",
    );
    expect(toolMessages.at(-1)?.content).toContain(
        '"code":"qualification_invalid"',
    );
    expect(toolMessages.at(-1)?.content).toContain("Supply 1–15");
    expect(toolMessages.at(-1)?.content).toContain(
        "no contribution from this submission was adopted",
    );
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
}, 60_000);

test("a streamed qualification at the contribution bound is not aborted", async () => {
    const { f, agentBodies, controls, streamedState } = await runSourcesMission(
        15,
        true,
    );
    expect(streamedState.delivered).toBe(streamedState.total);
    expect(controls()).toBe(1);
    expect(agentBodies).toHaveLength(2);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    expect(preparation.sourcesMission.qualifications).toHaveLength(1);
    const [taskId] = preparation.sourcesMission.qualifications;
    assert(taskId);
    const task = await f.t.run((ctx) => ctx.db.get(taskId));
    assert(task?.output.kind === "documentary_qualification");
    expect(task.output.contributions).toHaveLength(15);
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
}, 60_000);
