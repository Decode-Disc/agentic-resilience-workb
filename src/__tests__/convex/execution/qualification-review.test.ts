import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmdirSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { internal } from "@convex/_generated/api";
import {
    type AnalysisReceipt,
    analysisMandateSchema,
    analysisPricingSchema,
    analysisUsageChargeMicros,
    campaignManifestSchema,
    emptyCampaignLimits,
} from "@convex/qualificationCampaignPolicy";
import schema from "@convex/schema";
import {
    acquireCampaignLock,
    campaignReviewTemplate,
    runCampaign,
    runCampaignReviewStage,
} from "@evaluations/workbench-browser/campaign";
import { sha256 } from "@evaluations/workbench-browser/protocol";
import { classifyProviderReviewError } from "@evaluations/workbench-browser/review-dispatch-diagnostic";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName, makeFunctionReference } from "convex/server";
import type { Value } from "convex/values";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import {
    qualificationReviewApiAnalysis,
    qualificationReviewDefaultModelRuntime,
    qualificationReviewFromTemplate,
    qualificationReviewOpenCodeGoAnalysis,
    qualificationReviewPayload,
    qualificationReviewReport,
    qualificationReviewResponse,
    qualificationReviewRuntime,
    qualificationReviewShapeAnalysis,
} from "@/__tests__/setup/qualification-review";
import {
    createDiagnosticReviewHarness,
    runDiagnosticReviewStage,
} from "@/__tests__/setup/qualification-review-harness";
import { configurableCampaign } from "@/__tests__/setup/qualification-v2";
import { createAdmittedPreflight } from "@/__tests__/setup/research-launch";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

const apiUsageCases = new Map<
    string,
    { usage: unknown; receipt?: Partial<AnalysisReceipt> }
>([
    ["api_usage_missing_input", { usage: { output_tokens: 100 } }],
    [
        "api_usage_negative_input",
        { usage: { input_tokens: -1, output_tokens: 100 } },
    ],
    ["api_usage_missing_output", { usage: { input_tokens: 100 } }],
    [
        "api_usage_cache_overflow",
        {
            usage: {
                input_tokens: 100,
                output_tokens: 100,
                input_tokens_details: {
                    cached_tokens: 80,
                    cache_write_tokens: 21,
                },
            },
        },
    ],
    [
        "api_usage_unpriced_cache",
        {
            usage: {
                input_tokens: 100,
                output_tokens: 100,
                input_tokens_details: {
                    cache_write_tokens: 10,
                    cache_write_tokens_details: { ttl_12h_tokens: 10 },
                },
            },
        },
    ],
    [
        "api_usage_zero_input",
        {
            usage: { input_tokens: 0, output_tokens: 100 },
            receipt: { input: 0, output: 100, costMicros: 60 },
        },
    ],
    [
        "api_usage_zero_output",
        {
            usage: { input_tokens: 100, output_tokens: 0 },
            receipt: { input: 100, output: 0, costMicros: 15 },
        },
    ],
    [
        "api_usage_all_cached",
        {
            usage: {
                input_tokens: 100,
                output_tokens: 100,
                input_tokens_details: { cached_tokens: 100 },
            },
            receipt: { input: 0, cacheRead: 100, output: 100, costMicros: 68 },
        },
    ],
]);

