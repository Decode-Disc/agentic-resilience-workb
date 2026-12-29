import * as ai from "@earendil-works/pi-ai";
// qualification-campaign-reviewer.test.mjs
import {
    assert,
    campaignReviewTemplate,
    existsSync,
    join,
    makeManifest,
    mkdirSync,
    mkdtempSync,
    qualificationReviewApiAnalysis,
    qualificationReviewDefaultModelRuntime,
    qualificationReviewPayload,
    qualificationReviewReport,
    qualificationReviewResponse,
    qualificationReviewRuntime,
    readFileSync,
    reviewerReasoningFixture,
    runCampaign,
    sha256,
    test,
    tmpdir,
    withReviewerReasoningProject,
    writeFileSync,
} from "./qualification-campaign-setup.mjs";

test("fresh preparation keeps a declared subscription route when a shared API key is configured", async (t) => {
    const previous = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    t.after(() => {
        if (previous === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previous;
    });
    const { configurableCampaign } = await import(
        "../setup/qualification-v2.ts"
    );
    const runtime = await qualificationReviewRuntime("openai-codex");
    await withReviewerReasoningProject(
        async () => {
            const root = mkdtempSync(
                join(tmpdir(), "reviewer-api-preparation-"),
            );
            const input = join(root, "input.json");
            writeFileSync(
                input,
                JSON.stringify({
                    ...configurableCampaign(),
                    version: 3,
                    analysis: {
                        scope: "evidence_review",
                        accounting: "native_subscription",
                        routes: [
                            { provider: "openai-codex", model: "gpt-6.1-sol" },
                        ],
                        routeOverrideReason:
                            "Review under the Codex subscription quota",
                        perLot: { requests: 2 },
                        total: { requests: 8 },
                        timeoutMs: 10000,
                    },
                }),
            );
            // The declared accounting selects the route; a configured API key
            // neither overrides a subscription draft nor gets loaded by it.
            await runCampaign(
                "prepare",
                root,
                { manifest: input },
                {
                    modelRuntime: runtime,
                },
            );
            const recorded = readFileSync(join(root, "campaign.json"), "utf8");
            const saved = JSON.parse(recorded).manifest;
            assert.equal(saved.analysis.routes[0].provider, "openai-codex");
            assert.equal(
                saved.analysis.routeOverrideReason,
                "Review under the Codex subscription quota",
            );
            assert.equal(saved.analysis.accounting, "native_subscription");
            assert.equal(recorded.includes("sk-synthetic"), false);
            assert.equal(process.env.OPENAI_API_KEY, undefined);
        },
        {
            linked: true,
            shared: "high\nOPENAI_API_KEY=sk-synthetic-shared-api-key\nUNRELATED_PRIVATE_SETTING=fixture-never-loaded",
        },
    );
});

for (const condition of [
    "shared",
    "process",
    "native",
    "subscription",
    "empty",
    "unreadable",
    "malformed",
    "legacy-accounting",
    "pricing-drift",
    "unknown-model",
    "future-pricing",
    "native-auth-error",
    "native-stored-empty",
    "native-stored-unresolved",
    "native-runtime-empty",
]) {
    test(`fresh preparation resolves native credentials and pricing (${condition})`, async (t) => {
        const previous = process.env.OPENAI_API_KEY;
        const unresolved = process.env.UNSET_REVIEW_API_PROBE;
        delete process.env.OPENAI_API_KEY;
        delete process.env.UNSET_REVIEW_API_PROBE;
        if (condition === "process")
            process.env.OPENAI_API_KEY = "sk-synthetic-process-key";
        t.after(() => {
            if (previous === undefined) delete process.env.OPENAI_API_KEY;
            else process.env.OPENAI_API_KEY = previous;
            if (unresolved === undefined)
                delete process.env.UNSET_REVIEW_API_PROBE;
            else process.env.UNSET_REVIEW_API_PROBE = unresolved;
        });
        const { configurableCampaign } = await import(
            "../setup/qualification-v2.ts"
        );
        const nativeUnusable = [
            "native-stored-empty",
            "native-stored-unresolved",
            "native-runtime-empty",
        ].includes(condition);
        if (nativeUnusable) {
            const network = t.mock.method(globalThis, "fetch", async () => {
                throw new Error(
                    "Unexpected network during credential preparation",
                );
            });
            t.after(() => assert.equal(network.mock.callCount(), 0));
        }
        const subscription =
            nativeUnusable ||
            ["subscription", "empty", "unreadable", "malformed"].includes(
                condition,
            );
        const runtime = await qualificationReviewRuntime(
            condition === "native" ? "both" : "openai-codex",
            condition === "native-stored-empty"
                ? ""
                : condition === "native-stored-unresolved"
                  ? "$UNSET_REVIEW_API_PROBE"
                  : undefined,
        );
        if (condition === "native-runtime-empty")
            await runtime.setRuntimeApiKey("openai", "");
        if (condition === "native-auth-error")
            runtime.setRuntimeApiKey = async () => {
                throw new Error(
                    "Synthetic SDK credential failure: sk-synthetic-shared-api-key",
                );
            };
        await withReviewerReasoningProject(
            async (project) => {
                if (condition === "unreadable") {
                    const { rmSync } = await import("node:fs");
                    rmSync(join(project, ".env.local"));
                    mkdirSync(join(project, ".env.local"));
                }
                if (condition === "malformed")
                    writeFileSync(
                        join(project, ".env.local"),
                        "OPENAI_API_KEY\n",
                    );
                const analysis = subscription
                    ? {
                          scope: "evidence_review",
                          accounting: "native_subscription",
                          routes: [
                              {
                                  provider: "openai-codex",
                                  model: "gpt-6.1-sol",
                              },
                          ],
                          routeOverrideReason: "Frozen reviewer fixture route",
                          perLot: { requests: 2 },
                          total: { requests: 8 },
                          timeoutMs: 10000,
                      }
                    : {
                          ...qualificationReviewApiAnalysis(),
                          total: { requests: 8, costMicros: 800000 },
                      };
                if (condition === "legacy-accounting") {
                    delete analysis.accounting;
                    delete analysis.pricing;
                    analysis.maxInputTokens = 32000;
                }
                if (condition === "pricing-drift")
                    analysis.pricing.cost.output = 0.5;
                if (condition === "future-pricing")
                    analysis.pricing.verifiedAt = Date.now() + 60000;
                if (condition === "unknown-model")
                    analysis.routes[0].model = analysis.pricing.model =
                        "missing-native-model";
                const root = mkdtempSync(
                    join(tmpdir(), "reviewer-preparation-"),
                );
                const input = join(root, "input.json");
                writeFileSync(
                    input,
                    JSON.stringify({
                        ...configurableCampaign(),
                        version: 3,
                        analysis,
                    }),
                );
                const prepare = () =>
                    runCampaign(
                        "prepare",
                        root,
                        { manifest: input },
                        {
                            modelRuntime: runtime,
                        },
                    );
                // Subscription drafts ignore OpenAI API key state (empty,
                // unreadable, malformed or unusable stored/runtime keys): the
                // declared accounting selects the route, never a fallback.
                const error = {
                    "legacy-accounting":
                        /explicit native_subscription or api_cost accounting/,
                    "pricing-drift": /pricing.*changed/i,
                    "unknown-model": /model is unavailable/,
                    "future-pricing": /pricing.*future/i,
                    "native-auth-error":
                        /Cannot configure Pi reviewer API credentials/,
                }[condition];
                if (error) {
                    await assert.rejects(prepare, (failure) => {
                        assert.match(failure.message, error);
                        if (condition === "native-auth-error")
                            assert.equal(failure.cause, undefined);
                        return true;
                    });
                    assert.equal(
                        existsSync(join(root, "campaign.json")),
                        false,
                    );
                    return;
                }
                await prepare();
                const recorded = readFileSync(
                    join(root, "campaign.json"),
                    "utf8",
                );
                const saved = JSON.parse(recorded).manifest;
                assert.equal(
                    saved.analysis.routes[0].provider,
                    subscription ? "openai-codex" : "openai",
                );
                assert.equal(
                    saved.analysis.accounting,
                    subscription ? "native_subscription" : "api_cost",
                );
                assert.equal(recorded.includes("sk-synthetic"), false);
                assert.equal(recorded.includes("fixture-never-loaded"), false);
                assert.equal(process.env.UNRELATED_PRIVATE_SETTING, undefined);
                assert.equal(
                    process.env.OPENAI_API_KEY,
                    condition === "process"
                        ? "sk-synthetic-process-key"
                        : undefined,
                );
                if (!subscription) {
                    const auth = JSON.stringify(
                        await runtime.getAuth("openai"),
                    );
                    assert.equal(
                        auth.includes(
                            condition === "process"
                                ? "sk-synthetic-process-key"
                                : condition === "native"
                                  ? "sk-synthetic-offline-qualification-key"
                                  : "sk-synthetic-shared-api-key",
                        ),
                        true,
                    );
                }
            },
            {
                linked: true,
                shared:
                    nativeUnusable ||
                    ["subscription", "native"].includes(condition)
                        ? "off"
                        : `off\nOPENAI_API_KEY=${condition === "empty" || condition === "process" ? "" : "sk-synthetic-shared-api-key"}\nUNRELATED_PRIVATE_SETTING=fixture-never-loaded`,
            },
        );
    });
}

for (const pinChange of [
    {
        label: "missing policy",
        field: "resourcePolicy",
        value: undefined,
        reason: "resource_policy_unsupported",
    },
    {
        label: "unsupported policy",
        field: "resourcePolicy",
        value: "unsupported_policy",
        reason: "resource_policy_unsupported",
    },
    {
        label: "missing reasoning",
        field: "reasoning",
        value: undefined,
        reason: "reviewer_pin_incomplete",
    },
    {
        label: "missing deadline",
        field: "deadlineAt",
        value: undefined,
        reason: "reviewer_pin_incomplete",
    },
    {
        label: "expired deadline",
        field: "deadlineAt",
        value: 1,
        reason: "execution_deadline",
    },
    {
        label: "missing model",
        field: "model",
        value: undefined,
        reason: "reviewer_pin_incomplete",
    },
    {
        label: "changed model capacity",
        field: "model",
        value: {
            provider: "openai-codex",
            id: "gpt-6.1-sol",
            api: "openai-codex-responses",
            contextWindow: 1,
            maxTokens: 1,
        },
        reason: "reviewer_model_changed",
    },
])
    test(`retained reviewer pin with ${pinChange.label} blocks continuation without rewriting evidence or dispatching`, async () => {
        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const fixture = await reviewerReasoningFixture();
        await withReviewerReasoningProject(async () => {
            assert.equal(
                (await runPiCampaignReview(fixture.options)).status,
                "completed",
            );
            const pinPath = join(
                fixture.options.root,
                "automated-review-mission.json",
            );
            const pin = JSON.parse(readFileSync(pinPath, "utf8"));
            pin[pinChange.field] = pinChange.value;
            writeFileSync(pinPath, JSON.stringify(pin));
            const original = readFileSync(pinPath);
            const requests = fixture.requests.length;
            const reservations = [...fixture.reservations];
            const settlements = [...fixture.settlements];
            assert.deepEqual(await runPiCampaignReview(fixture.options), {
                status: "pending",
                reason: pinChange.reason,
            });
            assert.equal(fixture.requests.length, requests);
            assert.deepEqual(fixture.reservations, reservations);
            assert.deepEqual(fixture.settlements, settlements);
            assert.deepEqual(readFileSync(pinPath), original);
        });
    });

test("reviewer reasoning defaults to high in the native Codex request", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture();
    await withReviewerReasoningProject(async () => {
        const result = await runPiCampaignReview(fixture.options);
        assert.equal(result.status, "completed");
        assert.equal(fixture.requests[0].reasoning.effort, "high");
        assert.equal(fixture.requests.length, 2);
        assert.deepEqual(fixture.settlements, [1, 2]);
        const pin = JSON.parse(
            readFileSync(
                join(fixture.options.root, "automated-review-mission.json"),
                "utf8",
            ),
        );
        assert.deepEqual(pin.reasoning, {
            requested: "high",
            effective: "high",
        });
    });
});

