import * as ai from "@earendil-works/pi-ai";
// qualification-campaign-evidence.test.mjs
import {
    assert,
    assessCampaignLot,
    campaignReviewTemplate,
    existsSync,
    join,
    makeManifest,
    mkdtempSync,
    qualificationReviewPayload,
    qualificationReviewReport,
    qualificationReviewResponse,
    qualificationReviewRuntime,
    readFileSync,
    reviewerReasoningFixture,
    sha256,
    symlinkSync,
    test,
    tmpdir,
    unlinkSync,
    validateCampaignReview,
    writeFileSync,
} from "./qualification-campaign-setup.mjs";

test("a mechanical completion still needs a judgment bound to unchanged evidence", () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-review-"));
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
    writeFileSync(
        join(root, "published.json"),
        JSON.stringify({ text: "Research has not started." }),
    );
    const review = campaignReviewTemplate(root);
    review.cases[0].finding = "The saved program matches the retained reply.";
    review.cases[0].evidence = ["published.json"];
    assert.equal(assessCampaignLot(root, review).verdict, "inconclusive");
    review.cases[0].checks["proposed-framing-is-saved"] = "passed";
    assert.equal(assessCampaignLot(root, review).verdict, "passed");
    writeFileSync(
        join(root, "published.json"),
        JSON.stringify({ text: "Different answer" }),
    );
    assert.throws(() => assessCampaignLot(root, review), /Stale/);
});

test("automated assessments identify their reviewer and reject evidence outside the frozen index", () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-auto-assessment-"));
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
    review.cases[0].finding = "The response matches the captured evidence.";
    review.cases[0].evidence = ["published.json"];
    const result = assessCampaignLot(root, review, { reviewer: "automated" });
    assert.equal(
        JSON.parse(readFileSync(result.path, "utf8")).reviewer,
        "automated",
    );
    writeFileSync(join(root, "later.json"), "not captured");
    review.cases[0].evidence = ["later.json"];
    assert.throws(
        () => assessCampaignLot(root, review, { reviewer: "automated" }),
        /evidence/i,
    );
});

async function frozenSnapshotLot() {
    const { appendFileSync } = await import("node:fs");
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-manual-frozen-"));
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
    writeFileSync(
        join(root, "progress.jsonl"),
        `${JSON.stringify({ event: "finished", scenario: "initial-framing" })}\n`,
    );
    const review = campaignReviewTemplate(root);
    review.cases[0].finding = "The response matches the captured evidence.";
    review.cases[0].evidence = ["published.json"];
    const stage = await runCampaignReviewStage({
        root,
        evidenceHash: review.evidenceHash,
        reconciled: false,
        review: async () => ({
            status: "pending",
            reason: "transport_unqualified",
        }),
        assess: async () => assert.fail("Pending review cannot be assessed"),
    });
    assert.equal(stage.status, "pending");
    return {
        appendFileSync,
        review,
        root,
        snapshotRoot: join(
            root,
            `automated-review-evidence-${review.evidenceHash}`,
        ),
    };
}

test("manual assessment survives a post-freeze journal append to the live lot", async () => {
    const { appendFileSync, review, root } = await frozenSnapshotLot();
    appendFileSync(
        join(root, "progress.jsonl"),
        `${JSON.stringify({ event: "analysis_failed", note: "reviewer attempt failed" })}\n`,
    );
    assert.match(
        readFileSync(join(root, "progress.jsonl"), "utf8"),
        /reviewer attempt failed/,
    );
    const result = assessCampaignLot(root, review);
    assert.equal(result.verdict, "inconclusive");
    assert.equal(existsSync(result.path), true);
});

test("manual assessment refuses a tampered frozen snapshot evidence file", async () => {
    const { review, root, snapshotRoot } = await frozenSnapshotLot();
    writeFileSync(join(snapshotRoot, "published.json"), "altered evidence");
    assert.throws(() => assessCampaignLot(root, review), /Stale/);
});

test("manual assessment refuses evidence outside the frozen index", async () => {
    const { review, root, snapshotRoot } = await frozenSnapshotLot();
    writeFileSync(join(root, "later.json"), "not captured");
    writeFileSync(join(snapshotRoot, "later.json"), "not captured");
    const unindexed = structuredClone(review);
    unindexed.cases[0].evidence = ["later.json"];
    assert.throws(() => assessCampaignLot(root, unindexed), /evidence/i);
});

test("retained automated review survives cleanup updating current evidence", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-auto-revision-"));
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
        JSON.stringify({ completed: false, cleanupCompleted: false }),
    );
    writeFileSync(join(root, "published.json"), "captured evidence");
    const review = campaignReviewTemplate(root);
    writeFileSync(join(root, "review-template.json"), JSON.stringify(review));
    review.cases[0].finding = "The response matches the captured evidence.";
    review.cases[0].evidence = ["published.json"];
    const options = {
        root,
        evidenceHash: review.evidenceHash,
        review: async () => ({ status: "completed", review }),
        assess: async () => {},
    };
    assert.equal(
        (await runCampaignReviewStage({ ...options, reconciled: false }))
            .status,
        "awaiting_reconciliation",
    );
    writeFileSync(
        join(root, "campaign-result.json"),
        JSON.stringify({ completed: false, cleanupCompleted: true }),
    );
    writeFileSync(
        join(root, "review-template.json"),
        JSON.stringify(campaignReviewTemplate(root, { recovery: true })),
    );
    assert.equal(
        (await runCampaignReviewStage({ ...options, reconciled: true })).status,
        "assessed",
    );
});

test("retained automated review rejects changed frozen snapshot evidence", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-snapshot-change-"));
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
    review.cases[0].finding = "The response matches the captured evidence.";
    review.cases[0].evidence = ["published.json"];
    const options = {
        root,
        evidenceHash: review.evidenceHash,
        review: async () => ({ status: "completed", review }),
        assess: async () => {},
    };
    await runCampaignReviewStage({ ...options, reconciled: false });
    writeFileSync(
        join(
            root,
            `automated-review-evidence-${review.evidenceHash}`,
            "published.json",
        ),
        "altered evidence",
    );
    await assert.rejects(
        runCampaignReviewStage({ ...options, reconciled: true }),
        /stale/i,
    );
});

test("Pi review stage resumes its retained result and completes reconciled assessment", async () => {
    const pi = await import("@earendil-works/pi-coding-agent");

    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-pi-stage-"));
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
    review.cases[0].finding = "The response matches the captured evidence.";
    review.cases[0].evidence = ["published.json"];
    review.cases[0].checks["proposed-framing-is-saved"] = "passed";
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
        ai.fauxAssistantMessage(qualificationReviewReport(review)),
    ]);
    const calls = [];
    const options = {
        root,
        evidenceHash: review.evidenceHash,
        review: (evidenceRoot) =>
            runPiCampaignReview({
                root: evidenceRoot,
                template: campaignReviewTemplate(evidenceRoot),
                runtime,
                model: faux.getModel(),
                transport: "mock",
                limits: {
                    maxInputTokens: 10000,
                    maxOutputTokens: 1000,
                    timeoutMs: 10000,
                },
                reserve: async () => calls.push("reserve"),
                settle: async () => calls.push("settle"),
            }),
        assess: async (assessment) => calls.push(assessment.verdict),
    };
    assert.equal(
        (await runCampaignReviewStage({ ...options, reconciled: false }))
            .status,
        "awaiting_reconciliation",
    );
    assert.equal(
        (await runCampaignReviewStage({ ...options, reconciled: true })).status,
        "assessed",
    );
    assert.deepEqual(calls, ["reserve", "settle", "passed"]);
    assert.equal(faux.state.callCount, 1);
});

test("assessment handoff rejects a retained receipt without a retained review", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-assessment-orphan-"));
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
    writeFileSync(
        join(root, "automated-review-assessment.json"),
        JSON.stringify({ assessmentHash: "a".repeat(64), verdict: "passed" }),
    );
    const template = campaignReviewTemplate(root);
    let calls = 0;
    await assert.rejects(
        runCampaignReviewStage({
            root,
            evidenceHash: template.evidenceHash,
            reconciled: true,
            review: async () => {
                calls++;
                return { status: "pending", reason: "unavailable" };
            },
            assess: async () => {},
        }),
        /receipt/i,
    );
    assert.equal(calls, 0);
});

