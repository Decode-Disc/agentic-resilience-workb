import type {
    DocumentaryContribution,
    DocumentaryControlV3,
} from "@convex/domain/sourcesContracts";
import { examineDocumentaryContributions } from "@convex/integrations/documentaryControl";
import { assert, expect, test } from "vitest";
import { modelAttemptAuthority } from "@/__tests__/setup/model-configuration";
import {
    examinerReply,
    expectResponseContractInSystemMessage,
    providerFixtureResponse,
} from "@/__tests__/setup/model-stream";

const contribution: DocumentaryContribution = {
    id: "documentary-contribution",
    version: 1,
    needIds: ["common-context"],
    statement: "The company supplies estimating software.",
    period: "2025",
    modality: "company statement",
    attribution: "Annual report",
    kind: "asserted_fact",
    evidence: [],
};
const finding = {
    conclusion: "supported" as const,
    permittedUse: "documentary" as const,
    diagnostic: "The quotation supports the supplied statement.",
    needs: { "common-context": "documentary" as const },
};
const supportedControl: DocumentaryControlV3 = {
    findings: { [contribution.id]: finding },
    restrictions: [],
};
const input = { contributions: [contribution], needs: [], evidence: [] };

/**
 * Settlement overhead a stalled diagnostic may add on top of the product grace:
 * the grace timer, the failed receipt write and event-loop scheduling. The
 * product bound stays MODEL_SETTLEMENT_GRACE_MS; this slack only keeps the test
 * from measuring scheduler punctuality, while still failing on an unbounded hang.
 */
const STALL_SETTLEMENT_SLACK_MS = 2_000;

const currentRoute = {
    model: "example/documentary",
    executionPlanVersion: "source_actions_v4" as const,
    descriptor: {
        contextWindow: 64000,
        maxTokens: 20000,
        reasoning: false,
        inputPrice: 0.01,
        outputPrice: 0.02,
        cacheReadPrice: 0,
        structuredOutputs: true,
    },
};