for (const { subscription, compaction, fault } of [
    { subscription: false, compaction: false, fault: "none" },
    { subscription: false, compaction: false, fault: "api" },
    { subscription: false, compaction: true, fault: "api" },
    { subscription: false, compaction: false, fault: "api_high" },
    { subscription: false, compaction: false, fault: "api_command" },
    ...[
        "api_401",
        "api_429",
        "api_budget_exhausted",
        "api_usage",
        "api_price",
        "api_settlement",
        "api_unknown",
        ...apiUsageCases.keys(),
    ].map(
        (fault) => ({ subscription: false, compaction: false, fault }) as const,
    ),
    { subscription: true, compaction: false, fault: "none" },
    { subscription: true, compaction: true, fault: "none" },
    { subscription: true, compaction: true, fault: "summary_retry" },
    { subscription: true, compaction: true, fault: "denied" },
    { subscription: true, compaction: true, fault: "unknown" },
    { subscription: true, compaction: true, fault: "settlement_ack" },
] as const)
    test(`Pi review reserves real campaign allowances before HTTP and command adopts only after reconciliation (subscription=${subscription}, compaction=${compaction}, fault=${fault})`, async () => {
        const api = fault.startsWith("api");
        const usageCase = apiUsageCases.get(fault);
        const high = fault === "api_high";
        const reuseBudget = fault === "api" && !compaction;
        const exhaustsBudget = fault === "api_budget_exhausted";
        const verifiedUsage =
            reuseBudget ||
            exhaustsBudget ||
            [
                "api_usage_unpriced_cache",
                "api_settlement",
                "api_unknown",
            ].includes(fault);
        const requestReservation = high ? 4000000 : 100000;
        const allowance =
            fault === "denied" ? 8 : compaction ? 12 : api ? 3 : 2;
        const reviewBudget = reuseBudget
            ? requestReservation + 148
            : exhaustsBudget
              ? requestReservation + 73
              : allowance * requestReservation;
        const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
        const { preflightId } = await createAdmittedPreflight(t);
        await t.run(async (ctx) => {
            const preflight = await ctx.db.get(preflightId);
            assert(preflight?.ownerVisitorId);
            const visitor = await ctx.db.get(preflight.ownerVisitorId);
            assert(visitor);
            await ctx.db.patch(visitor.invitationId, { slotKey: "analyst-4" });
        });
        vi.stubEnv(
            "WORKBENCH_REVIEW_REASONING",
            subscription || high ? "high" : "off",
        );
        vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
        vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
        const manifest = campaignManifestSchema.parse({
            ...configurableCampaign(),
            version: 3,
            mode: "deterministic",
            batteryHash: "a".repeat(64),
            perLot: emptyCampaignLimits(),
            total: emptyCampaignLimits(),
            analysis: api
                ? {
                      ...qualificationReviewApiAnalysis(
                          high ? "gpt-6.1-sol" : "gpt-4o-mini",
                      ),
                      ...(verifiedUsage
                          ? { settlementPolicy: "verified_usage_v1" }
                          : {}),
                      perLot: {
                          requests: allowance,
                          costMicros: reviewBudget,
                      },
                      total: {
                          requests: allowance,
                          costMicros: reviewBudget,
                      },
                      timeoutMs: compaction ? 60000 : 10000,
                  }
                : {
                      scope: "evidence_review",
                      routes: [
                          {
                              provider: subscription
                                  ? "openai-codex"
                                  : "openai",
                              model: subscription
                                  ? "gpt-6.1-sol"
                                  : "gpt-4o-mini",
                          },
                      ],
                      ...(subscription
                          ? {
                                accounting: "native_subscription",
                                perLot: { requests: allowance },
                                total: { requests: allowance },
                            }
                          : {
                                maxRequestCostMicros: 100000,
                                perLot: { requests: 2, costMicros: 200000 },
                                total: { requests: 2, costMicros: 200000 },
                                maxOutputTokens: 1000,
                            }),
                      ...(compaction
                          ? {}
                          : { maxInputTokens: subscription ? 512 : 32000 }),
                      timeoutMs: compaction ? 60000 : 10000,
                  },
        });
        if (fault === "api_price") {
            assert(manifest.version === 3 && manifest.analysis.pricing);
            manifest.analysis.pricing.cost.output = 0.7;
        }
        const campaignId = await t.mutation(
            internal.qualificationCampaigns.authorize,
            { manifest },
        );
        const lotId = await t.mutation(internal.qualificationCampaigns.admit, {
            campaignId,
            key: "lot-1",
            candidateHash: "b".repeat(64),
            changedPaths: [],
        });
        await t.mutation(internal.qualificationCampaigns.beginCleanup, {
            lotId,
        });
        const root = mkdtempSync(join(tmpdir(), "pi-campaign-convex-"));
        const lotRoot = join(root, "lots", "lot-1");
        mkdirSync(lotRoot, { recursive: true });
        writeFileSync(
            join(root, "campaign.json"),
            JSON.stringify({ campaignId, manifest, fingerprints: {} }),
        );
        writeFileSync(
            join(lotRoot, "campaign-lot.json"),
            JSON.stringify({
                manifest,
                candidateHash: "b".repeat(64),
                fingerprints: {},
            }),
        );
        writeFileSync(
            join(lotRoot, "campaign-result.json"),
            JSON.stringify({ completed: true, cleanupCompleted: true }),
        );
        writeFileSync(
            join(lotRoot, "published.json"),
            "Synthetic evidence fixture: the framing was saved.".repeat(
                compaction ? 7000 : 1,
            ),
        );
        const template = campaignReviewTemplate(lotRoot);
        writeFileSync(
            join(lotRoot, "review-template.json"),
            JSON.stringify(template),
        );
        const review = {
            ...template,
            cases: template.cases.map((item) => ({
                ...item,
                checks: Object.fromEntries(
                    Object.keys(item.checks).map((key) => [key, "passed"]),
                ),
                finding:
                    "The synthetic fixture records the expected saved framing.",
                evidence: ["published.json"],
            })),
        };
        const client = new ConvexHttpClient("http://127.0.0.1:3210");
        let lastPurpose: string | undefined,
            lostAcknowledgement = false;
        vi.spyOn(client, "mutation").mockImplementation(async (...args) => {
            const result = await t.mutation(
                makeFunctionReference<"mutation", Record<string, Value>, Value>(
                    getFunctionName(args[0]),
                ),
                args[1] ?? {},
            );
            if (
                fault === "api_settlement" &&
                requests === 2 &&
                !lostAcknowledgement &&
                getFunctionName(args[0]) ===
                    getFunctionName(
                        internal.qualificationCampaigns.settleAnalysis,
                    )
            ) {
                lostAcknowledgement = true;
                throw new Error(
                    "Synthetic lost API settlement acknowledgement",
                );
            }
            if (
                fault === "settlement_ack" &&
                !lostAcknowledgement &&
                lastPurpose === "compaction" &&
                getFunctionName(args[0]) ===
                    getFunctionName(
                        internal.qualificationCampaigns.settleAnalysis,
                    )
            ) {
                lostAcknowledgement = true;
                throw new Error(
                    "Synthetic lost summary settlement acknowledgement",
                );
            }
            return result;
        });
        vi.spyOn(client, "query").mockImplementation((...args) =>
            t.query(
                makeFunctionReference<"query", Record<string, Value>, Value>(
                    getFunctionName(args[0]),
                ),
                args[1] ?? {},
            ),
        );
        let requests = 0,
            investigations = 0,
            summaries = 0,
            largestInputBytes = 0;
        const expectedInput = new Map<number, number>();
        const emittedOutputs: unknown[] = [];
        const draft =
            "# Findings\n\nThe saved framing matches the captured evidence; investigation can continue.";
        const checkpoint =
            "Native checkpoint: evidence inspected; preserve the saved framing finding.";
        const transport = {
            kind: "mock-openai" as const,
            fetch: async (
                _input: Parameters<typeof fetch>[0],
                init?: RequestInit,
                phase?: string,
            ) => {
                if (api) {
                    const started = readFileSync(
                        join(lotRoot, "progress.jsonl"),
                        "utf8",
                    )
                        .trim()
                        .split("\n")
                        .map((line) => JSON.parse(line))
                        .filter((entry) => entry.event === "analysis_started")
                        .at(-1);
                    assert(started);
                    phase = started.purpose;
                    expect(String(_input)).toContain("api.openai.com");
                    expect(
                        new Headers(init?.headers).get("authorization"),
                    ).toBe("Bearer sk-synthetic-offline-qualification-key");
                }
                lastPurpose = phase;
                requests++;
                const lot = await t.run((ctx) => ctx.db.get(lotId));
                expect(lot?.analysisAllocated).toEqual({
                    requests,
                    costMicros: subscription
                        ? 0
                        : verifiedUsage
                          ? requestReservation + (requests - 1) * 74
                          : requests * requestReservation,
                });
                const body = await qualificationReviewPayload(init);
                if (api) {
                    expect(body.service_tier).toBe("default");
                    expect(JSON.stringify(body)).not.toContain("sk-synthetic");
                    if (fault === "api_401" || fault === "api_429")
                        return new Response(
                            JSON.stringify({
                                error: {
                                    message: "Synthetic provider rejection",
                                },
                            }),
                            {
                                status: fault === "api_401" ? 401 : 429,
                                headers: { "content-type": "application/json" },
                            },
                        );
                    if (fault === "api_unknown")
                        throw new Error("Synthetic connection lost");
                    if (usageCase)
                        return qualificationReviewResponse(
                            qualificationReviewReport(review),
                            requests,
                            null,
                            usageCase.usage,
                        );
                    if (fault === "api_usage")
                        return qualificationReviewResponse(
                            draft,
                            requests,
                            null,
                            {
                                input_tokens: 0,
                                output_tokens: 0,
                                input_tokens_details: { cached_tokens: 0 },
                            },
                        );
                }
                if (high) {
                    expect(body.reasoning).toMatchObject({ effort: "medium" });
                    assert(Array.isArray(body.input));
                    expect(body.input.at(-1)).toEqual({
                        type: "configuration_update",
                        reasoning: { effort: "high" },
                    });
                } else if (subscription)
                    expect(body.reasoning).toMatchObject({ effort: "high" });
                emittedOutputs.push(body.max_output_tokens);
                const pin = JSON.parse(
                    readFileSync(
                        join(lotRoot, "automated-review-mission.json"),
                        "utf8",
                    ),
                );
                expect(body.max_output_tokens).toBe(
                    subscription ? pin.model.maxTokens : high ? 128000 : 1000,
                );
                expect(JSON.stringify(body.input)).not.toContain(
                    "FAILED_ATTEMPT_PRIVATE_TEXT",
                );
                largestInputBytes = Math.max(
                    largestInputBytes,
                    Buffer.byteLength(JSON.stringify(body.input)),
                );
                expectedInput.set(requests, 100);
                if (compaction && phase === "compaction") {
                    expect(body.prompt_cache_key).toBeUndefined();
                    summaries++;
                    if (fault === "summary_retry" && summaries === 1)
                        return new Response(
                            'data: {"type":"response.output_text.delta","delta":"FAILED_ATTEMPT_PRIVATE_TEXT"}\n\ndata: {"type":"error","code":"server_error","message":"Service unavailable"}\n\n',
                            {
                                headers: {
                                    "content-type": "text/event-stream",
                                },
                            },
                        );
                    if (fault === "unknown")
                        throw new Error("Synthetic summary connection lost");
                    const summary = qualificationReviewResponse(
                        checkpoint,
                        requests,
                    );
                    return subscription
                        ? new Response(
                              (await summary.text()).replaceAll(
                                  "response.completed",
                                  "response.done",
                              ),
                              { headers: summary.headers },
                          )
                        : summary;
                }
                investigations++;
                if (compaction) {
                    if (investigations === 1)
                        return qualificationReviewResponse(
                            draft,
                            requests,
                            null,
                        );
                    if (investigations <= 7)
                        return qualificationReviewResponse("", requests, {
                            name: "read",
                            arguments: {
                                path: "published.json",
                                offset: 1 + (investigations - 2) * 51200,
                                limit: 51200,
                            },
                        });
                    if (investigations === 8) {
                        const model = modelRuntime.getModel(
                            subscription ? "openai-codex" : "openai",
                            subscription ? "gpt-6.1-sol" : "gpt-4o-mini",
                        );
                        assert(model);
                        const input = model.contextWindow - 1000;
                        expectedInput.set(requests, input);
                        return qualificationReviewResponse(
                            draft,
                            requests,
                            undefined,
                            {
                                input_tokens: input,
                                output_tokens: 100,
                                input_tokens_details: { cached_tokens: 0 },
                            },
                        );
                    }
                    expect(summaries).toBeGreaterThan(0);
                    expect(JSON.stringify(body.input)).toContain(checkpoint);
                    expect(
                        JSON.stringify(body.instructions ?? body.input),
                    ).toContain(template.evidenceHash);
                    expect(
                        readFileSync(
                            join(lotRoot, "automated-review-report.md"),
                            "utf8",
                        ),
                    ).toBe(draft);
                }
                if (requests === 2 && !compaction)
                    expect(JSON.stringify(body.input)).toContain(
                        "Synthetic evidence fixture",
                    );
                if (api && !compaction && requests === 2)
                    return qualificationReviewResponse(
                        "",
                        requests,
                        {
                            name: "write",
                            arguments: {
                                path: "automated-review-report.md",
                                content: draft,
                            },
                        },
                        {
                            input_tokens: 100,
                            output_tokens: 100,
                            input_tokens_details: { cached_tokens: 20 },
                            output_tokens_details: { reasoning_tokens: 40 },
                        },
                    );
                return qualificationReviewResponse(
                    qualificationReviewReport(review),
                    requests,
                    undefined,
                    {
                        input_tokens: 100,
                        output_tokens: 100,
                        input_tokens_details: { cached_tokens: api ? 20 : 0 },
                        output_tokens_details: { reasoning_tokens: 40 },
                    },
                );
            },
        };
        const { runAccountableCampaignReview } = await import(
            "@evaluations/workbench-browser/campaign-review"
        );
        const modelRuntime = await qualificationReviewRuntime(
            subscription ? "openai-codex" : api ? "both" : "openai",
        );
        let httpError: unknown;
        if (api)
            vi.spyOn(globalThis, "fetch").mockImplementation(
                async (input, init) => {
                    try {
                        return await transport.fetch(input, init);
                    } catch (error) {
                        httpError = error;
                        throw error;
                    }
                },
            );
        const stageOptions = {
            root: lotRoot,
            evidenceHash: template.evidenceHash,
            reconciled: false,
            review: (evidenceRoot) =>
                runAccountableCampaignReview({
                    root: lotRoot,
                    evidenceRoot,
                    template,
                    manifest,
                    campaignId,
                    lotId,
                    client,
                    modelRuntime,
                    ...(api ? {} : { transport }),
                }),
            assess: async () =>
                assert.fail("No assessment before reconciliation"),
        } satisfies Parameters<typeof runCampaignReviewStage>[0];
        if (fault === "api_command") {
            await t.mutation(internal.qualificationCampaigns.reconcile, {
                lotId,
                cleanupCompleted: true,
            });
            let archived = 0;
            const boundaries = {
                modelRuntime,
                lock: () => acquireCampaignLock(join(root, "fixture.lock")),
                connect: async () => ({
                    client,
                    origins: {
                        convex: "http://127.0.0.1:3210",
                        site: "http://127.0.0.1:3211",
                    },
                }),
                archive: () => {
                    archived++;
                    return undefined;
                },
            };
            const exitCode = process.exitCode;
            try {
                await runCampaign("run", root, {}, undefined, boundaries);
                if (httpError) throw httpError;
                expect((await t.run((ctx) => ctx.db.get(lotId)))?.status).toBe(
                    "finished",
                );
                expect(
                    existsSync(
                        join(
                            lotRoot,
                            `automated-review-evidence-${template.evidenceHash}`,
                        ),
                    ),
                ).toBe(true);
                expect(
                    JSON.parse(
                        readFileSync(
                            join(lotRoot, "automated-review-result.json"),
                            "utf8",
                        ),
                    ),
                ).toMatchObject({ evidenceHash: template.evidenceHash });
                expect(
                    JSON.parse(
                        readFileSync(
                            join(lotRoot, "automated-review-assessment.json"),
                            "utf8",
                        ),
                    ),
                ).toMatchObject({ verdict: "passed" });
                const completed = requests;
                expect(completed).toBe(3);
                await runCampaign("close", root, {}, undefined, boundaries);
                expect(requests).toBe(completed);
                expect(archived).toBe(1);
                expect(
                    vi
                        .mocked(client.mutation)
                        .mock.calls.filter(
                            ([ref]) =>
                                getFunctionName(ref) ===
                                getFunctionName(
                                    internal.qualificationCampaigns.assess,
                                ),
                        ),
                ).toHaveLength(1);
                expect(
                    (await t.run((ctx) => ctx.db.get(campaignId)))?.status,
                ).toBe("closed");
            } finally {
                process.exitCode = exitCode;
            }
            return;
        }
        let stage = await runCampaignReviewStage(stageOptions);
        if (httpError && fault !== "api_unknown") throw httpError;
        if (usageCase) {
            expect(stage.status).toBe("awaiting_reconciliation");
            expect(requests).toBe(1);
            const [attempt] = await t.run((ctx) =>
                ctx.db.query("qualificationAnalysisAttempts").collect(),
            );
            expect(attempt?.reservationMicros).toBeGreaterThan(0);
            expect(attempt).toMatchObject({
                status: "settled",
                // Unverifiable raw usage settles at the full reservation instead
                // of leaving the attempt reserved and blocking the campaign.
                receipt: usageCase.receipt
                    ? { costBasis: "sdk_estimate", ...usageCase.receipt }
                    : {
                          costBasis: "unverified_reservation",
                          unverifiedReason: "usage_unverified",
                          costMicros: attempt?.reservationMicros,
                      },
            });
            return;
        }
        if (api && fault !== "api" && fault !== "api_high") {
            expect(stage).toMatchObject({
                status: "pending",
                reason:
                    fault === "api_price"
                        ? "model_pricing_changed"
                        : fault === "api_401"
                          ? "provider_authentication_failed"
                          : fault === "api_429"
                            ? "provider_rate_limited"
                            : exhaustsBudget
                              ? "analysis_reservation_unavailable"
                              : fault === "api_usage" ||
                                  usageCase !== undefined ||
                                  fault === "api_settlement"
                                ? "analysis_settlement_unconfirmed"
                                : "unknown_dispatch_outcome",
            });
            const before = requests;
            expect(before).toBe(
                fault === "api_price"
                    ? 0
                    : fault === "api_settlement"
                      ? 2
                      : fault === "api_429"
                        ? 3
                        : 1,
            );
            let attempts = await t.run((ctx) =>
                ctx.db.query("qualificationAnalysisAttempts").collect(),
            );
            expect(attempts).toHaveLength(before);
            if (usageCase) {
                expect(
                    vi
                        .mocked(client.mutation)
                        .mock.calls.filter(
                            ([ref]) =>
                                getFunctionName(ref) ===
                                getFunctionName(
                                    internal.qualificationCampaigns
                                        .settleAnalysis,
                                ),
                        ),
                ).toHaveLength(0);
                expect(
                    existsSync(join(lotRoot, "automated-review-result.json")),
                ).toBe(false);
                expect(
                    readFileSync(
                        join(lotRoot, "automated-review-report.md"),
                        "utf8",
                    ),
                ).toContain("Synthetic diagnostic handoff");
            }
            expect(
                attempts.filter((attempt) => attempt.status === "reserved"),
            ).toHaveLength(
                fault === "api_price" ||
                    fault === "api_401" ||
                    fault === "api_429" ||
                    exhaustsBudget ||
                    fault === "api_settlement"
                    ? 0
                    : 1,
            );
            if (fault === "api_401" || fault === "api_429") {
                expect(attempts.map((row) => row.status)).toEqual(
                    Array(before).fill("failed_reserved"),
                );
                expect(
                    attempts.map(
                        (row) => row.failureDiagnostic?.consecutiveRetryCount,
                    ),
                ).toEqual(fault === "api_401" ? [0] : [0, 1, 2]);
            }
            if (fault === "api_settlement") {
                expect(
                    readFileSync(
                        join(lotRoot, "automated-review-report.md"),
                        "utf8",
                    ),
                ).toBe(draft);
                const pinPath = join(lotRoot, "automated-review-mission.json");
                const pin = JSON.parse(readFileSync(pinPath, "utf8"));
                pin.deadlineAt = Date.now() - 1;
                writeFileSync(pinPath, JSON.stringify(pin));
                await modelRuntime.removeRuntimeApiKey("openai");
                vi.stubEnv("OPENAI_API_KEY", "");
            }
            stage = await runCampaignReviewStage(stageOptions);
            expect(stage.status).toBe("pending");
            expect(requests).toBe(before);
            attempts = await t.run((ctx) =>
                ctx.db.query("qualificationAnalysisAttempts").collect(),
            );
            if (fault === "api_settlement") {
                expect(
                    attempts.every(
                        (attempt) =>
                            attempt.status === "settled" &&
                            attempt.receipt?.costBasis === "sdk_estimate",
                    ),
                ).toBe(true);
                expect(stage).toMatchObject({
                    reason: "provider_login_required",
                });
                expect(
                    (await t.run((ctx) => ctx.db.get(lotId)))
                        ?.analysisAllocated,
                ).toEqual({ requests: 2, costMicros: 148 });
            }
            expect((await t.run((ctx) => ctx.db.get(lotId)))?.status).toBe(
                "closing",
            );
            return;
        }
        if (
            fault !== "none" &&
            fault !== "api" &&
            fault !== "api_high" &&
            fault !== "summary_retry"
        ) {
            expect(stage).toMatchObject({
                status: "pending",
                reason:
                    fault === "denied"
                        ? "analysis_reservation_unavailable"
                        : fault === "unknown"
                          ? "unknown_dispatch_outcome"
                          : "analysis_settlement_unconfirmed",
            });
            expect(
                readFileSync(
                    join(lotRoot, "automated-review-report.md"),
                    "utf8",
                ),
            ).toBe(draft);
            const before = requests;
            const attempts = await t.run((ctx) =>
                ctx.db
                    .query("qualificationAnalysisAttempts")
                    .withIndex("by_lot_and_attempt", (q) =>
                        q.eq("lotId", lotId),
                    )
                    .take(allowance + 1),
            );
            expect(attempts).toHaveLength(before);
            expect(
                attempts.filter((attempt) => attempt.status === "reserved"),
            ).toHaveLength(fault === "unknown" ? 1 : 0);
            expect((await t.run((ctx) => ctx.db.get(lotId)))?.status).toBe(
                "closing",
            );
            stage = await runCampaignReviewStage(stageOptions);
            if (fault === "denied" || fault === "unknown") {
                expect(stage.status).toBe("pending");
                expect(requests).toBe(before);
                expect(investigations).toBe(8);
                expect(summaries).toBe(fault === "unknown" ? 1 : 0);
                return;
            }
            expect(lostAcknowledgement).toBe(true);
        }
        if (compaction) {
            if (api) expect(summaries).toBeGreaterThan(0);
            else expect(summaries).toBe(fault === "summary_retry" ? 3 : 2);
            expect(investigations).toBe(9);
            expect(largestInputBytes).toBeGreaterThan(256 * 1024);
        }
        expect(stage.status, JSON.stringify({ stage, emittedOutputs })).toBe(
            "awaiting_reconciliation",
        );
        const completedRequests = requests;
        const intents = readFileSync(join(lotRoot, "progress.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
            .filter((entry) => entry.event === "analysis_started");
        expect(intents).toHaveLength(completedRequests);
        expect(
            intents.filter((entry) => entry.purpose === "compaction"),
        ).toHaveLength(summaries);
        expect(
            readFileSync(join(lotRoot, "automated-review-report.md"), "utf8"),
        ).toContain("saved framing");
        expect(
            JSON.parse(
                readFileSync(
                    join(lotRoot, "automated-review-report.json"),
                    "utf8",
                ),
            ),
        ).toMatchObject({
            evidenceHash: template.evidenceHash,
            assessment: "pending",
        });
        expect(
            JSON.parse(
                readFileSync(
                    join(lotRoot, "automated-review-mission.json"),
                    "utf8",
                ),
            ),
        ).toMatchObject({
            protocol: "investigator_v2",
            resourcePolicy: "authority_native_v1",
            evidenceHash: template.evidenceHash,
            mission: expect.stringContaining("source-supported"),
            missionHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        const missionPath = join(lotRoot, "automated-review-mission.json");
        const pinnedMission = readFileSync(missionPath);
        unlinkSync(missionPath);
        const legacy = await runAccountableCampaignReview({
            root: lotRoot,
            evidenceRoot: join(
                lotRoot,
                `automated-review-evidence-${template.evidenceHash}`,
            ),
            template,
            manifest,
            campaignId,
            lotId,
            client,
            modelRuntime,
            transport,
        });
        expect(legacy).toMatchObject({
            status: "pending",
            reason: "legacy_review_protocol_unavailable",
        });
        expect(requests).toBe(completedRequests);
        writeFileSync(missionPath, pinnedMission, { flag: "wx" });
        expect((await t.run((ctx) => ctx.db.get(lotId)))?.status).toBe(
            "closing",
        );
        expect(
            await t.mutation(internal.qualificationCampaigns.reconcile, {
                lotId,
                cleanupCompleted: true,
            }),
        ).toMatchObject({ reconciled: true });
        const exitCode = process.exitCode;
        try {
            let archived = 0;
            const boundaries = {
                lock: () => acquireCampaignLock(join(root, "fixture.lock")),
                connect: async () => ({
                    client,
                    origins: {
                        convex: "http://127.0.0.1:3210",
                        site: "http://127.0.0.1:3211",
                    },
                }),
                archive: () => {
                    archived++;
                    return undefined;
                },
            };
            await runCampaign("run", root, {}, undefined, boundaries);
            await runCampaign("close", root, {}, undefined, boundaries);
            const lot = await t.run((ctx) => ctx.db.get(lotId));
            const campaign = await t.run((ctx) => ctx.db.get(campaignId));
            const attempts = await t.run((ctx) =>
                ctx.db
                    .query("qualificationAnalysisAttempts")
                    .withIndex("by_lot_and_attempt", (q) =>
                        q.eq("lotId", lotId),
                    )
                    .take(allowance + 1),
            );
            const analysisAllocated = {
                requests: completedRequests,
                costMicros: subscription
                    ? 0
                    : reuseBudget
                      ? 222
                      : completedRequests * requestReservation,
            };
            expect(lot).toMatchObject({
                status: "finished",
                verdict: "passed",
                analysisAllocated,
            });
            expect(campaign).toMatchObject({
                status: "closed",
                analysisAllocated,
            });
            expect(attempts).toHaveLength(completedRequests);
            if (api && !compaction)
                for (const attempt of attempts) {
                    expect(attempt).toMatchObject({
                        status: "settled",
                        costMicros: high ? 1162 : 74,
                        receipt: {
                            accounting: "api_cost",
                            costBasis: "sdk_estimate",
                            input: 80,
                            output: 100,
                            cacheRead: 20,
                            cacheWrite: 0,
                        },
                    });
                    expect(attempt.receipt?.costUsd).toBeCloseTo(
                        high ? 0.001162 : 0.0000735,
                        12,
                    );
                }
            const failed = attempts.filter(
                (row) => row.status === "failed_reserved",
            );
            expect(failed).toHaveLength(fault === "summary_retry" ? 1 : 0);
            if (fault === "summary_retry")
                expect(failed[0]?.failureDiagnostic).toMatchObject({
                    disposition: "transient",
                    httpStatus: 200,
                    consecutiveRetryCount: 0,
                });
            expect(
                attempts
                    .filter((attempt) => attempt.status !== "failed_reserved")
                    .every(
                        (attempt) =>
                            attempt.status === "settled" &&
                            (subscription
                                ? attempt.costMicros === undefined &&
                                  attempt.receipt?.accounting ===
                                      "native_subscription" &&
                                  attempt.receipt.input ===
                                      expectedInput.get(
                                          Number(
                                              attempt.attemptKey
                                                  .split("-")
                                                  .at(-1),
                                          ),
                                      ) &&
                                  attempt.receipt.output === 100
                                : api
                                  ? (attempt.costMicros ?? 0) > 0 &&
                                    attempt.receipt?.costBasis ===
                                        "sdk_estimate"
                                  : attempt.costMicros === 0),
                    ),
            ).toBe(true);
            expect(requests).toBe(completedRequests);
            expect(archived).toBe(1);
            expect(
                JSON.parse(
                    readFileSync(
                        join(lotRoot, "automated-review-report.json"),
                        "utf8",
                    ),
                ),
            ).toMatchObject({ assessment: "assessed", verdict: "passed" });
            const logged = vi
                .spyOn(console, "log")
                .mockImplementation(() => {});
            await runCampaign("status", root, {}, undefined, boundaries);
            const status = JSON.parse(logged.mock.calls.at(-1)?.[0] ?? "{}");
            expect(status.diagnosticReports[0]).toMatchObject({
                lot: "lot-1",
                path: join(lotRoot, "automated-review-report.md"),
                assessment: "assessed",
                summary:
                    "The synthetic fixture records the expected saved framing.",
            });
            expect(requests).toBe(completedRequests);
            expect(
                JSON.parse(
                    readFileSync(
                        join(lotRoot, `assessment-${lot?.assessmentHash}.json`),
                        "utf8",
                    ),
                ),
            ).toMatchObject({ reviewer: "automated", verdict: "passed" });
        } finally {
            process.exitCode = exitCode;
        }
    }, 60000);

test.each([
    false,
    true,
])("lost failure acknowledgement reconciles before another dispatch (transient=%s)", async (transient) => {
    let calls = 0;
    const harness = await createDiagnosticReviewHarness({
        loseFirstFailureAck: true,
        fetchImpl: async () => {
            calls++;
            return calls === 1 && transient
                ? new Response("busy", {
                      status: 429,
                      headers: { "retry-after": "0" },
                  })
                : Response.json(
                      {
                          error: {
                              code: "insufficient_quota",
                              message: "Billing unavailable",
                          },
                      },
                      { status: 429 },
                  );
        },
    });
    expect(await runCampaignReviewStage(harness.stageOptions)).toMatchObject({
        reason: "analysis_failure_unconfirmed",
    });
    expect(calls).toBe(1);
    expect(await runCampaignReviewStage(harness.stageOptions)).toMatchObject({
        reason: "request_rejected",
    });
    expect(calls).toBe(transient ? 2 : 1);
    const attempts = await harness.t.run((ctx) =>
        ctx.db.query("qualificationAnalysisAttempts").collect(),
    );
    expect(attempts.map((row) => row.failureDiagnostic?.disposition)).toEqual(
        transient ? ["transient", "terminal"] : ["terminal"],
    );
    expect(
        (await harness.t.run((ctx) => ctx.db.get(harness.lotId)))
            ?.analysisAllocated,
    ).toEqual({ requests: calls, costMicros: calls * 100000 });
});

const retryableSseMessage =
    "An error occurred while processing your request. You can retry your request.";

test.each([
    [{}, "transient"],
    [{ type: "error" }, "transient"],
    [{ type: "error", code: "not_server_error" }, "terminal"],
    [{ type: "server_error", code: "unrecognized_code" }, "terminal"],
    [{ type: "other_error" }, "terminal"],
] as const)("reviewer classifies the standard SSE retry message with metadata %j", (metadata, disposition) => {
    expect(
        classifyProviderReviewError(
            {
                attempt: 1,
                purpose: "investigation",
                phase: "provider_stream",
                httpStatus: 200,
                contentType: "text/event-stream",
                bytesRead: 128,
                chunksRead: 1,
                sseSummary: {
                    completedUsageSeen: false,
                    providerError: {
                        ...metadata,
                        message: retryableSseMessage,
                    },
                },
            },
            0,
            false,
        ),
    ).toMatchObject({
        disposition,
        code:
            disposition === "transient"
                ? "provider_unavailable"
                : "request_rejected",
    });
});

test.each([
    ["early EOF", "", "provider_unavailable", 3],
    [
        "code-free retry message",
        `data: ${JSON.stringify({ type: "error", message: retryableSseMessage })}\n\n`,
        "provider_unavailable",
        3,
    ],
    [
        "explicit failed event without details",
        'data: {"type":"response.failed"}\n\n',
        "request_rejected",
        1,
    ],
    [
        "explicit error without code",
        'data: {"type":"error","message":"socket"}\n\n',
        "request_rejected",
        1,
    ],
    [
        "unknown structured error",
        'data: {"type":"error","code":"not_server_error","message":"socket closed"}\n\n',
        "request_rejected",
        1,
    ],
    [
        "Codex terminal on an API route",
        'data: {"type":"response.done","response":{"status":"completed","usage":{"input_tokens":1,"output_tokens":1}}}\n\n',
        "request_rejected",
        1,
    ],
    [
        "nested error",
        'data: {"type":"error","error":{"code":"server_error","message":"A private reflected phrase"}}\n\n',
        "provider_unavailable",
        3,
    ],
    [
        "top-level terminal error",
        'data: {"type":"error","code":"context_length_exceeded","message":"A private reflected phrase"}\n\n',
        "request_rejected",
        1,
    ],
] as const)("reviewer accounts for %s without caching the error", async (_label, tail, reason, calls) => {
    const h = await createDiagnosticReviewHarness({
        fetchImpl: async () =>
            new Response(
                'data: {"type":"response.created","response":{"id":"fixture","status":"in_progress"}}\n\n' +
                    tail,
                { headers: { "content-type": "text/event-stream" } },
            ),
    });
    expect(await runCampaignReviewStage(h.stageOptions)).toMatchObject({
        reason,
    });
    const attempts = await h.t.run((ctx) =>
        ctx.db.query("qualificationAnalysisAttempts").collect(),
    );
    expect(attempts.map((a) => a.status)).toEqual(
        Array(calls).fill("failed_reserved"),
    );
    if (_label === "nested error")
        expect(attempts.map((a) => a.failureDiagnostic?.errorCode)).toEqual(
            Array(calls).fill("server_error"),
        );
    expect(JSON.stringify(attempts)).not.toContain("private reflected phrase");
    expect(
        existsSync(
            join(
                h.lotRoot,
                `automated-review-response-analysis-${h.template.evidenceHash.slice(0, 16)}-1.json`,
            ),
        ),
    ).toBe(false);
});
test.each([
    0, 128, 1_048_577,
])("a non-SSE success response of %i bytes is charged without persisting its contents", async (size) => {
    const body = "PRIVATE FIXTURE".padEnd(size, "a");
    const h = await createDiagnosticReviewHarness({
        fetchImpl: async () =>
            new Response(size ? body : null, {
                status: size ? 200 : 204,
                headers: {
                    "content-type":
                        'application/json; profile="text/event-stream"; private=PRIVATE FIXTURE',
                    "x-request-id": "PRIVATE FIXTURE",
                },
            }),
    });
    const stage = await runCampaignReviewStage(h.stageOptions);
    expect(stage).toMatchObject({ reason: "request_rejected" });
    expect(JSON.stringify(stage)).not.toContain("PRIVATE FIXTURE");
    expect(
        existsSync(
            join(
                h.lotRoot,
                `automated-review-response-analysis-${h.template.evidenceHash.slice(0, 16)}-1.json`,
            ),
        ),
    ).toBe(false);
    expect(
        (
            await h.t.run((ctx) =>
                ctx.db.query("qualificationAnalysisAttempts").collect(),
            )
        ).map((a) => a.status),
    ).toEqual(["failed_reserved"]);
});
test("a valid SSE payload with a JSON media type cannot settle or lock a review", async () => {
    const h = await createDiagnosticReviewHarness({
        fetchImpl: async () =>
            new Response(
                await qualificationReviewResponse("Completed", 1).text(),
                { headers: { "content-type": "application/json" } },
            ),
    });
    expect(await runCampaignReviewStage(h.stageOptions)).toMatchObject({
        reason: "request_rejected",
    });
    expect(
        existsSync(
            join(
                h.lotRoot,
                `automated-review-response-analysis-${h.template.evidenceHash.slice(0, 16)}-1.json`,
            ),
        ),
    ).toBe(false);
    expect(
        (
            await h.t.run((ctx) =>
                ctx.db.query("qualificationAnalysisAttempts").collect(),
            )
        ).map((a) => a.status),
    ).toEqual(["failed_reserved"]);
});
test("HTTP error codes take precedence over reflected transport language", async () => {
    const h = await createDiagnosticReviewHarness({
        fetchImpl: async () =>
            Response.json(
                {
                    error: {
                        code: "not_server_error",
                        message: "socket closed",
                    },
                },
                { status: 418 },
            ),
    });
    expect(await runCampaignReviewStage(h.stageOptions)).toMatchObject({
        reason: "request_rejected",
    });
    expect(
        (
            await h.t.run((ctx) =>
                ctx.db.query("qualificationAnalysisAttempts").collect(),
            )
        ).map((a) => a.status),
    ).toEqual(["failed_reserved"]);
});

test("a rate-limit delay beyond the mandate ends after one charged attempt", async () => {
    const h = await createDiagnosticReviewHarness({
        fetchImpl: async () =>
            new Response("busy", {
                status: 429,
                headers: { "Retry-After": "600" },
            }),
    });
    expect(await runCampaignReviewStage(h.stageOptions)).toMatchObject({
        reason: "provider_rate_limited",
    });
    expect(
        (await h.t.run((ctx) => ctx.db.get(h.lotId)))?.analysisAllocated,
    ).toEqual({ requests: 1, costMicros: 100000 });
});

test("a local write failure after a successful response keeps the original reservation on restart", async () => {
    let calls = 0;
    let responsePath = "";
    let legacyResponse = "";
    const harness = await createDiagnosticReviewHarness({
        fetchImpl: async (_url, init) => {
            calls++;
            mkdirSync(responsePath);
            const response = qualificationReviewResponse(
                "Review received.",
                calls,
            );
            const requestHash = sha256(
                new Uint8Array(await new Response(init?.body).arrayBuffer()),
            );
            legacyResponse = JSON.stringify({
                purpose: "investigation",
                requestHash,
                status: 200,
                contentType: "application/json",
                body: await response.clone().text(),
            });
            return response;
        },
    });
    responsePath = join(
        harness.lotRoot,
        `automated-review-response-analysis-${harness.template.evidenceHash.slice(0, 16)}-1.json`,
    );
    expect(await runCampaignReviewStage(harness.stageOptions)).toMatchObject({
        status: "pending",
        diagnostic: { phase: "response_persist" },
    });
    rmdirSync(responsePath);
    expect(await runCampaignReviewStage(harness.stageOptions)).toMatchObject({
        status: "pending",
    });
    const attempts = await harness.t.run((ctx) =>
        ctx.db.query("qualificationAnalysisAttempts").collect(),
    );
    expect(attempts.map((row) => row.status)).toEqual(["reserved"]);
    expect(calls).toBe(1);
    writeFileSync(responsePath, legacyResponse);
    const resumed = await runCampaignReviewStage(harness.stageOptions);
    expect(resumed).toMatchObject({
        status: "pending",
        reason: "unknown_dispatch_outcome",
    });
    expect(readFileSync(responsePath, "utf8")).toBe(legacyResponse);
    expect(
        (
            await harness.t.run((ctx) =>
                ctx.db.query("qualificationAnalysisAttempts").collect(),
            )
        ).map((a) => a.status),
    ).toEqual(["reserved"]);
    expect(calls).toBe(1);
});

test("automated review persists sanitized dispatch failure without caching a response", async () => {
    const { lotRoot, template, stageOptions } =
        await createDiagnosticReviewHarness({
            fetchImpl: async () => {
                throw new Error(
                    "connect ECONNRESET https://api.openai.com/v1/responses?secret=1 Bearer sk-synthetic-offline-qualification-key",
                );
            },
        });
    const dispatchFailure = await runCampaignReviewStage(stageOptions);
    expect(dispatchFailure).toMatchObject({
        status: "pending",
        reason: "provider_unavailable",
        diagnostic: {
            attempt: 3,
            purpose: "investigation",
            phase: "request_dispatch",
            bytesRead: 0,
            chunksRead: 0,
            stopReason: "error",
            transportError: {
                name: "Error",
                causeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            },
        },
    });
    const persisted = JSON.parse(
        readFileSync(join(lotRoot, "automated-review-status.json"), "utf8"),
    );
    expect(persisted).toEqual(dispatchFailure);
    const serialized = JSON.stringify(persisted);
    expect(serialized).not.toContain("sk-synthetic-offline-qualification-key");
    expect(serialized).not.toContain("api.openai.com");
    expect(serialized).toContain("[redacted]");
    expect(
        existsSync(
            join(
                lotRoot,
                `automated-review-response-analysis-${template.evidenceHash.slice(0, 16)}-1.json`,
            ),
        ),
    ).toBe(false);
});

test("automated review retains sanitized mid-stream SSE diagnostics and blocks redispatch", async () => {
    let streamAttempts = 0;
    const streamDrop = await createDiagnosticReviewHarness({
        fetchImpl: async () => {
            streamAttempts++;
            const encoder = new TextEncoder();
            let pulls = 0;
            const stream = new ReadableStream<Uint8Array>({
                pull(controller) {
                    pulls++;
                    if (pulls === 1) {
                        controller.enqueue(
                            encoder.encode(
                                [
                                    'data: {"type":"response.created","response":{"id":"resp-midstream-30","status":"in_progress"}}',
                                    "",
                                    'data: {"type":"response.reasoning.encrypted","encrypted_content":"DO_NOT_COPY_ENCRYPTED_REASONING"}',
                                    "",
                                    'data: {"type":"response.failed","response":{"id":"resp-midstream-30","status":"failed","error":{"type":"server_error","code":"stream_reset","message":"Upstream reset Bearer sk-secret123"}}}',
                                    "",
                                    "",
                                ].join("\n"),
                            ),
                        );
                        return;
                    }
                    controller.error(
                        new Error(
                            "Premature close Bearer sk-secret456 token=leak",
                        ),
                    );
                },
            });
            return new Response(stream, {
                status: 200,
                headers: {
                    "content-type": "text/event-stream; charset=utf-8",
                    "x-request-id": "req-openai-midstream-30",
                },
            });
        },
    });
    const streamResult = await runCampaignReviewStage(streamDrop.stageOptions);
    expect(streamResult).toMatchObject({
        status: "pending",
        reason: "provider_unavailable",
        diagnostic: {
            attempt: 3,
            purpose: "investigation",
            phase: "stream_read",
            httpStatus: 200,
            requestId:
                "81dbdd0dcd813d83d43a13b1130558e27e3894292ecd5ccaf3cb5860618822ed",
            stopReason: "error",
            transportError: {
                name: "Error",
                causeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            },
            sseSummary: {
                lastEventType: "response.failed",
                responseId:
                    "67181b8576046f8790efca92d71954c4abc3792a5a6d1373d42d77330fe7df10",
                responseStatus: "failed",
                completedUsageSeen: false,
                providerError: {
                    type: "server_error",
                    code: "stream_reset",
                },
            },
        },
    });
    const streamSerialized = readFileSync(
        join(streamDrop.lotRoot, "automated-review-status.json"),
        "utf8",
    );
    expect(streamSerialized).not.toContain("DO_NOT_COPY_ENCRYPTED_REASONING");
    expect(streamSerialized).not.toContain("sk-secret123");
    expect(streamSerialized).not.toContain("sk-secret456");
    expect(streamSerialized).not.toContain("token=leak");
    expect(
        existsSync(
            join(
                streamDrop.lotRoot,
                `automated-review-response-analysis-${streamDrop.template.evidenceHash.slice(0, 16)}-1.json`,
            ),
        ),
    ).toBe(false);
    // Simulate a crash after the backend committed the exhausted attempt but before the journal acknowledged it.
    const journalPath = join(streamDrop.lotRoot, "progress.jsonl");
    const journal = readFileSync(journalPath, "utf8").trimEnd().split("\n");
    expect(JSON.parse(journal.at(-1) ?? "{}")).toMatchObject({
        event: "analysis_failed",
        failureDiagnostic: { consecutiveRetryCount: 2 },
    });
    writeFileSync(journalPath, `${journal.slice(0, -1).join("\n")}\n`);
    await runCampaignReviewStage(streamDrop.stageOptions);
    expect(streamAttempts).toBe(3);
    expect(
        JSON.parse(
            readFileSync(journalPath, "utf8").trimEnd().split("\n").at(-1) ??
                "{}",
        ),
    ).toMatchObject({
        event: "analysis_failed",
        failureDiagnostic: { consecutiveRetryCount: 2 },
    });
});

test("automated review retains HTTP 502 status without provider URLs or secrets", async () => {
    const badGateway = await createDiagnosticReviewHarness({
        fetchImpl: async () =>
            new Response(
                JSON.stringify({
                    error: {
                        message:
                            "Bad gateway from https://api.openai.com/v1/responses Bearer sk-secret789",
                    },
                }),
                {
                    status: 502,
                    headers: {
                        "content-type": "application/json",
                        "x-request-id": "req-openai-502",
                    },
                },
            ),
    });
    const badGatewayResult = await runCampaignReviewStage(
        badGateway.stageOptions,
    );
    expect(badGatewayResult).toMatchObject({
        status: "pending",
        reason: "provider_unavailable",
        diagnostic: {
            attempt: 3,
            purpose: "investigation",
            phase: "response_decode",
            httpStatus: 502,
            requestId:
                "35b0e3b547a23b62d5800541bd0150c7591733ba3589e0b505cea9f125667e95",
            stopReason: "error",
        },
    });
    const badGatewaySerialized = readFileSync(
        join(badGateway.lotRoot, "automated-review-status.json"),
        "utf8",
    );
    expect(badGatewaySerialized).not.toContain("sk-secret789");
    expect(badGatewaySerialized).not.toContain("api.openai.com");
});

test("automated review preserves execution_deadline when timeout aborts an in-flight call", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let enteredFetch: () => void = () => {};
    const dispatched = new Promise<void>((resolve) => {
        enteredFetch = resolve;
    });
    const { lotRoot, stageOptions } = await createDiagnosticReviewHarness({
        timeoutMs: 300,
        fetchImpl: (_input, init) =>
            new Promise<Response>((_resolve, reject) => {
                const abort = () =>
                    reject(
                        Object.assign(new Error("The operation was aborted"), {
                            name: "AbortError",
                        }),
                    );
                if (init?.signal?.aborted) {
                    abort();
                    return;
                }
                init?.signal?.addEventListener("abort", abort, { once: true });
                enteredFetch();
            }),
    });
    const pending = runCampaignReviewStage(stageOptions);
    await dispatched;
    await vi.advanceTimersByTimeAsync(300);
    const result = await pending;
    expect(result).toMatchObject({
        status: "pending",
        reason: "execution_deadline",
        diagnostic: {
            attempt: 1,
            purpose: "investigation",
            stopReason: "aborted",
        },
    });
    expect(
        JSON.parse(
            readFileSync(join(lotRoot, "automated-review-status.json"), "utf8"),
        ),
    ).toMatchObject({
        status: "pending",
        reason: "execution_deadline",
    });
});

test("automated review completes, settles, and replays SSE responses exceeding 1 MiB", async () => {
    let preparePin = true;
    let requests = 0;
    let largeAttemptHash = "";
    const { t, lotId, lotRoot, template, stageOptions } =
        await createDiagnosticReviewHarness({
            beforeReservation: () => {
                if (preparePin)
                    throw new Error("Stop fixture before reservation");
            },
            fetchImpl: async () => {
                requests++;
                const reviewPayload = {
                    ...template,
                    cases: template.cases.map((item) => ({
                        ...item,
                        checks: Object.fromEntries(
                            Object.keys(item.checks).map((key) => [
                                key,
                                "passed",
                            ]),
                        ),
                        finding:
                            "The synthetic fixture records the expected saved framing.",
                        evidence: ["published.json"],
                    })),
                };
                if (requests === 1) {
                    const largeEncryptedReasoning = "R".repeat(1_250_000);
                    const toolCallItem = {
                        id: "fc-large-1",
                        type: "function_call",
                        call_id: "call-large-1",
                        name: "read",
                        arguments: JSON.stringify({ path: "published.json" }),
                        status: "completed",
                    };
                    const reasoningItem = {
                        id: "rs-large-1",
                        type: "reasoning",
                        summary: [{ type: "summary_text", text: "Checked." }],
                        encrypted_content: largeEncryptedReasoning,
                        status: "completed",
                    };
                    const sseEvents = [
                        {
                            type: "response.created",
                            response: { id: "resp-large-1" },
                        },
                        {
                            type: "response.output_item.added",
                            output_index: 0,
                            item: {
                                id: "rs-large-1",
                                type: "reasoning",
                                summary: [],
                            },
                        },
                        {
                            type: "response.output_item.done",
                            output_index: 0,
                            item: reasoningItem,
                        },
                        {
                            type: "response.output_item.added",
                            output_index: 1,
                            item: { ...toolCallItem, arguments: "" },
                        },
                        {
                            type: "response.function_call_arguments.delta",
                            item_id: "fc-large-1",
                            output_index: 1,
                            delta: toolCallItem.arguments,
                        },
                        {
                            type: "response.function_call_arguments.done",
                            item_id: "fc-large-1",
                            output_index: 1,
                            arguments: toolCallItem.arguments,
                        },
                        {
                            type: "response.output_item.done",
                            output_index: 1,
                            item: toolCallItem,
                        },
                        {
                            type: "response.completed",
                            response: {
                                id: "resp-large-1",
                                status: "completed",
                                output: [reasoningItem, toolCallItem],
                                usage: {
                                    input_tokens: 1200,
                                    output_tokens: 300,
                                    input_tokens_details: {
                                        cached_tokens: 200,
                                    },
                                },
                            },
                        },
                    ];
                    const sseBody = `${sseEvents.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`;
                    assert(Buffer.byteLength(sseBody) > 1_048_576);
                    return new Response(sseBody, {
                        status: 200,
                        headers: {
                            "content-type": "text/event-stream; charset=utf-8",
                        },
                    });
                }
                return qualificationReviewResponse(
                    qualificationReviewReport(reviewPayload),
                    requests,
                    null,
                    {
                        input_tokens: 400,
                        output_tokens: 100,
                        input_tokens_details: { cached_tokens: 0 },
                    },
                );
            },
        });
    expect((await runCampaignReviewStage(stageOptions)).status).toBe("pending");
    expect(requests).toBe(0);
    expect(
        await t.run((ctx) =>
            ctx.db.query("qualificationAnalysisAttempts").collect(),
        ),
    ).toHaveLength(0);
    // Reconstruct a pre-dispatch historical snapshot containing only the pin and its original evidence.
    const journalPath = join(lotRoot, "progress.jsonl");
    expect(
        readFileSync(journalPath, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l).event),
    ).toEqual(["analysis_started"]);
    unlinkSync(journalPath);
    preparePin = false;
    const pinPath = join(lotRoot, "automated-review-mission.json");
    const pin = JSON.parse(readFileSync(pinPath, "utf8"));
    expect(pin.context.modelExchanges).toBeDefined();
    delete pin.context.scenarioDigests;
    const retainedPin = JSON.stringify(pin);
    writeFileSync(pinPath, retainedPin);
    const stage = await runCampaignReviewStage(stageOptions);
    expect(stage.status).toBe("awaiting_reconciliation");
    expect(requests).toBe(2);
    const largeResponsePath = join(
        lotRoot,
        `automated-review-response-analysis-${template.evidenceHash.slice(0, 16)}-1.json`,
    );
    expect(existsSync(largeResponsePath)).toBe(true);
    const savedLarge = JSON.parse(readFileSync(largeResponsePath, "utf8"));
    expect(Buffer.byteLength(savedLarge.body)).toBeGreaterThan(1_048_576);
    const attempts = await t.run((ctx) =>
        ctx.db
            .query("qualificationAnalysisAttempts")
            .withIndex("by_lot_and_attempt", (q) => q.eq("lotId", lotId))
            .collect(),
    );
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({
        status: "settled",
        receipt: { input: 1000, cacheRead: 200, output: 300 },
    });
    largeAttemptHash = attempts[0]?.receipt?.observationHash ?? "";
    expect(largeAttemptHash).toMatch(/^[a-f0-9]{64}$/);
    // Replay on recovery reuses the >1 MiB cached response without re-dispatching HTTP.
    unlinkSync(join(lotRoot, "automated-review-result.json"));
    const replayed = await runCampaignReviewStage(stageOptions);
    expect(replayed.status).toBe("awaiting_reconciliation");
    expect(readFileSync(pinPath, "utf8")).toBe(retainedPin);
    expect(requests).toBe(2);
});

test.each([
    "drop",
    "keep_open",
])("automated review settles verified usage at %s even when the connection remains open", async (terminal) => {
    let requests = 0;
    const { t, lotId, lotRoot, template, stageOptions } =
        await createDiagnosticReviewHarness({
            fetchImpl: async () => {
                requests++;
                const reviewPayload = {
                    ...template,
                    cases: template.cases.map((item) => ({
                        ...item,
                        checks: Object.fromEntries(
                            Object.keys(item.checks).map((key) => [
                                key,
                                "passed",
                            ]),
                        ),
                        finding:
                            "The synthetic fixture records the expected saved framing.",
                        evidence: ["published.json"],
                    })),
                };
                const reportText = qualificationReviewReport(reviewPayload);
                const msgItem = {
                    id: "msg-post-terminal-1",
                    type: "message",
                    role: "assistant",
                    content: [
                        {
                            type: "output_text",
                            text: reportText,
                            annotations: [],
                        },
                    ],
                    status: "completed",
                };
                const terminalFrames = [
                    {
                        type: "response.created",
                        response: { id: "resp-post-terminal-1" },
                    },
                    {
                        type: "response.output_item.added",
                        output_index: 0,
                        item: { ...msgItem, content: [] },
                    },
                    {
                        type: "response.content_part.added",
                        item_id: msgItem.id,
                        output_index: 0,
                        content_index: 0,
                        part: {
                            type: "output_text",
                            text: "",
                            annotations: [],
                        },
                    },
                    {
                        type: "response.output_text.delta",
                        item_id: msgItem.id,
                        output_index: 0,
                        content_index: 0,
                        delta: reportText,
                    },
                    {
                        type: "response.output_text.done",
                        item_id: msgItem.id,
                        output_index: 0,
                        content_index: 0,
                        text: reportText,
                    },
                    {
                        type: "response.output_item.done",
                        output_index: 0,
                        item: msgItem,
                    },
                    {
                        type: "response.completed",
                        response: {
                            id: "resp-post-terminal-1",
                            status: "completed",
                            output: [msgItem],
                            usage: {
                                input_tokens: 500,
                                output_tokens: 250,
                                input_tokens_details: { cached_tokens: 100 },
                            },
                        },
                    },
                ];
                const encoder = new TextEncoder();
                let pulls = 0;
                const stream = new ReadableStream<Uint8Array>({
                    pull(controller) {
                        pulls++;
                        if (pulls === 1) {
                            controller.enqueue(
                                encoder.encode(
                                    `${terminalFrames.map((e) => (terminal === "keep_open" ? `data:${JSON.stringify(e).replace(',"response":', ',\r\ndata:"response":')}\r\n\r\n` : `data: ${JSON.stringify(e)}\n\n`)).join("")}data: {"type":"incomplete_trailing_frame"`,
                                ),
                            );
                            return;
                        }
                        if (terminal === "keep_open")
                            return new Promise<void>(() => {});
                        controller.error(
                            new Error("ECONNRESET after response.completed"),
                        );
                    },
                });
                return new Response(stream, {
                    status: 200,
                    headers: {
                        "content-type": "text/event-stream; charset=utf-8",
                    },
                });
            },
        });
    const stage = await runCampaignReviewStage(stageOptions);
    expect(stage.status).toBe("awaiting_reconciliation");
    expect(requests).toBe(1);
    const responseFilePath = join(
        lotRoot,
        `automated-review-response-analysis-${template.evidenceHash.slice(0, 16)}-1.json`,
    );
    expect(existsSync(responseFilePath)).toBe(true);
    const saved = JSON.parse(readFileSync(responseFilePath, "utf8"));
    expect(saved.body).not.toContain("incomplete_trailing_frame");
    expect(saved.body).toContain(JSON.stringify("response.completed"));
    const attempts = await t.run((ctx) =>
        ctx.db
            .query("qualificationAnalysisAttempts")
            .withIndex("by_lot_and_attempt", (q) => q.eq("lotId", lotId))
            .collect(),
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
        status: "settled",
        receipt: { input: 400, cacheRead: 100, output: 250 },
    });
});

test("api_cost accepts a single priced opencode-go route with Pi-consistent pricing", () => {
    const mandate = analysisMandateSchema.parse(
        qualificationReviewOpenCodeGoAnalysis(),
    );
    expect(mandate.routes).toEqual([
        { provider: "opencode-go", model: "gpt-5.6-luna" },
    ]);
    expect(mandate.pricing?.provider).toBe("opencode-go");
});

test("api_cost accepts a non-OpenAI provider route priced for that provider", () => {
    const analysis = qualificationReviewOpenCodeGoAnalysis();
    const mandate = analysisMandateSchema.parse({
        ...analysis,
        routes: [{ provider: "deepseek", model: "gpt-5.6-luna" }],
        pricing: { ...analysis.pricing, provider: "deepseek" },
    });
    expect(mandate.routes[0]?.provider).toBe("deepseek");
});

test("native subscription refuses opencode-go and any non-Codex provider", () => {
    for (const provider of ["opencode-go", "deepseek", "openai"]) {
        const result = analysisMandateSchema.safeParse({
            scope: "evidence_review",
            accounting: "native_subscription",
            routes: [{ provider, model: "gpt-5.6-luna" }],
            perLot: { requests: 2 },
            total: { requests: 2 },
            timeoutMs: 10000,
        });
        expect(result.success, provider).toBe(false);
    }
});

test("api_cost refuses a route priced for a different provider", () => {
    const analysis = qualificationReviewOpenCodeGoAnalysis();
    const result = analysisMandateSchema.safeParse({
        ...analysis,
        routes: [{ provider: "openai", model: "gpt-5.6-luna" }],
    });
    expect(result.success).toBe(false);
});

test("historical OpenAI api_cost and Codex subscription mandates remain readable", () => {
    expect(
        analysisMandateSchema.safeParse(qualificationReviewApiAnalysis())
            .success,
    ).toBe(true);
    expect(
        analysisMandateSchema.safeParse({
            scope: "evidence_review",
            accounting: "native_subscription",
            routes: [{ provider: "openai-codex", model: "gpt-6.1-sol" }],
            perLot: { requests: 2 },
            total: { requests: 2 },
            timeoutMs: 10000,
        }).success,
    ).toBe(true);
});

async function opencodeGoManifest(
    analysis: ReturnType<typeof qualificationReviewOpenCodeGoAnalysis>,
) {
    const manifest = campaignManifestSchema.parse({
        ...configurableCampaign(),
        version: 3,
        mode: "deterministic",
        batteryHash: "a".repeat(64),
        perLot: emptyCampaignLimits(),
        total: emptyCampaignLimits(),
        analysis,
    });
    assert(manifest.version === 3);
    return manifest;
}

async function bareModelRuntime() {
    const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
    const root = mkdtempSync(join(tmpdir(), "pi-prepare-fixture-"));
    return ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
}

async function prepareOpencodeGo(
    analysis: ReturnType<typeof qualificationReviewOpenCodeGoAnalysis>,
    env: Record<string, string>,
) {
    const { prepareCampaignReviewer } = await import(
        "@evaluations/workbench-browser/campaign-review"
    );
    const runtime = await bareModelRuntime();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const manifest = await opencodeGoManifest(analysis);
    return {
        runtime,
        prepare: () => prepareCampaignReviewer(manifest, runtime),
    };
}

test("preparation accepts opencode-go api_cost and resolves OPENCODE_API_KEY through Pi", async () => {
    const { runtime, prepare } = await prepareOpencodeGo(
        qualificationReviewOpenCodeGoAnalysis(),
        { OPENCODE_API_KEY: "sk-synthetic-opencode-go-env-key" },
    );
    await prepare();
    expect(await runtime.checkAuth("opencode-go")).toMatchObject({
        type: "api_key",
    });
});

test("preparation refuses malformed opencode-go credentials without falling back to subscription or OpenAI", async () => {
    const { runtime, prepare } = await prepareOpencodeGo(
        qualificationReviewOpenCodeGoAnalysis(),
        {
            // Whitespace-only is present-but-empty: it must refuse in-process
            // instead of falling through to any machine-local .env.local.
            OPENCODE_API_KEY: "   ",
            OPENAI_API_KEY: "sk-synthetic-openai-key-must-not-be-used",
        },
    );
    await expect(prepare()).rejects.toThrow(/empty|resolve|Sign in/i);
    expect(await runtime.checkAuth("opencode-go")).toBeUndefined();
});

test("preparation refuses a model unknown to Pi and pricing inconsistent with Pi cost metadata", async () => {
    const env = { OPENCODE_API_KEY: "sk-synthetic-opencode-go-env-key" };
    const unknown = qualificationReviewOpenCodeGoAnalysis();
    await expect(
        (
            await prepareOpencodeGo(
                {
                    ...unknown,
                    routes: [
                        { provider: "opencode-go", model: "no-such-model" },
                    ],
                    pricing: { ...unknown.pricing, model: "no-such-model" },
                },
                env,
            )
        ).prepare(),
    ).rejects.toThrow(/unavailable/i);
    await expect(
        (
            await prepareOpencodeGo(
                {
                    ...unknown,
                    pricing: {
                        ...unknown.pricing,
                        cost: { ...unknown.pricing.cost, output: 999 },
                    },
                    perLot: { requests: 4, costMicros: 200000000 },
                    total: { requests: 4, costMicros: 200000000 },
                    maxRequestCostMicros: 200000000,
                },
                env,
            )
        ).prepare(),
    ).rejects.toThrow(/pricing/i);
});

test("runner dispatches an api_cost opencode-go review and reconciles tiered pricing", async () => {
    let requests = 0;
    let harness: Awaited<ReturnType<typeof createDiagnosticReviewHarness>>;
    const tierUsage = {
        input_tokens: 300000,
        output_tokens: 100,
        input_tokens_details: { cached_tokens: 0 },
    };
    const draft =
        "# Findings\n\nThe saved framing matches the captured evidence; investigation can continue.";
    harness = await createDiagnosticReviewHarness({
        analysis: qualificationReviewOpenCodeGoAnalysis(),
        runtimeProvider: "opencode-go",
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            if (requests === 1)
                return qualificationReviewResponse(
                    "",
                    requests,
                    {
                        name: "read",
                        arguments: { path: "published.json" },
                    },
                    tierUsage,
                );
            if (requests === 2)
                return qualificationReviewResponse(
                    "",
                    requests,
                    {
                        name: "write",
                        arguments: {
                            path: "automated-review-report.md",
                            content: draft,
                        },
                    },
                    tierUsage,
                );
            const review = qualificationReviewFromTemplate(harness.template);
            return qualificationReviewResponse(
                qualificationReviewReport(review),
                requests,
                undefined,
                tierUsage,
            );
        },
    });
    // The harness defaults reasoning to off; gpt-5.6-luna does not offer an off level.
    await runDiagnosticReviewStage(harness, "high");
    expect(requests).toBeGreaterThanOrEqual(3);
    const attempts = await harness.t.run((ctx) =>
        ctx.db
            .query("qualificationAnalysisAttempts")
            .withIndex("by_lot_and_attempt", (q) =>
                q.eq("lotId", harness.lotId),
            )
            .collect(),
    );
    expect(attempts).toHaveLength(requests);
    // Tier rate above 272k input: 300000*$0.40/1M + 100*$1.80/1M = $0.12018.
    // Base rates would charge only about $0.06012, so this range proves the tier applied.
    for (const attempt of attempts) {
        expect(attempt.status).toBe("settled");
        expect(attempt.receipt?.accounting).toBe("api_cost");
        expect(attempt.receipt?.costBasis).toBe("sdk_estimate");
        expect(attempt.receipt?.costMicros).toBeGreaterThan(120000);
        expect(attempt.receipt?.costMicros).toBeLessThanOrEqual(120181);
        expect(attempt.costMicros).toBe(attempt.receipt?.costMicros);
    }
    const lot = await harness.t.run((ctx) => ctx.db.get(harness.lotId));
    expect(lot?.analysisAllocated?.requests).toBe(requests);
    expect(lot?.analysisAllocated?.costMicros).toBe(
        attempts.reduce(
            (sum, attempt) => sum + (attempt.receipt?.costMicros ?? 0),
            0,
        ),
    );
}, 60000);

