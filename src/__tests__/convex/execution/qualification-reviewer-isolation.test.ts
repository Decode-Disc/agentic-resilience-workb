import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    completeDefaultReviewerAnalysis,
    prepareCampaignReviewer,
} from "@evaluations/qualification/campaign-review";
import { afterEach, expect, test, vi } from "vitest";
import {
    qualificationReviewCodexCredential,
    qualificationReviewDefaultModel,
} from "@/__tests__/setup/qualification-review";

afterEach(() => vi.unstubAllEnvs());

test("the reviewer ignores the operator's personal Pi models and sign-ins", async () => {
    const personal = mkdtempSync(join(tmpdir(), "pi-personal-fixture-"));
    writeFileSync(
        join(personal, "auth.json"),
        JSON.stringify({
            "openai-codex": qualificationReviewCodexCredential(),
        }),
    );
    writeFileSync(
        join(personal, "models.json"),
        JSON.stringify({
            providers: {
                "opencode-go": { models: [qualificationReviewDefaultModel] },
            },
        }),
    );
    const data = mkdtempSync(join(tmpdir(), "project-data-fixture-"));
    vi.stubEnv("PI_CODING_AGENT_DIR", personal);
    vi.stubEnv("XDG_DATA_HOME", data);
    vi.stubEnv(
        "WORKBENCH_REVIEW_MODEL",
        `opencode-go/${qualificationReviewDefaultModel.id}`,
    );

    const completed = await completeDefaultReviewerAnalysis({
        scope: "evidence_review",
        accounting: "api_cost",
    });
    // Capacity of the pinned Pi catalogue, not the personal override's 128000.
    expect(completed).toMatchObject({ pricing: { maxTokens: 384000 } });

    const subscription = {
        analysis: {
            accounting: "native_subscription",
            routes: [{ provider: "openai-codex", model: "gpt-6.1-sol" }],
        },
    } as Parameters<typeof prepareCampaignReviewer>[0];
    await expect(prepareCampaignReviewer(subscription)).rejects.toThrow(
        `PI_CODING_AGENT_DIR="${join(data, "agentic-resilience-workbench", "pi")}" pnpm exec pi auth login openai-codex`,
    );
});