function providerReply(output: unknown, finishReason = "stop") {
    return providerFixtureResponse({
        id: "offline-documentary",
        model: currentRoute.model,
        choices: [
            {
                index: 0,
                message: { role: "assistant", content: JSON.stringify(output) },
                finish_reason: finishReason,
            },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
}

test.each([
    "missing",
    "expired",
])("a documentary request with %s authority cannot reach the provider", async (state) => {
    let dispatched = false;
    const result = await examineDocumentaryContributions(input, currentRoute, {
        apiKey: "offline-only",
        authority:
            state === "missing"
                ? undefined
                : {
                      resourcePolicy: "authority_native_v1",
                      deadlineAt: Date.now() - 1,
                  },
        fetch: async () => {
            dispatched = true;
            return providerReply(examinerReply(supportedControl));
        },
    });
    expect(result).toMatchObject({
        status: "failed",
        dispatchOutcome: "not_dispatched",
        errorCode:
            state === "missing"
                ? "resource_policy_unsupported"
                : "execution_deadline",
    });
    expect(dispatched).toBe(false);
});

test.each([
    undefined,
    "source_actions_v3" as const,
])("current documentary authority supports retained workflow version %s", async (executionPlanVersion) => {
    let dispatched = false;
    const result = await examineDocumentaryContributions(
        input,
        { ...currentRoute, executionPlanVersion },
        {
            authority: modelAttemptAuthority(),
            apiKey: "offline-only",
            fetch: async () => {
                dispatched = true;
                return providerReply(examinerReply(supportedControl));
            },
        },
    );
    expect(result).toMatchObject({
        status: "succeeded",
        dispatchOutcome: "response_received",
        output: { findings: { [contribution.id]: { needs: finding.needs } } },
    });
    expect(dispatched).toBe(true);
});

const listed = examinerReply(supportedControl).findings[0];
assert(listed);
const [listedNeed] = listed.needs;
assert(listedNeed);

test.each([
    {
        defect: "no finding for a contribution",
        findings: [],
        reason: "documentary_control_identity_invalid",
        named: contribution.id,
    },
    {
        defect: "a foreign contribution",
        findings: [listed, { ...listed, contributionId: "foreign" }],
        reason: "documentary_control_identity_invalid",
        named: "foreign",
    },
    {
        defect: "two findings for one contribution",
        findings: [{ ...listed, conclusion: "not_established" }, listed],
        reason: "documentary_control_identity_invalid",
        named: contribution.id,
    },
    {
        defect: "no use for a declared need",
        findings: [{ ...listed, needs: [] }],
        reason: "documentary_control_need_invalid",
        named: contribution.id,
    },
    {
        defect: "a foreign need",
        findings: [
            { ...listed, needs: [{ ...listedNeed, needId: "foreign-need" }] },
        ],
        reason: "documentary_control_need_invalid",
        named: "foreign-need",
    },
    {
        defect: "two uses for one need",
        findings: [
            {
                ...listed,
                needs: [{ ...listedNeed, use: "blocked" }, listedNeed],
            },
        ],
        reason: "documentary_control_need_invalid",
        named: "common-context",
    },
    {
        defect: "a factual use of a forecast",
        kind: "forecast" as const,
        findings: [listed],
        reason: "documentary_control_permission_invalid",
        named: contribution.id,
    },
])("an examination with $defect is refused with a correctable reason and its raw reply", async ({
    findings,
    reason,
    named,
    kind = contribution.kind,
}) => {
    const reply = { findings, restrictions: [] };
    const result = await examineDocumentaryContributions(
        { ...input, contributions: [{ ...contribution, kind }] },
        currentRoute,
        {
            authority: modelAttemptAuthority(),
            apiKey: "offline-only",
            fetch: async () => providerReply(reply),
        },
    );
    expect(result).toMatchObject({
        status: "failed",
        errorCode: "invalid_output",
        outputDiagnostic: {
            reason,
            explanation: expect.stringContaining(named),
            output: JSON.stringify(reply),
        },
    });
});

test("the reply format stays the same whatever the number of contributions and needs", async () => {
    const requestFor = async (contributions: DocumentaryContribution[]) => {
        let wire: Parameters<typeof expectResponseContractInSystemMessage>[0] =
            {};
        const findings = Object.fromEntries(
            contributions.map(({ id, needIds }) => [
                id,
                {
                    ...finding,
                    permittedUse: "context_only" as const,
                    needs: Object.fromEntries(
                        needIds.map((needId) => [
                            needId,
                            "context_only" as const,
                        ]),
                    ),
                },
            ]),
        );
        const result = await examineDocumentaryContributions(
            { ...input, contributions },
            currentRoute,
            {
                authority: modelAttemptAuthority(),
                apiKey: "offline-only",
                fetch: async (_url, init) => {
                    wire = JSON.parse(String(init?.body));
                    return providerReply(
                        examinerReply({ findings, restrictions: [] }),
                    );
                },
            },
        );
        expect(result).toMatchObject({
            status: "succeeded",
            output: { findings, restrictions: [] },
        });
        expectResponseContractInSystemMessage(wire);
        return wire.response_format;
    };
    const single = await requestFor([contribution]);
    expect(single?.json_schema?.schema).toBeDefined();
    expect(
        await requestFor(
            Array.from({ length: 9 }, (_, index) => ({
                ...contribution,
                id: `contribution-${index}`,
                kind: index % 2 ? "forecast" : "asserted_fact",
                needIds: ["need-1", "need-2", "need-3"],
            })),
        ),
    ).toEqual(single);
});

test("a reply in a retired shape is refused without losing the raw reply", async () => {
    const output = {
        coherence: true,
        limitations: [],
        findings: { [contribution.id]: finding },
    };
    const result = await examineDocumentaryContributions(input, currentRoute, {
        authority: modelAttemptAuthority(),
        apiKey: "offline-only",
        fetch: async () => providerReply(output),
    });
    expect(result).toMatchObject({
        status: "failed",
        errorCode: "invalid_output",
        outputDiagnostic: {
            reason: "schema_invalid",
            output: JSON.stringify(output),
            finishReason: "stop",
        },
    });
});

test.each([
    "append",
    "seal",
])("a stalled diagnostic %s yields a failed receipt within the existing settlement grace", async (boundary) => {
    const began = Date.now();
    const { MODEL_SETTLEMENT_GRACE_MS } = await import(
        "@convex/resourcePolicy"
    );
    const attempt = examineDocumentaryContributions(input, currentRoute, {
        apiKey: "offline-only",
        authority: {
            ...modelAttemptAuthority(),
            deadlineAt: Date.now() + 30_000,
        },
        fetch: async () => providerReply(examinerReply(supportedControl)),
        onVisibleText: async () =>
            boundary === "append" ? new Promise(() => {}) : undefined,
        finishVisibleOutput: async () =>
            boundary === "seal" ? new Promise(() => {}) : undefined,
    });
    const result = await Promise.race([
        attempt,
        new Promise((resolve) =>
            setTimeout(
                () => resolve({ status: "stalled" }),
                MODEL_SETTLEMENT_GRACE_MS + STALL_SETTLEMENT_SLACK_MS,
            ),
        ),
    ]);
    expect(result).toMatchObject({
        status: "failed",
        dispatchOutcome: "response_received",
        inputTokens: 10,
        outputTokens: 10,
    });
    expect(Date.now() - began).toBeLessThan(
        MODEL_SETTLEMENT_GRACE_MS + STALL_SETTLEMENT_SLACK_MS,
    );
}, 15000);

test("generation expiry remains a typed timeout when no capture RPC began", async () => {
    const result = examineDocumentaryContributions(input, currentRoute, {
        apiKey: "offline-only",
        authority: { ...modelAttemptAuthority(), deadlineAt: Date.now() + 100 },
        fetch: async (_url, init) =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        init?.signal?.addEventListener(
                            "abort",
                            () => controller.error(init.signal?.reason),
                            { once: true },
                        );
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            ),
    });
    await expect(result).resolves.toMatchObject({
        status: "failed",
        errorCode: "request_timeout",
        dispatchOutcome: "response_received",
    });
});

test("streaming documentary control above 1 MiB of SSE reasoning frames completes and settles usage", async () => {
    const finalContent = JSON.stringify(examinerReply(supportedControl));
    const reasoningPad = "r".repeat(4096);
    const reasoningFrame = `data: ${JSON.stringify({
        id: "gen-doc-large",
        object: "chat.completion.chunk",
        created: 1,
        model: currentRoute.model,
        choices: [
            {
                index: 0,
                delta: { reasoning: reasoningPad },
                finish_reason: null,
            },
        ],
    })}\n\n`;
    const contentFrame = `data: ${JSON.stringify({
        id: "gen-doc-large",
        object: "chat.completion.chunk",
        created: 1,
        model: currentRoute.model,
        choices: [
            {
                index: 0,
                delta: { content: finalContent },
                finish_reason: "stop",
            },
        ],
        usage: {
            prompt_tokens: 120,
            completion_tokens: 90,
            total_tokens: 210,
            cost: 0.0031,
        },
    })}\n\ndata: [DONE]\n\n`;
    const frameCount = Math.ceil(
        (1024 * 1024 + 65_536) / reasoningFrame.length,
    );
    const encoder = new TextEncoder();
    const result = await examineDocumentaryContributions(input, currentRoute, {
        apiKey: "offline-only",
        authority: modelAttemptAuthority(),
        fetch: async () =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        for (let i = 0; i < frameCount; i++)
                            controller.enqueue(encoder.encode(reasoningFrame));
                        controller.enqueue(encoder.encode(contentFrame));
                        controller.close();
                    },
                }),
                {
                    headers: {
                        "content-type": "Text/Event-Stream; charset=utf-8",
                    },
                },
            ),
    });
    expect(result).toMatchObject({
        status: "succeeded",
        inputTokens: 120,
        outputTokens: 90,
        reportedCost: 0.0031,
    });
});