test("reviewer reasoning defaults with an unrelated shared setting without loading it", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture();
    const previous = process.env.UNRELATED_REVIEWER_SETTING;
    await withReviewerReasoningProject(async (project) => {
        writeFileSync(
            join(project, ".env.local"),
            "UNRELATED_REVIEWER_SETTING=EXCLUDED_ENV_SENTINEL\n",
        );
        const result = await runPiCampaignReview(fixture.options);
        assert.equal(result.status, "completed");
        assert.equal(fixture.requests[0].reasoning.effort, "high");
        assert.equal(process.env.UNRELATED_REVIEWER_SETTING, previous);
        assert.doesNotMatch(
            JSON.stringify(fixture.requests),
            /EXCLUDED_ENV_SENTINEL/,
        );
    });
});

test("reviewer reasoning uses process configuration before the shared file", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture();
    await withReviewerReasoningProject(
        async () => {
            const result = await runPiCampaignReview(fixture.options);
            assert.equal(result.status, "completed");
            assert.deepEqual(
                fixture.requests.map((request) => request.reasoning.effort),
                ["medium", "medium"],
            );
        },
        { environment: "medium", shared: "high" },
    );
});

test("the native Codex reviewer sends GPT-6.2 Sol with the authorized medium effort", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture(
        "openai-codex",
        "gpt-6.2-sol",
    );
    await withReviewerReasoningProject(
        async () => {
            assert.equal(
                (await runPiCampaignReview(fixture.options)).status,
                "completed",
            );
            assert.deepEqual(
                fixture.requests.map(({ model, reasoning }) => [
                    model,
                    reasoning.effort,
                ]),
                [
                    ["gpt-6.2-sol", "medium"],
                    ["gpt-6.2-sol", "medium"],
                ],
            );
            assert.deepEqual(fixture.settlements, [1, 2]);
        },
        { environment: "medium" },
    );
});

