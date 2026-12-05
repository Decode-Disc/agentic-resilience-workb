// @vitest-environment node

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { campaignManifestSchema } from "@convex/qualificationCampaignPolicy";
import { sha256 } from "@evaluations/workbench-browser/protocol";
import { runCampaignScenarios } from "@evaluations/workbench-browser/scenarios";
import { ConvexHttpClient } from "convex/browser";
import { afterEach, assert, expect, test, vi } from "vitest";
import { configurableCampaign } from "@/__tests__/setup/qualification-v2";

const roots: string[] = [];
afterEach(() => {
    vi.useRealTimers();
    for (const root of roots.splice(0))
        rmSync(root, { recursive: true, force: true });
});

async function observe(options: {
    completeAt: number;
    expiresAt: number;
    blockedAt?: number;
    sourcesDeadlineAt?: number;
    blockedWriter?: boolean;
    admissionFailure?: string;
    handoff?: {
        framing: {
            _id: string;
            content: {
                scope: string;
                questions: { id: string; text: string }[];
            };
            eventBasis: unknown;
        };
        needs: unknown[];
    };
}) {
    const start = Date.now();
    const base = configurableCampaign();
    const manifest = campaignManifestSchema.parse({
        ...base,
        executionSurface: "backend",
        batteryHash: "a".repeat(64),
        scenarios: [
            {
                ...base.scenarios[0],
                ...(options.handoff
                    ? {
                          framingRequest: {
                              text: "Investigate the workflow.",
                              receivedAt: new Date(start).toISOString(),
                          },
                          coveragePreset: "balanced" as const,
                      }
                    : {}),
                steps: [
                    {
                        id: "handoff",
                        action: "wait_for",
                        state: "sources_prepared",
                    },
                ],
            },
        ],
        expectations: [base.expectations[0]],
    });
    assert(manifest.version === 2);
    const root = mkdtempSync(join(tmpdir(), "qualification-observation-"));
    roots.push(root);
    writeFileSync(
        join(root, "protocol.json"),
        `${JSON.stringify({ boundary: "backend" }, null, 2)}\n`,
    );
    writeFileSync(
        join(root, "prepared.json"),
        JSON.stringify({
            cases: [{ id: "claims", runId: "run", fixtureKey: "fixture" }],
        }),
    );
    const transport: typeof fetch = async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        let value: unknown = null;
        if (request.path === "visitors:current") value = { status: "active" };
        else if (request.path === "execution/fixtures:activateWorkbench")
            value = null;
        else if (
            request.path === "execution/fixtures:inspectPublishedReplyFragments"
        ) {
            const { messageId, paginationOpts } = request.args[0];
            expect(messageId).toBe("published-message");
            value =
                paginationOpts.cursor === null
                    ? {
                          page: [{ index: 0, content: "Saved " }],
                          isDone: false,
                          continueCursor: "next",
                      }
                    : {
                          page: [{ index: 1, content: "program." }],
                          isDone: true,
                          continueCursor: "",
                      };
        } else if (
            request.path === "execution/fixtures:qualificationSnapshot"
        ) {
            const elapsed = Date.now() - start;
            const complete = elapsed >= options.completeAt;
            const blocked = elapsed >= (options.blockedAt ?? Infinity);
            value = {
                ...(request.args[0]?.includePublishedReply
                    ? {
                          publishedReply: {
                              messageId: "published-message",
                              contentHash: sha256("Saved program."),
                          },
                      }
                    : {}),
                contextExpiresAt: start + options.expiresAt,
                nativeSettled: !options.admissionFailure,
                conversation: {
                    activeTurnId: null,
                    queuedCount: options.admissionFailure ? 1 : 0,
                    ...(options.admissionFailure
                        ? {
                              queuePaused: true,
                              admissionFailure: {
                                  code: options.admissionFailure,
                              },
                          }
                        : {}),
                },
                ...(options.handoff
                    ? { framing: options.handoff.framing }
                    : {}),
                run: {
                    executionStatus: complete
                        ? "idle"
                        : blocked
                          ? "paused"
                          : "running",
                    lifecycleState: complete
                        ? "sources_prepared"
                        : "discovering_sources",
                    ...(options.handoff && complete
                        ? {
                              fixedFramingRevisionId:
                                  options.handoff.framing._id,
                              coveragePreset: "balanced",
                          }
                        : {}),
                },
                sourcesMission: {
                    status: complete || blocked ? "blocked" : "running",
                    blockCode: blocked
                        ? "operation_outcome_unknown"
                        : undefined,
                    piActiveWriter:
                        !complete && blocked && options.blockedWriter,
                    deadlineAt:
                        start +
                        (options.sourcesDeadlineAt ?? options.completeAt),
                },
                preparation: {
                    status: complete ? "partial" : "started",
                    deadlineAt: start + options.completeAt,
                    ...(options.handoff && complete
                        ? {
                              sourcesMission: {
                                  needs: options.handoff.needs,
                                  coveragePolicy: { preset: "balanced" },
                              },
                          }
                        : {}),
                },
            };
        } else if (request.path.startsWith("execution/fixtures:inspect"))
            value = {
                page: [],
                payloads: [],
                downloads: [],
                isDone: true,
                continueCursor: "",
            };
        else if (request.path === "execution/piControl:publicationStatus")
            value = { held: false, hasActiveWorkers: false };
        else if (
            request.path === "execution/fixtures:qualificationContinuation"
        )
            value = {
                scenarioQuiet: true,
                accountingSettled: true,
                authorized: true,
                hasEngagedEffects: false,
                executionStatus: "idle",
                sourcesStatus: "blocked",
                conversation: {},
                accounting: {},
            };
        else throw new Error(`Unexpected external request: ${request.path}`);
        return Response.json({ status: "success", value });
    };
    const client = new ConvexHttpClient("http://127.0.0.1:3210", {
        logger: false,
        fetch: transport,
    });
    const outcome = runCampaignScenarios(
        null,
        client,
        undefined,
        client.url,
        root,
        manifest,
        () => false,
        client,
    ).then(
        () => null,
        (error: unknown) => error,
    );
    return { root, outcome };
}

