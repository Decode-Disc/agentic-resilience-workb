import "@/__tests__/setup/public-dns";
import { internal } from "@convex/_generated/api";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { SUBMIT_COMPLETION_TOOL } from "@convex/execution/agentDefinition";
import { streamedArrayBoundViolation } from "@convex/integrations/piModelAdapter";
import { recoverPiInvocationBody } from "@convex/integrations/piInvocation";
import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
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

const SLICE_CHARS = 41;
type StreamedCall = { index: number; id: string; name: string; input: object };

/** Streams tool calls' arguments in many provider chunks so delivery can stop mid-call. */
function streamedToolCallsResponse(calls: StreamedCall[]) {
    const encoder = new TextEncoder();
    const pending: { call: StreamedCall; slice: string }[] = [];
    for (const call of calls) {
        const argumentsJson = JSON.stringify(call.input);
        for (
            let offset = 0;
            offset < argumentsJson.length;
            offset += SLICE_CHARS
        )
            pending.push({
                call,
                slice: argumentsJson.slice(offset, offset + SLICE_CHARS),
            });
    }
    const byCall = Object.fromEntries(
        calls.map((call) => [
            call.id,
            {
                delivered: 0,
                total: pending.filter((entry) => entry.call.id === call.id)
                    .length,
            },
        ]),
    );
    const state = { delivered: 0, total: pending.length, byCall };
    let cursor = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            const entry = pending[cursor++];
            if (entry === undefined) {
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
            const callState = state.byCall[entry.call.id];
            assert(callState);
            callState.delivered++;
            const chunk = {
                id: "streamed-qualification-generation",
                choices: [
                    {
                        index: 0,
                        delta: {
                            tool_calls: [
                                {
                                    index: entry.call.index,
                                    id: entry.call.id,
                                    type: "function",
                                    function: {
                                        name: entry.call.name,
                                        arguments: entry.slice,
                                    },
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

function streamedToolCallResponse(name: string, input: object) {
    return streamedToolCallsResponse([
        { index: 0, id: "streamed-qualification-call", name, input },
    ]);
}

type RunOptions = { changesFirst?: boolean; siblingCount?: number };

async function runSourcesMission(
    count: number,
    streamed: boolean,
    options: RunOptions = {},
) {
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
    const ordered = modelSubmission(base, count);
    const submission = options.changesFirst
        ? {
              changes: ordered.changes,
              sourceId: ordered.sourceId,
              captureId: ordered.captureId,
              expectedTaskId: null,
          }
        : ordered;
    const sibling =
        options.siblingCount === undefined
            ? undefined
            : modelSubmission(base, options.siblingCount);
    const agentBodies: string[] = [];
    let controls = 0;
    let streamedState = streamedToolCallResponse(
        "submit_documentary_qualification",
        submission,
    ).state;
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
            if (sibling) {
                const result = streamedToolCallsResponse([
                    {
                        index: 0,
                        id: "sibling-qualification-call",
                        name: "submit_documentary_qualification",
                        input: sibling,
                    },
                    {
                        index: 1,
                        id: "streamed-qualification-call",
                        name: "submit_documentary_qualification",
                        input: submission,
                    },
                ]);
                streamedState = result.state;
                return result.response;
            }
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

type RunFixture = Awaited<ReturnType<typeof runSourcesMission>>["f"];

async function missionRequests(f: RunFixture) {
    return f.t.run((ctx) =>
        ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission_and_status", (q) =>
                q.eq("missionId", f.missionId),
            )
            .collect(),
    );
}

function qualificationRequests(
    requests: Awaited<ReturnType<typeof missionRequests>>,
) {
    return requests.filter(
        (request) =>
            request.input.kind === "submit_documentary_qualification" ||
            (request.input.kind === "invalid" &&
                request.input.name === "submit_documentary_qualification"),
    );
}

/** Reads the retained backend message of the first live call through the recovery reader. */
async function retainedBackendMessage(f: RunFixture) {
    const call = (await f.read()).calls[0];
    const invocationId = call?.invocationId;
    assert(invocationId);
    const invocation = await f.t.run((ctx) => ctx.db.get(invocationId));
    assert(invocation);
    const raw = await f.t.action((ctx) =>
        recoverPiInvocationBody(
            ctx,
            invocation,
            "raw",
            { expectedGeneration: invocation.generation },
            undefined,
        ),
    );
    assert(raw);
    const parsed = JSON.parse(raw) as { backendOutputJson?: string };
    assert(parsed.backendOutputJson);
    return JSON.parse(parsed.backendOutputJson) as {
        content: {
            type: string;
            id?: string;
            name?: string;
            text?: string;
            arguments?: { changes?: unknown[] };
        }[];
        diagnostics?: {
            type: string;
            details?: Record<string, unknown>;
        }[];
    };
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

test("a streamed qualification one item beyond the bound is aborted at the boundary", async () => {
    const { f, controls, streamedState } = await runSourcesMission(16, true);
    expect(streamedState.delivered).toBeLessThan(streamedState.total);
    expect(controls()).toBe(0);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.qualifications).toEqual([]);
    const [submission] = qualificationRequests(await missionRequests(f));
    expect(submission?.outcome).toMatchObject({
        kind: "refused",
        code: "qualification_invalid",
    });
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
}, 60_000);

test("a complete sibling before an oversized streamed qualification is preserved and handled", async () => {
    const { f, agentBodies, controls, streamedState } = await runSourcesMission(
        20,
        true,
        { siblingCount: 1 },
    );
    const siblingState = streamedState.byCall["sibling-qualification-call"];
    const oversizedState = streamedState.byCall["streamed-qualification-call"];
    assert(siblingState && oversizedState);
    // The sibling streamed completely before the oversized call crossed the bound.
    expect(siblingState.delivered).toBe(siblingState.total);
    expect(oversizedState.delivered).toBeLessThan(oversizedState.total);
    // Only the sibling was examined and adopted; the oversized call was refused.
    expect(controls()).toBe(1);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    assert(preparation?.sourcesMission);
    expect(preparation.sourcesMission.qualifications).toHaveLength(1);
    const [taskId] = preparation.sourcesMission.qualifications;
    assert(taskId);
    const task = await f.t.run((ctx) => ctx.db.get(taskId));
    assert(task?.output.kind === "documentary_qualification");
    expect(task.output.contributions).toHaveLength(1);
    const requests = qualificationRequests(await missionRequests(f));
    expect(requests).toHaveLength(2);
    expect(
        requests.filter(
            (request) =>
                request.outcome?.kind === "refused" &&
                request.outcome.code === "qualification_invalid",
        ),
    ).toHaveLength(1);
    expect(
        requests.filter((request) => request.outcome?.kind !== "refused"),
    ).toHaveLength(1);
    // The retained synthetic turn keeps the sibling and truncates only the oversized call.
    const message = await retainedBackendMessage(f);
    const toolCalls = message.content.filter((c) => c.type === "toolCall");
    expect(toolCalls.map((c) => c.id)).toEqual([
        "sibling-qualification-call",
        "streamed-qualification-call",
    ]);
    expect(toolCalls[0]?.arguments?.changes).toHaveLength(1);
    expect(toolCalls[1]?.arguments?.changes).toHaveLength(15);
    expect(message.diagnostics).toEqual([
        expect.objectContaining({
            type: "streamed_array_bound_truncated",
            details: expect.objectContaining({
                callId: "streamed-qualification-call",
                field: "changes",
                maxItems: 15,
            }),
        }),
    ]);
    expect(agentBodies).toHaveLength(2);
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
}, 60_000);

test("a complete oversized qualification in one chunk is refused without adoption", async () => {
    const { f, agentBodies, controls } = await runSourcesMission(20, false);
    expect(controls()).toBe(0);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.qualifications).toEqual([]);
    const [submission] = qualificationRequests(await missionRequests(f));
    expect(submission?.outcome).toMatchObject({
        kind: "refused",
        code: "qualification_invalid",
    });
    expect(agentBodies).toHaveLength(2);
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
}, 60_000);

test("an aborted streamed qualification records billing reconciliation for its generation", async () => {
    const { f } = await runSourcesMission(20, true);
    const call = (await f.read()).calls[0];
    assert(call);
    expect(call.providerObservation?.generationId).toBe(
        "streamed-qualification-generation",
    );
    // No final usage chunk arrived, so no cost was reported with the aborted stream.
    expect(call.reportedCost).toBeUndefined();
    expect(call.billing).toBeDefined();
    expect(["pending", "checking", "unavailable", "confirmed"]).toContain(
        call.billing?.state,
    );
    const message = await retainedBackendMessage(f);
    expect(message.diagnostics).toEqual([
        expect.objectContaining({
            type: "streamed_array_bound_truncated",
            details: expect.objectContaining({
                callId: "streamed-qualification-call",
                field: "changes",
                maxItems: 15,
            }),
        }),
    ]);
}, 60_000);

test("changes streamed before required fields adopts nothing and the mission continues", async () => {
    const { f, agentBodies, controls } = await runSourcesMission(20, true, {
        changesFirst: true,
    });
    expect(controls()).toBe(0);
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(preparation?.sourcesMission?.qualifications).toEqual([]);
    // Characterization: Pi validation of the truncated call reaches the model
    // instead of the typed qualification refusal (see the synthetic-turn comment).
    expect(agentBodies).toHaveLength(2);
    const body = JSON.parse(agentBodies[1] ?? "") as {
        messages: { role: string; content?: string }[];
    };
    const toolText = body.messages
        .filter((m) => m.role === "tool")
        .map((m) => m.content ?? "")
        .join("\n");
    expect(toolText).not.toContain('"code":"qualification_invalid"');
    expect((await f.read()).run).toMatchObject({
        lifecycleState: "sources_prepared",
        executionStatus: "idle",
    });
}, 60_000);

test("streamedArrayBoundViolation ignores non-object partial arguments", () => {
    const operations = {
        submit_documentary_qualification: {
            streamedArrayBound: {
                field: "changes",
                maxItems: 15,
                refusalCode: "qualification_invalid",
                expected: "Supply 1–15 changes.",
            },
        },
    };
    for (const argumentsValue of [null, "changes", 3, []]) {
        const event = {
            type: "toolcall_delta",
            contentIndex: 0,
            delta: "",
            partial: {
                content: [
                    {
                        type: "toolCall",
                        id: "call-1",
                        name: "submit_documentary_qualification",
                        arguments: argumentsValue,
                    },
                ],
            },
        } as unknown as AssistantMessageEvent;
        expect(streamedArrayBoundViolation(operations, event)).toBeUndefined();
    }
});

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
