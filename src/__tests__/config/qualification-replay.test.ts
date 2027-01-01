// @vitest-environment node

import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    type ReplayCatalogueLookup,
    runReplay,
} from "@evaluations/qualification/replay";
import { afterEach, expect, test } from "vitest";

const MODEL = "test/model";
const REVISION_ID = "rev-1";
const CONTEXT_WINDOW = 131072;
const MAX_TOKENS = 8192;
// Independently derived reservation: (contextWindow * 0.15 + maxTokens * 0.6) / 1_000_000.
const RESERVE_USD = (CONTEXT_WINDOW * 0.15 + MAX_TOKENS * 0.6) / 1_000_000;

const roots: string[] = [];

function retainedBody(
    description = "Request approval before proceeding.",
): Record<string, unknown> {
    return {
        model: MODEL,
        messages: [
            { role: "system", content: "You are a research assistant." },
            { role: "user", content: "Propose a research program." },
        ],
        tools: [
            {
                type: "function",
                function: {
                    name: "request_approval",
                    description,
                    parameters: { type: "object", properties: {} },
                },
            },
        ],
        reasoning: { enabled: true, effort: "low", exclude: false },
        provider: {
            max_price: { prompt: 0.15, completion: 0.6 },
            require_parameters: true,
        },
        stream: true,
        stream_options: { include_usage: true },
        usage: { include: true },
        store: false,
        max_tokens: MAX_TOKENS,
    };
}

type Fixture = {
    campaign: string;
    lot: string;
    specPath: string;
    retained: Record<string, unknown>;
};

function makeFixture(description?: string): Fixture {
    const campaign = mkdtempSync(join(tmpdir(), "replay-campaign-"));
    roots.push(campaign);
    const lot = join(campaign, "lots", "lot-1");
    const scenario = join(lot, "framing");
    mkdirSync(scenario, { recursive: true });
    const retained = retainedBody(description);
    writeFileSync(
        join(scenario, "invocations-1.json"),
        JSON.stringify({
            page: [{ _id: "inv-1" }],
            payloads: [
                {
                    part: "request",
                    json: JSON.stringify({
                        backend: "pi-durable",
                        version: 1,
                        input: retained,
                    }),
                },
                {
                    part: "reply",
                    json: JSON.stringify({
                        content: [{ type: "text", text: "original reply" }],
                        usage: {
                            input: 1,
                            output: 1,
                            cost: { total: 0.001, totalFromProvider: 0.001 },
                        },
                    }),
                },
            ],
        }),
    );
    writeFileSync(
        join(campaign, "model-readiness.json"),
        JSON.stringify({
            prepared: [
                {
                    role: "workbench",
                    model: MODEL,
                    catalogId: "cat-1",
                    revisionId: REVISION_ID,
                },
            ],
        }),
    );
    writeFileSync(
        join(campaign, "invocations-empty.json"),
        JSON.stringify({ page: [], payloads: [] }),
    );
    return { campaign, lot, specPath: join(campaign, "spec.json"), retained };
}

function writeSpec(fixture: Fixture, spec: Record<string, unknown>) {
    writeFileSync(fixture.specPath, JSON.stringify(spec, null, 2));
}

function baseSpec(fixture: Fixture, overrides: Record<string, unknown> = {}) {
    return {
        lot: fixture.lot,
        invocationId: "inv-1",
        samples: 2,
        limit: { costUsd: 1.0 },
        criterion: { forbidden: ["nothing further"], required: [] },
        variants: [{ id: "original", edits: [] }],
        ...overrides,
    };
}

const goodLookup: ReplayCatalogueLookup = async ({
    catalogId,
    revisionId,
}) => ({
    revisionId,
    ...(catalogId ? { catalogId } : {}),
    model: MODEL,
    reasoningEffort: "low",
    descriptor: {
        contextWindow: CONTEXT_WINDOW,
        maxTokens: MAX_TOKENS,
        reasoning: true,
        inputPrice: 0.15,
        outputPrice: 0.6,
        cacheReadPrice: 0.15,
        structuredOutputs: true,
    },
});

