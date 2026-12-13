// qualification-campaign.test.mjs
import {
    acquireCampaignLock,
    analysisMandateSchema,
    assert,
    assessCampaignLot,
    campaignManifestSchema,
    campaignReviewTemplate,
    existsSync,
    join,
    makeManifest,
    mkdtempSync,
    qualificationReviewApiAnalysis,
    qualificationReviewCodexCredential,
    qualificationReviewReport,
    qualificationReviewResponse,
    qualificationReviewRuntime,
    readFileSync,
    runCampaign,
    sha256,
    sourcesBatterySchema,
    symlinkSync,
    test,
    tmpdir,
    unlinkSync,
    writeFileSync,
} from "./qualification-campaign-setup.mjs";

test("overflowing API pricing returns a validation refusal rather than throwing", () => {
    const analysis = qualificationReviewApiAnalysis();
    analysis.pricing.cost.output = Number.MAX_VALUE;
    assert.equal(analysisMandateSchema.safeParse(analysis).success, false);
});

test("subscription authority cannot carry implicit API pricing metadata", () => {
    const subscription = {
        scope: "evidence_review",
        accounting: "native_subscription",
        routes: [{ provider: "openai-codex", model: "gpt-6.1-sol" }],
        perLot: { requests: 2 },
        total: { requests: 2 },
        timeoutMs: 10000,
        pricing: qualificationReviewApiAnalysis().pricing,
    };
    assert.equal(analysisMandateSchema.safeParse(subscription).success, false);
});

test("native API authority funds full capacity including cache writes and pricing tiers", () => {
    for (const [model, quote] of [
        ["gpt-4o-mini", 29031],
        ["gpt-6.1-sol", 3280000],
    ]) {
        const analysis = qualificationReviewApiAnalysis(model);
        analysis.maxRequestCostMicros = quote;
        analysis.perLot.costMicros = analysis.total.costMicros = quote * 2;
        assert.equal(analysisMandateSchema.safeParse(analysis).success, true);
        assert.equal(
            analysisMandateSchema.safeParse({
                ...analysis,
                maxRequestCostMicros: quote - 1,
            }).success,
            false,
        );
    }
});

test("new analysis mandates require independent finite allowances and leave old mandates unchanged", () => {
    const base = makeManifest();
    const mandate = {
        ...base,
        version: 3,
        configurations: [
            {
                id: "main",
                purpose: "quality",
                models: {
                    workbench: { model: "fixture", reasoning: "recommended" },
                },
            },
        ],
        scenarios: [
            {
                id: "initial-framing",
                company: {
                    cik: "1",
                    name: "Fixture",
                    ticker: "FIX",
                    websiteUrl: "https://example.com",
                },
                framing: {
                    scope: "Fixture",
                    questions: [
                        {
                            id: "position",
                            text: "What changed?",
                            shortLabel: "Position",
                            rationale: "Review the evidence.",
                        },
                    ],
                },
                steps: [{ id: "save", action: "save_framing" }],
            },
        ],
        analysis: {
            scope: "evidence_review",
            routes: [{ provider: "openai", model: "fixture" }],
            perLot: { requests: 2, costMicros: 200000 },
            total: { requests: 4, costMicros: 400000 },
            maxInputTokens: 1000,
            maxOutputTokens: 100,
            timeoutMs: 10000,
        },
    };
    delete mandate.models;
    assert.equal(campaignManifestSchema.safeParse(mandate).success, true);
    assert.equal(
        campaignManifestSchema.safeParse({
            ...mandate,
            analysis: {
                ...mandate.analysis,
                routes: [{ provider: "openai-codex", model: "fixture-codex" }],
            },
        }).success,
        true,
        "Pi OpenAI subscription identity must remain explicit",
    );
    assert.equal(
        campaignManifestSchema.safeParse({
            ...mandate,
            analysis: {
                ...mandate.analysis,
                total: { requests: 1, costMicros: 400000 },
            },
        }).success,
        false,
    );
    assert.equal(campaignManifestSchema.safeParse(base).success, true);
    assert.equal(
        campaignManifestSchema.safeParse({
            ...base,
            analysis: mandate.analysis,
        }).success,
        false,
    );
});

test("native review mandates use SDK capacity without a required input proxy while API bounds remain explicit", () => {
    const native = {
        scope: "evidence_review",
        accounting: "native_subscription",
        routes: [{ provider: "openai-codex", model: "fixture" }],
        perLot: { requests: 4 },
        total: { requests: 4 },
        timeoutMs: 10000,
    };
    assert.deepEqual(analysisMandateSchema.parse(native), native);
    assert.equal(
        analysisMandateSchema.parse({ ...native, maxInputTokens: 512 })
            .maxInputTokens,
        512,
    );
    const api = {
        ...native,
        accounting: undefined,
        routes: [{ provider: "openai", model: "fixture" }],
        perLot: { requests: 4, costMicros: 1000 },
        total: { requests: 4, costMicros: 1000 },
        maxOutputTokens: 100,
    };
    assert.equal(analysisMandateSchema.safeParse(api).success, false);
    assert.equal(
        analysisMandateSchema.safeParse({ ...api, maxInputTokens: 1000 })
            .success,
        true,
    );
});

test("a campaign cannot silently default its spending allowance or expiration", () => {
    assert.equal(
        campaignManifestSchema.safeParse({ objective: "Qualify Sources" })
            .success,
        false,
    );
});

test("prepare retains a reviewable mandate without authorizing a lot or contacting a service", async () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-test-"));
    const input = join(root, "input.json");
    writeFileSync(input, JSON.stringify(makeManifest()));
    await runCampaign("prepare", root, { manifest: input });
    const retained = JSON.parse(
        readFileSync(join(root, "campaign.json"), "utf8"),
    );
    assert.equal(retained.manifest.key, "prepared");
    assert.equal(retained.campaignId, undefined);
    assert.equal(existsSync(join(root, "lots")), false);
});