test("pricing serviceTier is required only for OpenAI Responses snapshots", () => {
    const analysis = qualificationReviewShapeAnalysis({
        model: "deepseek-v4-pro",
        api: "openai-completions",
        contextWindow: 1000000,
        maxTokens: 384000,
        cost: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0 },
    });
    expect(analysisMandateSchema.safeParse(analysis).success).toBe(true);
    expect(
        analysisMandateSchema.safeParse({
            ...analysis,
            pricing: { ...analysis.pricing, serviceTier: "default" },
        }).success,
    ).toBe(false);
    const openai = qualificationReviewApiAnalysis();
    expect(analysisMandateSchema.safeParse(openai).success).toBe(true);
    const { serviceTier: _dropped, ...withoutTier } = openai.pricing;
    expect(
        analysisMandateSchema.safeParse({
            ...openai,
            pricing: withoutTier,
        }).success,
    ).toBe(false);
});

type CompletedDefaultAnalysis = {
    routes?: unknown;
    pricing?: Record<string, unknown> & { verifiedAt?: number };
    [key: string]: unknown;
};

async function completeWithoutRoutes(
    analysis: Record<string, unknown>,
    runtime: Awaited<ReturnType<typeof qualificationReviewDefaultModelRuntime>>,
) {
    const { completeDefaultReviewerAnalysis } = await import(
        "@evaluations/workbench-browser/campaign-review"
    );
    return (await completeDefaultReviewerAnalysis(
        analysis,
        runtime,
    )) as CompletedDefaultAnalysis;
}

