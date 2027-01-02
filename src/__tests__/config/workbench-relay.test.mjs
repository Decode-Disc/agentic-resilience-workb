import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
    createQualificationRelay,
    readRelayContinuation,
    readRelayFault,
    validateAndReserveRelayRequest,
} from "../../../scripts/evaluations/qualification/relay.mjs";

function relayMissionState(id) {
    return (
        "Required current mission state:\n" +
        JSON.stringify({
            mission: { runId: "unpaid-fixture", id },
            constraints: {
                resourcePolicy: "authority_native_v1",
                deadlineAt: Date.now() + 90000,
            },
        })
    );
}
const relayHeaders = { "x-workbench-fixture": "fixture-admission" };
function authorizeRelayFixture(root, maximumRequests = 20) {
    writeFileSync(
        join(root, "prepared.json"),
        JSON.stringify({
            runId: "unpaid-fixture",
            fixtureKey: "fixture-admission",
        }),
    );
    writeFileSync(
        join(root, "protocol.json"),
        JSON.stringify({
            version: 3,
            resourcePolicy: "authority_native_v1",
            manifest: { version: 3, costAccountingPolicy: "known_final_v1" },
            maximumRequests,
            maximumCostUsd: 0.5,
        }),
    );
    writeFileSync(
        join(root, "relay-route.json"),
        JSON.stringify({
            resourcePolicy: "authority_native_v1",
            deadlineAt: Date.now() + 120000,
            costAccountingPolicy: "known_final_v1",
            model: "z-ai/glm-5.3-flash",
            reasoningEffort: "low",
            descriptor: {
                contextWindow: 131072,
                maxTokens: 8192,
                inputPrice: 0.15,
                outputPrice: 0.6,
            },
        }),
    );
    writeFileSync(
        join(root, "validation.json"),
        JSON.stringify({
            status: "passed",
            fingerprintsSha256: createHash("sha256")
                .update(readFileSync(join(root, "fingerprints.json")))
                .digest("hex"),
        }),
    );
}