type RecordedCall = { url: string; body: Record<string, unknown> };

function sseFrames(frames: unknown[]): string {
    return frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
}

function textResponse(text: string, cost = 0.001): Response {
    const body = `${sseFrames([
        {
            id: "gen-1",
            choices: [
                {
                    index: 0,
                    delta: { role: "assistant", content: text },
                    finish_reason: null,
                },
            ],
        },
        {
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
                cost,
            },
        },
    ])}data: [DONE]\n\n`;
    return new Response(body, {
        headers: { "content-type": "text/event-stream" },
    });
}

function toolResponse(name: string, cost = 0.002): Response {
    const body = `${sseFrames([
        {
            id: "gen-1",
            choices: [
                {
                    index: 0,
                    delta: {
                        tool_calls: [
                            {
                                index: 0,
                                id: "call-1",
                                type: "function",
                                function: { name, arguments: "{}" },
                            },
                        ],
                    },
                    finish_reason: null,
                },
            ],
        },
        {
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
                cost,
            },
        },
    ])}data: [DONE]\n\n`;
    return new Response(body, {
        headers: { "content-type": "text/event-stream" },
    });
}

function fragmentedToolResponse(cost = 0.002): Response {
    const body = `${sseFrames([
        {
            id: "gen-1",
            choices: [
                {
                    index: 0,
                    delta: {
                        tool_calls: [
                            {
                                index: 0,
                                id: "call-a",
                                type: "function",
                                function: {
                                    name: "request_approval",
                                    arguments: '{"re',
                                },
                            },
                        ],
                    },
                    finish_reason: null,
                },
            ],
        },
        {
            choices: [
                {
                    index: 0,
                    delta: {
                        tool_calls: [
                            {
                                index: 0,
                                function: { arguments: 'ason":"first"}' },
                            },
                            {
                                index: 1,
                                id: "call-b",
                                type: "function",
                                function: {
                                    name: "request_approval",
                                    arguments: '{"rea',
                                },
                            },
                        ],
                    },
                    finish_reason: null,
                },
            ],
        },
        {
            choices: [
                {
                    index: 0,
                    delta: {
                        tool_calls: [
                            {
                                index: 1,
                                function: { arguments: 'son":"second"}' },
                            },
                        ],
                    },
                    finish_reason: null,
                },
            ],
        },
        {
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
                cost,
            },
        },
    ])}data: [DONE]\n\n`;
    return new Response(body, {
        headers: { "content-type": "text/event-stream" },
    });
}

function truncatedResponse(): Response {
    const body = sseFrames([
        {
            id: "gen-1",
            choices: [
                {
                    index: 0,
                    delta: { content: "Partial answer" },
                    finish_reason: null,
                },
            ],
        },
    ]);
    return new Response(body, {
        headers: { "content-type": "text/event-stream" },
    });
}

function textResponseWithoutCost(text: string): Response {
    const body = `${sseFrames([
        {
            id: "gen-1",
            choices: [
                { index: 0, delta: { content: text }, finish_reason: null },
            ],
        },
        {
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
            },
        },
    ])}data: [DONE]\n\n`;
    return new Response(body, {
        headers: { "content-type": "text/event-stream" },
    });
}

function queueFetch(queue: Array<Response | Error>) {
    const calls: RecordedCall[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
        calls.push({
            url: String(input),
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        const next = queue.shift();
        if (next === undefined) throw new Error("unexpected extra dispatch");
        if (next instanceof Error) throw next;
        return next;
    };
    return { calls, fetchFn };
}

async function runQueuedReplay(fixture: Fixture, responses: Response[]) {
    const { calls, fetchFn } = queueFetch(responses);
    const result = await runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });
    return { calls, result };
}

afterEach(() => {
    for (const root of roots.splice(0))
        rmSync(root, { recursive: true, force: true });
});