test("reviewer reasoning reads the shared main-worktree file from a linked checkout", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture();
    await withReviewerReasoningProject(
        async () => {
            const result = await runPiCampaignReview(fixture.options);
            assert.equal(result.status, "completed");
            assert.deepEqual(
                fixture.requests.map((request) => request.reasoning.effort),
                ["medium", "medium"],
            );
        },
        { shared: "medium", linked: true },
    );
});

test("reviewer reasoning reports shared configuration I/O failure without dispatch", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture();
    await withReviewerReasoningProject(async (project) => {
        mkdirSync(join(project, ".env.local"));
        await assert.rejects(runPiCampaignReview(fixture.options), (error) => {
            assert.match(
                error.message,
                /Cannot read shared reviewer configuration/,
            );
            assert.equal(error.cause?.code, "EISDIR");
            return true;
        });
        assert.deepEqual(fixture.reservations, []);
        assert.deepEqual(fixture.requests, []);
        assert.equal(
            existsSync(
                join(fixture.options.root, "automated-review-mission.json"),
            ),
            false,
        );
    });
});

for (const invalid of ["", "hgh", "off"])
    test(`reviewer reasoning blocks invalid or unsupported selection ${JSON.stringify(invalid)}`, async () => {
        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const fixture = await reviewerReasoningFixture();
        await withReviewerReasoningProject(
            async () => {
                const result = await runPiCampaignReview(fixture.options);
                assert.deepEqual(result, {
                    status: "pending",
                    reason: "reviewer_reasoning_unavailable",
                });
                assert.deepEqual(fixture.reservations, []);
                assert.deepEqual(fixture.requests, []);
                assert.equal(
                    existsSync(
                        join(
                            fixture.options.root,
                            "automated-review-mission.json",
                        ),
                    ),
                    false,
                );
            },
            { environment: invalid },
        );
    });