for (const mismatch of ["foreign-identity", "changed-assessment"])
    test(`report projection refuses mismatched acknowledged artifacts (${mismatch})`, async () => {
        const { campaignReviewReport, retainCampaignReviewReport } =
            await import(
                "../../../scripts/evaluations/qualification/campaign.ts"
            );
        const root = mkdtempSync(join(tmpdir(), "campaign-report-projection-"));
        writeFileSync(
            join(root, "campaign-lot.json"),
            JSON.stringify({
                manifest: makeManifest(),
                candidateHash: "b".repeat(64),
                fingerprints: {},
            }),
        );
        writeFileSync(join(root, "published.json"), "Retained evidence.");
        const review = campaignReviewTemplate(root);
        review.cases[0].finding =
            "The saved result matches the captured evidence.";
        review.cases[0].evidence = ["published.json"];
        retainCampaignReviewReport(
            root,
            review,
            "# Findings\n\nRetained diagnosis awaiting its acknowledged assessment.",
            1,
        );
        writeFileSync(
            join(root, "automated-review-result.json"),
            JSON.stringify({
                kind: "automated",
                evidenceHash: review.evidenceHash,
                review,
            }),
        );
        const assessment = {
            ...review,
            candidateHash:
                mismatch === "foreign-identity"
                    ? "c".repeat(64)
                    : review.candidateHash,
            verdict: "inconclusive",
            reviewer: "automated",
            modelTaskQuality: "limited_to_declared_expectations",
        };
        const assessmentHash = sha256(JSON.stringify(assessment));
        writeFileSync(
            join(root, "automated-review-assessment.json"),
            JSON.stringify({ assessmentHash, verdict: "inconclusive" }),
        );
        const stored = structuredClone(assessment);
        if (mismatch === "changed-assessment")
            stored.cases[0].finding =
                "Changed after the receipt was acknowledged.";
        writeFileSync(
            join(root, `assessment-${assessmentHash}.json`),
            JSON.stringify(stored),
        );
        assert.throws(() => campaignReviewReport(root), /changed|differs/i);
        assert.equal(
            JSON.parse(
                readFileSync(
                    join(root, "automated-review-report.json"),
                    "utf8",
                ),
            ).assessment,
            "pending",
        );
    });

for (const variant of ["property-order", "extra-field"])
    test(`legacy assessment recovery preserves committed identity (${variant})`, async () => {
        const { runCampaignReviewStage } = await import(
            "../../../scripts/evaluations/qualification/campaign.ts"
        );
        const root = mkdtempSync(join(tmpdir(), "campaign-legacy-identity-"));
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
        writeFileSync(
            join(root, "published.json"),
            "Historical retained evidence.",
        );
        const template = campaignReviewTemplate(root);
        template.cases[0].finding =
            "The historical judgment matches the captured result.";
        template.cases[0].checks["proposed-framing-is-saved"] = "passed";
        template.cases[0].evidence = ["published.json"];
        const legacy =
            variant === "property-order"
                ? Object.fromEntries(Object.entries(template).reverse())
                : {
                      ...template,
                      legacyAnnotation: "Previously accepted annotation",
                  };
        const committedHash = sha256(
            JSON.stringify({
                ...legacy,
                verdict: "passed",
                reviewer: "automated",
                modelTaskQuality: "limited_to_declared_expectations",
            }),
        );
        writeFileSync(
            join(root, "automated-review-result.json"),
            JSON.stringify({
                kind: "automated",
                evidenceHash: template.evidenceHash,
                review: legacy,
            }),
        );
        let reviewerCalls = 0;
        const result = await runCampaignReviewStage({
            root,
            evidenceHash: template.evidenceHash,
            reconciled: true,
            review: async () => {
                reviewerCalls++;
                throw new Error("Retained review must not dispatch");
            },
            assess: async (assessment) =>
                assert.equal(
                    assessment.assessmentHash,
                    committedHash,
                    "Recovery must reuse the already committed assessment",
                ),
        });
        assert.equal(result.status, "assessed");
        assert.equal(reviewerCalls, 0);
        assert.equal(
            JSON.parse(
                readFileSync(
                    join(root, "automated-review-assessment.json"),
                    "utf8",
                ),
            ).assessmentHash,
            committedHash,
        );
    });

test("assessment handoff retries the same retained assessment after interruption", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-assessment-retry-"));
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
    writeFileSync(join(root, "published.json"), "evidence");
    const review = campaignReviewTemplate(root);
    review.cases[0].finding = "The response matches the captured evidence.";
    review.cases[0].evidence = ["published.json"];
    let attempts = 0;
    let hash;
    const options = {
        root,
        evidenceHash: review.evidenceHash,
        reconciled: true,
        review: async () => ({ status: "completed", review }),
        assess: async (assessment) => {
            attempts++;
            if (hash) assert.equal(assessment.assessmentHash, hash);
            hash = assessment.assessmentHash;
            if (attempts === 1) throw new Error("connection interrupted");
        },
    };
    await assert.rejects(runCampaignReviewStage(options), /interrupted/);
    assert.equal((await runCampaignReviewStage(options)).status, "assessed");
    assert.equal(attempts, 2);
});

test("automated review survives reconciliation delay and hands off only once", async () => {
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-auto-stage-"));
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
    review.cases[0].finding = "The response matches the captured evidence.";
    review.cases[0].evidence = ["published.json"];
    review.cases[0].checks["proposed-framing-is-saved"] = "passed";
    let reviews = 0;
    let assessments = 0;
    const options = {
        root,
        evidenceHash: review.evidenceHash,
        review: async () => {
            reviews++;
            return { status: "completed", review };
        },
        assess: async () => {
            assessments++;
        },
    };
    assert.equal(
        (await runCampaignReviewStage({ ...options, reconciled: false }))
            .status,
        "awaiting_reconciliation",
    );
    assert.equal(assessments, 0);
    assert.equal(
        (await runCampaignReviewStage({ ...options, reconciled: true })).status,
        "assessed",
    );
    assert.equal(
        (await runCampaignReviewStage({ ...options, reconciled: true })).status,
        "assessed",
    );
    assert.equal(reviews, 1);
    assert.equal(assessments, 1);
});

test("automated review rejects references absent from its frozen evidence revision", () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-auto-review-"));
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
    writeFileSync(
        join(root, "published.json"),
        JSON.stringify({ text: "Research has not started." }),
    );
    const review = campaignReviewTemplate(root);
    writeFileSync(
        join(root, "later.json"),
        JSON.stringify({ text: "Not captured." }),
    );
    review.cases[0].finding = "The response is supported by this evidence.";
    review.cases[0].evidence = ["later.json"];
    assert.throws(() => validateCampaignReview(root, review), /evidence/i);
    review.cases[0].evidence = ["published.json"];
    assert.equal(
        validateCampaignReview(root, review).evidenceHash,
        review.evidenceHash,
    );
    review.cases[0].evidence = ["./published.json"];
    assert.throws(() => validateCampaignReview(root, review), /evidence/i);
    symlinkSync("published.json", join(root, "link.json"));
    review.cases[0].evidence = ["link.json"];
    assert.throws(() => validateCampaignReview(root, review), /evidence/i);
    review.cases[0].evidence = ["published.json"];
    writeFileSync(join(root, "published.json"), "changed");
    assert.throws(() => validateCampaignReview(root, review), /Stale/);
});