test("live observation retains the partial handoff after the former fifteen-minute observer cutoff", async () => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
    const f = await observe({
        completeAt: 903_000,
        expiresAt: 910_000,
        blockedAt: 899_000,
        sourcesDeadlineAt: 900_000,
        blockedWriter: true,
    });
    await vi.advanceTimersByTimeAsync(906_000);
    expect(await f.outcome).toBeNull();
    expect(
        JSON.parse(
            readFileSync(join(f.root, "claims/published-backend.json"), "utf8"),
        ),
    ).toMatchObject({
        run: { executionStatus: "idle", lifecycleState: "sources_prepared" },
        preparation: { status: "partial" },
        publishedReply: {
            messageId: "published-message",
            contentHash: sha256("Saved program."),
            text: "Saved program.",
        },
    });
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).toContain(
        '"executionIntegrity":"passed"',
    );
});

test("live observation preserves stopped Sources as the failure instead of waiting for context expiry", async () => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
    const f = await observe({
        completeAt: 950_000,
        expiresAt: 2_000,
        blockedAt: 500,
        sourcesDeadlineAt: 1_000,
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await f.outcome).toBeInstanceOf(Error);
    expect(
        JSON.parse(readFileSync(join(f.root, "claims/failure.json"), "utf8")),
    ).toMatchObject({
        step: "handoff",
        reason: "Sources blocked before sources_prepared: operation_outcome_unknown",
    });
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).toContain(
        '"executionIntegrity":"failed"',
    );
});

test("live observation stops at the original context expiry without dispatching or reporting completion", async () => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
    const f = await observe({ completeAt: 950_000, expiresAt: 2_000 });
    await vi.advanceTimersByTimeAsync(906_000);
    expect(await f.outcome).toBeInstanceOf(Error);
    expect(
        JSON.parse(readFileSync(join(f.root, "claims/failure.json"), "utf8")),
    ).toMatchObject({
        step: "handoff",
        reason: "Qualification observation authority expired before sources_prepared",
    });
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).toContain(
        '"executionIntegrity":"failed"',
    );
});