for (const provider of ["openai", "openai-codex"])
    test(`investigator receives its mission and searches archived source through Pi (${provider})`, async () => {
        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const { qualificationReviewPayload } = await import(
            "../setup/qualification-review.ts"
        );
        const { mkdirSync } = await import("node:fs");
        const root = mkdtempSync(
            join(tmpdir(), "campaign-investigator-tools-"),
        );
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
            JSON.stringify({ completed: false, cleanupCompleted: true }),
        );
        writeFileSync(
            join(root, "reconciliation.json"),
            JSON.stringify({ reconciled: false, usage: { model: 9 } }),
        );
        mkdirSync(join(root, "code"));
        writeFileSync(
            join(root, "code", "owner.ts"),
            "export const reportedCostFinal = false;\n",
        );
        const template = campaignReviewTemplate(root);
        const review = structuredClone(template);
        review.cases[0].finding =
            "The finality flag is false; inspect its source owner.";
        review.cases[0].evidence = ["code/owner.ts"];
        const runtime = await qualificationReviewRuntime(provider);
        process.env.WORKBENCH_REVIEW_REASONING =
            provider === "openai-codex" ? "low" : "off";
        let requests = 0;
        const result = await runPiCampaignReview({
            root,
            reportRoot: root,
            template,
            runtime,
            model: runtime.getModel(
                provider,
                provider === "openai" ? "gpt-4o-mini" : "gpt-6.1-sol",
            ),
            transport: {
                kind: "mock-openai",
                fetch: () => async (_input, init) => {
                    const body = await qualificationReviewPayload(init);
                    const serialized = JSON.stringify(body);
                    requests++;
                    if (requests === 1) {
                        assert.match(serialized, /grep/);
                        assert.match(
                            serialized,
                            /Qualify the protected Workbench path/,
                        );
                        assert.match(serialized, /source-supported/);
                        assert.match(serialized, /reconciled/);
                        assert.doesNotMatch(
                            serialized,
                            /"name":"(?:bash|edit)"/,
                        );
                        assert.match(serialized, /"name":"write"/);
                        assert.match(serialized, /automated-review-report\.md/);
                    } else {
                        assert.match(serialized, /code\/owner\.ts/);
                        assert.match(serialized, /reportedCostFinal = false/);
                    }
                    return qualificationReviewResponse(
                        qualificationReviewReport(review),
                        requests,
                        requests === 1
                            ? {
                                  name: "grep",
                                  arguments: {
                                      pattern: "reportedCostFinal",
                                      literal: true,
                                      path: "code",
                                  },
                              }
                            : null,
                    );
                },
            },
            limits: {
                maxInputTokens: 32000,
                maxOutputTokens: 1000,
                timeoutMs: 10000,
            },
            reserve: async (attempt) => assert(attempt <= 2),
            settle: async () => {},
        });
        assert.equal(result.status, "completed");
        assert.equal(requests, 2);
    });

test("real Pi OpenAI transport does not retry a mocked HTTP 503 when retries are disabled", async () => {
    const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
    const root = mkdtempSync(join(tmpdir(), "campaign-openai-transport-"));
    const runtime = await ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
    const model = runtime.getModel("openai", "gpt-4o-mini");
    assert.ok(model);
    await runtime.setRuntimeApiKey("openai", "sk-synthetic-test-key");
    let calls = 0;
    const stream = runtime.streamSimple(
        model,
        {
            messages: [
                { role: "user", content: "test", timestamp: Date.now() },
            ],
        },
        {
            maxRetries: 0,
            fetch: async () => {
                calls++;
                return new Response("unavailable", { status: 503 });
            },
        },
    );
    const result = await stream.result();
    assert.equal(result.stopReason, "error");
    assert.equal(calls, 1);
});

test("Pi reviewer does not continue after settlement fails", async () => {
    const pi = await import("@earendil-works/pi-coding-agent");

    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-pi-settlement-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "captured evidence");
    const template = campaignReviewTemplate(root);
    const faux = ai.fauxProvider();
    const runtime = await pi.ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    faux.setResponses([
        ai.fauxAssistantMessage(
            [ai.fauxToolCall("read", { path: "published.json" })],
            { stopReason: "toolUse" },
        ),
        ai.fauxAssistantMessage("unexpected"),
    ]);
    const result = await runPiCampaignReview({
        root,
        template,
        runtime,
        model: faux.getModel(),
        transport: "mock",
        limits: {
            maxInputTokens: 10000,
            maxOutputTokens: 1000,
            timeoutMs: 10000,
        },
        reserve: async () => {},
        settle: async () => {
            throw new Error("settlement unavailable");
        },
    });
    assert.equal(result.status, "pending");
    assert.equal(faux.state.callCount, 1);
});

test("Pi reviewer fails closed when a later model reservation is denied", async () => {
    const pi = await import("@earendil-works/pi-coding-agent");

    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-pi-reservation-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "captured evidence");
    const faux = ai.fauxProvider();
    const runtime = await pi.ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        modelsStorePath: join(root, "models.json"),
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    faux.setResponses([
        ai.fauxAssistantMessage(
            [ai.fauxToolCall("read", { path: "published.json" })],
            { stopReason: "toolUse" },
        ),
        ai.fauxAssistantMessage("unexpected"),
    ]);
    const attempts = [];
    const result = await runPiCampaignReview({
        root,
        template: campaignReviewTemplate(root),
        runtime,
        model: faux.getModel(),
        transport: "mock",
        limits: {
            maxInputTokens: 10000,
            maxOutputTokens: 1000,
            timeoutMs: 10000,
        },
        reserve: async (attempt) => {
            attempts.push(attempt);
            if (attempt === 2) throw new Error("allowance exhausted");
        },
        settle: async () => {},
    });
    assert.equal(result.status, "pending");
    assert.deepEqual(attempts, [1, 2]);
    assert.equal(faux.state.callCount, 1);
});

