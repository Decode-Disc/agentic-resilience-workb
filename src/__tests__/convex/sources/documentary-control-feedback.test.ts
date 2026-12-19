import "@/__tests__/setup/public-dns";
import { readAdmittedInput } from "@convex/execution/journal";
import { assert, expect, test, vi } from "vitest";
import {
    fixture,
    fixtureExaminationReply,
} from "@/__tests__/setup/documentary-control";
import {
    providerFixtureResponse,
    scopedFixtureControl,
} from "@/__tests__/setup/model-stream";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { readRetainedBody } from "@/__tests__/setup/retained-history";

test.each([
    ["narrower need", false],
    ["schema", false],
    ["json", false],
    ["json", true],
    ["truncated json", false],
    ["transport", false],
    ["cutoff", false],
] as const)(
    "scheduled retry explains rejected %s output using durable diagnostics and stable examination identity (above one document: %s)",
    async (defect, aboveOneDocument) => {
        const f = await fixture("context", aboveOneDocument);
        const bodies: string[] = [];
        vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
            if (!init?.body) throw new Error("Unexpected lookup");
            if (!String(init.body).includes('"documentary_control"'))
                return providerFixtureResponse({
                    choices: [
                        {
                            index: 0,
                            message: {
                                role: "assistant",
                                content: JSON.stringify({
                                    kind: "complete",
                                    needs: [
                                        {
                                            needId: "common-context",
                                            unperformed: [
                                                "Further research remains necessary.",
                                            ],
                                        },
                                    ],
                                }),
                            },
                            finish_reason: "stop",
                        },
                    ],
                    usage: {
                        prompt_tokens: 10,
                        completion_tokens: 10,
                        total_tokens: 20,
                    },
                });
            bodies.push(String(init.body));
            if (bodies.length === 1 && defect === "transport")
                return new Response("Unavailable", { status: 503 });
            if (bodies.length === 1 && defect === "cutoff")
                return providerFixtureResponse({
                    choices: [
                        {
                            index: 0,
                            message: {
                                role: "assistant",
                                content: "{unfinished",
                            },
                            finish_reason: "length",
                        },
                    ],
                    usage: {
                        prompt_tokens: 10,
                        completion_tokens: 10,
                        total_tokens: 20,
                        cost: 0.00001,
                    },
                });
            if (bodies.length === 1 && defect !== "narrower need")
                return providerFixtureResponse({
                    id: "invalid-control",
                    choices: [
                        {
                            index: 0,
                            message: {
                                role: "assistant",
                                content:
                                    defect === "truncated json"
                                        ? "{" +
                                          "Untrusted previous model text. ".repeat(
                                              3000,
                                          )
                                        : defect === "json"
                                          ? "{broken json"
                                          : '{"findings":{}}',
                            },
                            finish_reason: "stop",
                        },
                    ],
                    usage: {
                        prompt_tokens: 10,
                        completion_tokens: 10,
                        total_tokens: 20,
                        cost: 0.00001,
                    },
                });
            return fixtureExaminationReply(init, (contributions) => {
                const control = scopedFixtureControl(
                    contributions,
                    contributions.map((c) => ({
                        contributionId: c.id,
                        conclusion: "supported",
                        permittedUse: "context_only",
                        diagnostic: "The passage describes the workflow.",
                    })),
                );
                if (bodies.length === 1) {
                    const c = contributions[0];
                    assert(c);
                    const finding = control.findings[c.id];
                    assert(finding);
                    finding.needs["common-context"] = "blocked";
                }
                return control;
            });
        });
        await dispatchFixtureOperation(f.t, {
            requestId: f.requestId,
            expectedGeneration: 4,
        });
        await f.t.finishAllScheduledFunctions(
            () => vi.advanceTimersByTime(10),
            10000,
        );
        expect(bodies).toHaveLength(2);
        const [firstBody, secondBody] = bodies;
        assert(firstBody && secondBody);
        const first = JSON.parse(firstBody);
        const second = JSON.parse(secondBody);
        const firstInput = JSON.parse(first.messages.at(-1).content);
        const secondInput = JSON.parse(second.messages.at(-1).content);
        if (defect === "transport" || defect === "cutoff")
            expect(secondInput.retryFeedback).toBeUndefined();
        else {
            expect(secondInput.retryFeedback).toMatchObject({
                reason: expect.any(String),
                explanation: expect.any(String),
                previousReply: expect.any(String),
            });
            expect(secondInput.retryFeedback.explanation).toMatch(
                defect === "narrower need"
                    ? /restriction.*target/i
                    : defect === "schema"
                      ? /schema/i
                      : /valid JSON/i,
            );
            if (defect === "truncated json") {
                expect(secondInput.retryFeedback.truncated).toBe(true);
                expect(
                    new TextEncoder().encode(
                        secondInput.retryFeedback.previousReply,
                    ).length,
                ).toBe(65_536);
            }
            if (defect === "narrower need") {
                expect(secondInput.retryFeedback.explanation).toContain(
                    firstInput.contributions[0].id,
                );
                expect(secondInput.retryFeedback.explanation).toContain(
                    "common-context",
                );
            }
        }
        const { retryFeedback, ...sameInput } = secondInput;
        expect(sameInput).toEqual(firstInput);
        expect(JSON.stringify(second.messages[0].content)).toMatch(
            /previous.*untrusted|untrusted.*previous/i,
        );
        const state = await f.t.run(async (ctx) => ({
            request: await ctx.db.get(f.requestId),
            calls: (await ctx.db.query("providerCalls").collect()).filter(
                (call) => call.operation === "source_documentary_control",
            ),
            invocations: await ctx.db.query("agentInvocations").collect(),
            payloads: await ctx.db.query("agentInvocationPayloads").collect(),
            preparation: await ctx.db.get(f.preparationId),
        }));
        expect(state.request).toMatchObject({
            status: "completed",
            outcome: { kind: "success" },
        });
        expect(state.calls.map((call) => call.attempt)).toEqual([1, 2]);
        expect(new Set(state.calls.map((call) => call.inputHash)).size).toBe(1);
        expect(state.preparation?.sourcesMission?.qualifications).toHaveLength(
            1,
        );
        const calls = state.calls;
        if (defect !== "transport" && defect !== "cutoff")
            expect(calls[0]?.diagnostic?.output).toBe(
                retryFeedback.previousReply,
            );
        const invocations = calls.map((call) =>
            state.invocations.find((i) => i._id === call.invocationId),
        );
        const [firstInvocation, secondInvocation] = invocations;
        assert(firstInvocation && secondInvocation);
        expect(
            await f.t.run((ctx) => readAdmittedInput(ctx, secondInvocation)),
        ).toBe(await f.t.run((ctx) => readAdmittedInput(ctx, firstInvocation)));
        const retainedRequest = state.payloads.find(
            (p) =>
                p.invocationId === secondInvocation._id && p.part === "request",
        );
        assert(retainedRequest);
        const requestJson =
            retainedRequest.json ??
            (retainedRequest.textId &&
                (await readRetainedBody(f.t, retainedRequest.textId)));
        assert(requestJson);
        expect(JSON.parse(requestJson).input.messages).toEqual(second.messages);
    },
    // The above-one-document case retains a request of more than 1 MiB as fragments twice; it takes about 36 s alone.
    180_000,
);