test("live observation records a pre-turn admission refusal instead of waiting for expiry", async () => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
    const f = await observe({
        completeAt: 950_000,
        expiresAt: 2_000,
        admissionFailure: "model_input_profile_unavailable",
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await f.outcome).toBeInstanceOf(Error);
    expect(
        JSON.parse(readFileSync(join(f.root, "claims/failure.json"), "utf8")),
    ).toMatchObject({
        step: "initialize",
        reason: "Conversation admission blocked before conversation_settled: model_input_profile_unavailable",
    });
    expect(
        JSON.parse(
            readFileSync(join(f.root, "claims/latest-snapshot.json"), "utf8"),
        ),
    ).toMatchObject({
        conversation: {
            queuedCount: 1,
            queuePaused: true,
            admissionFailure: { code: "model_input_profile_unavailable" },
        },
    });
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).toContain(
        '"executionIntegrity":"failed"',
    );
});

function conditionalHandoff(secondText: string, needInformation?: string) {
    const scope = "Claims coordination";
    const hypothesis = "The analyst means the October 15, 2026 announcement.";
    const questions = [
        { id: "q1", text: "Who controls review?" },
        { id: "q2", text: secondText },
    ];
    return {
        hypothesis,
        framing: {
            _id: "framing-1",
            origin: "workbench",
            content: { scope, questions },
            eventBasis: {
                kind: "open",
                activityExcerpt: scope,
                conditions: [
                    {
                        questionId: "q2",
                        hypothesis,
                        basis: { kind: "public", references: ["passage-a"] },
                    },
                ],
            },
        },
        needs: [
            {
                id: "common-context",
                version: 1,
                information: `Document the company and studied activity within this scope: ${scope}`,
                questionIds: [],
                commonContext: true,
            },
            {
                id: "question:q1",
                version: 1,
                information: "Who controls review?",
                questionIds: ["q1"],
                commonContext: false,
            },
            {
                id: "question:q2",
                version: 1,
                information:
                    needInformation ?? `If ${hypothesis}, ${secondText}`,
                questionIds: ["q2"],
                commonContext: false,
            },
        ],
    };
}

test("a conditional Start handoff is recorded and the scenario continues", async () => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
    const { framing, needs, hypothesis } = conditionalHandoff(
        "Could insurers bypass review?",
    );
    const f = await observe({
        completeAt: 1_000,
        expiresAt: 60_000,
        handoff: { framing, needs },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await f.outcome).toBeNull();
    const saved = JSON.parse(
        readFileSync(join(f.root, "claims/actual-start-handoff.json"), "utf8"),
    );
    expect(
        saved.needs.find((need: { questionIds: string[] }) =>
            need.questionIds.includes("q2"),
        )?.information,
    ).toBe(`If ${hypothesis}, Could insurers bypass review?`);
});

// This guards the legacy no-double-prefix rule. The parent runner already
// matched prefixed text, so it is not evidence for the conditional fix.
test("a historical prefixed condition is recorded without a second prefix", async () => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
    const hypothesis = "The analyst means the October 15, 2026 announcement.";
    const prefixed = `If ${hypothesis}, Could insurers bypass review?`;
    const { framing, needs } = conditionalHandoff(prefixed, prefixed);
    const f = await observe({
        completeAt: 1_000,
        expiresAt: 60_000,
        handoff: { framing, needs },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await f.outcome).toBeNull();
    const saved = JSON.parse(
        readFileSync(join(f.root, "claims/actual-start-handoff.json"), "utf8"),
    );
    const information = saved.needs.find((need: { questionIds: string[] }) =>
        need.questionIds.includes("q2"),
    )?.information;
    expect(information).toBe(prefixed);
    expect(information.split(`If ${hypothesis},`).length - 1).toBe(1);
});

test("the runner rejects a Start handoff need that does not match the fixed condition", async () => {
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
    const { framing, needs } = conditionalHandoff(
        "Could insurers bypass review?",
        "Who controls review?",
    );
    const f = await observe({
        completeAt: 1_000,
        expiresAt: 60_000,
        handoff: { framing, needs },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    const failure = JSON.parse(
        readFileSync(join(f.root, "claims/failure.json"), "utf8"),
    );
    expect(failure.step).toBe("handoff");
    expect(failure.reason).toContain("Start handoff need for q2");
});