test("relay rejects a malformed retained protocol before any provider call", () => {
    const root = mkdtempSync(join(tmpdir(), "relay-invalid-protocol-"));
    try {
        writeFileSync(join(root, "protocol.json"), "{");
        assert.throws(
            () =>
                createQualificationRelay(root, "synthetic-key", () =>
                    assert.fail("no provider call"),
                ),
            /Invalid retained qualification protocol/,
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("normal qualification forwards the first SSE frame before upstream EOF", async () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-relay-"));
    writeFileSync(
        join(root, "control.json"),
        JSON.stringify({
            runId: "unpaid-fixture",
            mode: "live",
            scenario: "streaming-probe",
        }),
    );
    const control = join(root, "control.json");
    writeFileSync(
        join(root, "fingerprints.json"),
        JSON.stringify({
            [control]: createHash("sha256")
                .update(readFileSync(control))
                .digest("hex"),
        }),
    );
    authorizeRelayFixture(root);
    const prefix =
        'data: {"id":"gen-unpaid","choices":[{"index":0,"delta":{"content":"First frame"}}]}\n\n';
    let upstream;
    const relay = createQualificationRelay(
        root,
        "test-key",
        async (_target, options) => {
            assert.equal(
                new Headers(options.headers).has("x-workbench-fixture"),
                false,
            );
            return new Response(
                new ReadableStream({
                    start(controller) {
                        upstream = controller;
                        controller.enqueue(new TextEncoder().encode(prefix));
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            );
        },
    );
    relay.listen(0, "127.0.0.1");
    await once(relay, "listening");
    const abort = new AbortController();
    try {
        const request = {
            model: "z-ai/glm-5.3-flash",
            messages: [
                {
                    role: "system",
                    content: relayMissionState("mission-fixture"),
                },
            ],
            provider: {
                require_parameters: true,
                max_price: { prompt: 0.15, completion: 0.6 },
            },
            reasoning: { enabled: true, effort: "low", exclude: false },
            max_tokens: 6144,
        };
        const response = await fetch(
            `http://127.0.0.1:${relay.address().port}/chat/completions`,
            {
                method: "POST",
                body: JSON.stringify(request),
                headers: relayHeaders,
                signal: AbortSignal.any([
                    abort.signal,
                    AbortSignal.timeout(1000),
                ]),
            },
        );
        const reader = response.body.getReader();
        assert.equal(
            new TextDecoder().decode((await reader.read()).value),
            prefix,
        );
        upstream.enqueue(
            new TextEncoder().encode(
                'data: {"choices":[{"finish_reason":"stop"}],"usage":{"cost":0.000001}}\n\ndata: [DONE]\n\n',
            ),
        );
        upstream.close();
        while (!(await reader.read()).done) {
            /* Drain the response to settle the ledger. */
        }
        const ledger = readFileSync(join(root, "ledger.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map(JSON.parse);
        assert.deepEqual(
            ledger.map((entry) => entry.event),
            ["dispatch", "response"],
        );
        assert.equal(ledger[1].cost, 0.000001);
    } finally {
        abort.abort();
        try {
            upstream?.close();
        } catch {
            /* The completed stream is already closed. */
        }
        relay.closeAllConnections();
        await new Promise((resolve) => relay.close(resolve));
        rmSync(root, { recursive: true, force: true });
    }
});

async function withRelay(providerFetch, check, maximumRequests, configure) {
    const root = mkdtempSync(join(tmpdir(), "workbench-relay-outcome-"));
    const fixture = join(root, "code.txt");
    writeFileSync(fixture, "frozen unpaid probe");
    writeFileSync(
        join(root, "fingerprints.json"),
        JSON.stringify({
            [fixture]: createHash("sha256")
                .update(readFileSync(fixture))
                .digest("hex"),
        }),
    );
    authorizeRelayFixture(root, maximumRequests);
    configure?.(root);
    let relay;
    const restart = async () => {
        if (relay) {
            relay.closeAllConnections();
            await new Promise((resolve) => relay.close(resolve));
        }
        relay = createQualificationRelay(root, "test-key", providerFetch);
        relay.listen(0, "127.0.0.1");
        await once(relay, "listening");
    };
    const request = async (
        scenario,
        overrides = {},
        control = {},
        headers = {},
    ) => {
        writeFileSync(
            join(root, "control.json"),
            JSON.stringify({
                runId: "unpaid-fixture",
                mode: "live",
                scenario,
                ...control,
            }),
        );
        const body = JSON.stringify({
            model: "z-ai/glm-5.3-flash",
            messages: [
                {
                    role: "system",
                    content: relayMissionState("mission-fixture"),
                },
            ],
            provider: {
                require_parameters: true,
                max_price: { prompt: 0.15, completion: 0.6 },
            },
            reasoning: { enabled: true, effort: "low", exclude: false },
            max_tokens: 6144,
            ...overrides,
        });
        return fetch(
            `http://127.0.0.1:${relay.address().port}/chat/completions`,
            {
                method: "POST",
                headers: {
                    ...relayHeaders,
                    ...headers,
                    "x-workbench-relay-dispatch": JSON.stringify({
                        invocationId: "fixture-invocation",
                        generation: 1,
                        bodyHash: createHash("sha256")
                            .update(body)
                            .digest("hex"),
                    }),
                },
                body,
                signal: AbortSignal.timeout(2000),
            },
        );
    };
    const send = async (scenario, overrides) => {
        const response = await request(scenario, overrides);
        return {
            status: response.status,
            body: await response.text(),
            retryAfter: response.headers.get("retry-after"),
        };
    };
    try {
        await restart();
        await check({
            root,
            send,
            request,
            restart,
            address: relay.address(),
            ledger: () =>
                readFileSync(join(root, "ledger.jsonl"), "utf8")
                    .trim()
                    .split("\n")
                    .map(JSON.parse),
        });
    } finally {
        // A relay that refused to start has nothing to close.
        if (relay) {
            relay.closeAllConnections();
            await new Promise((resolve) => relay.close(resolve));
        }
        rmSync(root, { recursive: true, force: true });
    }
}
test("local refusal retains exact non-dispatch proof before acknowledging it", async () => {
    await withRelay(
        async () => assert.fail("provider must not be called"),
        async ({ request, ledger }) => {
            const response = await request("local-refusal", { temperature: 1 });
            assert.equal(response.status, 400);
            const proof = JSON.parse(
                response.headers.get("x-workbench-relay-not-dispatched") ??
                    "null",
            );
            assert.equal(proof?.invocationId, "fixture-invocation");
            assert.equal(proof?.generation, 1);
            assert.match(proof?.bodyHash ?? "", /^[a-f0-9]{64}$/);
            assert.deepEqual(
                ledger().find((e) => e.event === "refused_before_dispatch")
                    .correlation,
                proof,
            );
        },
    );
});

test("relay carries remaining native authority and full prepared capacity into dispatch", async (t) => {
    const now = Date.now();
    t.mock.method(Date, "now", () => now);
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let latestTimeout;
    let dispatchedTimeout;
    t.mock.method(AbortSignal, "timeout", (ms) => {
        latestTimeout = ms;
        return timeout(ms);
    });
    await withRelay(
        async (_url, init) => {
            dispatchedTimeout = latestTimeout;
            assert.equal(init.signal.aborted, false);
            return complete();
        },
        async ({ send, ledger }) => {
            assert.equal((await send("native-authority")).status, 200);
            assert.equal(dispatchedTimeout, 90000);
            assert.equal(
                ledger().find((r) => r.event === "dispatch").reserveUsd,
                0.0233472,
            );
        },
    );
});

for (const resourcePolicy of [undefined, "unsupported"])
    test(`relay refuses retained policy ${resourcePolicy} without inference`, async () => {
        let calls = 0;
        await withRelay(
            async () => {
                calls++;
                return complete();
            },
            async ({ root, restart }) => {
                const path = join(root, "protocol.json");
                const protocol = JSON.parse(readFileSync(path, "utf8"));
                writeFileSync(
                    path,
                    JSON.stringify({ ...protocol, resourcePolicy }),
                );
                await assert.rejects(restart(), /resource_policy_unsupported/);
                assert.equal(calls, 0);
            },
        );
    });

test("relay rejects exhausted absolute authority before upstream I/O", async (t) => {
    let calls = 0;
    const future = Date.now() + 180000;
    await withRelay(
        async () => {
            calls++;
            return complete();
        },
        async ({ send }) => {
            t.mock.method(Date, "now", () => future);
            const result = await send("expired-authority");
            assert.equal(result.status, 400);
            assert.match(result.body, /execution_deadline/);
            assert.equal(calls, 0);
        },
    );
});

const complete = (usage = { cost: 0.000001 }) =>
    new Response(
        `data: ${JSON.stringify({ id: "gen-unpaid", provider: "Unpaid fixture", choices: [{ delta: { content: "Complete" }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
    );

test("relay forwards the conversation's session identity and none of its private headers", async () => {
    const seen = [];
    await withRelay(
        async (_target, options) => {
            seen.push(new Headers(options.headers));
            return new Response(
                'data: {"choices":[{"finish_reason":"stop"}],"usage":{"cost":0.000001}}\n\ndata: [DONE]\n\n',
                { headers: { "content-type": "text/event-stream" } },
            );
        },
        async ({ request }) => {
            const named = await request(
                "with-session",
                {},
                {},
                {
                    "x-session-id": "conversation-1",
                },
            );
            await named.text();
            await (await request("without-session")).text();
        },
    );
    assert.deepEqual(
        seen.map((headers) => headers.get("x-session-id")),
        ["conversation-1", null],
    );
    assert.equal(
        seen.some((headers) =>
            [...headers.keys()].some((name) => name.startsWith("x-workbench")),
        ),
        false,
    );
});

test("relay forwards the Workbench price ceiling even when the catalogue price is lower", async () => {
    let dispatches = 0;
    await withRelay(
        async (_url, init) => {
            dispatches++;
            assert.deepEqual(JSON.parse(init.body).provider.max_price, {
                prompt: 0.15,
                completion: 0.6,
            });
            return complete({ cost: 0.023 });
        },
        async ({ root, send, ledger }) => {
            const path = join(root, "relay-route.json");
            const route = JSON.parse(readFileSync(path, "utf8"));
            route.descriptor.outputPrice = 0.5;
            writeFileSync(path, JSON.stringify(route));
            assert.equal((await send("nvidia-framing")).status, 200);
            const events = ledger();
            assert.deepEqual(
                events.map((event) => event.event),
                ["dispatch", "response"],
            );
            assert.equal(events[0].reserveUsd, 0.0233472);
            assert.equal(events[1].cost, 0.023);
            const over = await send("above-workbench-ceiling", {
                provider: {
                    require_parameters: true,
                    max_price: { prompt: 0.15, completion: 0.61 },
                },
            });
            assert.equal(over.status, 400);
            assert.match(over.body, /Price ceiling changed/);
            const overInput = await send("above-workbench-input-ceiling", {
                provider: {
                    require_parameters: true,
                    max_price: { prompt: 0.16, completion: 0.6 },
                },
            });
            assert.equal(overInput.status, 400);
            assert.match(overInput.body, /Price ceiling changed/);
            assert.equal(dispatches, 1);
        },
    );
});

test("the relay enforces the approved price of its prepared model", async () => {
    let dispatches = 0;
    await withRelay(
        async (_url, init) => {
            dispatches++;
            assert.deepEqual(JSON.parse(init.body).provider.max_price, {
                prompt: 0.625,
                completion: 2.5,
            });
            return complete({ cost: 0.001 });
        },
        async ({ root, send, ledger }) => {
            const path = join(root, "relay-route.json");
            const route = JSON.parse(readFileSync(path, "utf8"));
            route.descriptor.approvedPrices = { input: 0.625, output: 2.5 };
            writeFileSync(path, JSON.stringify(route));
            const accepted = await send("approved-price", {
                provider: {
                    require_parameters: true,
                    max_price: { prompt: 0.625, completion: 2.5 },
                },
            });
            assert.equal(accepted.status, 200, accepted.body);
            const over = await send("above-approved-price", {
                provider: {
                    require_parameters: true,
                    max_price: { prompt: 0.625, completion: 2.51 },
                },
            });
            assert.equal(over.status, 400);
            assert.match(over.body, /Price ceiling changed/);
            assert.equal(dispatches, 1);
            assert.equal(
                ledger().find((row) => row.event === "dispatch").reserveUsd,
                (131072 * 0.625 + 6144 * 2.5) / 1e6,
            );
        },
    );
});

test("the relay settles a call paid with the operator's key at its upstream cost", async () => {
    const byok = {
        cost: 0,
        is_byok: true,
        cost_details: { upstream_inference_cost: 0.0000041 },
    };
    await withRelay(
        async () => complete(byok),
        async ({ send, ledger }) => {
            assert.equal((await send("byok")).status, 200);
            const response = ledger().find(
                (entry) => entry.event === "response",
            );
            assert.equal(response.cost, 0.0000041);
            assert.equal(response.billing, "reported");
        },
    );
});

test("relay admits against settled charges and retains unknown charges across restart", async () => {
    let calls = 0;
    await withRelay(
        async () => (++calls === 1 ? complete({ cost: 0.001 }) : complete({})),
        async ({ root, send, restart, ledger }) => {
            const path = join(root, "protocol.json");
            const protocol = JSON.parse(readFileSync(path, "utf8"));
            protocol.manifest.costAccountingPolicy = "known_final_v1";
            protocol.maximumCostUsd = 0.037;
            writeFileSync(path, JSON.stringify(protocol));
            await restart();
            assert.equal((await send("settled")).status, 200);
            await restart();
            assert.equal((await send("unknown-charge")).status, 200);
            await restart();
            const blocked = await send("exhausted");
            assert.equal(blocked.status, 400);
            assert.match(blocked.body, /Authorized aggregate ceiling reached/);
            assert.equal(calls, 2);
            assert.deepEqual(
                ledger()
                    .filter((event) => event.event === "response")
                    .map(({ billing, cost }) => ({ billing, cost })),
                [
                    { billing: "reported", cost: 0.001 },
                    { billing: "unknown", cost: undefined },
                ],
            );
        },
    );
});

test("contradictory final costs for one dispatch remain blocked after ledger replay", async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
            return complete({ cost: 0.001 });
        },
        async ({ root, send, restart, ledger }) => {
            assert.equal((await send("first-cost")).status, 200);
            const response = ledger().find(
                (entry) => entry.event === "response",
            );
            const path = join(root, "ledger.jsonl");
            writeFileSync(
                path,
                readFileSync(path, "utf8") +
                    JSON.stringify({ ...response, cost: 0.002 }) +
                    "\n",
            );
            await restart();
            const blocked = await send("after-conflict");
            assert.equal(blocked.status, 400);
            assert.match(blocked.body, /Conflicting provider cost/);
            assert.equal(calls, 1);
        },
    );
});

test("a received 429 survives restart and permits an independent scenario without erasing its charge reservation", async () => {
    let calls = 0;
    await withRelay(
        async () =>
            ++calls === 1
                ? new Response('{"error":{"message":"Rate limited"}}', {
                      status: 429,
                      headers: { "retry-after": "30" },
                  })
                : complete(),
        async ({ send, restart, ledger }) => {
            const refused = await send("refused");
            assert.equal(refused.status, 429);
            assert.equal(refused.retryAfter, "30");
            await restart();
            assert.equal((await send("independent")).status, 200);
            assert.equal(calls, 2);
            const entries = ledger();
            assert.equal(entries.filter((x) => x.event === "halt").length, 0);
            const refusal = entries.find(
                (x) => x.event === "response" && x.status === 429,
            );
            assert.equal(refusal.billing, "unknown");
            assert.equal(refusal.outcome, "http_refusal");
            assert.ok(
                entries
                    .filter((x) => x.event === "dispatch")
                    .reduce((sum, x) => sum + x.reserveUsd, 0) > 0.007,
            );
        },
    );
});

test("a missing charge is retained without preventing a later completed scenario", async () => {
    let calls = 0;
    await withRelay(
        async () => complete(++calls === 1 ? {} : { cost: 0.000001 }),
        async ({ send, restart, ledger }) => {
            assert.equal((await send("unpriced")).status, 200);
            await restart();
            assert.equal((await send("next")).status, 200);
            const responses = ledger().filter((x) => x.event === "response");
            assert.equal(responses[0].billing, "unknown");
            assert.equal(responses[0].cost, undefined);
            assert.equal(responses[1].cost, 0.000001);
        },
    );
});

test("an ambiguous dispatch cannot replay its scenario after restart but retains budget for independent work", async () => {
    let calls = 0;
    await withRelay(
        async () => {
            if (++calls === 1)
                throw new Error("upstream connection disappeared");
            return complete();
        },
        async ({ send, restart, ledger }) => {
            assert.equal((await send("ambiguous")).status, 400);
            await restart();
            assert.match((await send("ambiguous")).body, /cannot be replayed/);
            assert.equal(calls, 1);
            assert.equal((await send("independent")).status, 200);
            assert.equal(
                ledger().filter((x) => x.event === "dispatch").length,
                2,
            );
            assert.equal(
                ledger().filter((x) => x.event === "uncertain").length,
                1,
            );
        },
    );
});

test("a scenario respects Retry-After and admits at most one controlled recovery", async (t) => {
    let now = 100000,
        calls = 0;
    t.mock.method(Date, "now", () => now);
    await withRelay(
        async () => {
            calls++;
            return new Response("Rate limited", {
                status: 429,
                headers: { "retry-after": "30" },
            });
        },
        async ({ send }) => {
            assert.equal((await send("rate-limited")).status, 429);
            now += 16000;
            assert.equal((await send("rate-limited")).status, 400);
            assert.equal(calls, 1);
            now += 15000;
            assert.equal((await send("rate-limited")).status, 429);
            now += 31000;
            assert.equal((await send("rate-limited")).status, 400);
            assert.equal(calls, 2);
        },
    );
});

test("a concurrent first reply takes no gate or fault and its refusal costs the agent no recovery", async () => {
    let status = 429;
    await withRelay(
        async () =>
            status === 429
                ? Response.json({ error: "busy" }, { status })
                : new Response(
                      'data: {"choices":[{"finish_reason":"stop"}],"usage":{"cost":0.000001}}\n\ndata: [DONE]\n\n',
                      { headers: { "content-type": "text/event-stream" } },
                  ),
        async ({ root, request, ledger, address }) => {
            const control = {
                runId: "unpaid-fixture",
                mode: "live",
                scenario: "first-turn",
                hold: true,
                injectHttpRefusal: true,
            };
            writeFileSync(join(root, "control.json"), JSON.stringify(control));
            const body = JSON.stringify({
                model: "z-ai/glm-5.3-flash",
                messages: [
                    { role: "system", content: "Answer provisionally." },
                ],
                provider: {
                    require_parameters: true,
                    max_price: { prompt: 0.15, completion: 0.6 },
                },
                reasoning: { enabled: true, effort: "low", exclude: false },
                max_tokens: 6144,
            });
            const firstReply = await fetch(
                `http://127.0.0.1:${address.port}/chat/completions`,
                {
                    method: "POST",
                    headers: {
                        ...relayHeaders,
                        "x-workbench-relay-dispatch": JSON.stringify({
                            operation: "first_reply",
                            runId: "unpaid-fixture",
                            missionId: "mission-fixture",
                            generation: 1,
                            bodyHash: createHash("sha256")
                                .update(body)
                                .digest("hex"),
                        }),
                    },
                    body,
                    signal: AbortSignal.timeout(2000),
                },
            );
            assert.equal(firstReply.status, 429);
            await firstReply.text();
            assert.deepEqual(
                ledger().map(({ event, lane }) => [event, lane]),
                [
                    ["dispatch", "first_reply"],
                    ["response", "first_reply"],
                ],
            );
            status = 200;
            const agent = await request("first-turn");
            assert.equal(agent.status, 200);
            await agent.text();
        },
    );
});

test("the cumulative twenty-request ceiling survives relay restart", async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
            return complete();
        },
        async ({ send, restart, ledger }) => {
            for (let index = 0; index < 20; index++)
                assert.equal((await send(`case-${index}`)).status, 200);
            await restart();
            assert.match((await send("over-budget")).body, /ceiling reached/);
            assert.equal(calls, 20);
            assert.equal(
                ledger().filter((x) => x.event === "dispatch").length,
                20,
            );
        },
    );
});

test("a reported charge outside its reserved envelope stops further dispatch", async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
            return complete({ cost: 0.1 });
        },
        async ({ send, ledger }) => {
            await send("unexpected-charge");
            assert.equal((await send("independent")).status, 400);
            assert.equal(calls, 1);
            assert.equal(ledger().filter((x) => x.event === "halt").length, 1);
        },
    );
});