const routelessApiAnalysis = () => ({
    scope: "evidence_review",
    accounting: "api_cost",
    perLot: { requests: 4, costMicros: 4000000 },
    total: { requests: 4, costMicros: 4000000 },
    timeoutMs: 10000,
});

async function withDefaultModelUnset(run: () => Promise<void>) {
    const previous = process.env.WORKBENCH_REVIEW_MODEL;
    delete process.env.WORKBENCH_REVIEW_MODEL;
    try {
        await run();
    } finally {
        if (previous === undefined) delete process.env.WORKBENCH_REVIEW_MODEL;
        else process.env.WORKBENCH_REVIEW_MODEL = previous;
    }
}

test("preparation defaults the reviewer route and derives pricing from Pi when routes are omitted", async () => {
    await withDefaultModelUnset(async () => {
        const runtime = await qualificationReviewDefaultModelRuntime();
        const before = Date.now();
        const completed = await completeWithoutRoutes(
            routelessApiAnalysis(),
            runtime,
        );
        expect(completed.routes).toEqual([
            { provider: "opencode-go", model: "hy4-flash" },
        ]);
        expect(completed.pricing).toMatchObject({
            provider: "opencode-go",
            model: "hy4-flash",
            api: "openai-completions",
            contextWindow: 1000000,
            maxTokens: 128000,
            pricingSource: "pi_runtime",
        });
        expect(completed.pricing?.cost).toMatchObject({
            input: 0.2,
            output: 1.2,
        });
        expect((completed.pricing?.cost as { tiers?: unknown })?.tiers).toEqual(
            [expect.objectContaining({ inputTokensAbove: 272000 })],
        );
        expect(completed.pricing?.sourceUrl).toBeUndefined();
        expect(completed.pricing?.verifiedAt).toBeGreaterThanOrEqual(before);
        expect(analysisMandateSchema.safeParse(completed).success).toBe(true);
    });
});