test("reviewer discovers indexed evidence and reads bounded windows of large verified files", async () => {
    const { listCampaignReviewEvidence, readCampaignReviewEvidenceWindow } =
        await import("../../../scripts/evaluations/qualification/campaign.ts");
    const root = mkdtempSync(join(tmpdir(), "campaign-review-windows-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const content = "abcé😀0123456789".repeat(5000);
    writeFileSync(join(root, "published.json"), content);
    const { evidenceHash } = campaignReviewTemplate(root);
    const paths = [];
    let cursor = 0;
    do {
        const page = listCampaignReviewEvidence(root, evidenceHash, cursor, 1);
        paths.push(...page.paths);
        cursor = page.nextCursor;
    } while (cursor !== null);
    assert.ok(paths.includes("published.json"));
    let result = "";
    let offset = 0;
    while (offset < Buffer.byteLength(content)) {
        const window = readCampaignReviewEvidenceWindow(
            root,
            evidenceHash,
            "published.json",
            offset,
            8192,
        );
        result += window.content;
        assert.ok(Buffer.byteLength(window.content) <= 8192);
        offset = window.nextOffset;
    }
    assert.equal(result, content);
    assert.throws(
        () =>
            readCampaignReviewEvidenceWindow(
                root,
                evidenceHash,
                "missing.json",
                0,
                1024,
            ),
        /evidence/i,
    );
    assert.throws(
        () =>
            readCampaignReviewEvidenceWindow(
                root,
                evidenceHash,
                "published.json",
                0,
                51201,
            ),
        /window/i,
    );
    writeFileSync(join(root, "published.json"), `${content.slice(0, -1)}X`);
    assert.throws(
        () =>
            readCampaignReviewEvidenceWindow(
                root,
                evidenceHash,
                "published.json",
                0,
                1024,
            ),
        /stale/i,
    );
    unlinkSync(join(root, "published.json"));
    symlinkSync("campaign-lot.json", join(root, "published.json"));
    assert.throws(
        () =>
            readCampaignReviewEvidenceWindow(
                root,
                evidenceHash,
                "published.json",
                0,
                1024,
            ),
        /symlink/i,
    );
});

test("investigator search finds archived source beyond the first inventory page", async () => {
    const campaign = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-search-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(root, "code"));
    for (let i = 0; i < 101; i++)
        writeFileSync(
            join(root, "code", `${String(i).padStart(3, "0")}.ts`),
            "unrelated source\n",
        );
    writeFileSync(
        join(root, "code", "owner.ts"),
        "export function settleBilling() {}\nsettleBilling();\n",
    );
    const { evidenceHash } = campaignReviewTemplate(root);
    const matches = [];
    let cursor;
    let pages = 0;
    do {
        const page = campaign.searchCampaignReviewEvidence(root, evidenceHash, {
            pattern: "settlebilling",
            ignoreCase: true,
            limit: 1,
            cursor,
        });
        matches.push(...page.matches);
        cursor = page.nextCursor;
        assert(++pages < 10, "Search continuation must advance");
    } while (cursor);
    assert(
        pages > 1,
        "Bounded search must disclose incomplete inventory coverage",
    );
    assert.deepEqual(
        matches.map(({ path, line }) => ({ path, line })),
        [
            { path: "code/owner.ts", line: 1 },
            { path: "code/owner.ts", line: 2 },
        ],
    );
    assert.match(matches[0].content, /settleBilling/);
});

test("newline-heavy evidence returns and resumes within a bounded search heap", async () => {
    const { spawnSync } = await import("node:child_process");
    const root = mkdtempSync(join(tmpdir(), "campaign-search-heap-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const blankLines = 16 * 1024 * 1024;
    writeFileSync(
        join(root, "large.txt"),
        `needle\n${"\n".repeat(blankLines)}🙂 İ needle\n`,
    );
    const { evidenceHash } = campaignReviewTemplate(root);
    const script = `
        const { searchCampaignReviewEvidence: search } = await import('./scripts/evaluations/qualification/campaign.ts');
        const [root, evidenceHash] = process.argv.slice(1);
        const options = { path: 'large.txt', pattern: 'needle', limit: 1 };
        const first = search(root, evidenceHash, options);
        const second = search(root, evidenceHash, { ...options, cursor: first.nextCursor });
        const tail = search(root, evidenceHash, { ...options, cursor: second.nextCursor });
        console.log(JSON.stringify({ first: first.matches, second: second.matches, finished: tail.nextCursor }));
    `;
    const result = spawnSync(
        "/bin/sh",
        [
            "-c",
            'ulimit -c 0; exec "$@"',
            "search-heap-probe",
            process.execPath,
            "--max-old-space-size=96",
            "--experimental-strip-types",
            "--input-type=module",
            "-e",
            script,
            root,
            evidenceHash,
        ],
        { encoding: "utf8", timeout: 30000 },
    );
    assert.equal(
        result.status,
        0,
        `${result.signal ?? result.error ?? "Search failed"}: ${result.stderr.match(/^FATAL ERROR.*$/m)?.[0] ?? result.stderr.slice(-1200)}`,
    );
    const page = JSON.parse(result.stdout);
    assert.equal(page.first[0].line, 1);
    assert.equal(page.first[0].offset, 1);
    assert.equal(page.second[0].line, blankLines + 2);
    assert.equal(page.second[0].offset, blankLines + 16);
    assert.equal(page.finished, null);
});

test("case-insensitive evidence search returns a read-ready Unicode byte locator", async () => {
    const { searchCampaignReviewEvidence } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-search-unicode-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "owner.ts"), "İ🙂 settleBilling();\n");
    const { evidenceHash } = campaignReviewTemplate(root);
    const page = searchCampaignReviewEvidence(root, evidenceHash, {
        pattern: "settlebilling",
        ignoreCase: true,
    });
    assert.equal(page.matches[0].offset, 8);
});

test("investigator search excludes unindexed data and rejects changed, escaped or cancelled reads", async () => {
    const { searchCampaignReviewEvidence } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-search-integrity-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "owner.ts"), "billing\nbilling\n");
    const { evidenceHash } = campaignReviewTemplate(root);
    writeFileSync(join(root, "unindexed.txt"), "private billing");
    const options = { pattern: "billing", path: "owner.ts", limit: 1 };
    const first = searchCampaignReviewEvidence(root, evidenceHash, options);
    assert(first.nextCursor);
    assert.throws(
        () =>
            searchCampaignReviewEvidence(root, evidenceHash, {
                ...options,
                pattern: "different",
                cursor: first.nextCursor,
            }),
        /cursor/,
    );
    for (const path of ["../owner.ts", "/etc/passwd", "unindexed.txt"])
        assert.throws(
            () =>
                searchCampaignReviewEvidence(root, evidenceHash, {
                    ...options,
                    path,
                }),
            /scope/,
        );
    const whole = searchCampaignReviewEvidence(root, evidenceHash, {
        pattern: "private billing",
    });
    assert.equal(whole.matches.length, 0);
    assert.equal(whole.nextCursor, null);
    assert.throws(
        () =>
            searchCampaignReviewEvidence(root, evidenceHash, {
                ...options,
                signal: AbortSignal.abort(),
            }),
        /abort/i,
    );
    writeFileSync(join(root, "owner.ts"), "changed billing");
    assert.throws(
        () => searchCampaignReviewEvidence(root, evidenceHash, options),
        /changed|stale/i,
    );
    unlinkSync(join(root, "owner.ts"));
    symlinkSync(join(root, "unindexed.txt"), join(root, "owner.ts"));
    assert.throws(
        () => searchCampaignReviewEvidence(root, evidenceHash, options),
        /symlink/i,
    );
});

test("automated evidence reading permits only unchanged indexed files within its byte limit", async () => {
    const { readCampaignReviewEvidence } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-review-read-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "original");
    const { evidenceHash } = campaignReviewTemplate(root);
    writeFileSync(join(root, "later.json"), "unindexed");
    assert.equal(
        readCampaignReviewEvidence(root, evidenceHash, "published.json", 8),
        "original",
    );
    assert.throws(
        () =>
            readCampaignReviewEvidence(root, evidenceHash, "published.json", 7),
        /limit/i,
    );
    assert.throws(
        () => readCampaignReviewEvidence(root, evidenceHash, "later.json", 100),
        /evidence/i,
    );
    assert.throws(
        () =>
            readCampaignReviewEvidence(
                root,
                evidenceHash,
                "../published.json",
                100,
            ),
        /evidence/i,
    );
    unlinkSync(join(root, "published.json"));
    symlinkSync("later.json", join(root, "published.json"));
    assert.throws(
        () =>
            readCampaignReviewEvidence(
                root,
                evidenceHash,
                "published.json",
                100,
            ),
        /symlink/i,
    );
    unlinkSync(join(root, "published.json"));
    writeFileSync(join(root, "published.json"), "modified");
    assert.throws(
        () =>
            readCampaignReviewEvidence(
                root,
                evidenceHash,
                "published.json",
                100,
            ),
        /stale/i,
    );
});

test("automated evidence reading rejects symlinked parent directories", async () => {
    const { readCampaignReviewEvidence } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const { mkdirSync, renameSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "campaign-parent-link-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "published.json"), "evidence");
    const { evidenceHash } = campaignReviewTemplate(root);
    renameSync(join(root, "docs"), join(root, "moved"));
    symlinkSync("moved", join(root, "docs"));
    assert.throws(
        () =>
            readCampaignReviewEvidence(
                root,
                evidenceHash,
                "docs/published.json",
                100,
            ),
        /symlink|ELOOP|ENOTDIR/i,
    );
});

test("automated evidence reading rejects a symlinked evidence root", async () => {
    const { readCampaignReviewEvidence } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-review-root-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "evidence");
    const { evidenceHash } = campaignReviewTemplate(root);
    const alias = `${root}-alias`;
    symlinkSync(root, alias);
    assert.throws(
        () =>
            readCampaignReviewEvidence(
                alias,
                evidenceHash,
                "published.json",
                100,
            ),
        /symlink/i,
    );
});