test("EOF without a terminal SSE event remains an uncertain execution", async () => {
    let calls = 0;
    await withRelay(
        async () =>
            ++calls === 1
                ? new Response(
                      'data: {"id":"gen-incomplete","choices":[{"delta":{"content":"Partial"}}]}\n\n',
                      { headers: { "content-type": "text/event-stream" } },
                  )
                : complete(),
        async ({ send, ledger }) => {
            await send("incomplete").catch(() => undefined);
            assert.match((await send("incomplete")).body, /cannot be replayed/);
            assert.equal(calls, 1);
            assert.equal(
                ledger().filter((x) => x.event === "uncertain").length,
                1,
            );
        },
    );
});

test("closing after terminal SSE retains the completed response and charge without waiting for HTTP EOF", async () => {
    let calls = 0,
        upstreamAborted;
    const aborted = new Promise((resolve) => {
        upstreamAborted = resolve;
    });
    await withRelay(
        async (_url, init) => {
            if (++calls > 1) return complete();
            const body = (await complete().text()).replaceAll("\n", "\r\n");
            return new Response(
                new ReadableStream({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode(body));
                        init.signal.addEventListener(
                            "abort",
                            () => {
                                controller.error(
                                    new DOMException(
                                        "Client closed after terminal event",
                                        "AbortError",
                                    ),
                                );
                                upstreamAborted();
                            },
                            { once: true },
                        );
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            );
        },
        async ({ request, send, restart, ledger }) => {
            const response = await request("completed-before-eof");
            const reader = response.body.getReader();
            await reader.read();
            await reader.cancel();
            await aborted;
            await new Promise((resolve) => setImmediate(resolve));
            const outcome = ledger().find(
                (entry) => entry.event === "response",
            );
            assert.equal(outcome?.cost, 0.000001);
            assert.equal(outcome.outcome, "response_received");
            assert.equal(outcome.transport, "closed_after_terminal");
            assert.equal(
                ledger().filter((entry) => entry.event === "uncertain").length,
                0,
            );
            await restart();
            assert.equal((await send("independent")).status, 200);
            assert.equal(
                ledger()
                    .filter((entry) => entry.event === "response")
                    .reduce((sum, entry) => sum + (entry.cost ?? 0), 0),
                0.000002,
            );
        },
    );
});

test("a smaller authorized request allowance stops before another upstream call", async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
            return complete();
        },
        async ({ send }) => {
            assert.equal((await send("first")).status, 200);
            assert.equal((await send("second")).status, 400);
            assert.equal(calls, 1);
        },
        1,
    );
});