test("preparation resolves the default reviewer route from WORKBENCH_REVIEW_MODEL in the process environment", async () => {
    vi.stubEnv("WORKBENCH_REVIEW_MODEL", "opencode-go/gpt-5.6-luna");
    const runtime = await qualificationReviewDefaultModelRuntime();
    const completed = await completeWithoutRoutes(
        routelessApiAnalysis(),
        runtime,
    );
    expect(completed.routes).toEqual([
        { provider: "opencode-go", model: "gpt-5.6-luna" },
    ]);
    expect(completed.pricing).toMatchObject({
        provider: "opencode-go",
        model: "gpt-5.6-luna",
        pricingSource: "pi_runtime",
    });
    expect(completed.pricing?.sourceUrl).toBeUndefined();
    expect(analysisMandateSchema.safeParse(completed).success).toBe(true);
});

test("preparation refuses a malformed WORKBENCH_REVIEW_MODEL instead of falling back", async () => {
    vi.stubEnv("WORKBENCH_REVIEW_MODEL", "hy4-flash");
    const runtime = await qualificationReviewDefaultModelRuntime();
    await expect(
        completeWithoutRoutes(routelessApiAnalysis(), runtime),
    ).rejects.toThrow(/WORKBENCH_REVIEW_MODEL.*provider\/model/);
});