for (const fault of [
    "retained",
    "retained-assessment-failure",
    "retained-assessment-missing-archive-failure",
    "retained-assessment-corrupt-archive-failure",
    "retained-close-assessment-retry",
    "retained-reconcile-only",
    "retained-archive-failure",
    "retained-archive-and-diagnostic-failure",
    "none",
    "settlement",
    "settlement-expired",
    "settlement-unsupported",
    "settlement-expired-subscription",
    "settlement-expired-no-auth",
    "settlement-expired-tampered",
    "unknown-expired",
    "legacy-reasoning",
    "settlement-revision",
    "unknown",
    "denied",
    "503",
    "assess-ack",
    "report-ack-status",
    "report-ack-close",
    "unqualified",
    "tampered",
    "foreign-candidate",
    "auth-key",
    "auth-oauth",
    "auth-missing",
    "auth-codex",
    "auth-codex-reasoning",
    "auth-codex-legacy-reasoning",
    "auth-subscription",
    "auth-subscription-key",
    "isolated-lock",
    "invalid-verdict",
])
    test(`campaign command review handles ${fault}`, async () => {
        const retained = fault.startsWith("retained");
        const subscription =
            fault.startsWith("auth-subscription") ||
            fault === "settlement-expired-subscription";
        const codex = fault.startsWith("auth-codex") || subscription;
        const nativeAuth = fault.startsWith("auth-") || subscription;
        process.env.WORKBENCH_REVIEW_REASONING = codex
            ? fault === "auth-codex-reasoning"
                ? "high"
                : "low"
            : "off";
        const { mock } = await import("node:test");
        const { mkdirSync } = await import("node:fs");
        const { ConvexHttpClient } = await import("convex/browser");
        const { getFunctionName } = await import("convex/server");
        const { runCampaignReviewStage, retainCampaignReviewReport } =
            await import(
                "../../../scripts/evaluations/workbench-browser/campaign.ts"
            );
        const base = makeManifest();
        const models = base.configurations[0].models;
        const { configurations: _c, scenarios: _s, ...shared } = base;
        const manifest = campaignManifestSchema.parse({
            ...shared,
            version: 3,
            executionSurface: "backend",
            configurations: [{ id: "main", purpose: "quality", models }],
            scenarios: [
                {
                    id: "initial-framing",
                    company: {
                        cik: "1",
                        name: "Fixture",
                        ticker: "FIX",
                        websiteUrl: "https://example.com",
                    },
                    framing: {
                        scope: "Fixture",
                        questions: [
                            {
                                id: "position",
                                text: "What changed?",
                                shortLabel: "Position",
                                rationale: "Review the evidence.",
                            },
                        ],
                    },
                    steps: [{ id: "save", action: "save_framing" }],
                },
            ],
            analysis: {
                scope: "evidence_review",
                routes: [
                    {
                        provider: codex ? "openai-codex" : "openai",
                        model: codex ? "gpt-6.1-sol" : "gpt-4o-mini",
                    },
                ],
                ...(subscription
                    ? {
                          accounting: "native_subscription",
                          perLot: { requests: 3 },
                          total: { requests: 6 },
                      }
                    : {
                          maxRequestCostMicros: 100000,
                          perLot: { requests: 3, costMicros: 300000 },
                          total: { requests: 6, costMicros: 600000 },
                          maxOutputTokens: 1000,
                      }),
                maxInputTokens: 32000,
                timeoutMs: 10000,
            },
        });
        const root = mkdtempSync(join(tmpdir(), "campaign-command-recovery-"));
        const lotRoot = join(root, "lots", "lot-1");
        mkdirSync(lotRoot, { recursive: true });
        writeFileSync(
            join(root, "campaign.json"),
            JSON.stringify({
                manifest,
                fingerprints: {},
                campaignId: "campaign-fixture",
            }),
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
        writeFileSync(join(lotRoot, "published.json"), "retained evidence");
        const review = campaignReviewTemplate(lotRoot);
        review.cases[0].finding =
            "The saved framing matches the captured evidence.";
        review.cases[0].checks["proposed-framing-is-saved"] =
            fault === "invalid-verdict" ? "pass" : "passed";
        review.cases[0].evidence = ["published.json"];
        writeFileSync(
            join(lotRoot, "review-template.json"),
            JSON.stringify(campaignReviewTemplate(lotRoot)),
        );
        if (retained) {
            retainCampaignReviewReport(
                lotRoot,
                review,
                qualificationReviewReport(review),
                1,
            );
            await runCampaignReviewStage({
                root: lotRoot,
                evidenceHash: review.evidenceHash,
                reconciled: false,
                review: async () => ({ status: "completed", review }),
                assess: async () => assert.fail("not reconciled"),
            });
        }
        if (fault === "retained-reconcile-only") {
            writeFileSync(join(root, "cleanup.json"), '{"completed":true}');
            writeFileSync(
                join(lotRoot, "campaign-result.json"),
                JSON.stringify({
                    completed: true,
                    cleanupCompleted: true,
                    cleanupObservation: "observations/after-cleanup",
                }),
            );
        }
        const frozen = readFileSync(
            join(lotRoot, "campaign-result.json"),
            "utf8",
        );
        const lot = {
            candidateHash:
                fault === "foreign-candidate" ? "c".repeat(64) : "b".repeat(64),
            _id: "lot-fixture",
            key: "lot-1",
            status: fault === "retained-reconcile-only" ? "closing" : "review",
            createdAt: 1,
        };
        const snapshot = {
            campaign: {
                _id: "campaign-fixture",
                manifest,
                activeLotId: lot._id,
            },
            lots: [lot],
            continueCursor: null,
            coverage: [],
        };
        const client = new ConvexHttpClient("http://127.0.0.1:3210");
        const operations = [];
        let interrupted = false;
        const settled = new Map();
        const reserved = new Map();
        let allocation = { requests: 0, costMicros: 0 };
        mock.method(client, "query", async (reference, args) => {
            if (
                getFunctionName(reference) ===
                "qualificationCampaigns:inspectAnalysisAttempt"
            )
                return reserved.get(args.attemptKey) ?? null;
            assert.equal(
                getFunctionName(reference),
                "qualificationCampaigns:inspect",
            );
            if (fault === "isolated-lock") {
                let excluded = false;
                try {
                    const release = await acquireCampaignLock(
                        join(root, "fixture.lock"),
                    );
                    await release();
                } catch (error) {
                    assert.match(
                        error.message,
                        /Another qualification is active/,
                    );
                    excluded = true;
                }
                assert.equal(
                    excluded,
                    true,
                    "The deployment lock must cover query and assessment effects",
                );
            }
            return snapshot;
        });
        mock.method(client, "mutation", async (reference, args) => {
            const name = getFunctionName(reference);
            operations.push(name);
            assert.ok(
                [
                    "qualificationCampaigns:close",
                    "qualificationCampaigns:reconcile",
                    "qualificationCampaigns:assess",
                    "qualificationCampaigns:reserveAnalysis",
                    "qualificationCampaigns:recordAnalysisFailure",
                    "qualificationCampaigns:settleAnalysis",
                ].includes(name),
            );
            if (name.endsWith(":reserveAnalysis")) {
                assert.equal(args.evidenceHash, review.evidenceHash);
                assert.equal(
                    args.reservationMicros,
                    subscription ? undefined : 100000,
                );
                if (fault === "denied")
                    throw new Error("Analysis allowance exhausted");
                reserved.set(args.attemptKey, { status: "reserved" });
                allocation = {
                    requests: allocation.requests + 1,
                    costMicros:
                        allocation.costMicros + (args.reservationMicros ?? 0),
                };
            }
            if (name.endsWith(":recordAnalysisFailure")) {
                assert.equal(reserved.get(args.attemptKey)?.status, "reserved");
                reserved.set(args.attemptKey, {
                    status: "failed_reserved",
                    failureDiagnostic: args.failureDiagnostic,
                });
            }
            if (name.endsWith(":settleAnalysis") && subscription) {
                assert.equal(args.costMicros, undefined);
                assert.equal(args.receipt.accounting, "native_subscription");
                assert.equal(args.receipt.input, 100);
                assert.equal(args.receipt.output, 100);
                assert.equal(args.receipt.costMicros, undefined);
            }
            if (
                name.endsWith(":settleAnalysis") &&
                ((fault.startsWith("settlement-") &&
                    fault !== "settlement-revision") ||
                    ["settlement", "tampered"].includes(fault) ||
                    fault.endsWith("reasoning") ||
                    (fault === "settlement-revision" &&
                        args.attemptKey.endsWith("-2"))) &&
                !interrupted
            ) {
                interrupted = true;
                throw new Error("settlement acknowledgement lost");
            }
            if (name.endsWith(":settleAnalysis")) {
                if (settled.has(args.attemptKey))
                    assert.deepEqual(settled.get(args.attemptKey), args);
                else settled.set(args.attemptKey, structuredClone(args));
            }
            if (
                fault === "retained-reconcile-only" &&
                name.endsWith(":reconcile")
            ) {
                assert.deepEqual(args, {
                    lotId: lot._id,
                    cleanupCompleted: true,
                });
                if (!interrupted) {
                    interrupted = true;
                    return { reconciled: false };
                }
                lot.status = "review";
                return { reconciled: true };
            }
            if (name.endsWith(":assess")) {
                if (fault.includes("assessment-") && !interrupted) {
                    interrupted = true;
                    throw new Error("fetch failed secret-token", {
                        cause: Object.assign(
                            new Error("private endpoint secret-token"),
                            { code: "ECONNRESET" },
                        ),
                    });
                }
                assert.equal(args.verdict, "passed");
                lot.status = "finished";
                snapshot.campaign.activeLotId = undefined;
                if (fault === "assess-ack" && !interrupted) {
                    interrupted = true;
                    throw new Error("assessment acknowledgement lost");
                }
            }
            return null;
        });
        let archives = 0;
        let lastArchive;
        let dispatches = 0;
        let mockFailure;
        const boundaries = {
            lock: () => acquireCampaignLock(join(root, "fixture.lock")),
            modelRuntime: nativeAuth
                ? undefined
                : await qualificationReviewRuntime(),
            connect: async () => ({
                client,
                origins: {
                    convex: "http://127.0.0.1:3210",
                    site: "http://127.0.0.1:3211",
                },
            }),
            archive: (_root, name) => {
                archives++;
                if (
                    (fault === "retained-archive-failure" && archives === 1) ||
                    (fault === "retained-archive-and-diagnostic-failure" &&
                        archives <= 2)
                )
                    throw Object.assign(
                        new Error(
                            name.endsWith("-diagnostic")
                                ? "secondary diagnostic secret-token"
                                : "private archive path secret-token",
                        ),
                        {
                            code: name.endsWith("-diagnostic")
                                ? "EACCES"
                                : "ENOSPC",
                        },
                    );
                const directory = join(
                    root,
                    "archives",
                    `verified-${archives}`,
                );
                mkdirSync(directory, { recursive: true });
                const archive = join(root, `archive-${archives}.tar.gz`);
                const record = join(directory, "record.json");
                const bytes = "verified archive fixture";
                writeFileSync(archive, bytes);
                writeFileSync(
                    record,
                    JSON.stringify({
                        verification: "restored_and_verified",
                        archive: {
                            path: archive,
                            bytes: Buffer.byteLength(bytes),
                            sha256: sha256(bytes),
                        },
                    }),
                );
                lastArchive = archive;
                return { status: "verified", archive, record };
            },
            reviewTransport: {
                kind: "mock-openai",
                fetch: async (url, init) => {
                    try {
                        dispatches++;
                        if (fault === "auth-key") {
                            assert.equal(
                                url,
                                "https://pi-auth-fixture.invalid/v1/responses",
                            );
                            assert.equal(
                                sha256(
                                    new Headers(init.headers).get(
                                        "authorization",
                                    ),
                                ),
                                sha256("Bearer sk-synthetic-native-pi-key"),
                            );
                        }
                        if (fault === "unknown" || fault === "unknown-expired")
                            throw new Error("connection lost after dispatch");
                        if (fault === "503")
                            return new Response("unavailable", { status: 503 });
                        const { qualificationReviewPayload } = await import(
                            "../setup/qualification-review.ts"
                        );
                        const body = await qualificationReviewPayload(init);
                        assert.equal(
                            body.model,
                            codex ? "gpt-6.1-sol" : "gpt-4o-mini",
                        );
                        const pin = JSON.parse(
                            readFileSync(
                                join(lotRoot, "automated-review-mission.json"),
                                "utf8",
                            ),
                        );
                        assert.equal(
                            body.max_output_tokens,
                            subscription ? pin.model.maxTokens : 1000,
                        );
                        if (codex)
                            assert.equal(
                                body.reasoning.effort,
                                fault === "auth-codex-reasoning"
                                    ? "high"
                                    : "low",
                            );
                        assert.match(
                            JSON.stringify(body),
                            /1-based UTF-8 byte position/,
                        );
                        if (dispatches === 2)
                            assert.match(
                                JSON.stringify(body.input),
                                /retained evidence/,
                            );
                        return qualificationReviewResponse(
                            qualificationReviewReport(review),
                            dispatches,
                        );
                    } catch (error) {
                        mockFailure = error.message;
                        throw error;
                    }
                },
            },
        };
        const exitCode = process.exitCode;
        const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
        const previousApiKey = process.env.OPENAI_API_KEY;
        let nativeFetchMock;
        try {
            if (nativeAuth) {
                const agentDir = mkdtempSync(join(tmpdir(), "pi-native-auth-"));
                process.env.PI_CODING_AGENT_DIR = agentDir;
                delete process.env.OPENAI_API_KEY;
                const credential =
                    (codex && fault !== "auth-subscription-key") ||
                    fault === "auth-oauth"
                        ? codex
                            ? qualificationReviewCodexCredential()
                            : {
                                  type: "oauth",
                                  access: "synthetic-oauth-access",
                                  refresh: "synthetic-oauth-refresh",
                                  expires: Date.now() + 600000,
                              }
                        : {
                              type: "api_key",
                              key: "sk-synthetic-native-pi-key",
                          };
                writeFileSync(
                    join(agentDir, "auth.json"),
                    JSON.stringify(
                        fault === "auth-missing"
                            ? {}
                            : {
                                  [codex ? "openai-codex" : "openai"]:
                                      credential,
                              },
                    ),
                );
                writeFileSync(
                    join(agentDir, "models.json"),
                    JSON.stringify({
                        providers: {
                            openai: {
                                baseUrl: "https://pi-auth-fixture.invalid/v1",
                            },
                        },
                    }),
                );
            }
            if (subscription) {
                nativeFetchMock = mock.method(
                    globalThis,
                    "fetch",
                    boundaries.reviewTransport.fetch,
                );
                boundaries.reviewTransport = undefined;
            }
            if (["unqualified", "auth-oauth", "auth-missing"].includes(fault))
                boundaries.reviewTransport = undefined;
            const run = () =>
                runCampaign(
                    "run",
                    root,
                    {},
                    async () => assert.fail("no scenario replay"),
                    boundaries,
                );
            if (
                [
                    "retained-close-assessment-retry",
                    "retained-reconcile-only",
                ].includes(fault)
            ) {
                const close = () =>
                    runCampaign(
                        "close",
                        root,
                        {},
                        async () => assert.fail("no scenario replay"),
                        boundaries,
                    );
                if (fault === "retained-reconcile-only") {
                    await close();
                    assert.equal(process.exitCode, 2);
                    assert.deepEqual(operations, [
                        "qualificationCampaigns:reconcile",
                    ]);
                    assert.equal(
                        existsSync(join(lotRoot, "reconciliation.json")),
                        false,
                    );
                    assert.equal(
                        readFileSync(join(root, "cleanup.json"), "utf8"),
                        '{"completed":true}',
                    );
                }
                await close();
                assert.equal(lot.status, "finished");
                assert.equal(dispatches, 0);
                assert.equal(archives, 1);
                assert.deepEqual(
                    operations,
                    fault === "retained-reconcile-only"
                        ? [
                              "qualificationCampaigns:reconcile",
                              "qualificationCampaigns:reconcile",
                              "qualificationCampaigns:assess",
                              "qualificationCampaigns:close",
                          ]
                        : [
                              "qualificationCampaigns:assess",
                              "qualificationCampaigns:assess",
                              "qualificationCampaigns:close",
                          ],
                );
                return;
            }
            if (fault.startsWith("retained-") && fault.endsWith("failure")) {
                await assert.rejects(
                    run(),
                    fault.startsWith("retained-archive")
                        ? /private archive path/
                        : /fetch failed/,
                );
                const { readdirSync } = await import("node:fs");
                const files = readdirSync(lotRoot).filter((name) =>
                    name.startsWith("campaign-diagnostic-"),
                );
                assert.equal(
                    files.length,
                    1,
                    "native failure must retain its diagnostic",
                );
                const record = JSON.parse(
                    readFileSync(join(lotRoot, files[0]), "utf8"),
                );
                assert.deepEqual(record.diagnostics[0], {
                    step: fault.startsWith("retained-archive")
                        ? "archive-assessment"
                        : "submit-assessment",
                    category: "operation_failed",
                    code: fault.startsWith("retained-archive")
                        ? "ENOSPC"
                        : "ECONNRESET",
                });
                if (fault === "retained-archive-and-diagnostic-failure")
                    assert.deepEqual(record.diagnostics[1], {
                        step: "archive-diagnostic",
                        category: "operation_failed",
                        code: "EACCES",
                    });
                assert.equal(
                    JSON.stringify(record).includes("secret-token"),
                    false,
                );
                assert.equal(lot.status, "review");
                assert.equal(
                    existsSync(
                        join(lotRoot, "automated-review-assessment.json"),
                    ),
                    false,
                );
                assert.equal(dispatches, 0);
                const failureBytes = readFileSync(
                    join(lotRoot, files[0]),
                    "utf8",
                );
                if (fault === "retained-assessment-missing-archive-failure") {
                    const { unlinkSync } = await import("node:fs");
                    unlinkSync(lastArchive);
                } else if (
                    fault === "retained-assessment-corrupt-archive-failure"
                ) {
                    writeFileSync(
                        lastArchive,
                        Buffer.alloc(readFileSync(lastArchive).length),
                    );
                }
                await run();
                if (
                    fault.includes("-archive-failure") &&
                    fault.startsWith("retained-assessment")
                )
                    assert.equal(
                        archives,
                        2,
                        "recovery recreates an unavailable or corrupt archive",
                    );
                assert.equal(lot.status, "finished");
                assert.equal(
                    existsSync(
                        join(lotRoot, "automated-review-assessment.json"),
                    ),
                    true,
                );
                assert.equal(
                    readFileSync(join(lotRoot, files[0]), "utf8"),
                    failureBytes,
                );
                assert.equal(
                    dispatches,
                    0,
                    "recovery must reuse the completed reviewer result",
                );
                return;
            }
            if (fault === "foreign-candidate") {
                await assert.rejects(run(), /candidate/i);
                assert.equal(dispatches, 0);
                assert.equal(operations.length, 0);
                return;
            }
            if (fault === "assess-ack")
                await assert.rejects(run(), /acknowledgement lost/);
            else {
                const stdout =
                    fault === "report-ack-status"
                        ? mock.method(console, "log", () => {})
                        : undefined;
                try {
                    await run();
                    if (stdout) {
                        assert.equal(process.exitCode, 0);
                        assert.ok(
                            stdout.mock.calls.some(
                                ({ arguments: [value] }) =>
                                    typeof value === "string" &&
                                    JSON.parse(value).status === "assessed",
                            ),
                        );
                    }
                } finally {
                    stdout?.mock.restore();
                }
            }
            if (
                [
                    "settlement-expired",
                    "settlement-unsupported",
                    "settlement-expired-subscription",
                    "settlement-expired-no-auth",
                    "settlement-expired-tampered",
                    "unknown-expired",
                ].includes(fault)
            ) {
                assert.equal(dispatches, 1);
                assert.equal(
                    settled.size,
                    0,
                    "settlement failed before backend commit",
                );
                const pinPath = join(lotRoot, "automated-review-mission.json");
                if (fault === "settlement-unsupported") {
                    const pin = JSON.parse(readFileSync(pinPath, "utf8"));
                    pin.resourcePolicy = "unsupported";
                    writeFileSync(pinPath, JSON.stringify(pin));
                }
                if (fault === "settlement-expired-tampered") {
                    const { readdirSync } = await import("node:fs");
                    const name = readdirSync(lotRoot).find((name) =>
                        name.startsWith("automated-review-response-"),
                    );
                    const path = join(lotRoot, name);
                    const record = JSON.parse(readFileSync(path, "utf8"));
                    record.body += "changed";
                    writeFileSync(path, JSON.stringify(record));
                }
                const pinBytes = readFileSync(pinPath, "utf8");
                const deadline = JSON.parse(pinBytes).deadlineAt;
                const before = structuredClone(allocation);
                if (fault === "settlement-expired-no-auth")
                    mock.method(
                        boundaries.modelRuntime,
                        "checkAuth",
                        async () => undefined,
                    );
                const realNow = Date.now;
                Date.now = () => deadline + 1;
                try {
                    if (fault === "settlement-expired-tampered")
                        await assert.rejects(
                            run(),
                            /Retained analysis observation changed/,
                        );
                    else {
                        await run();
                        await run();
                    }
                } finally {
                    Date.now = realNow;
                }
                const recoverable = ![
                    "unknown-expired",
                    "settlement-expired-tampered",
                ].includes(fault);
                assert.equal(
                    settled.size,
                    recoverable ? 1 : 0,
                    "only known unchanged receipts can reconcile after expiry",
                );
                assert.equal(
                    dispatches,
                    1,
                    "accounting recovery must not invoke inference",
                );
                assert.deepEqual(allocation, before);
                assert.equal(readFileSync(pinPath, "utf8"), pinBytes);
                assert.equal(
                    readFileSync(join(lotRoot, "campaign-result.json"), "utf8"),
                    frozen,
                );
                assert.equal(lot.status, "review");
                assert.equal(
                    operations.filter((name) =>
                        name.endsWith(":settleAnalysis"),
                    ).length,
                    recoverable ? 2 : fault === "unknown-expired" ? 0 : 1,
                );
                assert.equal(
                    operations.filter((name) => name.endsWith(":assess"))
                        .length,
                    0,
                );
                if (fault !== "settlement-expired-tampered")
                    assert.equal(
                        JSON.parse(
                            readFileSync(
                                join(lotRoot, "automated-review-status.json"),
                                "utf8",
                            ),
                        ).reason,
                        fault === "settlement-unsupported"
                            ? "resource_policy_unsupported"
                            : fault === "settlement-expired-no-auth"
                              ? "provider_login_required"
                              : "execution_deadline",
                    );
                return;
            }
            if (fault.startsWith("report-ack-")) {
                const reportPath = join(
                    lotRoot,
                    "automated-review-report.json",
                );
                const stale = JSON.parse(readFileSync(reportPath, "utf8"));
                assert.equal(stale.assessment, "assessed");
                assert.equal(
                    existsSync(
                        join(lotRoot, "automated-review-assessment.json"),
                    ),
                    true,
                );
                stale.assessment = "pending";
                delete stale.verdict;
                writeFileSync(reportPath, JSON.stringify(stale));
                const action = fault.endsWith("status") ? "status" : "close";
                await runCampaign(
                    action,
                    root,
                    {},
                    async () => assert.fail("no scenario replay"),
                    boundaries,
                );
                const restored = JSON.parse(readFileSync(reportPath, "utf8"));
                assert.equal(
                    restored.assessment,
                    "assessed",
                    "Acknowledged assessment must repair its report projection",
                );
                assert.equal(restored.verdict, "passed");
                if (action === "status") {
                    const status = JSON.parse(
                        readFileSync(join(root, "status.json"), "utf8"),
                    );
                    assert.equal(
                        status.diagnosticReports[0].assessment,
                        "assessed",
                    );
                }
                assert.equal(dispatches, 2);
                assert.equal(
                    operations.filter((name) => name.endsWith(":assess"))
                        .length,
                    1,
                );
            }
            if (fault === "settlement-revision") {
                assert.equal(dispatches, 2);
                assert.equal(
                    existsSync(join(lotRoot, "automated-review-result.json")),
                    false,
                );
                assert.equal(
                    existsSync(join(lotRoot, "automated-review-report.md")),
                    true,
                );
                writeFileSync(
                    join(lotRoot, "reconciliation.json"),
                    JSON.stringify({ reconciled: true, cleanup: "completed" }),
                );
                const recovered = campaignReviewTemplate(lotRoot, {
                    recovery: true,
                });
                writeFileSync(
                    join(lotRoot, "review-template.json"),
                    JSON.stringify(recovered),
                );
                assert.notEqual(recovered.evidenceHash, review.evidenceHash);
                process.env.WORKBENCH_REVIEW_REASONING =
                    "invalid-after-interruption";
                await run();
                assert.equal(
                    JSON.parse(
                        readFileSync(
                            join(lotRoot, "automated-review-mission.json"),
                            "utf8",
                        ),
                    ).evidenceHash,
                    review.evidenceHash,
                );
                assert.equal(
                    JSON.parse(
                        readFileSync(
                            join(lotRoot, "review-template.json"),
                            "utf8",
                        ),
                    ).evidenceHash,
                    recovered.evidenceHash,
                );
            }
            if (fault === "tampered") {
                const { readdirSync } = await import("node:fs");
                const file = readdirSync(lotRoot).find((name) =>
                    name.startsWith("automated-review-response-"),
                );
                assert.ok(file);
                const path = join(lotRoot, file);
                const record = JSON.parse(readFileSync(path, "utf8"));
                record.body = record.body.replaceAll(
                    "published.json",
                    "campaign-result.json",
                );
                writeFileSync(path, JSON.stringify(record));
                await assert.rejects(
                    run(),
                    /Retained analysis observation changed/,
                );
                assert.equal(dispatches, 1);
                assert.equal(lot.status, "review");
                assert.equal(archives, 0);
                return;
            }
            if (fault === "invalid-verdict") {
                assert.equal(lot.status, "review");
                assert.equal(dispatches, 3);
                assert.equal(
                    archives,
                    1,
                    "Pending developer findings must be archived independently of assessment",
                );
                assert.equal(
                    existsSync(join(lotRoot, "automated-review-report.md")),
                    true,
                );
                assert.equal(
                    existsSync(
                        join(lotRoot, "automated-review-assessment.json"),
                    ),
                    false,
                );
                assert.equal(
                    JSON.parse(
                        readFileSync(
                            join(lotRoot, "automated-review-status.json"),
                            "utf8",
                        ),
                    ).reason,
                    "analysis_reservation_unavailable",
                );
                await run();
                assert.equal(
                    dispatches,
                    3,
                    "Recovery must reuse known responses",
                );
                assert.equal(
                    archives,
                    1,
                    "Unchanged diagnostic evidence must reuse its archive receipt",
                );
                return;
            }
            if (fault === "auth-subscription-key") {
                assert.equal(dispatches, 0);
                assert.equal(operations.length, 0);
                assert.equal(archives, 0);
                assert.equal(lot.status, "review");
                const status = JSON.parse(
                    readFileSync(
                        join(lotRoot, "automated-review-status.json"),
                        "utf8",
                    ),
                );
                assert.equal(status.reason, "provider_login_required");
                assert.match(status.message, /\/login openai-codex/);
                return;
            }
            if (fault === "auth-missing") {
                assert.equal(dispatches, 0);
                assert.equal(operations.length, 0);
                const status = JSON.parse(
                    readFileSync(
                        join(lotRoot, "automated-review-status.json"),
                        "utf8",
                    ),
                );
                assert.equal(status.reason, "provider_login_required");
                assert.match(status.message, /\/login openai/);
                assert.equal(
                    existsSync(join(lotRoot, "automated-review-auth.json")),
                    false,
                );
                return;
            }
            if (["unqualified", "auth-oauth"].includes(fault)) {
                assert.equal(dispatches, 0);
                assert.equal(archives, 0);
                assert.equal(lot.status, "review");
                assert.deepEqual(
                    JSON.parse(
                        readFileSync(
                            join(lotRoot, "automated-review-status.json"),
                            "utf8",
                        ),
                    ),
                    {
                        status: "pending",
                        reason: "live_transport_unqualified",
                        authentication:
                            fault === "auth-oauth" ? "oauth" : "api_key",
                    },
                );
                assert.equal(
                    existsSync(
                        join(
                            lotRoot,
                            `automated-review-evidence-${review.evidenceHash}`,
                        ),
                    ),
                    false,
                );
                return;
            }
            if (["unknown", "denied", "503"].includes(fault)) {
                assert.equal(lot.status, "review");
                await run();
                assert.equal(
                    dispatches,
                    fault === "denied" ? 0 : fault === "503" ? 3 : 1,
                );
                assert.equal(
                    operations.filter((name) =>
                        name.endsWith(":reserveAnalysis"),
                    ).length,
                    fault === "503" ? 3 : 1,
                );
                assert.equal(archives, 0);
                assert.deepEqual(
                    allocation,
                    fault === "denied"
                        ? { requests: 0, costMicros: 0 }
                        : fault === "503"
                          ? { requests: 3, costMicros: 300000 }
                          : { requests: 1, costMicros: 100000 },
                );
                assert.equal(
                    existsSync(
                        join(lotRoot, "automated-review-assessment.json"),
                    ),
                    false,
                );
                return;
            }
            if (
                ["settlement", "assess-ack"].includes(fault) ||
                fault.endsWith("reasoning")
            ) {
                const pinPath = join(lotRoot, "automated-review-mission.json");
                if (fault.endsWith("legacy-reasoning")) {
                    const pin = JSON.parse(readFileSync(pinPath, "utf8"));
                    delete pin.reasoning;
                    writeFileSync(pinPath, JSON.stringify(pin));
                }
                const originalPin = readFileSync(pinPath, "utf8");
                process.env.WORKBENCH_REVIEW_REASONING =
                    "invalid-after-interruption";
                await run();
                assert.equal(readFileSync(pinPath, "utf8"), originalPin);
                if (fault.endsWith("legacy-reasoning")) {
                    assert.equal(lot.status, "review");
                    assert.deepEqual(
                        JSON.parse(
                            readFileSync(
                                join(lotRoot, "automated-review-status.json"),
                                "utf8",
                            ),
                        ),
                        {
                            status: "pending",
                            reason: "reviewer_pin_incomplete",
                        },
                    );
                    assert.equal(dispatches, 1);
                    assert.equal(
                        operations.filter((name) =>
                            name.endsWith(":reserveAnalysis"),
                        ).length,
                        1,
                    );
                    assert.equal(
                        operations.filter((name) =>
                            name.endsWith(":settleAnalysis"),
                        ).length,
                        2,
                    );
                    assert.equal(settled.size, 1);
                    assert.equal(
                        operations.filter((name) => name.endsWith(":assess"))
                            .length,
                        0,
                    );
                    assert.deepEqual(allocation, {
                        requests: 1,
                        costMicros: subscription ? 0 : 100000,
                    });
                    assert.equal(
                        existsSync(
                            join(lotRoot, "automated-review-assessment.json"),
                        ),
                        false,
                    );
                    return;
                }
            }
            assert.equal(
                lot.status,
                "finished",
                JSON.stringify({
                    dispatches,
                    operations,
                    mockFailure,
                    status: existsSync(
                        join(lotRoot, "automated-review-status.json"),
                    )
                        ? readFileSync(
                              join(lotRoot, "automated-review-status.json"),
                              "utf8",
                          )
                        : null,
                }),
            );
            await runCampaign(
                "close",
                root,
                {},
                async () => assert.fail("no scenario replay"),
                boundaries,
            );
            assert.equal(
                operations.filter((name) => name.endsWith(":assess")).length,
                fault === "assess-ack" ? 2 : 1,
            );
            assert.equal(archives, fault === "settlement-revision" ? 2 : 1);
            assert.equal(dispatches, retained ? 0 : 2);
            if (!retained) {
                const journal = readFileSync(
                    join(lotRoot, "progress.jsonl"),
                    "utf8",
                )
                    .trim()
                    .split("\n")
                    .map(JSON.parse);
                assert.equal(
                    journal.filter(
                        (event) => event.event === "analysis_finished",
                    ).length,
                    2,
                );
                assert.equal(
                    operations.filter((name) =>
                        name.endsWith(":reserveAnalysis"),
                    ).length,
                    2,
                );
                assert.deepEqual(allocation, {
                    requests: 2,
                    costMicros: subscription ? 0 : 200000,
                });
            }
            assert.equal(
                readFileSync(join(lotRoot, "campaign-result.json"), "utf8"),
                frozen,
            );
        } finally {
            nativeFetchMock?.mock.restore();
            process.exitCode = exitCode;
            if (previousAgentDir === undefined)
                delete process.env.PI_CODING_AGENT_DIR;
            else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
            if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
            else process.env.OPENAI_API_KEY = previousApiKey;
        }
    });

test("automated review resumes an interrupted snapshot before dispatch", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/workbench-browser/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-partial-snapshot-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(
        join(root, "campaign-result.json"),
        JSON.stringify({ completed: true, cleanupCompleted: true }),
    );
    writeFileSync(join(root, "published.json"), "captured evidence");
    const review = campaignReviewTemplate(root);
    review.cases[0].finding = "The response matches captured evidence.";
    review.cases[0].evidence = ["published.json"];
    const snapshot = join(
        root,
        `automated-review-evidence-${review.evidenceHash}`,
    );
    const { mkdirSync } = await import("node:fs");
    mkdirSync(snapshot);
    writeFileSync(join(snapshot, "published.json"), "captured evidence");
    let calls = 0;
    const result = await runCampaignReviewStage({
        root,
        evidenceHash: review.evidenceHash,
        reconciled: false,
        review: async () => {
            calls++;
            return { status: "completed", review };
        },
        assess: async () => {},
    });
    assert.equal(result.status, "awaiting_reconciliation");
    assert.equal(calls, 1);
});