test("a versioned qualification refuses inference before a passing validation of these fingerprints", async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
            return complete();
        },
        async ({ root, send, restart }) => {
            writeFileSync(
                join(root, "protocol.json"),
                JSON.stringify({
                    ...JSON.parse(
                        readFileSync(join(root, "protocol.json"), "utf8"),
                    ),
                    version: 3,
                }),
            );
            rmSync(join(root, "validation.json"));
            await restart();
            assert.equal((await send("unchecked")).status, 400);
            assert.equal(calls, 0);
            writeFileSync(
                join(root, "validation.json"),
                JSON.stringify({
                    status: "failed",
                    fingerprintsSha256: "wrong",
                }),
            );
            assert.equal((await send("failed-checks")).status, 400);
            assert.equal(calls, 0);
            const fingerprintsSha256 = createHash("sha256")
                .update(readFileSync(join(root, "fingerprints.json")))
                .digest("hex");
            writeFileSync(
                join(root, "validation.json"),
                JSON.stringify({ status: "passed", fingerprintsSha256 }),
            );
            assert.equal((await send("validated")).status, 200);
            assert.equal(calls, 1);
        },
    );
});

for (const version of [2, 3])
    test(`a v${version} campaign relay accepts its frozen route and allowance above legacy samples`, async () => {
        const root = mkdtempSync(join(tmpdir(), "relay-v2-"));
        writeFileSync(
            join(root, "prepared.json"),
            JSON.stringify({
                cases: [
                    {
                        runId: "unpaid-fixture",
                        fixtureKey: "fixture-admission",
                    },
                ],
            }),
        );
        const fixture = join(root, "frozen.txt");
        writeFileSync(fixture, "retained");
        const fingerprints = {
            [fixture]: createHash("sha256").update("retained").digest("hex"),
        };
        writeFileSync(
            join(root, "fingerprints.json"),
            JSON.stringify(fingerprints),
        );
        writeFileSync(
            join(root, "validation.json"),
            JSON.stringify({
                status: "passed",
                fingerprintsSha256: createHash("sha256")
                    .update(readFileSync(join(root, "fingerprints.json")))
                    .digest("hex"),
            }),
        );
        writeFileSync(
            join(root, "protocol.json"),
            JSON.stringify({
                version: 3,
                resourcePolicy: "authority_native_v1",
                manifest: { version, costAccountingPolicy: "known_final_v1" },
                maximumRequests: 24,
                maximumCostUsd: 4,
            }),
        );
        writeFileSync(
            join(root, "relay-route.json"),
            JSON.stringify({
                resourcePolicy: "authority_native_v1",
                deadlineAt: Date.now() + 120000,
                costAccountingPolicy: "known_final_v1",
                model: "fixture/alternative",
                reasoningEffort: "high",
                descriptor: {
                    contextWindow: 1048576,
                    maxTokens: 12000,
                    inputPrice: 0.15,
                    outputPrice: 0.5,
                },
            }),
        );
        writeFileSync(
            join(root, "control.json"),
            JSON.stringify({
                runId: "unpaid-fixture",
                mode: "live",
                scenario: "free-scenario",
            }),
        );
        let dispatches = 0;
        let relay;
        try {
            relay = createQualificationRelay(root, "fixture-key", async () => {
                dispatches++;
                return new Response(
                    'data: {"choices":[{"finish_reason":"stop"}],"usage":{"cost":0}}\n\ndata: [DONE]\n\n',
                    { headers: { "content-type": "text/event-stream" } },
                );
            });
            relay.listen(0, "127.0.0.1");
            await once(relay, "listening");
            const request = {
                model: "fixture/alternative",
                messages: [
                    {
                        role: "system",
                        content: relayMissionState("fixture"),
                    },
                ],
                max_tokens: 12000,
                provider: {
                    require_parameters: true,
                    max_price: { prompt: 0.15, completion: 0.6 },
                },
                reasoning: { enabled: true, effort: "high", exclude: false },
            };
            for (let i = 0; i < 24; i++) {
                const r = await fetch(
                    `http://127.0.0.1:${relay.address().port}/chat/completions`,
                    {
                        method: "POST",
                        body: JSON.stringify(request),
                        headers: relayHeaders,
                    },
                );
                assert.equal(r.status, 200);
                await r.text();
            }
            assert.equal(dispatches, 24);
            const over = await fetch(
                `http://127.0.0.1:${relay.address().port}/chat/completions`,
                {
                    method: "POST",
                    body: JSON.stringify(request),
                    headers: relayHeaders,
                },
            );
            await over.text();
            assert.equal(over.status, 400);
            assert.equal(dispatches, 24);
        } finally {
            relay?.closeAllConnections();
            if (relay) await new Promise((resolve) => relay.close(resolve));
            rmSync(root, { recursive: true, force: true });
        }
    });