test("classifies passed, failed, tool_call, refused and probe samples and sends only declared edits", async () => {
    const fixture = makeFixture();
    writeSpec(
        fixture,
        baseSpec(fixture, {
            samples: 2,
            variants: [
                { id: "original", edits: [] },
                {
                    id: "clearer-tool-description",
                    edits: [
                        {
                            tool: "request_approval",
                            replace: "before proceeding",
                            with: "before continuing",
                        },
                    ],
                },
                {
                    id: "ask-interpretation",
                    probe: true,
                    edits: [{ appendUser: "How should this be interpreted?" }],
                },
            ],
        }),
    );
    const { calls, fetchFn } = queueFetch([
        textResponse("All good. Ready to proceed."),
        textResponse("We will do nothing further now. Done."),
        toolResponse("request_approval"),
        new Response("provider error", { status: 500 }),
        textResponse("Interpretation: proceed cautiously."),
        truncatedResponse(),
    ]);
    const lines: string[] = [];
    const result = await runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: (line) => lines.push(line),
    });

    expect(calls).toHaveLength(6);
    expect(result.variants.original?.counts).toMatchObject({
        passed: 1,
        failed: 1,
        tool_call: 0,
        refused: 0,
    });
    expect(result.variants.original?.failures).toEqual([
        {
            sample: 1,
            term: "nothing further",
            sentence: "We will do nothing further now.",
        },
    ]);
    expect(result.variants["clearer-tool-description"]?.counts).toMatchObject({
        tool_call: 1,
        refused: 1,
        passed: 0,
        failed: 0,
    });
    expect(result.variants["ask-interpretation"]?.counts).toMatchObject({
        passed: 0,
        failed: 0,
        refused: 1,
    });
    expect(result.variants["ask-interpretation"]?.failureRate).toBeNull();
    expect(lines.some((line) => line.startsWith("original "))).toBe(true);

    const replayRoot = join(fixture.lot, "replays", "spec");
    expect(existsSync(join(replayRoot, "result.json"))).toBe(true);
    const retainedResult = JSON.parse(
        readFileSync(join(replayRoot, "result.json"), "utf8"),
    ) as typeof result;
    expect(retainedResult.variants.original?.failures).toEqual(
        result.variants.original?.failures,
    );
    expect(result.variants["ask-interpretation"]?.replies).toHaveLength(2);
    expect(
        readFileSync(
            result.variants["ask-interpretation"]?.replies[0] ?? "",
            "utf8",
        ),
    ).toContain("Interpretation: proceed cautiously.");

    // Edited bodies differ from the retained body only by the declared edit.
    const expectedEdited = structuredClone(fixture.retained);
    const editedTools = expectedEdited.tools as Array<{
        function: { description: string };
    }>;
    const firstTool = editedTools[0];
    if (!firstTool) throw new Error("fixture tool missing");
    firstTool.function.description = firstTool.function.description.replace(
        "before proceeding",
        "before continuing",
    );
    expect(calls[2]?.body).toEqual(expectedEdited);
    expect(calls[0]?.body).toEqual(fixture.retained);

    const expectedProbe = structuredClone(fixture.retained);
    (expectedProbe.messages as unknown[]).push({
        role: "user",
        content: "How should this be interpreted?",
    });
    expect(calls[4]?.body).toEqual(expectedProbe);
});

test("edits a tool's parameter schema through its exact JSON text and sends the parsed schema", async () => {
    const fixture = makeFixture();
    writeSpec(
        fixture,
        baseSpec(fixture, {
            samples: 1,
            variants: [
                { id: "original", edits: [] },
                {
                    id: "required-field",
                    edits: [
                        {
                            toolParameters: "request_approval",
                            replace: '"properties":{}',
                            with: '"properties":{"reason":{"type":"string"}},"required":["reason"]',
                        },
                    ],
                },
            ],
        }),
    );
    const { calls, fetchFn } = queueFetch([
        textResponse("Ready."),
        toolResponse("request_approval"),
    ]);
    await runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });

    const expected = structuredClone(fixture.retained);
    const tool = (expected.tools as Array<{ function: object }>)[0];
    if (!tool) throw new Error("fixture tool missing");
    Object.assign(tool.function, {
        parameters: {
            type: "object",
            properties: { reason: { type: "string" } },
            required: ["reason"],
        },
    });
    expect(calls[0]?.body).toEqual(fixture.retained);
    expect(calls[1]?.body).toEqual(expected);
});