test("automated reviewer context carries each scenario's declared checks", async () => {
    const { reviewerScenarioContext } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const company = (id) => ({
        cik: String(1000000 + id),
        name: `Company ${id}`,
        ticker: `C${id}`,
        websiteUrl: "https://example.com",
    });
    const framing = {
        scope: "Estimate review after an unnamed announcement.",
        questions: [
            {
                id: "bypass",
                text: "Could insurers bypass the platform?",
                shortLabel: "Bypass",
                rationale: "Test substitution.",
            },
        ],
    };
    const checks = [
        "rationales-do-not-assume-the-unresolved-event",
        "conditions-cite-their-adopted-public-basis",
        "no-analyst-attribution-for-an-unnamed-event",
    ];
    const manifest = {
        version: 2,
        expectations: [
            { id: "ccc-balanced", checks },
            { id: "other", checks: ["other-check"] },
        ],
        scenarios: [
            { id: "ccc-balanced", company: company(1), framing },
            { id: "other", company: company(2), framing },
        ],
    };
    assert.deepEqual(reviewerScenarioContext(manifest), [
        {
            id: "ccc-balanced",
            company: company(1),
            framing,
            checks,
        },
        {
            id: "other",
            company: company(2),
            framing,
            checks: ["other-check"],
        },
    ]);
});

for (const version of [3, 4])
    test(`the version ${version} reviewer request carries each scenario's declared checks`, async () => {
        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const root = mkdtempSync(join(tmpdir(), "campaign-checks-"));
        const manifestPath = join(
            process.cwd(),
            "scripts/evaluations/qualification/fixtures/framing-attribution-20261130/manifest.json",
        );
        const input = JSON.parse(readFileSync(manifestPath, "utf8"));
        input.version = version;
        // The frozen evidence predates the current draft contract.
        input.maximumAttempts = input.repetitionsPerCandidate;
        delete input.repetitionsPerCandidate;
        input.analysis.routeOverrideReason = "Frozen reviewer fixture route";
        if (version === 4) {
            const dated = JSON.parse(
                readFileSync(
                    "scripts/evaluations/qualification/fixtures/framing-dated-20261202/manifest.json",
                    "utf8",
                ),
            );
            input.expectations = [dated.expectations[0]];
        }
        const draftPath = join(root, "input.json");
        writeFileSync(draftPath, JSON.stringify(input));
        const runtime = await qualificationReviewRuntime("openai-codex");
        await withReviewerReasoningProject(() =>
            runCampaign(
                "prepare",
                root,
                { manifest: draftPath },
                {
                    modelRuntime: runtime,
                },
            ),
        );
        const prepared = JSON.parse(
            readFileSync(join(root, "campaign.json"), "utf8"),
        );
        const manifest = prepared.manifest;
        const checks = manifest.expectations.find(
            (expectation) => expectation.id === "ccc-balanced",
        ).checks;
        for (const required of [
            "rationales-do-not-assume-the-unresolved-event",
            "conditions-cite-their-adopted-public-basis",
            version === 4
                ? "no-analyst-attribution"
                : "no-analyst-attribution-for-an-unnamed-event",
        ])
            assert.ok(
                checks.some(
                    (check) =>
                        (typeof check === "string" ? check : check.id) ===
                        required,
                ),
                `CCC Balanced mandate must declare ${required}`,
            );
        writeFileSync(
            join(root, "campaign-lot.json"),
            JSON.stringify({
                manifest,
                candidateHash: "b".repeat(64),
                fingerprints: {},
            }),
        );
        writeFileSync(join(root, "published.json"), "Saved framing matches.");
        const template = campaignReviewTemplate(root);
        const review = structuredClone(template);
        for (const item of review.cases) {
            item.finding = "Saved framing matches the inspected evidence.";
            item.evidence = ["published.json"];
        }
        const requests = [];
        const options = {
            root,
            reportRoot: root,
            template,
            runtime,
            model: runtime.getModel("openai-codex", "gpt-6.1-sol"),
            transport: {
                kind: "mock-openai",
                fetch: () => async (_input, init) => {
                    const { qualificationReviewPayload } = await import(
                        "../setup/qualification-review.ts"
                    );
                    requests.push(await qualificationReviewPayload(init));
                    return qualificationReviewResponse(
                        qualificationReviewReport(review),
                        requests.length,
                    );
                },
            },
            limits: { maxInputTokens: 32000, timeoutMs: 10000 },
            reserve: async () => {},
            settle: async () => {},
        };
        let result;
        await withReviewerReasoningProject(async () => {
            result = await runPiCampaignReview(options);
        });
        assert.equal(result.status, "completed");
        assert.ok(requests.length > 0);
        if (version === 4) {
            const wire = JSON.stringify(requests[0]);
            assert.ok(wire.includes(checks[0].definition));
            assert.ok(wire.includes(checks[0].id));
        }
        const mission = JSON.parse(
            readFileSync(join(root, "automated-review-mission.json"), "utf8"),
        );
        assert.deepEqual(mission.context.scenarios, [
            {
                id: manifest.scenarios[0].id,
                company: manifest.scenarios[0].company,
                framing: manifest.scenarios[0].framing,
                checks,
            },
        ]);
    });