test("writes valid Unicode when a provider delta ends with half of a surrogate pair", async () => {
    const content = JSON.stringify(
        examinerReply({
            findings: {
                [contribution.id]: { ...finding, diagnostic: "Boundary 😀" },
            },
            restrictions: [],
        }),
    );
    const split = content.indexOf("😀") + 1;
    const parts = [content.slice(0, split), content.slice(split)];
    const frames = parts.map(
        (part, index) =>
            `data: ${JSON.stringify({
                id: "gen-surrogate-boundary",
                object: "chat.completion.chunk",
                created: 1,
                model: currentRoute.model,
                choices: [
                    {
                        index: 0,
                        delta: {
                            content: part,
                            ...(index === 0
                                ? { reasoning: "Private fixture reasoning." }
                                : {}),
                        },
                        finish_reason: index === 1 ? "stop" : null,
                    },
                ],
            })}\n\n`,
    );
    const sse = [...frames, "data: [DONE]\n\n"].join("");
    const captured: string[] = [];
    const reasoning: string[] = [];
    const result = await examineDocumentaryContributions(input, currentRoute, {
        apiKey: "offline-only",
        authority: modelAttemptAuthority(),
        fetch: async () =>
            new Response(sse, {
                headers: { "content-type": "text/event-stream" },
            }),
        onReasoningDelta: (delta) => {
            reasoning.push(delta);
        },
        onVisibleText: async (text, sequence) => {
            if (
                new TextDecoder().decode(new TextEncoder().encode(text)) !==
                text
            )
                throw new Error("Convex requires valid Unicode");
            expect(sequence).toBe(captured.length);
            captured.push(text);
        },
    });
    expect(result.status).toBe("succeeded");
    expect(captured.join("")).toBe(content);
    expect(reasoning.join("")).toBe("Private fixture reasoning.");
});