for (const changedEvidence of [false, true])
    test(`Pi reviewer reads frozen evidence and reports integrity failures (changed=${changedEvidence})`, async () => {
        const pi = await import("@earendil-works/pi-coding-agent");

        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const root = mkdtempSync(join(tmpdir(), "campaign-pi-review-"));
        writeFileSync(
            join(root, "campaign-lot.json"),
            JSON.stringify({
                manifest: makeManifest(),
                candidateHash: "b".repeat(64),
                fingerprints: {},
            }),
        );
        writeFileSync(
            join(root, "published.json"),
            "captured evidence".repeat(5000),
        );
        const review = campaignReviewTemplate(root);
        review.cases[0].finding = "The response matches the captured evidence.";
        review.cases[0].checks["proposed-framing-is-saved"] = "passed";
        review.cases[0].evidence = ["published.json"];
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
            ai.fauxAssistantMessage([ai.fauxToolCall("ls", {})], {
                stopReason: "toolUse",
            }),
            (context) => {
                assert.match(
                    JSON.stringify(
                        context.messages.findLast(
                            (message) =>
                                message.role === "toolResult" &&
                                message.toolName === "ls",
                        ),
                    ),
                    /published\.json/,
                );
                return ai.fauxAssistantMessage(
                    [
                        ai.fauxToolCall("read", {
                            path: "published.json",
                            limit: 512,
                        }),
                    ],
                    { stopReason: "toolUse" },
                );
            },
            (context) => {
                const result = JSON.stringify(
                    context.messages.findLast(
                        (message) =>
                            message.role === "toolResult" &&
                            message.toolName === "read",
                    ),
                );
                assert.match(result, /captured evidence/);
                assert.match(result, /nextOffset/);
                if (changedEvidence)
                    writeFileSync(
                        join(root, "published.json"),
                        "changed after reading",
                    );
                return ai.fauxAssistantMessage(
                    qualificationReviewReport(review),
                );
            },
        ]);
        const events = [];
        await assert.rejects(
            runPiCampaignReview({
                root,
                template: campaignReviewTemplate(root),
                runtime,
                model: { ...faux.getModel(), provider: "openai" },
                transport: "mock",
                limits: {
                    maxInputTokens: 10000,
                    maxOutputTokens: 1000,
                    timeoutMs: 10000,
                },
                reserve: async () => {},
                settle: async () => {},
            }),
            /transport.*blocked/i,
        );
        const pending = runPiCampaignReview({
            root,
            reportRoot: root,
            template: campaignReviewTemplate(root),
            runtime,
            model: faux.getModel(),
            transport: "mock",
            limits: {
                maxInputTokens: 10000,
                maxOutputTokens: 1000,
                timeoutMs: 10000,
            },
            reserve: async (attempt) => events.push(`reserve:${attempt}`),
            settle: async (attempt) => events.push(`settle:${attempt}`),
        });
        if (changedEvidence) {
            await assert.rejects(pending, /stale/i);
            assert.match(
                readFileSync(join(root, "automated-review-report.md"), "utf8"),
                /captured evidence/,
            );
            return;
        }
        const result = await pending;
        assert.equal(result.status, "completed");
        assert.equal(
            result.review.cases[0].checks["proposed-framing-is-saved"],
            "passed",
        );
        assert.deepEqual(events, [
            "reserve:1",
            "settle:1",
            "reserve:2",
            "settle:2",
            "reserve:3",
            "settle:3",
        ]);
        assert.equal(faux.state.callCount, 3);
    });

test("a rejected assessment retains a developer report while reconciliation is blocked", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const { runCampaignReviewStage } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-investigator-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const mechanical = { completed: false, cleanupCompleted: true };
    writeFileSync(
        join(root, "campaign-result.json"),
        JSON.stringify(mechanical),
    );
    writeFileSync(
        join(root, "published.json"),
        "The documentary control timed out.",
    );
    const template = campaignReviewTemplate(root);
    const review = structuredClone(template);
    review.cases[0].finding =
        "Documentary control timed out before a useful handoff.";
    review.cases[0].checks["proposed-framing-is-saved"] = "fail";
    review.cases[0].evidence = ["published.json"];
    const report = `# Developer handoff\n\nDocumentary control timed out; inspect the attempt deadline before changing the model.\n\n## Assessment\n\n\`\`\`json\n${JSON.stringify(review)}\n\`\`\``;
    const runtime = await qualificationReviewRuntime();
    let requests = 0;
    const result = await runCampaignReviewStage({
        root,
        evidenceHash: template.evidenceHash,
        reconciled: false,
        review: (evidenceRoot) =>
            runPiCampaignReview({
                root: evidenceRoot,
                reportRoot: root,
                template,
                runtime,
                model: runtime.getModel("openai", "gpt-4o-mini"),
                transport: {
                    kind: "mock-openai",
                    fetch: () => async () => {
                        requests++;
                        return qualificationReviewResponse(report, requests);
                    },
                },
                limits: {
                    maxInputTokens: 32000,
                    maxOutputTokens: 1000,
                    timeoutMs: 10000,
                },
                reserve: async (attempt) =>
                    assert(attempt <= 2, "Analysis allowance exhausted"),
                settle: async () => {},
            }),
        assess: async () =>
            assert.fail("Invalid or unreconciled review cannot be assessed"),
    });
    assert.equal(result.status, "pending");
    assert.equal(result.reason, "analysis_reservation_unavailable");
    assert.equal(requests, 2);
    assert.match(
        readFileSync(join(root, "automated-review-report.md"), "utf8"),
        /inspect the attempt deadline/,
    );
    assert.equal(
        existsSync(join(root, "automated-review-assessment.json")),
        false,
    );
    assert.deepEqual(
        JSON.parse(readFileSync(join(root, "campaign-result.json"), "utf8")),
        mechanical,
    );
});

for (const settlementLost of [false, true])
    test(`Pi publishes provisional findings before request exhaustion without accepting an assessment (settlementLost=${settlementLost})`, async (t) => {
        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const { rmSync } = await import("node:fs");
        const root = mkdtempSync(
            join(tmpdir(), "campaign-provisional-report-"),
        );
        t.after(() => rmSync(root, { recursive: true, force: true }));
        writeFileSync(
            join(root, "campaign-lot.json"),
            JSON.stringify({
                manifest: makeManifest(),
                candidateHash: "b".repeat(64),
                fingerprints: {},
            }),
        );
        const template = campaignReviewTemplate(root);
        const runtime = await qualificationReviewRuntime();
        let requests = 0;
        let settlements = 0;
        const text =
            "# Provisional findings\n\nThe captured examination was interrupted. Inspect its original authority before changing model settings. This is not a completed assessment.\n";
        const result = await runPiCampaignReview({
            root,
            reportRoot: root,
            template,
            runtime,
            model: runtime.getModel("openai", "gpt-4o-mini"),
            transport: {
                kind: "mock-openai",
                fetch: () => async () => {
                    requests++;
                    return qualificationReviewResponse("", 1, {
                        name: "write",
                        arguments: {
                            path: "automated-review-report.md",
                            content: text,
                        },
                    });
                },
            },
            limits: { maxOutputTokens: 1000, timeoutMs: 10000 },
            reserve: async (attempt) =>
                assert(attempt <= 1, "Analysis allowance exhausted"),
            settle: async () => {
                settlements++;
                if (settlementLost)
                    throw new Error("Settlement acknowledgement lost");
            },
        });
        assert.equal(result.status, "pending");
        assert.equal(
            result.reason,
            settlementLost
                ? "analysis_settlement_unconfirmed"
                : "analysis_reservation_unavailable",
        );
        assert.equal(requests, 1);
        assert.equal(settlements, 1);
        assert.equal(
            existsSync(join(root, "automated-review-report.md")),
            true,
            "Known provisional findings must survive exhaustion without another model request",
        );
        assert.equal(
            readFileSync(join(root, "automated-review-report.md"), "utf8"),
            text,
        );
        const report = JSON.parse(
            readFileSync(join(root, "automated-review-report.json"), "utf8"),
        );
        assert.equal(report.complete, false);
        assert.equal(report.assessment, "pending");
        assert.equal(
            existsSync(join(root, "automated-review-result.json")),
            false,
        );
        assert.equal(
            existsSync(join(root, "automated-review-assessment.json")),
            false,
        );
    });

test("Pi receives its original remaining request authority on every investigation call", async (t) => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const { configurableCampaign } = await import(
        "../setup/qualification-v2.ts"
    );
    const { rmSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "campaign-review-authority-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const manifest = {
        ...configurableCampaign(),
        version: 3,
        batteryHash: "a".repeat(64),
        analysis: {
            scope: "evidence_review",
            accounting: "native_subscription",
            routes: [{ provider: "openai-codex", model: "gpt-6.1-sol" }],
            perLot: { requests: 2 },
            total: { requests: 2 },
            timeoutMs: 10000,
        },
    };
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest,
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(
        join(root, "published.json"),
        "Retained fixture observation.",
    );
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(root, "observations/after-cleanup"), { recursive: true });
    writeFileSync(join(root, "observations/after-cleanup/snapshot.json"), "{}");
    writeFileSync(
        join(root, "progress.jsonl"),
        [
            JSON.stringify({
                event: "started",
                scenario: manifest.scenarios[0].id,
            }),
            JSON.stringify({
                event: "finished",
                scenario: manifest.scenarios[0].id,
                executionIntegrity: "passed",
            }),
        ].join("\n"),
    );
    const runtime = await qualificationReviewRuntime("openai-codex");
    process.env.WORKBENCH_REVIEW_REASONING = "high";
    const payloads = [];
    let captureError;
    const result = await runPiCampaignReview({
        root,
        reportRoot: root,
        template: campaignReviewTemplate(root),
        runtime,
        model: runtime.getModel("openai-codex", "gpt-6.1-sol"),
        transport: {
            kind: "mock-openai",
            fetch: () => async (_url, init) => {
                try {
                    payloads.push(await qualificationReviewPayload(init));
                } catch (error) {
                    captureError = error;
                    throw error;
                }
                return qualificationReviewResponse("", payloads.length, {
                    name: "read",
                    arguments: { path: "published.json" },
                });
            },
        },
        limits: { timeoutMs: 10000 },
        reserve: async (attempt) => assert(attempt <= 2, "Allowance exhausted"),
        settle: async () => {},
    });
    assert.equal(result.status, "pending");
    if (captureError) throw captureError;
    assert.equal(payloads.length, 2, JSON.stringify(result));
    const pin = JSON.parse(
        readFileSync(join(root, "automated-review-mission.json"), "utf8"),
    );
    assert.deepEqual(pin.context.observationPrefixes, [
        "observations/after-cleanup/",
    ]);
    assert(
        Array.isArray(
            pin.context.scenarioDigests[manifest.scenarios[0].id].places,
        ),
        "The reviewer context must carry each scenario's digest",
    );
    assert.equal(
        pin.context.scenarioStatuses[manifest.scenarios[0].id],
        "completed",
    );
    assert.equal(
        pin.context.scenarioStatuses[manifest.scenarios[1].id],
        "not_run",
    );
    for (let index = 0; index < payloads.length; index++) {
        const payload = payloads[index];
        assert.equal(
            payload.prompt_cache_key,
            `review-${pin.evidenceHash.slice(0, 48)}`,
        );
        assert.equal(payload.prompt_cache_retention, undefined);
        assert.notEqual(payload.prompt_cache_options?.mode, "explicit");
        const text = JSON.stringify(payload);
        assert(
            text.includes(`this is reviewer call ${index + 1}.`),
            "The actual request ordinal must reach the provider",
        );
        assert(
            text.includes(
                `Remaining calls under the original lot ceiling: ${1 - index}.`,
            ),
            "The remaining original allowance must reach the provider",
        );
        assert(text.includes("Absolute analysis deadline:"));
    }
});