test("snapshot recovery never writes through a replaced destination directory", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/workbench-browser/campaign.ts"
    );
    const { mkdirSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "campaign-snapshot-link-"));
    const outside = mkdtempSync(join(tmpdir(), "campaign-snapshot-outside-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "published.json"), "captured evidence");
    const review = campaignReviewTemplate(root);
    const snapshot = join(
        root,
        `automated-review-evidence-${review.evidenceHash}`,
    );
    mkdirSync(snapshot);
    symlinkSync(outside, join(snapshot, "docs"));
    await assert.rejects(
        runCampaignReviewStage({
            root,
            evidenceHash: review.evidenceHash,
            reconciled: false,
            review: async () => {
                throw new Error("must not dispatch");
            },
            assess: async () => {},
        }),
        /symlink|ELOOP|ENOTDIR/i,
    );
    assert.equal(existsSync(join(outside, "published.json")), false);
});

test("automated review rejects an invalid evidence revision before filesystem access", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/workbench-browser/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-invalid-revision-"));
    await assert.rejects(
        runCampaignReviewStage({
            root,
            evidenceHash: "../../outside",
            reconciled: false,
            assess: async () => {},
        }),
        /Invalid evidence revision/,
    );
});

test("unavailable transport leaves evidence untouched and avoids creating a snapshot", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/workbench-browser/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-no-transport-"));
    const evidenceHash = "a".repeat(64);
    const result = await runCampaignReviewStage({
        root,
        evidenceHash,
        reconciled: false,
        assess: async () => {
            throw new Error("unexpected assessment");
        },
    });
    assert.deepEqual(result, {
        status: "pending",
        reason: "transport_unqualified",
    });
    assert.equal(
        existsSync(join(root, `automated-review-evidence-${evidenceHash}`)),
        false,
    );
});