test.each([
    ["not_established", "attributed_argument_only", "attributed_argument_only"],
    ["documentary_conflict", "attributed_argument_only", "blocked"],
    ["not_established", "blocked", "attributed_argument_only"],
    ["not_established", "blocked", "blocked"],
] as const)("checks a %s finding allowing %s globally and %s for the need", async (conclusion, permittedUse, needUse) => {
    const response: DocumentaryControlV3 = {
        findings: {
            [contribution.id]: {
                conclusion,
                permittedUse,
                diagnostic: "The passage identifies a launch.",
                needs: { "common-context": needUse },
            },
        },
        restrictions: [],
    };
    const result = await examineDocumentaryContributions(
        {
            ...input,
            contributions: [{ ...contribution, kind: "attributed_argument" }],
        },
        currentRoute,
        {
            authority: modelAttemptAuthority(),
            apiKey: "offline-only",
            fetch: async () => providerReply(examinerReply(response)),
        },
    );
    if (permittedUse === "blocked" && needUse === "blocked") {
        expect(result).toMatchObject({
            status: "succeeded",
            output: { findings: response.findings, restrictions: [] },
        });
    } else {
        expect(result).toMatchObject({
            status: "failed",
            errorCode: "invalid_output",
            outputDiagnostic: {
                reason: "documentary_control_conclusion_use_conflict",
                output: JSON.stringify(examinerReply(response)),
            },
        });
    }
});

test("an examination keeps a faithful vendor argument while restricting its outcomes association", async () => {
    const vendor = {
        ...contribution,
        kind: "attributed_argument" as const,
        needIds: ["review-authority", "customer-outcomes"],
    };
    const response: DocumentaryControlV3 = {
        findings: {
            [vendor.id]: {
                conclusion: "supported",
                permittedUse: "attributed_argument_only",
                diagnostic:
                    "The vendor describes how reviewers approve estimates.",
                needs: {
                    "review-authority": "attributed_argument_only",
                    "customer-outcomes": "blocked",
                },
            },
        },
        restrictions: [
            {
                targets: [
                    { contributionId: vendor.id, needId: "customer-outcomes" },
                ],
                maximumUse: "blocked",
                diagnostic:
                    "A vendor description does not establish independent customer outcomes.",
            },
        ],
    };
    const result = await examineDocumentaryContributions(
        { ...input, contributions: [vendor] },
        currentRoute,
        {
            authority: modelAttemptAuthority(),
            apiKey: "offline-only",
            fetch: async () => providerReply(examinerReply(response)),
        },
    );
    expect(result).toMatchObject({
        status: "succeeded",
        output: {
            findings: response.findings,
            restrictions: response.restrictions,
        },
    });
});

test("a reply carrying restrictions is retained as stored restrictions, and one carrying objections is refused", async () => {
    const restriction = {
        targets: [
            { contributionId: contribution.id, needId: "common-context" },
        ],
        maximumUse: "context_only" as const,
        diagnostic: "The exact passage limits this use.",
    };
    const findings = {
        [contribution.id]: {
            conclusion: "supported" as const,
            permittedUse: "documentary" as const,
            diagnostic: "The passage identifies the software.",
            needs: { "common-context": "documentary" as const },
        },
    };
    const accepted = await examineDocumentaryContributions(
        input,
        currentRoute,
        {
            authority: modelAttemptAuthority(),
            apiKey: "offline-only",
            fetch: async () =>
                providerReply(
                    examinerReply({ findings, restrictions: [restriction] }),
                ),
        },
    );
    expect(accepted).toMatchObject({
        status: "succeeded",
        output: { findings, restrictions: [restriction] },
    });
    assert(accepted.status === "succeeded");
    expect(accepted.output).not.toHaveProperty("objections");

    const refused = await examineDocumentaryContributions(input, currentRoute, {
        authority: modelAttemptAuthority(),
        apiKey: "offline-only",
        fetch: async () =>
            providerReply({
                findings: examinerReply({ findings, restrictions: [] })
                    .findings,
                objections: [restriction],
            }),
    });
    expect(refused).toMatchObject({
        status: "failed",
        errorCode: "invalid_output",
        outputDiagnostic: { reason: "schema_invalid" },
    });
});