async function navigationFixture(t, prefix) {
    const { rmSync } = await import("node:fs");
    const { configurableCampaign } = await import(
        "../setup/qualification-v2.ts"
    );
    const root = mkdtempSync(join(tmpdir(), prefix));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const manifest = {
        ...configurableCampaign(),
        version: 3,
        batteryHash: "a".repeat(64),
        analysis: {
            scope: "evidence_review",
            accounting: "native_subscription",
            routes: [{ provider: "openai-codex", model: "gpt-6.1-sol" }],
            perLot: { requests: 2 },
            total: { requests: 2 },
            timeoutMs: 10000,
        },
    };
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest,
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    return { root, manifest };
}

test("campaign review navigation classifies started and failure-artifact scenarios from frozen evidence", async (t) => {
    const { mkdirSync, rmSync } = await import("node:fs");
    const { campaignReviewNavigation } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const { root, manifest } = await navigationFixture(
        t,
        "qualification-navigation-",
    );
    const [first, second] = manifest.scenarios.map((s) => s.id);
    const third = "scenario-failed-artifact";
    const fourth = "scenario-unrun";
    mkdirSync(join(root, third), { recursive: true });
    writeFileSync(join(root, third, "failure.json"), '{"step":"start"}');
    writeFileSync(
        join(root, "progress.jsonl"),
        [
            JSON.stringify({ event: "started", scenario: first }),
            JSON.stringify({
                event: "finished",
                scenario: first,
                executionIntegrity: "passed",
            }),
            JSON.stringify({ event: "started", scenario: second }),
            JSON.stringify({ event: "started", scenario: third }),
        ].join("\n"),
    );
    mkdirSync(join(root, first));
    writeFileSync(
        join(root, first, "agent-saved-framing.json"),
        JSON.stringify({
            content: {
                scope: "Claims",
                questions: [{ id: "claims", text: "Who pays?" }],
            },
            eventBasis: { kind: "none" },
        }),
    );
    writeFileSync(
        join(root, first, "published-backend.json"),
        JSON.stringify({
            lastMessage: {
                role: "assistant",
                bodyTextId: "retained",
                contentHash: "abc",
            },
        }),
    );
    mkdirSync(join(root, second));
    const replyText = "The analyst retains the scope decision.";
    const { sha256 } = await import(
        "../../../scripts/evaluations/qualification/protocol.ts"
    );
    writeFileSync(
        join(root, second, "published-backend.json"),
        JSON.stringify({
            publishedReply: { text: replyText, contentHash: sha256(replyText) },
        }),
    );
    const template = campaignReviewTemplate(root);
    const navigation = campaignReviewNavigation(root, template.evidenceHash, [
        first,
        second,
        third,
        fourth,
    ]);
    assert.deepEqual(navigation.scenarioDigests[second].reply, {
        status: "available",
        excerpt: replyText,
        truncated: false,
    });
    assert.equal(
        navigation.scenarioDigests[first].framing.content.scope,
        "Claims",
    );
    assert.deepEqual(navigation.scenarioDigests[first].reply, {
        status: "published_text_not_retained",
        contentHash: "abc",
    });
    writeFileSync(join(root, first, "published-backend.json"), "{}");
    assert.throws(
        () => campaignReviewNavigation(root, template.evidenceHash, [first]),
        { code: "ERR_ASSERTION" },
    );
    const invalidRoot = mkdtempSync(
        join(tmpdir(), "qualification-invalid-reply-"),
    );
    t.after(() => rmSync(invalidRoot, { recursive: true, force: true }));
    mkdirSync(join(invalidRoot, second));
    writeFileSync(
        join(invalidRoot, "campaign-lot.json"),
        readFileSync(join(root, "campaign-lot.json")),
    );
    writeFileSync(
        join(invalidRoot, second, "published-backend.json"),
        JSON.stringify({
            publishedReply: {
                text: replyText,
                contentHash: sha256("different text"),
            },
        }),
    );
    const tampered = campaignReviewTemplate(invalidRoot);
    assert.throws(
        () =>
            campaignReviewNavigation(invalidRoot, tampered.evidenceHash, [
                second,
            ]),
        /Published reply hash changed/,
    );
    assert.deepEqual(navigation.scenarioStatuses, {
        [first]: "completed",
        [second]: "started",
        [third]: "failed",
        [fourth]: "not_run",
    });
});

async function digestFixture(t) {
    const { mkdirSync } = await import("node:fs");
    const { campaignReviewNavigation } = await import(
        "../../../scripts/evaluations/qualification/campaign.ts"
    );
    const { root, manifest } = await navigationFixture(
        t,
        "qualification-navigation-capture-",
    );
    const failed = "scenario-failed-late";
    const raw = (directory, name, text) => {
        mkdirSync(join(root, directory), { recursive: true });
        writeFileSync(join(root, directory, name), text);
    };
    const place = (directory, name, content) =>
        raw(directory, name, JSON.stringify(content));
    /** Writes the numbered pages the runner exports; an unfinished export ends on a page that is not done. */
    const exported = (directory, stem, pages, { finished = true } = {}) => {
        for (const [index, rows] of pages.entries())
            place(directory, `${stem}-${index + 1}.json`, {
                page: rows,
                isDone: finished && index === pages.length - 1,
            });
    };
    place(failed, "failure.json", { step: "handoff" });
    return {
        scenarios: manifest.scenarios.map((s) => s.id),
        failed,
        place,
        raw,
        exported,
        /**
         * Retains one cleanup observation. It is finished once its inspection records a completion time; each export
         * is a list of pages, each page a list of rows, and an absent export is omitted. Returns the scenario's directory in it.
         */
        retain(
            name,
            completedAt,
            {
                scenario = failed,
                startedAt = 1,
                invocations,
                captures,
                scope,
                lastMessage,
                finished,
            } = {},
        ) {
            const prefix = `observations/${name}`;
            const directory = `${prefix}/${scenario}`;
            place(prefix, "inspection.json", { startedAt, completedAt });
            if (invocations)
                exported(directory, "invocations", invocations, { finished });
            if (captures)
                exported(directory, "captures", captures, { finished });
            if (scope || lastMessage)
                place(directory, "snapshot.json", {
                    ...(scope && {
                        framing: { content: { scope }, revision: 1 },
                    }),
                    lastMessage,
                });
            return directory;
        },
        digests(ids, includeDigests = true) {
            const template = campaignReviewTemplate(root);
            return campaignReviewNavigation(
                root,
                template.evidenceHash,
                ids,
                includeDigests,
            ).scenarioDigests;
        },
    };
}

test("campaign review digest counts every exported page of a finished scenario", async (t) => {
    const fixture = await digestFixture(t);
    const [finished] = fixture.scenarios;
    // The export writes one numbered file per page; the last page is empty.
    fixture.exported(finished, "invocations", [
        [{ id: "a" }],
        [{ id: "b" }],
        [],
    ]);
    fixture.exported(finished, "captures", [[{ id: "c" }, { id: "d" }]]);
    const digest = fixture.digests([finished])[finished];
    assert.deepEqual(digest.invocationExport, { rows: 2, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 2, complete: true });
    assert.deepEqual(digest.files.toSorted(), [
        `${finished}/captures-1.json`,
        `${finished}/invocations-1.json`,
    ]);
});

test("campaign review digest reads a failed scenario from the newest finished observation by completion time", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    // A rerun cleanup leaves several observations; random directory names do not order them.
    fixture.retain("after-cleanup-11111111", 100, {
        invocations: [[{}], []],
        captures: [[{}]],
        scope: "Older capture",
    });
    const newer = fixture.retain("after-cleanup-99999999", 200, {
        invocations: [[{}], [{}], []],
        captures: [[{}], [{}, {}]],
        scope: "Newer capture",
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.invocationExport, { rows: 2, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 3, complete: true });
    assert.equal(digest.framing.content.scope, "Newer capture");
    assert.deepEqual(digest.reply, { status: "unavailable" });
    assert.deepEqual(digest.files.toSorted(), [
        `${newer}/captures-1.json`,
        `${newer}/invocations-1.json`,
        `${newer}/snapshot.json`,
    ]);
});