test("blocked automated review is retained as pending without changing mechanical result", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/workbench-browser/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-auto-pending-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const mechanical = JSON.stringify({
        completed: false,
        cleanupCompleted: true,
    });
    writeFileSync(join(root, "campaign-result.json"), mechanical);
    const template = campaignReviewTemplate(root);
    const result = await runCampaignReviewStage({
        root,
        evidenceHash: template.evidenceHash,
        reconciled: true,
        assess: async () => {
            throw new Error("must not assess");
        },
    });
    assert.equal(result.reason, "transport_unqualified");
    assert.deepEqual(
        JSON.parse(
            readFileSync(join(root, "automated-review-status.json"), "utf8"),
        ),
        result,
    );
    assert.equal(
        readFileSync(join(root, "campaign-result.json"), "utf8"),
        mechanical,
    );
});

test("the qualification lock stays held until cleanup releases it", async () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-lock-"));
    const lock = join(root, "new-runtime", "lock");
    const release = await acquireCampaignLock(lock);
    await assert.rejects(acquireCampaignLock(lock), /active/);
    await release();
    await (await acquireCampaignLock(lock))();
});

for (const legacy of [false, true]) {
    test(`recovery freezes a new evidence revision and preserves failed history (legacy=${legacy})`, () => {
        const root = mkdtempSync(join(tmpdir(), "campaign-recovery-review-"));
        writeFileSync(
            join(root, "campaign-lot.json"),
            JSON.stringify({
                manifest: makeManifest(),
                candidateHash: "b".repeat(64),
                fingerprints: {},
            }),
        );
        const resultPath = join(root, "campaign-result.json");
        const reconciliationPath = join(root, "reconciliation.json");
        const sourcePath = join(root, "evidence-index-source.txt");
        writeFileSync(sourcePath, "Raw evidence");
        writeFileSync(
            resultPath,
            JSON.stringify({
                completed: false,
                cleanupCompleted: false,
                failure: "Timeout during initialization",
            }),
        );
        writeFileSync(
            reconciliationPath,
            JSON.stringify({ reconciled: false }),
        );
        const first = campaignReviewTemplate(root);
        writeFileSync(
            join(root, "review-template.json"),
            JSON.stringify(first),
        );
        if (legacy) {
            unlinkSync(join(root, `evidence-index-${first.evidenceHash}.json`));
            unlinkSync(
                join(root, `review-template-${first.evidenceHash}.json`),
            );
        }
        const originalIndex = readFileSync(
            join(root, "evidence-index.json"),
            "utf8",
        );
        writeFileSync(
            resultPath,
            JSON.stringify({
                completed: false,
                cleanupCompleted: true,
                failure: "Timeout during initialization",
            }),
        );
        writeFileSync(reconciliationPath, JSON.stringify({ reconciled: true }));
        assert.throws(
            () => campaignReviewTemplate(root),
            /Stale campaign evidence/,
        );

        const recovered = campaignReviewTemplate(root, { recovery: true });
        assert.notEqual(recovered.evidenceHash, first.evidenceHash);
        assert.equal(
            readFileSync(join(root, "evidence-index.json"), "utf8"),
            originalIndex,
        );
        assert(
            existsSync(join(root, `evidence-index-${first.evidenceHash}.json`)),
        );
        assert(
            existsSync(
                join(root, `evidence-index-${recovered.evidenceHash}.json`),
            ),
        );
        writeFileSync(
            join(root, "review-template.json"),
            JSON.stringify(recovered),
        );
        assert.throws(
            () => assessCampaignLot(root, first),
            /Stale campaign review/,
        );
        for (const c of recovered.cases) {
            c.checks = Object.fromEntries(
                Object.keys(c.checks).map((key) => [key, "passed"]),
            );
            c.finding =
                "Cleanup recovered, but the original execution failure remains.";
            c.evidence = ["campaign-result.json", "reconciliation.json"];
        }
        assert.equal(assessCampaignLot(root, recovered).verdict, "failed");
        writeFileSync(sourcePath, "Changed raw evidence");
        assert.throws(
            () => campaignReviewTemplate(root),
            /Stale campaign evidence/,
        );
        writeFileSync(sourcePath, "Raw evidence");
        writeFileSync(
            reconciliationPath,
            JSON.stringify({ reconciled: false }),
        );
        assert.throws(
            () => campaignReviewTemplate(root),
            /Stale campaign evidence/,
        );
    });
}

test("a Sources protocol records lower search and acquisition allowances without claiming the maxima", () => {
    const battery = JSON.parse(
        readFileSync(
            "scripts/evaluations/workbench-browser/sources-cases.json",
            "utf8",
        ),
    );
    assert.equal(
        sourcesBatterySchema.safeParse({
            ...battery,
            maximumSearchAttempts: 1,
            maximumAcquisitions: 2,
        }).success,
        true,
    );
});

test("a retained execution failure blocks acceptance even when an earlier completion flag is true", () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-failure-review-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(
        join(root, "campaign-result.json"),
        JSON.stringify({
            completed: true,
            cleanupCompleted: true,
            failure: "Candidate changed after the browser scenarios completed",
        }),
    );
    const review = campaignReviewTemplate(root);
    for (const c of review.cases) {
        c.checks = Object.fromEntries(
            Object.keys(c.checks).map((key) => [key, "passed"]),
        );
        c.finding = "Published evidence meets the declared expectation.";
        c.evidence = ["campaign-result.json"];
    }
    assert.equal(assessCampaignLot(root, review).verdict, "failed");
});