type RefusalCase = {
    name: string;
    description?: string;
    spec: (fixture: Fixture) => Record<string, unknown>;
    match: RegExp;
    cause?: ErrorConstructor;
};

const refusalCases: RefusalCase[] = [
    {
        name: "parameter edit producing invalid JSON",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                toolParameters: "request_approval",
                                replace: '"properties":{}',
                                with: '"properties":{',
                            },
                        ],
                    },
                ],
            }),
        match: /parameters.*JSON object/i,
        cause: SyntaxError,
    },
    {
        name: "parameter edit producing a non-object JSON value",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                toolParameters: "request_approval",
                                replace: '{"type":"object","properties":{}}',
                                with: "[]",
                            },
                        ],
                    },
                ],
            }),
        match: /parameters.*JSON object/i,
    },
    {
        name: "missing original variant",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, { variants: [{ id: "edited", edits: [] }] }),
        match: /original/,
    },
    {
        name: "ambiguous replace",
        description: "Do the thing. the other thing.",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                tool: "request_approval",
                                replace: "the",
                                with: "a",
                            },
                        ],
                    },
                ],
            }),
        match: /exactly once|ambiguous/i,
    },
    {
        name: "missing replace target",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                tool: "request_approval",
                                replace: "phrase that is absent",
                                with: "replacement",
                            },
                        ],
                    },
                ],
            }),
        match: /exactly once|absent|not found/i,
    },
    {
        name: "appended tool exchange naming an unknown tool",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                appendToolExchange: {
                                    calls: [
                                        {
                                            id: "call-1",
                                            name: "unknown_tool",
                                            arguments: "{}",
                                        },
                                    ],
                                    results: [
                                        {
                                            callId: "call-1",
                                            content: "refused",
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }),
        match: /Replay edit target missing: tool unknown_tool/,
    },
    {
        name: "appended tool exchange with invalid JSON arguments",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                appendToolExchange: {
                                    calls: [
                                        {
                                            id: "call-1",
                                            name: "request_approval",
                                            arguments: "{bad",
                                        },
                                    ],
                                    results: [
                                        {
                                            callId: "call-1",
                                            content: "refused",
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }),
        match: /arguments must be a JSON object/i,
        cause: SyntaxError,
    },
    {
        name: "appended tool exchange with non-object JSON arguments",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                appendToolExchange: {
                                    calls: [
                                        {
                                            id: "call-1",
                                            name: "request_approval",
                                            arguments: "[]",
                                        },
                                    ],
                                    results: [
                                        {
                                            callId: "call-1",
                                            content: "refused",
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }),
        match: /arguments must be a JSON object/i,
    },
    {
        name: "appended tool exchange with unmatched result call id",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                appendToolExchange: {
                                    calls: [
                                        {
                                            id: "call-1",
                                            name: "request_approval",
                                            arguments: "{}",
                                        },
                                    ],
                                    results: [
                                        {
                                            callId: "call-other",
                                            content: "refused",
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }),
        match: /result call ids must match call ids/i,
    },
    {
        name: "appended tool exchange with duplicate result call ids",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                appendToolExchange: {
                                    calls: [
                                        {
                                            id: "call-1",
                                            name: "request_approval",
                                            arguments: "{}",
                                        },
                                        {
                                            id: "call-2",
                                            name: "request_approval",
                                            arguments: "{}",
                                        },
                                    ],
                                    results: [
                                        { callId: "call-1", content: "first" },
                                        { callId: "call-1", content: "second" },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }),
        match: /result call ids must be unique/i,
    },
    {
        name: "appended tool exchange with duplicate call ids",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                appendToolExchange: {
                                    calls: [
                                        {
                                            id: "call-1",
                                            name: "request_approval",
                                            arguments: "{}",
                                        },
                                        {
                                            id: "call-1",
                                            name: "request_approval",
                                            arguments: "{}",
                                        },
                                    ],
                                    results: [
                                        { callId: "call-1", content: "first" },
                                        { callId: "call-1", content: "second" },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }),
        match: /call ids must be unique/i,
    },
    {
        name: "appended tool exchange before a non-system last message",
        spec: (fixture: Fixture) =>
            baseSpec(fixture, {
                variants: [
                    { id: "original", edits: [] },
                    {
                        id: "edited",
                        edits: [
                            {
                                appendToolExchange: {
                                    beforeLastMessage: true,
                                    calls: [
                                        {
                                            id: "call-1",
                                            name: "request_approval",
                                            arguments: "{}",
                                        },
                                    ],
                                    results: [
                                        {
                                            callId: "call-1",
                                            content: "refused",
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }),
        match: /last message.*system/i,
    },
];

test.each(
    refusalCases,
)("refuses before dispatch with zero fetch calls: $name", async ({
    description,
    spec,
    match,
    cause,
}) => {
    const fixture = makeFixture(description);
    writeSpec(fixture, spec(fixture));
    const { calls, fetchFn } = queueFetch([textResponse("must not run")]);
    const run = runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });
    await expect(run).rejects.toThrow(match);
    if (cause)
        await expect(run).rejects.toMatchObject({
            cause: expect.any(cause),
        });
    expect(calls).toHaveLength(0);
});

test("refuses before dispatch, naming the file, when a retained invocation export is unreadable", async () => {
    const fixture = makeFixture();
    const path = join(fixture.lot, "framing", "invocations-1.json");
    writeFileSync(path, readFileSync(path, "utf8").slice(0, 40));
    writeSpec(fixture, baseSpec(fixture));
    const { calls, fetchFn } = queueFetch([textResponse("must not run")]);
    await expect(
        runReplay(fixture.specPath, {
            fetch: fetchFn,
            lookupModel: goodLookup,
            apiKey: "test-key",
            log: () => {},
        }),
    ).rejects.toThrow(
        `Replay invocation inv-1 not found; unreadable evidence files: ${path}`,
    );
    expect(calls).toHaveLength(0);
});

test("replays an invocation found in a readable export despite an unreadable one elsewhere in the lot", async () => {
    const fixture = makeFixture();
    // An interrupted observation sorted before the scenario holds a truncated export of other work.
    const interrupted = join(fixture.lot, "aaa-interrupted", "framing");
    mkdirSync(interrupted, { recursive: true });
    writeFileSync(join(interrupted, "invocations-1.json"), '{"page":[{"_id"');
    writeSpec(fixture, baseSpec(fixture, { samples: 1 }));
    const { calls, fetchFn } = queueFetch([textResponse("A reply.")]);
    await runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });
    expect(calls).toHaveLength(1);
});

test("replays with the retained revision descriptor when it is no longer current", async () => {
    const fixture = makeFixture();
    writeSpec(
        fixture,
        baseSpec(fixture, { samples: 1, limit: { costUsd: RESERVE_USD } }),
    );
    const lookupRequests: Array<{ catalogId?: string; revisionId: string }> =
        [];
    const retainedLookup: ReplayCatalogueLookup = async (request) => {
        lookupRequests.push(request);
        return {
            revisionId: request.revisionId,
            ...(request.catalogId ? { catalogId: request.catalogId } : {}),
            model: MODEL,
            reasoningEffort: "low",
            descriptor: {
                contextWindow: CONTEXT_WINDOW,
                maxTokens: MAX_TOKENS,
                reasoning: true,
                inputPrice: 0.15,
                outputPrice: 0.6,
                cacheReadPrice: 0.15,
                structuredOutputs: true,
            },
        };
    };
    const { calls, fetchFn } = queueFetch([
        textResponseWithoutCost("All good."),
    ]);
    const result = await runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: retainedLookup,
        apiKey: "test-key",
        log: () => {},
    });
    expect(lookupRequests).toEqual([
        { catalogId: "cat-1", revisionId: REVISION_ID },
    ]);
    expect(calls).toHaveLength(1);
    expect(result.variants.original?.counts).toMatchObject({ passed: 1 });
    // No provider cost was reported, so the settled cost is the reservation
    // derived from the retained descriptor above, admitted at exactly the limit.
    expect(result.variants.original?.costUsd).toBe(RESERVE_USD);
});

test("refuses before dispatch when the retained catalogue revision is absent", async () => {
    const fixture = makeFixture();
    writeSpec(fixture, baseSpec(fixture));
    const absentLookup: ReplayCatalogueLookup = async () => null;
    const { calls, fetchFn } = queueFetch([textResponse("must not run")]);
    await expect(
        runReplay(fixture.specPath, {
            fetch: fetchFn,
            lookupModel: absentLookup,
            apiKey: "test-key",
            log: () => {},
        }),
    ).rejects.toThrow(/revision/i);
    expect(calls).toHaveLength(0);
});

test("admits a reservation exactly equal to the remaining limit and refuses one micro-dollar above it", async () => {
    const exact = makeFixture();
    writeSpec(
        exact,
        baseSpec(exact, { samples: 2, limit: { costUsd: RESERVE_USD } }),
    );
    const first = queueFetch([textResponse("All good.", RESERVE_USD)]);
    const exactResult = await runReplay(exact.specPath, {
        fetch: first.fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });
    expect(first.calls).toHaveLength(1);
    expect(exactResult.variants.original?.counts).toMatchObject({
        passed: 1,
        not_run: 1,
    });

    const above = makeFixture();
    writeSpec(
        above,
        baseSpec(above, {
            samples: 2,
            limit: { costUsd: RESERVE_USD - 0.000001 },
        }),
    );
    const second = queueFetch([textResponse("must not run")]);
    const aboveResult = await runReplay(above.specPath, {
        fetch: second.fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });
    expect(second.calls).toHaveLength(0);
    expect(aboveResult.variants.original?.counts).toMatchObject({
        passed: 0,
        not_run: 2,
    });
});

test("resume keeps finished samples, reports a begun-unfinished sample uncertain without redispatch, and refuses a changed spec", async () => {
    const fixture = makeFixture();
    writeSpec(fixture, baseSpec(fixture, { samples: 3 }));
    const crashing = queueFetch([
        textResponse("All good."),
        new Error("upstream connection disappeared"),
    ]);
    await expect(
        runReplay(fixture.specPath, {
            fetch: crashing.fetchFn,
            lookupModel: goodLookup,
            apiKey: "test-key",
            log: () => {},
        }),
    ).rejects.toThrow(/upstream connection disappeared/);
    expect(crashing.calls).toHaveLength(2);

    const resumed = queueFetch([textResponse("Also good.")]);
    const result = await runReplay(fixture.specPath, {
        fetch: resumed.fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });
    expect(resumed.calls).toHaveLength(1);
    expect(result.variants.original?.counts).toMatchObject({
        passed: 2,
        uncertain: 1,
        not_run: 0,
    });
    expect(result.variants.original?.costUsd).toBeCloseTo(
        0.001 + RESERVE_USD + 0.001,
        12,
    );

    const changed = queueFetch([textResponse("must not run")]);
    writeSpec(
        fixture,
        baseSpec(fixture, {
            samples: 3,
            criterion: { forbidden: ["something else"], required: [] },
        }),
    );
    await expect(
        runReplay(fixture.specPath, {
            fetch: changed.fetchFn,
            lookupModel: goodLookup,
            apiKey: "test-key",
            log: () => {},
        }),
    ).rejects.toThrow(/Protocol changed/);
    expect(changed.calls).toHaveLength(0);
});

test("appends the assistant tool-call message and ordered tool results after other edits", async () => {
    const fixture = makeFixture();
    const exchange = {
        calls: [
            {
                id: "call-refusal-1",
                name: "request_approval",
                arguments: '{"reason":"blocked by application"}',
            },
            {
                id: "call-refusal-2",
                name: "request_approval",
                arguments: '{"reason":"retry"}',
            },
        ],
        results: [
            { callId: "call-refusal-2", content: "second refusal" },
            { callId: "call-refusal-1", content: "first refusal" },
        ],
    };
    writeSpec(
        fixture,
        baseSpec(fixture, {
            samples: 1,
            variants: [
                { id: "original", edits: [] },
                {
                    id: "after-refusal",
                    edits: [
                        {
                            appendUser:
                                "The application refused the tool call.",
                        },
                        {
                            appendToolExchange: {
                                ...exchange,
                                content:
                                    "Retrying with the application's refusal attached.",
                            },
                        },
                    ],
                },
                {
                    id: "after-refusal-no-content",
                    edits: [{ appendToolExchange: exchange }],
                },
            ],
        }),
    );
    const { calls, fetchFn } = queueFetch([
        textResponse("All good."),
        textResponse("Proceeding."),
        textResponse("Proceeding."),
    ]);
    await runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });

    expect(calls).toHaveLength(3);
    const expectedAssistant = {
        role: "assistant",
        content: "Retrying with the application's refusal attached.",
        tool_calls: [
            {
                id: "call-refusal-1",
                type: "function",
                function: {
                    name: "request_approval",
                    arguments: '{"reason":"blocked by application"}',
                },
            },
            {
                id: "call-refusal-2",
                type: "function",
                function: {
                    name: "request_approval",
                    arguments: '{"reason":"retry"}',
                },
            },
        ],
    };
    const expectedResults = [
        {
            role: "tool",
            tool_call_id: "call-refusal-2",
            content: "second refusal",
        },
        {
            role: "tool",
            tool_call_id: "call-refusal-1",
            content: "first refusal",
        },
    ];
    const withContent = calls[1]?.body.messages as unknown[];
    expect(withContent.slice(-4)).toEqual([
        { role: "user", content: "The application refused the tool call." },
        expectedAssistant,
        ...expectedResults,
    ]);
    expect(calls[1]?.body.tools).toEqual(fixture.retained.tools);
    const withoutContent = calls[2]?.body.messages as unknown[];
    expect(withoutContent.slice(-3)).toEqual([
        { ...expectedAssistant, content: null },
        ...expectedResults,
    ]);
});

test("retains concatenated streamed tool-call arguments per call in the result", async () => {
    const fixture = makeFixture();
    writeSpec(
        fixture,
        baseSpec(fixture, {
            samples: 1,
            variants: [
                { id: "original", edits: [] },
                {
                    id: "after-refusal",
                    edits: [
                        {
                            appendToolExchange: {
                                calls: [
                                    {
                                        id: "call-1",
                                        name: "request_approval",
                                        arguments: "{}",
                                    },
                                ],
                                results: [
                                    { callId: "call-1", content: "refused" },
                                ],
                            },
                        },
                    ],
                },
            ],
        }),
    );
    const { calls, fetchFn } = queueFetch([
        textResponse("All good."),
        fragmentedToolResponse(),
    ]);
    const result = await runReplay(fixture.specPath, {
        fetch: fetchFn,
        lookupModel: goodLookup,
        apiKey: "test-key",
        log: () => {},
    });

    expect(calls).toHaveLength(2);
    expect(result.variants.original?.toolCalls).toEqual([]);
    expect(result.variants["after-refusal"]?.toolCalls).toEqual([
        {
            sample: 0,
            tools: ["request_approval"],
            calls: [
                { name: "request_approval", arguments: '{"reason":"first"}' },
                { name: "request_approval", arguments: '{"reason":"second"}' },
            ],
        },
    ]);
    const persisted = JSON.parse(
        readFileSync(
            join(fixture.lot, "replays", "spec", "result.json"),
            "utf8",
        ),
    ) as typeof result;
    expect(persisted.variants["after-refusal"]?.toolCalls).toEqual(
        result.variants["after-refusal"]?.toolCalls,
    );
});

test("carries recorded reasoning_details verbatim on the appended assistant message", async () => {
    const fixture = makeFixture();
    const reasoningDetails = [
        {
            type: "reasoning.text",
            text: "The application refused the call, so I will record that refusal.",
        },
        { type: "summary", text: "Retry after refusal" },
    ];
    writeSpec(
        fixture,
        baseSpec(fixture, {
            samples: 1,
            variants: [
                { id: "original", edits: [] },
                {
                    id: "with-reasoning",
                    edits: [
                        {
                            appendToolExchange: {
                                reasoningDetails,
                                content: "Retrying.",
                                calls: [
                                    {
                                        id: "call-1",
                                        name: "request_approval",
                                        arguments: '{"reason":"retry"}',
                                    },
                                ],
                                results: [
                                    { callId: "call-1", content: "refused" },
                                ],
                            },
                        },
                    ],
                },
            ],
        }),
    );
    const { calls } = await runQueuedReplay(fixture, [
        textResponse("All good."),
        textResponse("Proceeding."),
    ]);

    expect(calls).toHaveLength(2);
    const messages = calls[1]?.body.messages as unknown[];
    expect(messages.slice(-2)).toEqual([
        {
            role: "assistant",
            content: "Retrying.",
            reasoning_details: reasoningDetails,
            tool_calls: [
                {
                    id: "call-1",
                    type: "function",
                    function: {
                        name: "request_approval",
                        arguments: '{"reason":"retry"}',
                    },
                },
            ],
        },
        { role: "tool", tool_call_id: "call-1", content: "refused" },
    ]);
});

test("inserts the tool exchange before the trailing system state message when requested", async () => {
    const fixture = makeFixture();
    const stateMessage = {
        role: "system",
        content:
            'Updated system prompt section "workbench_current_state":\nThe application refused the last tool call.',
    };
    (fixture.retained.messages as unknown[]).push(stateMessage);
    const invocationPath = join(fixture.lot, "framing", "invocations-1.json");
    const exported = JSON.parse(readFileSync(invocationPath, "utf8")) as {
        payloads: Array<{ part?: string; json: string }>;
    };
    const requestPayload = exported.payloads.find(
        (payload) => payload.part === "request",
    );
    if (!requestPayload) throw new Error("request payload missing");
    requestPayload.json = JSON.stringify({
        backend: "pi-durable",
        version: 1,
        input: fixture.retained,
    });
    writeFileSync(invocationPath, JSON.stringify(exported));

    writeSpec(
        fixture,
        baseSpec(fixture, {
            samples: 1,
            variants: [
                { id: "original", edits: [] },
                {
                    id: "before-state",
                    edits: [
                        {
                            appendToolExchange: {
                                beforeLastMessage: true,
                                calls: [
                                    {
                                        id: "call-1",
                                        name: "request_approval",
                                        arguments: "{}",
                                    },
                                    {
                                        id: "call-2",
                                        name: "request_approval",
                                        arguments: '{"retry":true}',
                                    },
                                ],
                                results: [
                                    {
                                        callId: "call-1",
                                        content: "first refusal",
                                    },
                                    {
                                        callId: "call-2",
                                        content: "second refusal",
                                    },
                                ],
                            },
                        },
                    ],
                },
            ],
        }),
    );
    const { calls } = await runQueuedReplay(fixture, [
        textResponse("All good."),
        textResponse("Proceeding."),
    ]);

    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.messages).toEqual(fixture.retained.messages);
    const messages = calls[1]?.body.messages as unknown[];
    expect(messages.slice(-4)).toEqual([
        {
            role: "assistant",
            content: null,
            tool_calls: [
                {
                    id: "call-1",
                    type: "function",
                    function: { name: "request_approval", arguments: "{}" },
                },
                {
                    id: "call-2",
                    type: "function",
                    function: {
                        name: "request_approval",
                        arguments: '{"retry":true}',
                    },
                },
            ],
        },
        { role: "tool", tool_call_id: "call-1", content: "first refusal" },
        { role: "tool", tool_call_id: "call-2", content: "second refusal" },
        stateMessage,
    ]);
});