test("campaign review digest lists finished observations before interrupted ones even when an interrupted one started later", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    fixture.retain("before-cleanup-11111111", 100, {
        invocations: [[{}], [{}], []],
        captures: [[{}, {}]],
    });
    // The interrupted observation started after the finished one completed, as in a real failed lot, and keeps more rows.
    fixture.retain("after-cleanup-22222222", null, {
        startedAt: 500,
        invocations: [[{}], [{}], [{}]],
        scope: "Interrupted capture",
        finished: false,
    });
    fixture.retain("after-cleanup-33333333", 300, {
        captures: [[{}]],
        finished: false,
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.invocationExport, { rows: 2, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 2, complete: true });
    assert.equal(digest.framing.content.scope, "Interrupted capture");
    assert.deepEqual(
        digest.places.map(({ path, state }) => [path, state]),
        [
            [`${failed}/`, "scenario"],
            [
                `observations/after-cleanup-33333333/${failed}/`,
                "finished_observation",
            ],
            [
                `observations/before-cleanup-11111111/${failed}/`,
                "finished_observation",
            ],
            [
                `observations/after-cleanup-22222222/${failed}/`,
                "unfinished_observation",
            ],
        ],
    );
});

test("campaign review digest reports the first partial export as incomplete rather than hiding it", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    fixture.retain("after-cleanup-11111111", null, {
        startedAt: 10,
        invocations: [[{}]],
        finished: false,
    });
    const newest = fixture.retain("after-cleanup-22222222", null, {
        startedAt: 20,
        invocations: [[{}], [{}], [{}]],
        finished: false,
    });
    fixture.retain("after-cleanup-33333333", 300, {
        captures: [[{}]],
        finished: false,
    });
    const digest = fixture.digests([failed])[failed];
    // Interrupted observations are read newest start first, and the first partial export wins.
    assert.deepEqual(digest.invocationExport, { rows: 3, complete: false });
    assert.deepEqual(digest.captureExport, { rows: 1, complete: false });
    assert(digest.files.includes(`${newest}/invocations-1.json`));
    assert(
        digest.files.includes(
            `observations/after-cleanup-33333333/${failed}/captures-1.json`,
        ),
    );
});

test("campaign review digest takes each export from the newest observation that holds it complete", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    // A post-cleanup capture exports captures but no invocations.
    fixture.retain("before-cleanup-11111111", 100, {
        invocations: [[{}], []],
        captures: [[{}]],
    });
    fixture.retain("after-cleanup-22222222", 200, {
        captures: [[{}, {}, {}]],
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.invocationExport, { rows: 1, complete: true });
    assert.deepEqual(digest.captureExport, { rows: 3, complete: true });
});

test("campaign review digest lists only the observations that hold the scenario, matched by exact id", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    // A neighbouring scenario whose id extends this one, and an observation that holds nothing for this scenario.
    fixture.retain("after-cleanup-11111111", 100, {
        scenario: `${failed}-repeat-2`,
        captures: [[{}]],
    });
    fixture.retain("after-cleanup-22222222", null);
    const own = fixture.retain("after-cleanup-33333333", 200, {
        captures: [[{}]],
    });
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(
        digest.places.map(({ path }) => path),
        [`${failed}/`, `${own}/`],
    );
});

test("campaign review digest keeps an observation without an inspection as an interrupted one", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    const directory = `observations/after-cleanup-11111111/${failed}`;
    fixture.exported(directory, "captures", [[{}, {}]]);
    const digest = fixture.digests([failed])[failed];
    assert.deepEqual(digest.places, [
        { path: `${failed}/`, state: "scenario" },
        { path: `${directory}/`, state: "unfinished_observation" },
    ]);
    assert.deepEqual(digest.captureExport, { rows: 2, complete: true });
});

test("campaign review digest keeps the framing origin and the saved, published, snapshot precedence", async (t) => {
    const fixture = await digestFixture(t);
    const [saved, published, snapshot] = fixture.scenarios;
    const framing = (scope, origin) => ({
        content: { scope },
        origin,
        revision: 1,
    });
    fixture.place(saved, "agent-saved-framing.json", framing("Saved", "agent"));
    fixture.place(saved, "published-backend.json", {
        framing: framing("Published", "agent"),
    });
    fixture.place(saved, "snapshot.json", {
        framing: framing("Snapshot", "agent"),
    });
    fixture.place(published, "published-backend.json", {
        framing: framing("Published", "agent"),
    });
    fixture.place(published, "snapshot.json", {
        framing: framing("Snapshot", "agent"),
    });
    fixture.place(snapshot, "snapshot.json", {
        framing: framing("Snapshot", "initial"),
    });
    const digests = fixture.digests([saved, published, snapshot]);
    assert.equal(digests[saved].framing.content.scope, "Saved");
    assert.equal(digests[published].framing.content.scope, "Published");
    assert.equal(digests[snapshot].framing.content.scope, "Snapshot");
    assert.equal(digests[snapshot].framing.origin, "initial");
});

test("campaign review digest says a published reply exists when only its identity is retained", async (t) => {
    const fixture = await digestFixture(t);
    const { failed } = fixture;
    const [userOnly] = fixture.scenarios;
    // A failed scenario writes no published-backend.json; its snapshot still names the last message.
    fixture.retain("after-cleanup-11111111", 100, {
        lastMessage: {
            _id: "message-1",
            role: "assistant",
            bodyTextId: "text-1",
            contentHash: "hash-1",
        },
    });
    fixture.place(userOnly, "snapshot.json", {
        lastMessage: { role: "user", contentHash: "hash-2" },
    });
    const digests = fixture.digests([failed, userOnly]);
    assert.deepEqual(digests[failed].reply, {
        status: "published_text_not_retained",
        messageId: "message-1",
        contentHash: "hash-1",
    });
    assert.deepEqual(digests[userOnly].reply, { status: "unavailable" });
});

test("campaign review digest flags a reply excerpt cut at the preview limit without splitting a character", async (t) => {
    const { sha256 } = await import(
        "../../../scripts/evaluations/qualification/protocol.ts"
    );
    const { REVIEW_EVIDENCE_POLICY } = await import(
        "../../../convex/resourcePolicy.ts"
    );
    const limit = REVIEW_EVIDENCE_POLICY.searchPreviewCharacters;
    const fixture = await digestFixture(t);
    const [exact, longer] = fixture.scenarios;
    const reply = (text) => ({
        publishedReply: { text, contentHash: sha256(text) },
    });
    const fits = "a".repeat(limit);
    // The emoji is one character made of two UTF-16 units, straddling the limit.
    const cut = `${"a".repeat(limit - 1)}😀b`;
    fixture.place(exact, "published-backend.json", reply(fits));
    fixture.place(longer, "published-backend.json", reply(cut));
    const digests = fixture.digests([exact, longer]);
    assert.deepEqual(digests[exact].reply, {
        status: "available",
        excerpt: fits,
        truncated: false,
    });
    assert.equal(digests[longer].reply.truncated, true);
    assert(digests[longer].reply.excerpt.isWellFormed());
    assert(digests[longer].reply.excerpt.endsWith("😀"));
});

test("campaign review digest tells an empty complete export from an absent one", async (t) => {
    const fixture = await digestFixture(t);
    const [empty] = fixture.scenarios;
    const { failed } = fixture;
    fixture.exported(empty, "captures", [[]]);
    const digests = fixture.digests([empty, failed]);
    assert.deepEqual(digests[empty].captureExport, { rows: 0, complete: true });
    assert.equal(digests[empty].invocationExport, null);
    assert.equal(digests[failed].captureExport, null);
    assert.equal(digests[failed].invocationExport, null);
});

test("campaign review digest names the file of an exported page it cannot read", async (t) => {
    const noRows = await digestFixture(t);
    const [first] = noRows.scenarios;
    noRows.place(first, "invocations-1.json", { isDone: true });
    assert.throws(() => noRows.digests([first]), {
        code: "ERR_ASSERTION",
        message: new RegExp(`${first}/invocations-1.json`),
    });
    const truncated = await digestFixture(t);
    truncated.raw(first, "captures-1.json", '{"page":[{}');
    assert.throws(() => truncated.digests([first]), {
        code: "ERR_ASSERTION",
        message: new RegExp(`${first}/captures-1.json`),
    });
    const inspection = await digestFixture(t);
    inspection.raw(
        "observations/after-cleanup-11111111",
        "inspection.json",
        "{",
    );
    assert.throws(() => inspection.digests([first]), {
        code: "ERR_ASSERTION",
        message: /observations\/after-cleanup-11111111\/inspection\.json/,
    });
});

test("campaign review navigation without digests does not read observation inspections", async (t) => {
    const fixture = await digestFixture(t);
    fixture.raw("observations/after-cleanup-11111111", "inspection.json", "{");
    assert.deepEqual(fixture.digests(fixture.scenarios, false), {});
});