test("contradictory terminal costs remain conflicted when the client closes before EOF", async () => {
    let calls = 0,
        upstreamAborted;
    const aborted = new Promise((resolve) => {
        upstreamAborted = resolve;
    });
    await withRelay(
        async (_url, init) => {
            if (++calls > 1) return complete();
            const body =
                `data: ${JSON.stringify({ choices: [], usage: { cost: 0.002 } })}\n\n` +
                (await complete().text());
            return new Response(
                new ReadableStream({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode(body));
                        init.signal.addEventListener(
                            "abort",
                            () => {
                                controller.error(
                                    new DOMException(
                                        "Client closed after terminal event",
                                        "AbortError",
                                    ),
                                );
                                upstreamAborted();
                            },
                            { once: true },
                        );
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            );
        },
        async ({ root, request, send, restart, ledger }) => {
            const response = await request("completed-before-eof");
            const reader = response.body.getReader();
            await reader.read();
            await reader.cancel();
            await aborted;
            await new Promise((resolve) => setImmediate(resolve));
            const outcome = ledger().find(
                (entry) => entry.event === "response",
            );
            assert.equal(outcome?.billing, "conflict");
            assert.equal(readRelayContinuation(root).safe, false);
            assert.equal((await send("blocked-now")).status, 400);
            await restart();
            assert.equal((await send("blocked-after-restart")).status, 400);
            assert.equal(calls, 1);
        },
    );
});

test("upstream transport cannot supply the relay's private non-dispatch acknowledgement", async () => {
    await withRelay(
        async (_url, init) => {
            assert.equal(
                new Headers(init.headers).has("x-workbench-relay-dispatch"),
                false,
            );
            const response = complete();
            response.headers.set(
                "x-workbench-relay-not-dispatched",
                "forged-upstream",
            );
            return response;
        },
        async ({ request }) => {
            const response = await request("private-markers");
            assert.equal(
                response.headers.get("x-workbench-relay-not-dispatched"),
                null,
            );
            await response.text();
        },
    );
});

test("relay forwards and settles a streaming SSE response above 1 MiB without halting", async () => {
    const reasoningFrame = `data: ${JSON.stringify({
        id: "gen-relay-large",
        object: "chat.completion.chunk",
        created: 1,
        model: "example/model",
        choices: [
            {
                index: 0,
                delta: { reasoning: "x".repeat(4096) },
                finish_reason: null,
            },
        ],
    })}\n\n`;
    const finalFrame = `data: ${JSON.stringify({
        id: "gen-relay-large",
        object: "chat.completion.chunk",
        created: 1,
        model: "example/model",
        choices: [
            {
                index: 0,
                delta: { content: "ok" },
                finish_reason: "stop",
            },
        ],
        usage: {
            prompt_tokens: 50,
            completion_tokens: 25,
            total_tokens: 75,
            cost: 0.0042,
        },
    })}\n\ndata: [DONE]\n\n`;
    const frameCount = Math.ceil(
        (1024 * 1024 + 65_536) / reasoningFrame.length,
    );
    const encoder = new TextEncoder();
    await withRelay(
        async () =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        for (let i = 0; i < frameCount; i++)
                            controller.enqueue(encoder.encode(reasoningFrame));
                        controller.enqueue(encoder.encode(finalFrame));
                        controller.close();
                    },
                }),
                {
                    status: 200,
                    headers: { "content-type": "text/event-stream" },
                },
            ),
        async ({ root, send, ledger }) => {
            const response = await send("large-sse");
            assert.equal(response.status, 200);
            assert.ok(Buffer.byteLength(response.body) > 1024 * 1024);
            assert.ok(
                Buffer.byteLength(
                    readFileSync(join(root, "upstream-1.sse"), "utf8"),
                ) >
                    1024 * 1024,
            );
            assert.equal(readRelayContinuation(root).safe, true);
            assert.equal(
                ledger().filter((entry) => entry.event === "halt").length,
                0,
            );
            const settled = ledger().find(
                (entry) => entry.event === "response",
            );
            assert.equal(settled?.billing, "reported");
            assert.equal(settled?.cost, 0.0042);
        },
    );
});

