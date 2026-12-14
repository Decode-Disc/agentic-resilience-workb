import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { internal } from "@convex/_generated/api";
import {
    campaignManifestSchema,
    emptyCampaignLimits,
} from "@convex/qualificationCampaignPolicy";
import schema from "@convex/schema";
import {
    campaignReviewTemplate,
    runCampaignReviewStage,
} from "@evaluations/workbench-browser/campaign";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName, makeFunctionReference } from "convex/server";
import type { Value } from "convex/values";
import { convexTest } from "convex-test";
import { expect, vi } from "vitest";
import {
    qualificationReviewApiAnalysis,
    type qualificationReviewOpenCodeGoAnalysis,
    qualificationReviewRuntime,
} from "./qualification-review";
import { configurableCampaign } from "./qualification-v2";
import { createAdmittedPreflight } from "./research-launch";

export async function createDiagnosticReviewHarness(options: {
    timeoutMs?: number;
    loseFirstFailureAck?: boolean;
    beforeReservation?: () => void;
    analysis?: ReturnType<typeof qualificationReviewOpenCodeGoAnalysis>;
    runtimeProvider?: "openai" | "opencode-go";
    modelRuntime?: Awaited<ReturnType<typeof qualificationReviewRuntime>>;
    fetchImpl: (
        input: Parameters<typeof fetch>[0],
        init?: RequestInit,
    ) => Promise<Response>;
}) {
    const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
    const { preflightId } = await createAdmittedPreflight(t);
    await t.run(async (ctx) => {
        const preflight = await ctx.db.get(preflightId);
        assert(preflight?.ownerVisitorId);
        const visitor = await ctx.db.get(preflight.ownerVisitorId);
        assert(visitor);
        await ctx.db.patch(visitor.invitationId, { slotKey: "analyst-4" });
    });
    vi.stubEnv("WORKBENCH_REVIEW_REASONING", "off");
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    const manifest = campaignManifestSchema.parse({
        ...configurableCampaign(),
        version: 3,
        mode: "deterministic",
        batteryHash: "a".repeat(64),
        perLot: emptyCampaignLimits(),
        total: emptyCampaignLimits(),
        analysis: options.analysis ?? {
            ...qualificationReviewApiAnalysis("gpt-4o-mini"),
            settlementPolicy: "verified_usage_v1",
            perLot: { requests: 3, costMicros: 300000 },
            total: { requests: 3, costMicros: 300000 },
            timeoutMs: options.timeoutMs ?? 10000,
        },
    });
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
    await t.mutation(internal.qualificationCampaigns.beginCleanup, { lotId });
    const root = mkdtempSync(join(tmpdir(), "pi-campaign-diag-"));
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
        "Synthetic evidence fixture: the framing was saved.",
    );
    const template = campaignReviewTemplate(lotRoot);
    writeFileSync(
        join(lotRoot, "review-template.json"),
        JSON.stringify(template),
    );
    const client = new ConvexHttpClient("http://127.0.0.1:3210");
    let lostAck = false;
    vi.spyOn(client, "mutation").mockImplementation(async (...args) => {
        if (
            getFunctionName(args[0]) ===
            getFunctionName(internal.qualificationCampaigns.reserveAnalysis)
        )
            options.beforeReservation?.();
        const result = await t.mutation(
            makeFunctionReference<"mutation", Record<string, Value>, Value>(
                getFunctionName(args[0]),
            ),
            args[1] ?? {},
        );
        if (
            options.loseFirstFailureAck &&
            !lostAck &&
            getFunctionName(args[0]) ===
                getFunctionName(
                    internal.qualificationCampaigns.recordAnalysisFailure,
                )
        ) {
            lostAck = true;
            throw new Error("Lost failure acknowledgement");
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
    const modelRuntime =
        options.modelRuntime ??
        (await qualificationReviewRuntime(options.runtimeProvider ?? "openai"));
    const { runAccountableCampaignReview } = await import(
        "@evaluations/workbench-browser/campaign-review"
    );
    const stageOptions = {
        root: lotRoot,
        evidenceHash: template.evidenceHash,
        reconciled: false,
        review: (evidenceRoot: string) =>
            runAccountableCampaignReview({
                root: lotRoot,
                evidenceRoot,
                template,
                manifest,
                campaignId,
                lotId,
                client,
                modelRuntime,
                transport: {
                    kind: "mock-openai" as const,
                    fetch: (input, init) => options.fetchImpl(input, init),
                },
            }),
        assess: async () =>
            assert.fail("No assessment on failed review dispatch"),
    };
    return { t, lotId, lotRoot, template, stageOptions };
}

/** Run one review stage at the requested reasoning level and require reconciliation readiness. */
export async function runDiagnosticReviewStage(
    harness: Awaited<ReturnType<typeof createDiagnosticReviewHarness>>,
    reasoning: string,
) {
    vi.stubEnv("WORKBENCH_REVIEW_REASONING", reasoning);
    const stage = await runCampaignReviewStage(harness.stageOptions);
    expect(stage.status, JSON.stringify(stage)).toBe("awaiting_reconciliation");
    return stage;
}