test("native report writes preserve revisions outside frozen evidence and refuse other paths", async (t) => {
    const { basename } = await import("node:path");
    const { mkdirSync, readdirSync, rmSync } = await import("node:fs");

    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-report-scope-"));
    const reportRoot = join(tmpdir(), `${basename(root)}-reports`);
    const escaped = join(tmpdir(), `${basename(root)}-escaped.md`);
    mkdirSync(reportRoot);
    t.after(() => {
        rmSync(root, { recursive: true, force: true });
        rmSync(reportRoot, { recursive: true, force: true });
        rmSync(escaped, { force: true });
    });
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "Original frozen evidence.");
    const template = campaignReviewTemplate(root);
    const runtime = await qualificationReviewRuntime();
    const faux = ai.fauxProvider();
    runtime.registerNativeProvider(faux.provider);
    const drafts = [
        "# Findings\n\nFirst source-supported suspect.",
        "# Findings\n\nUpdated finding with a discriminating check.",
    ];
    faux.setResponses([
        ai.fauxAssistantMessage(
            [
                {
                    ...ai.fauxToolCall("write", {
                        path: "published.json",
                        content: "Overwritten",
                    }),
                    id: "deny-evidence",
                },
                {
                    ...ai.fauxToolCall("write", {
                        path: escaped,
                        content: "Escaped",
                    }),
                    id: "deny-escape",
                },
                ...drafts.map((content, index) => ({
                    ...ai.fauxToolCall("write", {
                        path: "automated-review-report.md",
                        content,
                    }),
                    id: `draft-${index}`,
                })),
            ],
            { stopReason: "toolUse" },
        ),
    ]);
    const result = await runPiCampaignReview({
        root,
        reportRoot,
        template,
        runtime,
        model: faux.getModel(),
        transport: "mock",
        limits: { timeoutMs: 10000 },
        reserve: async (attempt) => assert(attempt <= 1),
        settle: async () => {},
    });
    assert.equal(result.status, "pending");
    assert.equal(faux.state.callCount, 1);
    assert.equal(
        readFileSync(join(root, "published.json"), "utf8"),
        "Original frozen evidence.",
    );
    assert.equal(existsSync(join(root, "automated-review-report.md")), false);
    assert.equal(existsSync(escaped), false);
    assert.equal(
        readFileSync(join(reportRoot, "automated-review-report.md"), "utf8"),
        drafts[1],
    );
    const revisions = readdirSync(reportRoot)
        .filter((name) => /^automated-review-report-.*\.md$/.test(name))
        .map((name) => readFileSync(join(reportRoot, name), "utf8"));
    assert.deepEqual(new Set(revisions), new Set(drafts));
    assert.equal(
        campaignReviewTemplate(root).evidenceHash,
        template.evidenceHash,
    );
    assert.equal(existsSync(join(root, "automated-review-result.json")), false);
});

test("retained investigator v1 keeps its read-only request contract and original deadline", async (t) => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const { rmSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "campaign-legacy-investigator-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "Retained observation.");
    const template = campaignReviewTemplate(root);
    const runtime = await qualificationReviewRuntime();
    let requests = 0;
    const payloads = [];
    const options = {
        root,
        reportRoot: root,
        template,
        runtime,
        model: runtime.getModel("openai", "gpt-4o-mini"),
        transport: {
            kind: "mock-openai",
            fetch: () => async (_url, init) => {
                payloads.push(await qualificationReviewPayload(init));
                requests++;
                return qualificationReviewResponse("", 1);
            },
        },
        limits: { maxOutputTokens: 1000, timeoutMs: 10000 },
        reserve: async () => {
            throw new Error("Not dispatched");
        },
        settle: async () => {},
    };
    assert.equal((await runPiCampaignReview(options)).status, "pending");
    const path = join(root, "automated-review-mission.json");
    const pin = JSON.parse(readFileSync(path, "utf8"));
    delete pin.context.scenarioDigests;
    pin.protocol = "investigator_v1";
    pin.mission =
        "Investigate the frozen evidence with read-only tools and return a final developer handoff.";
    pin.missionHash = sha256(pin.mission);
    const retained = JSON.stringify(pin);
    writeFileSync(path, retained);
    const result = await runPiCampaignReview({
        ...options,
        reserve: async (attempt) => assert(attempt <= 1),
    });
    assert.equal(result.status, "pending");
    assert.equal(requests, 1);
    const wire = JSON.stringify(payloads[0]);
    assert.match(wire, /"name":"read"/);
    assert.doesNotMatch(wire, /"name":"write"|Host pacing note/);
    assert.equal(readFileSync(path, "utf8"), retained);
});

test("a length-limited diagnostic remains available without accepting assessment", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-review-partial-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const template = campaignReviewTemplate(root);
    const runtime = await qualificationReviewRuntime();
    const faux = ai.fauxProvider();
    runtime.registerNativeProvider(faux.provider);
    const text =
        "# Findings\n\nUseful partial diagnosis: inspect the captured operation and its archived owner.";
    faux.setResponses([
        ai.fauxAssistantMessage(text, { stopReason: "length" }),
    ]);
    const events = [];
    const result = await runPiCampaignReview({
        root,
        reportRoot: root,
        template,
        runtime,
        model: faux.getModel(),
        transport: "mock",
        limits: {
            maxInputTokens: 32000,
            maxOutputTokens: 1000,
            timeoutMs: 10000,
        },
        reserve: async () => {
            events.push("reserve");
        },
        settle: async () => {
            events.push("settle");
        },
    });
    assert.equal(result.status, "pending");
    assert.equal(
        readFileSync(join(root, "automated-review-report.md"), "utf8"),
        text,
    );
    const report = JSON.parse(
        readFileSync(join(root, "automated-review-report.json"), "utf8"),
    );
    assert.equal(report.assessment, "pending");
    assert.equal(report.complete, false);
    assert.deepEqual(events, ["reserve", "settle"]);
    assert.equal(faux.state.callCount, 1);
});

test("a completed diagnostic survives a lost reviewer settlement acknowledgement without another call", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-report-settlement-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const template = campaignReviewTemplate(root);
    const runtime = await qualificationReviewRuntime();
    let requests = 0;
    const text =
        "# Findings\n\nSource-supported suspect: the billing observation is not marked final. Verify the settlement owner.\n";
    const result = await runPiCampaignReview({
        root,
        reportRoot: root,
        template,
        runtime,
        model: runtime.getModel("openai", "gpt-4o-mini"),
        transport: {
            kind: "mock-openai",
            fetch: () => async () => {
                requests++;
                return qualificationReviewResponse(text, 2);
            },
        },
        limits: {
            maxInputTokens: 32000,
            maxOutputTokens: 1000,
            timeoutMs: 10000,
        },
        reserve: async () => {},
        settle: async () => {
            throw new Error("Settlement acknowledgement lost");
        },
    });
    assert.equal(result.status, "pending");
    assert.equal(requests, 1);
    assert.equal(
        readFileSync(join(root, "automated-review-report.md"), "utf8"),
        text,
    );
    assert.equal(
        JSON.parse(
            readFileSync(join(root, "automated-review-report.json"), "utf8"),
        ).assessment,
        "pending",
    );
});

test("report filesystem failure stays explicit and cannot prevent known usage settlement", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const { mkdirSync, renameSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "campaign-report-io-"));
    const reportRoot = join(root, "reports");
    mkdirSync(reportRoot);
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    const template = campaignReviewTemplate(root);
    const runtime = await qualificationReviewRuntime();
    let settled = 0;
    let requests = 0;
    await assert.rejects(
        runPiCampaignReview({
            root,
            reportRoot,
            template,
            runtime,
            model: runtime.getModel("openai", "gpt-4o-mini"),
            transport: {
                kind: "mock-openai",
                fetch: () => async () => {
                    requests++;
                    renameSync(reportRoot, `${reportRoot}-retained`);
                    writeFileSync(reportRoot, "Directory no longer available");
                    return qualificationReviewResponse(
                        "# Findings\n\nUseful diagnostic before I/O failure.",
                        2,
                    );
                },
            },
            limits: {
                maxInputTokens: 32000,
                maxOutputTokens: 1000,
                timeoutMs: 10000,
            },
            reserve: async () => {},
            settle: async () => {
                settled++;
            },
        }),
        { code: "ENOTDIR" },
    );
    assert.equal(settled, 1);
    assert.equal(requests, 1);
});