test("relay rejects an oversized non-streaming upstream body above the non-streaming byte bound", async () => {
    await withRelay(
        async () =>
            new Response("x".repeat(1024 * 1024 + 1), {
                status: 502,
                headers: { "content-type": "text/html" },
            }),
        async ({ send, ledger }) => {
            await assert.rejects(() => send("oversized-non-sse"));
            const uncertain = ledger().find(
                (entry) => entry.event === "uncertain",
            );
            assert.match(
                uncertain?.reason ?? "",
                /Non-streaming response byte bound/,
            );
        },
    );
});

for (const status of [200, 422]) {
    test(`relay forwards large requests and preserves upstream status ${status}`, async () => {
        const messages = [
            { role: "system", content: relayMissionState("large-input") },
            { role: "user", content: "x".repeat(131_073) },
        ];
        let calls = 0;
        await withRelay(
            async (_url, init) => {
                calls++;
                assert.deepEqual(JSON.parse(init.body).messages, messages);
                return status === 200
                    ? complete()
                    : new Response("provider rejected input", { status });
            },
            async ({ send, root }) => {
                const result = await send("large-input", { messages });
                assert.equal(result.status, status);
                assert.equal(calls, 1);
                if (status === 200)
                    assert.equal(readRelayContinuation(root).safe, true);
                else assert.match(result.body, /provider rejected input/);
            },
        );
    });
}