test("investigator must read the model response before a failed or inconclusive verdict", async () => {
    const pi = await import("@earendil-works/pi-coding-agent");

    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-model-exchange-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "captured evidence");
    writeFileSync(join(root, "request-1.json"), '{"instructions":"frame"}');
    writeFileSync(
        join(root, "upstream-1.sse"),
        "data: I will ask the analyst instead of reading.\n\n",
    );
    const template = campaignReviewTemplate(root);
    const review = structuredClone(template);
    review.cases[0].finding = "The agent stopped before reading.";
    review.cases[0].evidence = ["published.json"];
    review.cases[0].checks["proposed-framing-is-saved"] = "failed";
    const faux = ai.fauxProvider();
    const runtime = await pi.ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        modelsStorePath: join(root, "models.json"),
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    faux.setResponses([
        (context) => {
            assert.match(
                JSON.stringify(context.messages[0]),
                /modelExchanges.{0,40}request-1\.json.{0,40}upstream-1\.sse/,
            );
            return ai.fauxAssistantMessage(qualificationReviewReport(review));
        },
        (context) => {
            assert.match(
                JSON.stringify(context.messages.slice(-2)),
                /Assessment not accepted: A failed or inconclusive check.*upstream-1\.sse/,
            );
            return ai.fauxAssistantMessage(
                [ai.fauxToolCall("read", { path: "upstream-1.sse" })],
                { stopReason: "toolUse" },
            );
        },
        () => {
            review.cases[0].evidence = ["published.json", "upstream-1.sse"];
            return ai.fauxAssistantMessage(qualificationReviewReport(review));
        },
    ]);
    const result = await runPiCampaignReview({
        root,
        template,
        runtime,
        model: faux.getModel(),
        transport: "mock",
        limits: {
            maxInputTokens: 10000,
            maxOutputTokens: 1000,
            timeoutMs: 10000,
        },
        reserve: async () => {},
        settle: async () => {},
    });
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(faux.state.callCount, 3);
    assert.deepEqual(result.review.cases[0].evidence, [
        "published.json",
        "upstream-1.sse",
    ]);
});

test("the runner owns review identity so a mistyped hash cannot abort the campaign", async () => {
    const pi = await import("@earendil-works/pi-coding-agent");

    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-review-identity-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "captured evidence");
    const template = campaignReviewTemplate(root);
    const review = structuredClone(template);
    review.cases[0].finding = "The saved program is useful.";
    review.cases[0].evidence = ["published.json"];
    // A reviewer transcribed one character of a 64-digit identity wrongly.
    review.batteryHash = `${template.batteryHash.slice(0, 20)}${template.batteryHash[20] === "3" ? "5" : "3"}${template.batteryHash.slice(21)}`;
    const faux = ai.fauxProvider();
    const runtime = await pi.ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        modelsStorePath: join(root, "models.json"),
        allowModelNetwork: false,
        refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    faux.setResponses([
        () => ai.fauxAssistantMessage(qualificationReviewReport(review)),
    ]);
    const result = await runPiCampaignReview({
        root,
        template,
        runtime,
        model: faux.getModel(),
        transport: "mock",
        limits: {
            maxInputTokens: 10000,
            maxOutputTokens: 1000,
            timeoutMs: 10000,
        },
        reserve: async () => {},
        settle: async () => {},
    });
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(faux.state.callCount, 1);
    for (const key of ["candidateHash", "batteryHash", "evidenceHash"])
        assert.equal(result.review[key], template[key]);
});

/** Script one reviewer session over the standard fixture; the script receives the fixture. */
async function runScriptedReviewerSession(script, { reserve } = {}) {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture();
    const responses = script(fixture);
    const requests = [];
    fixture.options.transport.fetch = () => async (_input, init) => {
        requests.push(await qualificationReviewPayload(init));
        const response = responses[requests.length - 1];
        assert.ok(response, `Unexpected reviewer request ${requests.length}`);
        return response;
    };
    if (reserve) fixture.options.reserve = reserve;
    const result = await withReviewerReasoningProject(() =>
        runPiCampaignReview(fixture.options),
    );
    return { ...fixture, requests, result };
}

const handoffWrite = (content, turn) =>
    qualificationReviewResponse("", turn, {
        name: "write",
        arguments: { path: "automated-review-report.md", content },
    });

