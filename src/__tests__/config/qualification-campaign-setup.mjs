// Shared setup for the split qualification-campaign Node suites.
// Owns the campaign environment hook, fixtures, imports and helpers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test, { beforeEach } from "node:test";
import {
    analysisMandateSchema,
    campaignManifestSchema,
} from "../../../convex/qualificationCampaignPolicy.ts";
import {
    qualificationReviewApiAnalysis,
    qualificationReviewCodexCredential,
    qualificationReviewDefaultModelRuntime,
    qualificationReviewPayload,
    qualificationReviewReport,
    qualificationReviewResponse,
    qualificationReviewRuntime,
} from "../setup/qualification-review.ts";

// Most legacy fixtures use non-reasoning API/faux models; reasoning cases control their own environment.
beforeEach((t) => {
    const previous = process.env.WORKBENCH_REVIEW_REASONING;
    process.env.WORKBENCH_REVIEW_REASONING = "off";
    t.after(() => {
        if (previous === undefined)
            delete process.env.WORKBENCH_REVIEW_REASONING;
        else process.env.WORKBENCH_REVIEW_REASONING = previous;
    });
});

import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../../scripts/evaluations/workbench-browser/campaign.ts";
import { sha256 } from "../../../scripts/evaluations/workbench-browser/protocol.ts";

const makeManifest = () => ({
    version: 2,
    key: "prepared",
    objective: "Qualify the protected Workbench path",
    capability: "workbench",
    mode: "deterministic",
    batteryHash: sha256(
        readFileSync(
            "scripts/evaluations/workbench-browser/browser-cases.json",
        ),
    ),
    expectations: [
        { id: "initial-framing", checks: ["proposed-framing-is-saved"] },
    ],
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
    correctionPaths: ["convex/execution"],
    maximumLots: 2,
    repetitionsPerCandidate: 1,
    expiresAt: Date.now() + 60000,
    perLot: { model: 0, search: 0, acquisition: 0, costUsd: 0 },
    total: { model: 0, search: 0, acquisition: 0, costUsd: 0 },
});

import {
    acquireCampaignLock,
    assessCampaignLot,
    campaignReviewTemplate,
    validateCampaignReview,
} from "../../../scripts/evaluations/workbench-browser/campaign.ts";

async function reviewerReasoningFixture(
    provider = "openai-codex",
    modelId = provider === "openai" ? "gpt-4o-mini" : "gpt-6.1-sol",
) {
    const root = mkdtempSync(join(tmpdir(), "campaign-reasoning-"));
    writeFileSync(
        join(root, "campaign-lot.json"),
        JSON.stringify({
            manifest: makeManifest(),
            candidateHash: "b".repeat(64),
            fingerprints: {},
        }),
    );
    writeFileSync(join(root, "published.json"), "Saved framing matches.");
    const template = campaignReviewTemplate(root);
    const review = structuredClone(template);
    review.cases[0].finding = "Saved framing matches the inspected evidence.";
    review.cases[0].evidence = ["published.json"];
    const runtime = await qualificationReviewRuntime(provider);
    const requests = [];
    const reservations = [];
    const settlements = [];
    return {
        review,
        requests,
        reservations,
        settlements,
        options: {
            root,
            reportRoot: root,
            template,
            runtime,
            model: runtime.getModel(provider, modelId),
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
            reserve: async (attempt) => reservations.push(attempt),
            settle: async (attempt) => settlements.push(attempt),
        },
    };
}

async function withReviewerReasoningProject(
    run,
    { environment, shared, linked = false } = {},
) {
    const cwd = process.cwd();
    const previous = process.env.WORKBENCH_REVIEW_REASONING;
    const project = mkdtempSync(join(tmpdir(), "reviewer-project-"));
    execFileSync("git", ["init", "-q", project], {
        env: {
            ...process.env,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
        },
    });
    const resources = ".agents/skills/workbench-evaluation/references";
    mkdirSync(join(project, resources), { recursive: true });
    copyFileSync(
        join(cwd, resources, "reviewer-mission.md"),
        join(project, resources, "reviewer-mission.md"),
    );
    if (shared !== undefined)
        writeFileSync(
            join(project, ".env.local"),
            `WORKBENCH_REVIEW_REASONING=${shared}\n`,
        );
    let selected = project;
    if (linked) {
        const gitEnv = {
            ...process.env,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
        };
        execFileSync(
            "git",
            [
                "-C",
                project,
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.com",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
                "commit",
                "--allow-empty",
                "-qm",
                "fixture",
            ],
            { env: gitEnv },
        );
        selected = join(project, "linked");
        execFileSync(
            "git",
            [
                "-C",
                project,
                "worktree",
                "add",
                "--detach",
                "-q",
                selected,
                "HEAD",
            ],
            { env: gitEnv },
        );
        mkdirSync(join(selected, resources), { recursive: true });
        copyFileSync(
            join(cwd, resources, "reviewer-mission.md"),
            join(selected, resources, "reviewer-mission.md"),
        );
        writeFileSync(
            join(selected, ".env.local"),
            "WORKBENCH_REVIEW_REASONING=xhigh\n",
        );
    }
    if (environment === undefined)
        delete process.env.WORKBENCH_REVIEW_REASONING;
    else process.env.WORKBENCH_REVIEW_REASONING = environment;
    process.chdir(selected);
    try {
        return await run(project);
    } finally {
        process.chdir(cwd);
        if (previous === undefined)
            delete process.env.WORKBENCH_REVIEW_REASONING;
        else process.env.WORKBENCH_REVIEW_REASONING = previous;
    }
}

import { sourcesBatterySchema } from "../../../scripts/evaluations/workbench-browser/protocol.ts";

export {
    acquireCampaignLock,
    analysisMandateSchema,
    assert,
    assessCampaignLot,
    campaignManifestSchema,
    campaignReviewTemplate,
    copyFileSync,
    execFileSync,
    existsSync,
    join,
    makeManifest,
    mkdirSync,
    mkdtempSync,
    qualificationReviewApiAnalysis,
    qualificationReviewCodexCredential,
    qualificationReviewDefaultModelRuntime,
    qualificationReviewPayload,
    qualificationReviewReport,
    qualificationReviewResponse,
    qualificationReviewRuntime,
    readFileSync,
    reviewerReasoningFixture,
    runCampaign,
    sha256,
    sourcesBatterySchema,
    symlinkSync,
    test,
    tmpdir,
    unlinkSync,
    validateCampaignReview,
    withReviewerReasoningProject,
    writeFileSync,
};