test("preparation leaves an explicit reviewer route and pricing unchanged", async () => {
    const analysis = qualificationReviewOpenCodeGoAnalysis();
    const runtime = await qualificationReviewDefaultModelRuntime();
    const completed = await completeWithoutRoutes(analysis, runtime);
    expect(completed.routes).toEqual(analysis.routes);
    expect(completed.pricing).toEqual(analysis.pricing);
});

test("preparation refuses a default route incompatible with native_subscription accounting", async () => {
    await withDefaultModelUnset(async () => {
        const runtime = await qualificationReviewDefaultModelRuntime();
        const analysis = {
            ...routelessApiAnalysis(),
            accounting: "native_subscription",
            perLot: { requests: 2 },
            total: { requests: 2 },
        };
        await expect(completeWithoutRoutes(analysis, runtime)).rejects.toThrow(
            /incompatible.*native_subscription/,
        );
    });
});

test("preparation refuses a default reviewer model unknown to Pi", async () => {
    vi.stubEnv("WORKBENCH_REVIEW_MODEL", "opencode-go/no-such-model");
    const runtime = await qualificationReviewDefaultModelRuntime();
    await expect(
        completeWithoutRoutes(routelessApiAnalysis(), runtime),
    ).rejects.toThrow(/Reviewer model is unavailable/);
});