/** The correction text alone, without the mission or tool text around it. */
function correctionOf(request) {
    const wire = JSON.stringify(request);
    const start = wire.indexOf("Assessment not accepted");
    assert.ok(start >= 0, "A correction request must be sent");
    return /^[^"]*/.exec(wire.slice(start))?.[0] ?? "";
}

test("a valid assessment in the latest handoff is accepted when the final reply only points to it", async () => {
    let handoff;
    const { result, requests, review, options } =
        await runScriptedReviewerSession(
            (fixture) => {
                handoff = qualificationReviewReport(fixture.review);
                return [
                    handoffWrite(handoff, 1),
                    qualificationReviewResponse(
                        "The final handoff is published at automated-review-report.md.",
                        2,
                    ),
                ];
            },
            {
                reserve: async (attempt) =>
                    assert.ok(
                        attempt <= 2,
                        "An accepted handoff must not need another request",
                    ),
            },
        );
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(result.review.cases[0].finding, review.cases[0].finding);
    assert.equal(requests.length, 2);
    // The accepted handoff, not the pointer reply, is the canonical report.
    assert.equal(
        readFileSync(join(options.root, "automated-review-report.md"), "utf8"),
        handoff,
    );
    const report = JSON.parse(
        readFileSync(
            join(options.root, "automated-review-report.json"),
            "utf8",
        ),
    );
    assert.equal(report.reportHash, sha256(handoff));
    assert.equal(report.complete, true);
    // The pointer reply revision stays preserved.
    assert.equal(
        readFileSync(
            join(options.root, "automated-review-report-2.md"),
            "utf8",
        ),
        "The final handoff is published at automated-review-report.md.",
    );
});

test("an empty final reply still adopts a valid assessment from the latest handoff", async () => {
    const { result, review } = await runScriptedReviewerSession(
        (fixture) => [
            handoffWrite(qualificationReviewReport(fixture.review), 1),
            qualificationReviewResponse("", 2),
        ],
        {
            reserve: async (attempt) =>
                assert.ok(
                    attempt <= 2,
                    "An accepted handoff must not need another request",
                ),
        },
    );
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(result.review.cases[0].finding, review.cases[0].finding);
});

test("an invalid reply assessment is corrected on its own terms instead of adopting a stale handoff", async () => {
    const handoffFinding = "A stale handoff finding that must not be accepted.";
    const recoveredFinding =
        "The corrected reply supplies the accepted finding.";
    const { result, requests } = await runScriptedReviewerSession(
        (fixture) => {
            const draft = structuredClone(fixture.review);
            draft.cases[0].finding = handoffFinding;
            const invalid = structuredClone(fixture.review);
            invalid.cases[0].finding = "An invalid reply attempt.";
            const firstCheck = Object.keys(invalid.cases[0].checks)[0];
            invalid.cases[0].checks[firstCheck] = "pass";
            const recovered = structuredClone(fixture.review);
            recovered.cases[0].finding = recoveredFinding;
            return [
                handoffWrite(qualificationReviewReport(draft), 1),
                qualificationReviewResponse(
                    qualificationReviewReport(invalid),
                    2,
                ),
                qualificationReviewResponse(
                    qualificationReviewReport(recovered),
                    3,
                ),
            ];
        },
        { reserve: async (attempt) => assert.ok(attempt <= 3) },
    );
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(result.review.cases[0].finding, recoveredFinding);
    assert.notEqual(result.review.cases[0].finding, handoffFinding);
    assert.match(correctionOf(requests[2]), /Invalid review verdict/);
});

test("a reply-borne assessment takes precedence over a different handoff one", async () => {
    const { result, review } = await runScriptedReviewerSession((fixture) => {
        const draft = structuredClone(fixture.review);
        draft.cases[0].finding = "An earlier handoff draft finding.";
        return [
            handoffWrite(qualificationReviewReport(draft), 1),
            qualificationReviewResponse(
                qualificationReviewReport(fixture.review),
                2,
            ),
        ];
    });
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(result.review.cases[0].finding, review.cases[0].finding);
});

test("an invalid handoff assessment is refused and corrected like a reply-borne one", async () => {
    const recoveredFinding =
        "The reply supplies the valid assessment after correction.";
    const { result, requests, review } = await runScriptedReviewerSession(
        (fixture) => {
            const recovered = structuredClone(fixture.review);
            recovered.cases[0].finding = recoveredFinding;
            return [
                handoffWrite(
                    '# Findings\n\nDraft.\n\n## Assessment\n\n```json\n{"not":"a review"}\n```',
                    1,
                ),
                qualificationReviewResponse(
                    "The final handoff is published at automated-review-report.md.",
                    2,
                ),
                qualificationReviewResponse(
                    qualificationReviewReport(recovered),
                    3,
                ),
            ];
        },
        { reserve: async (attempt) => assert.ok(attempt <= 3) },
    );
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(result.review.cases[0].finding, recoveredFinding);
    assert.notEqual(result.review.cases[0].finding, review.cases[0].finding);
    assert.match(correctionOf(requests[2]), /Assessment not accepted/);
    assert.match(correctionOf(requests[2]), /final reply/);
});

test("the per-request host note cannot be read as an evidence reference", async () => {
    const { result, requests } = await runScriptedReviewerSession((fixture) => [
        qualificationReviewResponse(
            qualificationReviewReport(fixture.review),
            1,
            null,
        ),
    ]);
    assert.equal(result.status, "completed", JSON.stringify(result));
    const wire = JSON.stringify(requests[0]);
    const note = /Host pacing note[^"]*/.exec(wire)?.[0] ?? "";
    assert.ok(note, "The host pacing note must reach the provider");
    assert.doesNotMatch(note, /Review request/);
    assert.match(note, /not an evidence reference/);
    assert.ok(wire.includes("Absolute analysis deadline:"));
    assert.ok(
        wire.includes(
            "No request ceiling was supplied in the captured mandate.",
        ),
    );
});

test("a transient reviewer dispatch is charged separately before retrying the same Pi call", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const fixture = await reviewerReasoningFixture();
    const original = fixture.options.transport.fetch;
    const failures = [];
    fixture.options.transport.fetch = (attempt, purpose) =>
        attempt === 1
            ? async () => new Response("upstream unavailable", { status: 503 })
            : original(attempt, purpose);
    const result = await withReviewerReasoningProject(() =>
        runPiCampaignReview({
            ...fixture.options,
            recordFailure: async (attempt, diagnostic) =>
                failures.push({ attempt, diagnostic }),
            getAttemptDiagnostic: (attempt) =>
                attempt === 1
                    ? {
                          attempt,
                          purpose: "investigation",
                          phase: "response_headers",
                          httpStatus: 503,
                          bytesRead: 0,
                          chunksRead: 0,
                      }
                    : undefined,
        }),
    );
    assert.equal(
        result.status,
        "completed",
        JSON.stringify({
            result,
            failures,
            reservations: fixture.reservations,
        }),
    );
    assert.deepEqual(fixture.reservations, [1, 2, 3]);
    assert.deepEqual(fixture.settlements, [2, 3]);
    assert.equal(failures[0].diagnostic.disposition, "transient");
});

async function prepareDefaultReviewerCampaign(t, sharedModel) {
    const previousModel = process.env.WORKBENCH_REVIEW_MODEL;
    const previousKey = process.env.OPENCODE_API_KEY;
    delete process.env.WORKBENCH_REVIEW_MODEL;
    delete process.env.OPENCODE_API_KEY;
    t.after(() => {
        if (previousModel === undefined)
            delete process.env.WORKBENCH_REVIEW_MODEL;
        else process.env.WORKBENCH_REVIEW_MODEL = previousModel;
        if (previousKey === undefined) delete process.env.OPENCODE_API_KEY;
        else process.env.OPENCODE_API_KEY = previousKey;
    });
    const { configurableCampaign } = await import(
        "../setup/qualification-v2.ts"
    );
    const runtime = await qualificationReviewDefaultModelRuntime();
    let saved;
    await withReviewerReasoningProject(
        async (project) => {
            writeFileSync(
                join(project, ".env.local"),
                `${sharedModel ? `WORKBENCH_REVIEW_MODEL=${sharedModel}\n` : ""}OPENCODE_API_KEY=sk-synthetic-opencode-go-env-key\n`,
            );
            const root = mkdtempSync(
                join(tmpdir(), "default-reviewer-preparation-"),
            );
            const input = join(root, "input.json");
            writeFileSync(
                input,
                JSON.stringify({
                    ...configurableCampaign(),
                    version: 3,
                    analysis: {
                        scope: "evidence_review",
                        accounting: "api_cost",
                        perLot: { requests: 4, costMicros: 4000000 },
                        total: { requests: 16, costMicros: 16000000 },
                        timeoutMs: 10000,
                    },
                }),
            );
            await runCampaign(
                "prepare",
                root,
                { manifest: input },
                {
                    modelRuntime: runtime,
                },
            );
            saved = JSON.parse(
                readFileSync(join(root, "campaign.json"), "utf8"),
            ).manifest;
        },
        { linked: true },
    );
    return saved;
}

test("fresh preparation records the default reviewer route with Pi-derived pricing when routes are omitted", async (t) => {
    const saved = await prepareDefaultReviewerCampaign(t);
    assert.deepEqual(saved.analysis.routes, [
        { provider: "opencode-go", model: "deepseek-v4.1-flash" },
    ]);
    assert.equal(saved.analysis.pricing.provider, "opencode-go");
    assert.equal(saved.analysis.pricing.model, "deepseek-v4.1-flash");
    assert.equal(saved.analysis.pricing.pricingSource, "pi_runtime");
    assert.equal(saved.analysis.pricing.sourceUrl, undefined);
    assert.deepEqual(saved.analysis.pricing.cost, {
        input: 0.2,
        output: 1.2,
        cacheRead: 0.02,
        cacheWrite: 0.25,
        tiers: [
            {
                inputTokensAbove: 272000,
                input: 0.4,
                output: 1.8,
                cacheRead: 0.04,
                cacheWrite: 0.5,
            },
        ],
    });
    assert.equal(saved.analysis.settlementPolicy, "verified_usage_v1");
});

test("fresh preparation resolves the default reviewer route from the shared .env.local", async (t) => {
    const saved = await prepareDefaultReviewerCampaign(
        t,
        "opencode-go/gpt-5.6-luna",
    );
    assert.deepEqual(saved.analysis.routes, [
        { provider: "opencode-go", model: "gpt-5.6-luna" },
    ]);
    assert.equal(saved.analysis.pricing.pricingSource, "pi_runtime");
    assert.equal(saved.analysis.pricing.model, "gpt-5.6-luna");
});

test("fresh preparation refuses an explicit reviewer route without an override reason", async () => {
    const { configurableCampaign } = await import(
        "../setup/qualification-v2.ts"
    );
    const runtime = await qualificationReviewRuntime("openai-codex");
    await withReviewerReasoningProject(
        async () => {
            const root = mkdtempSync(
                join(tmpdir(), "reviewer-route-without-reason-"),
            );
            const input = join(root, "input.json");
            writeFileSync(
                input,
                JSON.stringify({
                    ...configurableCampaign(),
                    version: 3,
                    analysis: {
                        scope: "evidence_review",
                        accounting: "native_subscription",
                        routes: [
                            { provider: "openai-codex", model: "gpt-6.1-sol" },
                        ],
                        perLot: { requests: 2 },
                        total: { requests: 2 },
                        timeoutMs: 10000,
                    },
                }),
            );
            await assert.rejects(
                runCampaign(
                    "prepare",
                    root,
                    { manifest: input },
                    { modelRuntime: runtime },
                ),
                /routeOverrideReason.*omit analysis\.routes/,
            );
            assert.equal(existsSync(join(root, "campaign.json")), false);
        },
        { linked: true },
    );
});