test("an unadmitted fixture is refused as soon as its headers arrive", async () => {
    await withRelay(
        () => assert.fail("provider called"),
        async ({ root, address }) => {
            writeFileSync(
                join(root, "control.json"),
                JSON.stringify({
                    runId: "unpaid-fixture",
                    mode: "live",
                    scenario: "admission",
                }),
            );
            const request = httpRequest({
                hostname: "127.0.0.1",
                port: address.port,
                method: "POST",
                path: "/chat/completions",
                headers: {
                    "transfer-encoding": "chunked",
                    "x-workbench-fixture": "another-fixture",
                },
                signal: AbortSignal.timeout(1500),
            });
            try {
                const response = once(request, "response");
                request.flushHeaders();
                const [received] = await response;
                assert.equal(received.statusCode, 400);
                received.resume();
            } finally {
                request.destroy();
            }
        },
    );
});

function prepareVerifiedRelayRoute(root, prices = {}) {
    const path = join(root, "relay-route.json");
    const route = JSON.parse(readFileSync(path, "utf8"));
    Object.assign(
        route.descriptor,
        { verifiedRouteMaxOutputTokens: 65536 },
        prices,
    );
    writeFileSync(path, JSON.stringify(route));
}

test("verified uncapped relay requests preserve wire omission and reserve policy maxima before dispatch", async () => {
    let forwarded;
    let retainedLedger;
    await withRelay(
        async (_url, init) => {
            assert.equal(
                retainedLedger().find((row) => row.event === "dispatch")
                    .reserveUsd,
                (131072 * 0.15 + 65536 * 0.6) / 1e6,
            );
            forwarded = JSON.parse(init.body);
            return complete();
        },
        async ({ send, ledger }) => {
            retainedLedger = ledger;
            const accepted = await send("verified-uncapped", {
                max_tokens: undefined,
            });
            assert.equal(accepted.status, 200, accepted.body);
            assert.equal(forwarded.max_tokens, undefined);
            assert.equal(forwarded.max_completion_tokens, undefined);
            const reservation = ledger().find(
                (row) => row.event === "dispatch",
            ).reserveUsd;
            assert.equal(reservation, (131072 * 0.15 + 65536 * 0.6) / 1e6);
        },
        undefined,
        (root) => {
            prepareVerifiedRelayRoute(root, {
                inputPrice: 0.01,
                outputPrice: 0.02,
            });
        },
    );
});

test("an underfunded verified uncapped request is refused before upstream I/O", async () => {
    await withRelay(
        () => assert.fail("underfunded request reached upstream"),
        async ({ send, ledger }) => {
            const refused = await send("underfunded-uncapped", {
                max_tokens: undefined,
            });
            assert.equal(refused.status, 400);
            assert.match(refused.body, /Authorized aggregate ceiling reached/);
            assert.equal(
                ledger().filter((row) => row.event === "dispatch").length,
                0,
            );
        },
        undefined,
        (root) => {
            prepareVerifiedRelayRoute(root);
            const protocolPath = join(root, "protocol.json");
            const protocol = JSON.parse(readFileSync(protocolPath, "utf8"));
            protocol.maximumCostUsd =
                (131072 * 0.15 + 65536 * 0.6) / 1e6 - 0.000001;
            writeFileSync(protocolPath, JSON.stringify(protocol));
        },
    );
});