for (const shape of ["bare-json", "assessment-only"])
    test(`new investigator requires a developer handoff before accepting assessment (${shape})`, async () => {
        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const root = mkdtempSync(join(tmpdir(), "campaign-review-envelope-"));
        writeFileSync(
            join(root, "campaign-lot.json"),
            JSON.stringify({
                manifest: makeManifest(),
                candidateHash: "b".repeat(64),
                fingerprints: {},
            }),
        );
        writeFileSync(
            join(root, "published.json"),
            "Synthetic retained result.",
        );
        const review = campaignReviewTemplate(root);
        review.cases[0].finding =
            "The saved result matches the captured evidence.";
        review.cases[0].checks["proposed-framing-is-saved"] = "passed";
        review.cases[0].evidence = ["published.json"];
        const appendix = `## Assessment\n\n\`\`\`json\n${JSON.stringify(review)}\n\`\`\``;
        const first = shape === "bare-json" ? JSON.stringify(review) : appendix;
        const report = `# Findings\n\nThe captured result supports the saved finding.\n\n${appendix}`;
        const runtime = await qualificationReviewRuntime();
        let calls = 0;
        let settled = 0;
        const result = await runPiCampaignReview({
            root,
            reportRoot: root,
            template: review,
            runtime,
            model: runtime.getModel("openai", "gpt-4o-mini"),
            transport: {
                kind: "mock-openai",
                fetch: () => async () => {
                    assert(++calls <= 2);
                    return qualificationReviewResponse(
                        calls === 1 ? first : report,
                        2,
                    );
                },
            },
            limits: {
                maxInputTokens: 32000,
                maxOutputTokens: 1000,
                timeoutMs: 10000,
            },
            reserve: async () => {},
            settle: async () => {
                settled++;
            },
        });
        assert.equal(result.status, "completed");
        assert.equal(
            calls,
            2,
            "The new protocol must correct a missing handoff",
        );
        assert.equal(settled, 2);
        assert.equal(
            readFileSync(join(root, "automated-review-report-1.md"), "utf8"),
            first,
        );
        assert.equal(
            readFileSync(join(root, "automated-review-report.md"), "utf8"),
            report,
        );
    });

test("malformed assessment formatting stays within its review deadline", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-review-whitespace-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "Synthetic captured result.");
    const review = campaignReviewTemplate(root);
    review.cases[0].finding = "The saved result matches the captured evidence.";
    review.cases[0].checks["proposed-framing-is-saved"] = "passed";
    review.cases[0].evidence = ["published.json"];
    const runtime = await qualificationReviewRuntime();
    let calls = 0;
    const deadline = 1000;
    const begun = performance.now();
    const result = await runPiCampaignReview({
        root,
        reportRoot: root,
        template: review,
        runtime,
        model: runtime.getModel("openai", "gpt-4o-mini"),
        transport: {
            kind: "mock-openai",
            fetch: () => async () => {
                assert(++calls <= 2, "Format correction must remain bounded");
                const text =
                    calls === 1
                        ? `# Findings\n\nUseful diagnosis.\n\n## Assessment${"\n".repeat(65536)}not fenced JSON`
                        : `# Findings\n\nThe captured result supports the finding.\n\n## Assessment\n\n\`\`\`json\n${JSON.stringify(review)}\n\`\`\``;
                return qualificationReviewResponse(text, 2);
            },
        },
        limits: {
            maxInputTokens: 200000,
            maxOutputTokens: 1000,
            timeoutMs: deadline,
        },
        reserve: async () => {},
        settle: async () => {},
    });
    assert.equal(result.status, "completed");
    assert.equal(calls, 2);
    assert(
        performance.now() - begun < deadline,
        "Malformed whitespace must not block the review deadline",
    );
});

test("Pi corrects assessment format in its existing session without losing the original report", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const { qualificationReviewPayload } = await import(
        "../setup/qualification-review.ts"
    );
    const root = mkdtempSync(join(tmpdir(), "campaign-format-feedback-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "The saved framing matches.");
    const template = campaignReviewTemplate(root);
    const review = structuredClone(template);
    review.cases[0].finding =
        "The saved framing matches the inspected evidence.";
    review.cases[0].evidence = ["published.json"];
    review.cases[0].checks["proposed-framing-is-saved"] = "pass";
    const invalid = `# Findings\n\nSaved framing matches.\n\n## Assessment\n\`\`\`json\n${JSON.stringify(review)}\n\`\`\``;
    const runtime = await qualificationReviewRuntime();
    const requests = [];
    const result = await runPiCampaignReview({
        root,
        reportRoot: root,
        template,
        runtime,
        model: runtime.getModel("openai", "gpt-4o-mini"),
        transport: {
            kind: "mock-openai",
            fetch: () => async (_input, init) => {
                const body = await qualificationReviewPayload(init);
                requests.push(body);
                if (requests.length === 3) {
                    assert.match(
                        JSON.stringify(body.input),
                        /Invalid review verdict/,
                    );
                    assert.match(
                        JSON.stringify(body.input),
                        /passed.*failed.*inconclusive/,
                    );
                    review.cases[0].checks["proposed-framing-is-saved"] =
                        "passed";
                }
                const text =
                    requests.length <= 2
                        ? invalid
                        : `# Findings\n\nSaved framing matches.\n\n## Assessment\n\`\`\`json\n${JSON.stringify(review)}\n\`\`\``;
                return qualificationReviewResponse(text, requests.length);
            },
        },
        limits: {
            maxInputTokens: 32000,
            maxOutputTokens: 1000,
            timeoutMs: 10000,
        },
        reserve: async (attempt) =>
            assert(attempt <= 3, "Analysis allowance exhausted"),
        settle: async () => {},
    });
    assert.equal(result.status, "completed");
    assert.equal(
        result.review.cases[0].checks["proposed-framing-is-saved"],
        "passed",
    );
    assert.equal(requests.length, 3);
    assert.equal(
        readFileSync(join(root, "automated-review-report-2.md"), "utf8"),
        invalid,
    );
    assert.match(
        readFileSync(join(root, "automated-review-report.md"), "utf8"),
        /"passed"/,
    );
});

test("Pi corrects annotated evidence filenames without losing its diagnostic or repeating workflow effects", async () => {
    const { runPiCampaignReview } = await import(
        "../../../scripts/evaluations/qualification/campaign-review.ts"
    );
    const { qualificationReviewPayload } = await import(
        "../setup/qualification-review.ts"
    );
    const f = await reviewerReasoningFixture("openai");
    const review = structuredClone(f.review);
    review.cases[0].evidence = ["published.json: record 32"];
    const invalid = qualificationReviewReport(review);
    let transportFailure;
    f.options.transport.fetch = () => async (_input, init) => {
        try {
            const body = await qualificationReviewPayload(init);
            f.requests.push(body);
            assert(
                f.requests.length <= 2,
                "Only the original review and its correction are authorized",
            );
            if (f.requests.length === 2) {
                assert.match(
                    JSON.stringify(body.input),
                    /Invalid review evidence reference/,
                );
                assert.match(
                    JSON.stringify(body.input),
                    /published\.json: record 32/,
                );
                review.cases[0].evidence = ["published.json"];
            }
            return qualificationReviewResponse(
                qualificationReviewReport(review),
                f.requests.length,
                null,
            );
        } catch (error) {
            transportFailure = error;
            throw error;
        }
    };
    const result = await runPiCampaignReview(f.options);
    if (transportFailure) throw transportFailure;
    assert.equal(
        result.status,
        "completed",
        JSON.stringify({ result, requests: f.requests.length }),
    );
    assert.deepEqual(result.review.cases[0].evidence, ["published.json"]);
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.reservations, [1, 2]);
    assert.deepEqual(f.settlements, [1, 2]);
    assert.equal(
        readFileSync(
            join(f.options.root, "automated-review-report-1.md"),
            "utf8",
        ),
        invalid,
    );
});

for (const damage of ["changed", "missing"]) {
    test(`Pi never treats ${damage} indexed evidence as correctable model formatting`, async () => {
        const { runPiCampaignReview } = await import(
            "../../../scripts/evaluations/qualification/campaign-review.ts"
        );
        const f = await reviewerReasoningFixture("openai");
        f.options.transport.fetch = () => async () => {
            f.requests.push("dispatched");
            const path = join(f.options.root, "published.json");
            if (damage === "changed") writeFileSync(path, "Altered evidence");
            else unlinkSync(path);
            return qualificationReviewResponse(
                qualificationReviewReport(f.review),
                1,
                null,
            );
        };
        await assert.rejects(
            () => runPiCampaignReview(f.options),
            damage === "changed" ? /Stale campaign evidence/ : /ENOENT/,
        );
        assert.equal(f.requests.length, 1);
        assert.deepEqual(f.settlements, [1]);
    });
}

test("automated review rejects a symlink even when it was indexed", () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-review-symlink-"));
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
    writeFileSync(join(root, "published.json"), "captured");
    symlinkSync("published.json", join(root, "link.json"));
    const review = campaignReviewTemplate(root);
    review.cases[0].finding = "The requested observation is available.";
    review.cases[0].evidence = ["link.json"];
    assert.throws(() => validateCampaignReview(root, review), /symlink/);
});

test("recovery excludes automated review artifacts from the next evidence revision", () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-review-artifacts-"));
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
    const first = campaignReviewTemplate(root);
    writeFileSync(join(root, "review-template.json"), JSON.stringify(first));
    writeFileSync(join(root, "automated-review-journal.jsonl"), "{}\n");
    writeFileSync(join(root, "automated-review-result-abc.json"), "{}\n");
    const second = campaignReviewTemplate(root, { recovery: true });
    assert.equal(second.evidenceHash, first.evidenceHash);
});