test.each([
    { threshold: 4096, run: 4095, interrupted: false },
    { threshold: 4096, run: 4096, interrupted: true },
    { threshold: 11, run: 11, interrupted: true },
])("outside-string whitespace run $run under policy $threshold", async ({
    threshold,
    run,
    interrupted,
}) => {
    const output = JSON.stringify(examinerReply(supportedControl));
    const chunks = [
        output + " \t".repeat(Math.floor(run / 4)),
        "\r\n".repeat(Math.floor(run / 4)) + " ".repeat(run % 4),
    ];
    let signal: AbortSignal | null | undefined;
    const received: string[] = [];
    const policy = {
        version: "structured_json_whitespace_v1",
        maxConsecutiveWhitespace: threshold,
    };
    const result = await examineDocumentaryContributions(input, currentRoute, {
        apiKey: "offline-only",
        authority: {
            ...modelAttemptAuthority(),
            structuredOutputPolicy: policy,
        },
        fetch: async (_url, init) => {
            signal = init?.signal;
            const frames = chunks.map(
                (content, index) =>
                    "data: " +
                    JSON.stringify({
                        id: "offline-whitespace",
                        model: currentRoute.model,
                        choices: [
                            {
                                index: 0,
                                delta: { content },
                                finish_reason: index ? "stop" : null,
                            },
                        ],
                        usage: {
                            prompt_tokens: 3,
                            completion_tokens: 4,
                            total_tokens: 7,
                        },
                    }) +
                    "\n\n",
            );
            return new Response(`${frames.join("")}data: [DONE]\n\n`, {
                headers: { "content-type": "text/event-stream" },
            });
        },
        onVisibleText: async (text) => {
            received.push(text);
        },
    });
    expect(received.join("")).toBe(chunks.join(""));
    expect(signal?.aborted).toBe(interrupted);
    expect(result).toMatchObject(
        interrupted
            ? { status: "failed", errorCode: "structured_output_whitespace" }
            : { status: "succeeded" },
    );
});

test("retains valid split escapes, spaces inside JSON strings, and separated whitespace runs", async () => {
    const slash = "\\";
    const diagnostic = [
        '"',
        " ".repeat(100),
        'quoted"',
        slash,
        "and text",
    ].join(" ");
    const output = JSON.stringify(
        examinerReply({
            findings: { [contribution.id]: { ...finding, diagnostic } },
            restrictions: [],
        }),
    );
    const escapedQuote = output.indexOf([slash, '"'].join("")) + 1;
    const escapedBackslash = output.indexOf(slash.repeat(2)) + 1;
    expect(escapedQuote).toBeGreaterThan(0);
    expect(escapedBackslash).toBeGreaterThan(escapedQuote);
    const chunks = [
        " ".repeat(10) + output.slice(0, escapedQuote),
        output.slice(escapedQuote, escapedBackslash),
        output.slice(escapedBackslash) + " ".repeat(10),
    ];
    let signal: AbortSignal | null | undefined;
    const received: string[] = [];
    const result = await examineDocumentaryContributions(input, currentRoute, {
        apiKey: "offline-only",
        authority: {
            ...modelAttemptAuthority(),
            structuredOutputPolicy: {
                version: "structured_json_whitespace_v1",
                maxConsecutiveWhitespace: 11,
            },
        },
        fetch: async (_url, init) => {
            signal = init?.signal;
            return new Response(
                [
                    ...chunks.map(
                        (content, i) =>
                            `data: ${JSON.stringify({
                                id: "offline-valid-whitespace",
                                model: currentRoute.model,
                                choices: [
                                    {
                                        index: 0,
                                        delta: { content },
                                        finish_reason:
                                            i === chunks.length - 1
                                                ? "stop"
                                                : null,
                                    },
                                ],
                            })}\n\n`,
                    ),
                    "data: [DONE]\n\n",
                ].join(""),
                {
                    headers: { "content-type": "text/event-stream" },
                },
            );
        },
        onVisibleText: async (text) => {
            received.push(text);
        },
    });
    expect(signal?.aborted).toBe(false);
    expect(received.join("")).toBe(chunks.join(""));
    expect(result).toMatchObject({
        status: "succeeded",
        output: { findings: { [contribution.id]: { diagnostic } } },
    });
});