test("provider-reported cost is floored at the pinned-rate bound", () => {
    const pricing = analysisPricingSchema.parse(
        qualificationReviewApiAnalysis().pricing,
    );
    const charge = analysisUsageChargeMicros(pricing, {
        input: 800,
        output: 100,
        cacheRead: 200,
        cacheWrite: 0,
        costUsd: 0.000001,
        costMicros: 1,
        costBasis: "provider_reported",
        pricingHash: "a".repeat(64),
        observationHash: "b".repeat(64),
    });
    // Bound at pinned rates: 800*0.15 + 100*0.6 + 200*0.075 = 195 micros.
    expect(charge).toBe(195);
});

test("preparation never installs Pi ambient-auth markers as runtime API keys", async () => {
    const { prepareCampaignReviewer } = await import(
        "@evaluations/workbench-browser/campaign-review"
    );
    const runtime = await bareModelRuntime();
    vi.stubEnv("AWS_PROFILE", "synthetic-profile");
    const manifest = campaignManifestSchema.parse({
        ...configurableCampaign(),
        version: 3,
        mode: "deterministic",
        batteryHash: "a".repeat(64),
        perLot: emptyCampaignLimits(),
        total: emptyCampaignLimits(),
        analysis: {
            scope: "evidence_review",
            accounting: "api_cost",
            settlementPolicy: "verified_usage_v1",
            routes: [
                {
                    provider: "amazon-bedrock",
                    model: "amazon.nova-2-lite-v1:0",
                },
            ],
            perLot: { requests: 2, costMicros: 2000000 },
            total: { requests: 2, costMicros: 2000000 },
            maxRequestCostMicros: 1000000,
            timeoutMs: 10000,
            pricing: {
                provider: "amazon-bedrock",
                model: "amazon.nova-2-lite-v1:0",
                api: "bedrock-converse-stream",
                contextWindow: 1000000,
                maxTokens: 65535,
                cost: {
                    input: 0.33,
                    output: 2.75,
                    cacheRead: 0.0825,
                    cacheWrite: 0,
                },
                sourceUrl: "https://aws.amazon.com/bedrock/pricing/",
                verifiedAt: Date.now(),
            },
        },
    });
    assert(manifest.version === 3);
    await prepareCampaignReviewer(manifest, runtime);
    expect(runtime.getProviderAuthStatus("amazon-bedrock").source).not.toBe(
        "runtime",
    );
});

