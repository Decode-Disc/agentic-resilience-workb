// @vitest-environment node

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    campaignManifestSchema,
    type QualificationScenario,
} from "@convex/qualificationCampaignPolicy";
import { sha256 } from "@evaluations/qualification/protocol";
import { runCampaignScenarios } from "@evaluations/qualification/scenarios";
import { ConvexHttpClient } from "convex/browser";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { configurableCampaign } from "@/__tests__/setup/qualification-v2";

const roots: string[] = [];
beforeEach(async () => {
    await import("@playwright/test");
    vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout", "hrtime", "performance"],
    });
});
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
    start?: "admitted" | "refused";
    refusedEffect?:
        | "save_framing"
        | "send_message"
        | "resume_research"
        | "stop_response";
    stallFirstWaitRead?: boolean;
    publishedReplyHash?: string;
    /** Arms a malformed-response fault before the message; the relay ledger records only this event for it. */
    relayFaultEvent?: string;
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
    const refusedStep = options.refusedEffect;
    const admission = {
        id: "send",
        action: "send_message",
        text: "Explain the scope.",
        ...(refusedStep === "stop_response" ? { wait: "started" } : {}),
    } satisfies QualificationScenario["steps"][number];
    const effects = options.relayFaultEvent
        ? [
              {
                  id: "fault",
                  action: "fault",
                  recipe: "malformed_response",
              } as const,
              admission,
          ]
        : refusedStep === "send_message"
          ? [admission]
          : refusedStep === "stop_response"
            ? [admission, { id: "stop", action: refusedStep }]
            : refusedStep
              ? [{ id: "effect", action: refusedStep }]
              : [];
    const manifest = campaignManifestSchema.parse({
        ...base,
        ...(options.relayFaultEvent ? { capability: "workbench" } : {}),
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
                    ...effects,
                    ...(options.start
                        ? [{ id: "start", action: "start_research" }]
                        : []),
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
    if (options.relayFaultEvent)
        writeFileSync(
            join(root, "ledger.jsonl"),
            `${JSON.stringify({ event: options.relayFaultEvent, scenario: "claims-send", call: 1 })}\n`,
        );
    let startAttempts = 0;
    let messageAttempted = false;
    let stopAttempted = false;
    let snapshotReads = 0;
    const transport: typeof fetch = async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        let value: unknown = null;
        if (request.path === "visitors:current") value = { status: "active" };
        else if (request.path === "execution/fixtures:activateWorkbench")
            value = null;
        else if (request.path === "framing:startResearch") {
            startAttempts++;
            value = "run";
        } else if (request.path === "framing:save") {
            value = 2;
        } else if (request.path === "execution/conversations:submit") {
            messageAttempted = true;
            value = "analyst-message";
        } else if (request.path === "execution/researchControl:resume") {
            value = 8;
        } else if (request.path === "execution/conversations:stopResponse") {
            stopAttempted = true;
        } else if (request.path === "workbench:turnWork") {
            value = { turn: { status: "published" } };
        } else if (request.path === "workbench:snapshot") {
            value = {
                research: {
                    actions: {
                        start: { reason: "sources_configuration_unavailable" },
                    },
                },
            };
        } else if (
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
            if (++snapshotReads === 3 && options.stallFirstWaitRead)
                return new Promise<Response>(() => {});
            const elapsed = Date.now() - start;
            const complete = elapsed >= options.completeAt;
            const blocked = elapsed >= (options.blockedAt ?? Infinity);
            const activeTurnId =
                refusedStep === "stop_response" &&
                messageAttempted &&
                !stopAttempted
                    ? "turn"
                    : null;
            value = {
                ...(request.args[0]?.includePublishedReply
                    ? {
                          publishedReply: {
                              messageId: "published-message",
                              contentHash:
                                  options.publishedReplyHash ??
                                  sha256("Saved program."),
                          },
                      }
                    : {}),
                contextExpiresAt: start + options.expiresAt,
                nativeSettled: !options.admissionFailure && !activeTurnId,
                conversation: {
                    activeTurnId,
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
                ...(options.start || options.refusedEffect
                    ? { framing: { revision: 1 } }
                    : options.handoff
                      ? { framing: options.handoff.framing }
                      : {}),
                run: {
                    executionGeneration: 7,
                    executionStatus: complete
                        ? "idle"
                        : blocked
                          ? "paused"
                          : "running",
                    lifecycleState:
                        options.start &&
                        (!startAttempts || options.start === "refused")
                            ? "framing"
                            : complete
                              ? "sources_prepared"
                              : "discovering_sources",
                    ...(options.start === "admitted" && startAttempts
                        ? { fixedFramingRevisionId: "framing" }
                        : {}),
                    ...(options.handoff && complete
                        ? {
                              fixedFramingRevisionId:
                                  options.handoff.framing._id,
                              coveragePreset: "balanced",
                          }
                        : {}),
                },
                lastMessage: messageAttempted
                    ? { _id: "unrelated-reply", role: "assistant" }
                    : null,
                lastAnalystMessage:
                    messageAttempted && refusedStep !== "send_message"
                        ? { _id: "analyst-message", turnId: "turn" }
                        : null,
                sourcesMission:
                    options.start && (!complete || options.start === "refused")
                        ? null
                        : {
                              status:
                                  complete || blocked ? "blocked" : "running",
                              blockCode: blocked
                                  ? "operation_outcome_unknown"
                                  : undefined,
                              piActiveWriter:
                                  !complete && blocked && options.blockedWriter,
                              deadlineAt:
                                  start +
                                  (options.sourcesDeadlineAt ??
                                      options.completeAt),
                          },
                preparation:
                    options.start && !complete
                        ? null
                        : {
                              status: complete ? "partial" : "started",
                              deadlineAt: start + options.completeAt,
                              ...(options.handoff && complete
                                  ? {
                                        sourcesMission: {
                                            needs: options.handoff.needs,
                                            coveragePolicy: {
                                                preset: "balanced",
                                            },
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
                accounting: { usage: { model: 0, costUsd: 0 } },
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
    return { root, outcome, startAttempts: () => startAttempts };
}

test.each([
    ["save_framing", "framing_save_refused:effect_unobserved"],
    ["send_message", "message_not_admitted:effect_unobserved"],
    ["resume_research", "resume_refused:effect_unobserved"],
    ["stop_response", "stop_refused:effect_unobserved"],
] as const)("a %s acknowledgement must match the persisted effect", async (refusedEffect, code) => {
    const f = await observe({
        completeAt: 25_000,
        expiresAt: 60_000,
        refusedEffect,
    });
    await vi.advanceTimersByTimeAsync(27_000);
    expect(await f.outcome).toMatchObject({ code });
});

test("a Start acknowledgement without a persisted transition retains the projected refusal and skips the next step", async () => {
    const f = await observe({
        completeAt: 90_000,
        expiresAt: 100_000,
        start: "refused",
    });
    await vi.advanceTimersByTimeAsync(101_000);
    expect(f.startAttempts()).toBe(1);
    expect(await f.outcome).toMatchObject({
        code: "start_refused:sources_configuration_unavailable",
    });
    expect(
        JSON.parse(readFileSync(join(f.root, "claims/failure.json"), "utf8")),
    ).toMatchObject({
        step: "start",
        reason: "start_refused:sources_configuration_unavailable",
    });
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).not.toContain(
        '"step":"handoff"',
    );
});

test("Start advances on its fixed revision while Sources preparation is still pending", async () => {
    const f = await observe({
        completeAt: 21_000,
        expiresAt: 60_000,
        start: "admitted",
    });
    await vi.advanceTimersByTimeAsync(22_000);
    expect(await f.outcome).toBeNull();
    expect(f.startAttempts()).toBe(1);
    expect(
        JSON.parse(
            readFileSync(join(f.root, "claims/start-after.json"), "utf8"),
        ),
    ).toMatchObject({
        run: { fixedFramingRevisionId: "framing" },
        preparation: null,
    });
});

test.each([
    false,
    true,
])("a stalled Sources wait reaches its mission settlement deadline even with a stuck read=%s", async (stallFirstWaitRead) => {
    const started = Date.now();
    const f = await observe({
        completeAt: 60_000,
        expiresAt: 65_000,
        sourcesDeadlineAt: 1_001,
        stallFirstWaitRead,
    });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).not.toContain(
        '"executionIntegrity":"failed"',
    );
    await vi.advanceTimersByTimeAsync(1);
    const progress = readFileSync(join(f.root, "progress.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    expect(progress).toContainEqual(
        expect.objectContaining({
            event: "step_started",
            step: "handoff",
            deadlineAt: started + 11_001,
        }),
    );
    expect(progress).toContainEqual(
        expect.objectContaining({
            event: "finished",
            failure: "step_deadline_exceeded:handoff",
        }),
    );
    expect(await f.outcome).toMatchObject({
        code: "step_deadline_exceeded:handoff",
    });
    expect(
        JSON.parse(
            readFileSync(
                join(f.root, "claims/independent-continuation.json"),
                "utf8",
            ),
        ),
    ).toMatchObject({ publication: { held: false, hasActiveWorkers: false } });
});

test("live observation retains the partial handoff after the former fifteen-minute observer cutoff", async () => {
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
        reason: "sources_blocked:operation_outcome_unknown",
    });
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).toContain(
        '"executionIntegrity":"failed"',
    );
});

test("live observation stops at the original context expiry without dispatching or reporting completion", async () => {
    const f = await observe({ completeAt: 950_000, expiresAt: 2_000 });
    await vi.advanceTimersByTimeAsync(906_000);
    expect(await f.outcome).toBeInstanceOf(Error);
    expect(
        JSON.parse(readFileSync(join(f.root, "claims/failure.json"), "utf8")),
    ).toMatchObject({
        step: "handoff",
        reason: "step_deadline_exceeded:handoff",
    });
    expect(readFileSync(join(f.root, "progress.jsonl"), "utf8")).toContain(
        '"executionIntegrity":"failed"',
    );
});

test("live observation records a pre-turn admission refusal instead of waiting for expiry", async () => {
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
        reason: "conversation_admission_blocked:model_input_profile_unavailable",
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
    expect(failure.reason).toBe("start_handoff_mismatch");
});

test("a check after the last step fails under the post-scenario verification step with its authored cause", async () => {
    const f = await observe({
        completeAt: 1_000,
        expiresAt: 60_000,
        publishedReplyHash: sha256("A different published reply."),
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await f.outcome).toBeInstanceOf(Error);
    expect(
        JSON.parse(readFileSync(join(f.root, "claims/failure.json"), "utf8")),
    ).toEqual({
        step: "post_scenario_verification",
        errors: [],
        reason: "ERR_ASSERTION",
        cause: "Transcript content hash mismatch",
    });
    const finished = readFileSync(join(f.root, "progress.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .find((entry) => entry.event === "finished");
    expect(finished).toMatchObject({
        scenario: "claims",
        executionIntegrity: "failed",
        failure: "ERR_ASSERTION",
        failureCause: "Transcript content hash mismatch",
    });
});

test.each([
    [
        "fault_not_applicable",
        { reason: "fault_unreachable:malformed_response" },
    ],
    [
        "dispatch",
        {
            reason: "ERR_ASSERTION",
            cause: "Declared transport fault did not fire",
        },
    ],
])("a declared fault whose relay recorded %s fails with its own outcome", async (relayFaultEvent, outcome) => {
    const f = await observe({
        completeAt: 1_000,
        expiresAt: 60_000,
        relayFaultEvent,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await f.outcome).toBeInstanceOf(Error);
    expect(
        JSON.parse(readFileSync(join(f.root, "claims/failure.json"), "utf8")),
    ).toEqual({
        step: "post_scenario_verification",
        errors: [],
        ...outcome,
    });
});