test("the examiner gets the documentary method and can retain a restriction without an explanation", async () => {
    let system: unknown;
    const result = await examineDocumentaryContributions(input, currentRoute, {
        authority: modelAttemptAuthority(),
        apiKey: "offline-only",
        fetch: async (_url, init) => {
            const wire = JSON.parse(String(init?.body));
            system = wire.messages.find(
                (message: { role: string }) => message.role === "system",
            );
            return providerReply(
                examinerReply({
                    findings: {
                        [contribution.id]: {
                            conclusion: "supported",
                            permittedUse: "documentary",
                            needs: { "common-context": "context_only" },
                            diagnostic: "The passage identifies the software.",
                        },
                    },
                    restrictions: [
                        {
                            targets: [
                                {
                                    contributionId: contribution.id,
                                    needId: "common-context",
                                },
                            ],
                            maximumUse: "context_only",
                            diagnostic: null,
                        },
                    ],
                }),
            );
        },
    });
    expect(result).toMatchObject({
        status: "succeeded",
        output: {
            restrictions: [{ maximumUse: "context_only", diagnostic: null }],
        },
    });
    expect(JSON.stringify(system)).toContain(
        "A partial reading cannot establish absence",
    );
    expect(JSON.stringify(system)).toContain("A title alone");
});

/**
 * The 64,000-token window must keep room for a reply as long as the refused one:
 * a 56,000-character reply needs about 16,000 tokens, leaving about 48,000 tokens
 * (roughly 168,000 characters) for the whole request. Evidence sizes sit far
 * enough on either side of that room to stay independent of instruction size.
 */
test.each([
    ["all of it", 20_000, 10, "full"],
    ["the previous reply", 130_000, 10, "explained"],
    ["any feedback", 160_000, 30_000, "none"],
] as const)("a retry whose model window has room for %s keeps the refused reply's output room and is still sent", async (_fitting, evidenceCharacters, explanationCharacters, expected) => {
    const prompts: string[] = [];
    const reply = "r".repeat(56_000);
    await examineDocumentaryContributions(
        { ...input, evidence: ["e".repeat(evidenceCharacters)] },
        currentRoute,
        {
            apiKey: "offline-only",
            authority: modelAttemptAuthority(),
            fetch: async (_url: unknown, init?: RequestInit) => {
                prompts.push(
                    JSON.parse(String(init?.body)).messages.at(-1).content,
                );
                return new Response("Unavailable", { status: 503 });
            },
        },
        null,
        {
            reason: "json_invalid",
            explanation: "x".repeat(explanationCharacters),
            output: reply,
            originalBytes: reply.length,
            truncated: false,
        },
    );
    expect(prompts).toHaveLength(1);
    const { retryFeedback, ...examination } = JSON.parse(prompts[0] ?? "");
    expect(examination.evidence).toEqual(["e".repeat(evidenceCharacters)]);
    const explained = {
        reason: "json_invalid",
        explanation: "x".repeat(explanationCharacters),
    };
    if (expected === "full")
        expect(retryFeedback).toEqual({
            ...explained,
            previousReply: reply,
            truncated: false,
        });
    else if (expected === "explained") expect(retryFeedback).toEqual(explained);
    else expect(retryFeedback).toBeUndefined();
});

test("a retry reserves output room for the refused reply's original length, not its retained excerpt", async () => {
    const prompts: string[] = [];
    await examineDocumentaryContributions(
        { ...input, evidence: ["e".repeat(100_000)] },
        currentRoute,
        {
            apiKey: "offline-only",
            authority: modelAttemptAuthority(),
            fetch: async (_url: unknown, init?: RequestInit) => {
                prompts.push(
                    JSON.parse(String(init?.body)).messages.at(-1).content,
                );
                return new Response("Unavailable", { status: 503 });
            },
        },
        null,
        {
            reason: "json_invalid",
            explanation: "x".repeat(10),
            output: "r".repeat(1_000),
            originalBytes: 200_000,
            truncated: true,
        },
    );
    expect(JSON.parse(prompts[0] ?? "").retryFeedback).toBeUndefined();
});