test("runner settles a non-default service_tier echo as unverified reservation", async () => {
    let requests = 0;
    const usage = {
        input_tokens: 100,
        output_tokens: 100,
        input_tokens_details: { cached_tokens: 20 },
    };
    const harness = await createDiagnosticReviewHarness({
        fetchImpl: async (_input, _init) => {
            void _input;
            void _init;
            requests++;
            const tool =
                requests === 1
                    ? undefined
                    : requests === 2
                      ? {
                            name: "write",
                            arguments: {
                                path: "automated-review-report.md",
                                content: "# Findings\n\nDraft findings.",
                            },
                        }
                      : null;
            const review = qualificationReviewFromTemplate(harness.template);
            const base = qualificationReviewResponse(
                requests >= 3
                    ? qualificationReviewReport(review)
                    : "# Findings\n\nDraft findings.",
                requests,
                tool as never,
                usage,
            );
            const body = (await base.text()).replace(
                '"output":',
                '"service_tier":"priority","output":',
            );
            return new Response(body, {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });
    await runDiagnosticReviewStage(harness, "off");
    expect(requests).toBeGreaterThanOrEqual(3);
    const attempts = await harness.t.run((ctx) =>
        ctx.db
            .query("qualificationAnalysisAttempts")
            .withIndex("by_lot_and_attempt", (q) =>
                q.eq("lotId", harness.lotId),
            )
            .collect(),
    );
    expect(attempts).toHaveLength(requests);
    for (const attempt of attempts) {
        expect(attempt.status).toBe("settled");
        expect(attempt.receipt?.costBasis).toBe("unverified_reservation");
        expect(attempt.receipt?.unverifiedReason).toBe("usage_unverified");
        expect(attempt.costMicros).toBe(100000);
    }
}, 60000);