test("relay admission distinguishes sampling, explicit caps and verified route bounds", () => {
    const route = {
        model: "fixture/route",
        reasoningEffort: "high",
        descriptor: {
            contextWindow: 131072,
            maxTokens: 8192,
            verifiedRouteMaxOutputTokens: 65536,
            reasoning: true,
            supportedParameters: ["temperature", "max_tokens"],
        },
    };
    const payload = {
        model: route.model,
        reasoning: { enabled: true, effort: "high", exclude: false },
        provider: {
            require_parameters: true,
            max_price: { prompt: 0.01, completion: 0.01 },
        },
    };
    assert.equal(
        validateAndReserveRelayRequest(payload, route).reservedOutputTokens,
        65536,
    );
    for (const altered of [
        { ...payload, temperature: 0 },
        { ...payload, max_tokens: 1, max_completion_tokens: 1 },
        { ...payload, max_tokens: 8193 },
        { ...payload, max_tokens: null },
    ])
        assert.throws(
            () => validateAndReserveRelayRequest(altered, route),
            /contract changed/,
        );
    for (const alteredRoute of [
        { ...route, provider: "pinned" },
        {
            ...route,
            descriptor: {
                ...route.descriptor,
                verifiedRouteMaxOutputTokens: undefined,
            },
        },
    ])
        assert.throws(
            () =>
                validateAndReserveRelayRequest(
                    {
                        ...payload,
                        provider: {
                            ...payload.provider,
                            ...(alteredRoute.provider
                                ? {
                                      only: [alteredRoute.provider],
                                      allow_fallbacks: false,
                                  }
                                : {}),
                        },
                    },
                    alteredRoute,
                ),
            /contract changed/,
        );
    assert.equal(
        validateAndReserveRelayRequest({ ...payload, max_tokens: 8192 }, route)
            .reservedOutputTokens,
        8192,
    );
    const plainRoute = {
        ...route,
        reasoningEffort: "none",
        descriptor: { ...route.descriptor, supportedParameters: [] },
    };
    assert.equal(
        validateAndReserveRelayRequest(
            {
                ...payload,
                reasoning: { enabled: false, effort: "none", exclude: false },
            },
            plainRoute,
        ).reservedOutputTokens,
        65536,
    );
    const reserveUsd = (131072 * 0.15 + 65536 * 0.6) / 1e6;
    assert.equal(
        validateAndReserveRelayRequest(payload, route, {
            calls: 0,
            budgetedUsd: 0.000001,
            maximumCostUsd: reserveUsd + 0.000001,
        }).reserveUsd,
        reserveUsd,
    );
    assert.throws(
        () =>
            validateAndReserveRelayRequest(payload, route, {
                calls: 0,
                budgetedUsd: 0.000001,
                maximumCostUsd: reserveUsd,
            }),
        /aggregate ceiling/,
    );
});

test("a malformed-response fault is reported unreachable when the model never calls the framing tool", async () => {
    const reply = (delta, finish) =>
        new Response(
            `data: ${JSON.stringify({ id: "gen-fault", choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ finish_reason: finish }], usage: { cost: 0.000001 } })}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
        );
    const replies = {
        prose: () => reply({ content: "An answer in prose." }, "stop"),
        tool: () =>
            reply(
                {
                    tool_calls: [
                        {
                            index: 0,
                            function: {
                                name: "adjust_framing",
                                arguments: '{"scope":"Claims"}',
                            },
                        },
                    ],
                },
                "tool_calls",
            ),
    };
    const armed = { injectInvalidFraming: true };
    await withRelay(
        async (_url, init) =>
            JSON.parse(init.body).messages.at(-1).content === "tool"
                ? replies.tool()
                : replies.prose(),
        async ({ root, request }) => {
            for (const [scenario, content] of [
                ["prose-only", "prose"],
                ["calls-tool", "tool"],
            ])
                await (
                    await request(
                        scenario,
                        {
                            messages: [
                                {
                                    role: "system",
                                    content:
                                        relayMissionState("mission-fixture"),
                                },
                                { role: "user", content },
                            ],
                        },
                        armed,
                    )
                ).text();
            assert.equal(
                readRelayFault(root, "prose-only", "fault_applied"),
                "unreachable",
            );
            assert.equal(
                readRelayFault(root, "calls-tool", "fault_applied"),
                "applied",
            );
            assert.equal(
                readRelayFault(root, "never-dispatched", "fault_applied"),
                "missing",
            );
        },
    );
});

test("an unreadable relay ledger line fails naming the ledger and its line", async () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-relay-ledger-"));
    try {
        writeFileSync(
            join(root, "ledger.jsonl"),
            `${JSON.stringify({ event: "dispatch", call: 1 })}\n{"event":"respo\n`,
        );
        const { qualificationFailureCause } = await import(
            "../../../scripts/evaluations/qualification/qualification.ts"
        );
        let failure;
        try {
            readRelayContinuation(root);
        } catch (error) {
            failure = error;
        }
        assert.match(
            qualificationFailureCause(failure) ?? "",
            /ledger\.jsonl line 2 is not valid JSON/,
        );
        assert.throws(
            () => readRelayFault(root, "claims-send", "fault_applied"),
            {
                message: /ledger\.jsonl line 2 is not valid JSON/,
            },
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a relay restarted on an unreadable ledger fails naming the ledger and its line", async () => {
    await assert.rejects(
        withRelay(
            async () => complete(),
            async () => {},
            undefined,
            (root) =>
                writeFileSync(
                    join(root, "ledger.jsonl"),
                    `${JSON.stringify({ event: "dispatch", call: 1 })}\n{"event":"respo\n`,
                ),
        ),
        { message: /ledger\.jsonl line 2 is not valid JSON/ },
    );
});
