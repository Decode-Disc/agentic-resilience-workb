// @vitest-environment node

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { campaignManifestSchema } from "@convex/qualificationCampaignPolicy";
import {
    campaignReviewTemplate,
    runCampaign,
} from "@evaluations/qualification/campaign";
import { runQualificationCommand } from "@evaluations/qualification/qualify";
import { afterEach, expect, test, vi } from "vitest";
import { configurableCampaign } from "@/__tests__/setup/qualification-v2";

const cli = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => {
    const real = await original<typeof import("node:child_process")>();
    return {
        ...real,
        spawnSync: cli,
        spawn: (
            command: string,
            args: readonly string[] = [],
            options?: Parameters<typeof real.spawn>[2],
        ) => {
            if (command === "flock")
                return real.spawn(command, args, options ?? {});
            const child = Object.assign(new EventEmitter(), {
                stdout: new PassThrough(),
                stderr: new PassThrough(),
                kill: () => true,
            });
            queueMicrotask(() => {
                const result = cli(command, [...args], options) ?? {
                    status: 0,
                    stdout: "",
                    stderr: "",
                };
                if (result.stdout) child.stdout.end(result.stdout);
                else child.stdout.end();
                if (result.stderr) child.stderr.end(result.stderr);
                else child.stderr.end();
                child.emit("close", result.status ?? 0, null);
            });
            return child;
        },
    };
});
/** Retry timing is covered with mocked timers in qualification-v2; here only exhaustion after one retry matters. */
vi.mock("../../../convex/resourcePolicy.ts", async (original) => {
    const real = await original<typeof import("@convex/resourcePolicy")>();
    return {
        ...real,
        QUALIFICATION_TOOLING_POLICY: {
            ...real.QUALIFICATION_TOOLING_POLICY,
            observationTimeoutRetryDelaysMs: [1],
        },
    };
});
vi.mock("../../../scripts/local-runtime.ts", () => ({
    resolveLocalRuntime: async () => ({
        origins: { convex: "http://127.0.0.1:3216" },
    }),
}));
/** The deployment settings `pnpm dev:bootstrap` leaves; the runner refuses a checkout without them. */
const BOOTSTRAPPED_DEPLOYMENT = {
    JWT_PRIVATE_KEY: "fixture-only",
    JWKS: "fixture-only",
    INVITATION_CODE_PEPPER: "fixture-pepper",
};
vi.mock("node:fs", async (original) => {
    const real = await original<typeof import("node:fs")>();
    const bootstrappedFiles = new Set([
        ".convex/local/default/config.json",
        "invitation-otp-codes.local",
    ]);
    return {
        ...real,
        existsSync: (path: Parameters<typeof real.existsSync>[0]) =>
            (typeof path === "string" && bootstrappedFiles.has(path)) ||
            real.existsSync(path),
        readFileSync: (...args: Parameters<typeof real.readFileSync>) =>
            args[0] === ".convex/local/default/config.json"
                ? JSON.stringify({ adminKey: "test-local-admin-key" })
                : args[0] === "invitation-otp-codes.local"
                  ? JSON.stringify({
                        invitationCodePepper: "fixture-pepper",
                        invitations: [
                            {
                                slotKey: "analyst-4",
                                code: "offline-invitation",
                            },
                        ],
                    })
                  : real.readFileSync(...args),
    };
});

test.each([
    "SEC_USER_AGENT",
    "EXA_API_KEY",
    "OPENROUTER_API_KEY",
    "configured",
])("live research preflight checks configuration before admission: %s", async (missing) => {
    const root = mkdtempSync(join(tmpdir(), "campaign-sec-preflight-"));
    roots.push(root);
    isolatePreflightCache();
    const input = configurableCampaign();
    const manifest = {
        ...input,
        executionSurface: "backend",
        batteryHash: createHash("sha256")
            .update(JSON.stringify(input.scenarios))
            .digest("hex"),
    };
    writeFileSync(
        join(root, "campaign.json"),
        JSON.stringify({
            manifest,
            fingerprints: {},
            campaignId: "fixture-campaign",
        }),
    );
    const paths: string[] = [];
    const fetchRuntime: typeof fetch = async (_url, init) => {
        const { path } = JSON.parse(String(init?.body));
        paths.push(path);
        return Response.json({
            status: "success",
            value:
                path === "qualificationCampaigns:inspect"
                    ? {
                          campaign: { manifest },
                          lots: [],
                          coverage: [],
                          continueCursor: null,
                      }
                    : { held: false, hasActiveWorkers: false },
        });
    };
    vi.stubGlobal("fetch", fetchRuntime);
    cli.mockImplementation((_binary, args: string[]) => ({
        status: args.includes("env") && args.includes("set") ? 1 : 0,
        stdout:
            args.includes("env") && args.includes("list")
                ? [
                      ...["OPENROUTER_API_KEY", "EXA_API_KEY", "SEC_USER_AGENT"]
                          .filter((name) => name !== missing)
                          .map((name) => `${name}=fixture-only`),
                      ...Object.entries(BOOTSTRAPPED_DEPLOYMENT).map(
                          ([name, value]) => `${name}=${value}`,
                      ),
                  ].join("\n")
                : "",
        stderr: "",
    }));
    await expect(runCampaign("run", root, {})).rejects.toThrow(
        missing === "configured"
            ? "Campaign stopped"
            : `configuration_missing:${missing}`,
    );
    expect(paths).not.toContain("qualificationCampaigns:admit");
    expect(
        paths.some(
            (path) => path.startsWith("auth:") || path.includes("generate"),
        ),
    ).toBe(false);
    expect(
        cli.mock.calls.some(
            ([, args]) => args.includes("env") && args.includes("set"),
        ),
    ).toBe(missing === "configured");
    expect(existsSync(join(root, "lots"))).toBe(false);
    const readiness = readFileSync(
        join(root, "configuration-readiness.json"),
        "utf8",
    );
    expect(JSON.parse(readiness)).toMatchObject({
        missing: missing === "configured" ? [] : [missing],
        failures:
            missing === "configured"
                ? []
                : [`configuration_missing:${missing}`],
    });
    expect(readiness).not.toContain("fixture-only");
});

const roots: string[] = [];

function isolatePreflightCache() {
    const cache = mkdtempSync(
        join(process.cwd(), "node_modules", "qualification-test-cache-"),
    );
    roots.push(cache);
    vi.stubEnv("XDG_CACHE_HOME", cache);
}

test.each([
    "recover",
    "deadline",
    "refusal",
    "pre-cleanup capture",
    "post-cleanup capture",
] as const)("campaign retains %s failure and completes cleanup before reporting", async (failure) => {
    const root = mkdtempSync(join(tmpdir(), "campaign-unsettled-close-"));
    roots.push(root);
    isolatePreflightCache();
    const recovery = failure === "recover";
    const failedCapture =
        failure === "pre-cleanup capture"
            ? "before_cleanup"
            : failure === "post-cleanup capture"
              ? "after_cleanup"
              : null;
    const priorCaptureDiagnostic = {
        step: "after_cleanup_capture:claims/messages-1",
        category: "timeout",
    };
    const secret = "fixture-secret-in-backend-exception";
    const raw = configurableCampaign();
    const source = raw.scenarios[0];
    const draft = campaignManifestSchema.parse({
        ...raw,
        executionSurface: "backend",
        batteryHash: "a".repeat(64),
        ...(!recovery && {
            mode: "deterministic",
            perLot: { model: 0, search: 0, acquisition: 0, costUsd: 0 },
            total: { model: 0, search: 0, acquisition: 0, costUsd: 0 },
            scenarios: [
                {
                    ...source,
                    steps: [
                        failure === "deadline"
                            ? {
                                  id: "handoff",
                                  action: "wait_for",
                                  state: "sources_prepared",
                              }
                            : { id: "start", action: "start_research" },
                    ],
                },
            ],
            expectations: [raw.expectations[0]],
        }),
    });
    if (draft.version !== 2) throw new Error("Expected a configurable fixture");
    const manifest = {
        ...draft,
        batteryHash: createHash("sha256")
            .update(JSON.stringify(draft.scenarios))
            .digest("hex"),
    };
    const directory = join(root, "lots", "lot-1");
    writeFileSync(
        join(root, "campaign.json"),
        JSON.stringify({
            manifest,
            fingerprints: {},
            campaignId: "fixture-campaign",
        }),
    );
    const previousEvidence = () => {
        mkdirSync(directory, { recursive: true });
        writeFileSync(
            join(directory, "campaign-lot.json"),
            JSON.stringify({
                manifest,
                fingerprints: {},
                candidateHash: "b".repeat(64),
            }),
        );
        writeFileSync(
            join(directory, "campaign-result.json"),
            JSON.stringify({
                completed: false,
                cleanupCompleted: true,
                evidenceCaptureFailed: true,
                captureDiagnostics: [priorCaptureDiagnostic],
                failure: "Original interrupted generation",
                diagnostics: [],
            }),
        );
        writeFileSync(
            join(directory, "reconciliation.json"),
            JSON.stringify({ reconciled: false, usage: manifest.perLot }),
        );
        writeFileSync(
            join(directory, "prepared.json"),
            JSON.stringify({
                cases: [{ id: "claims", runId: "run", fixtureKey: "fixture" }],
            }),
        );
        const first = campaignReviewTemplate(directory);
        writeFileSync(
            join(directory, "review-template.json"),
            JSON.stringify(first),
        );
        const originalIndex = readFileSync(
            join(directory, `evidence-index-${first.evidenceHash}.json`),
            "utf8",
        );
        return { first, originalIndex };
    };
    const prior = recovery ? previousEvidence() : undefined;
    const flags = new Map<string, string>(
        Object.entries(BOOTSTRAPPED_DEPLOYMENT),
    );
    cli.mockImplementation((_binary, args: string[]) => {
        if (args[0] === "evaluation:archive") {
            const recordDirIndex = args.indexOf("--record-dir");
            const records =
                (recordDirIndex !== -1
                    ? args[recordDirIndex + 1]
                    : undefined) ?? join(root, "archives");
            const recordDir = join(records, "verified-unsettled-close");
            mkdirSync(recordDir, { recursive: true });
            const archivePath = join(root, "verified-unsettled-close.tar.gz");
            const recordPath = join(recordDir, "record.json");
            const bytes = "verified archive fixture";
            writeFileSync(archivePath, bytes);
            writeFileSync(
                recordPath,
                JSON.stringify({
                    verification: "restored_and_verified",
                    archive: {
                        path: archivePath,
                        bytes: Buffer.byteLength(bytes),
                        sha256: createHash("sha256")
                            .update(bytes)
                            .digest("hex"),
                    },
                }),
            );
            return {
                status: 0,
                stdout: JSON.stringify({
                    status: "verified",
                    archive: archivePath,
                    record: recordPath,
                }),
                stderr: "",
            };
        }
        const env = args.indexOf("env");
        if (env !== -1) {
            const operation = args[env + 1];
            const name = args[env + 2];
            if (operation === "set") {
                const value = args[env + 3];
                if (!name || value === undefined)
                    throw new Error("Incomplete fixture env set");
                flags.set(name, value);
            }
            if (operation === "remove") {
                if (!name) throw new Error("Missing fixture env name");
                flags.delete(name);
            }
        }
        return {
            status: 0,
            stdout: args.includes("list")
                ? [...flags]
                      .map(([name, value]) => `${name}=${value}`)
                      .join("\n")
                : "",
            stderr: "",
        };
    });
    let closed = false;
    let contextClosed = false;
    let admitted = recovery;
    const paths: string[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (url, init) => {
            expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:3216\//);
            const request = JSON.parse(String(init?.body));
            paths.push(request.path);
            let value: unknown;
            switch (request.path) {
                case "qualificationCampaigns:inspect":
                    value = {
                        campaign: {
                            manifest,
                            activeLotId: admitted ? "lot" : undefined,
                            lots: admitted ? 1 : 0,
                            status: closed ? "closed" : "active",
                        },
                        lots: admitted
                            ? [
                                  {
                                      _id: "lot",
                                      key: "lot-1",
                                      status: recovery ? "closing" : "running",
                                      configurationId: "first",
                                      contextId: "context",
                                      contextKey: "owned-context",
                                  },
                              ]
                            : [],
                        coverage: [],
                        continueCursor: null,
                    };
                    break;
                case "qualificationCampaigns:close":
                    closed = true;
                    value = null;
                    break;
                case "qualificationCampaigns:admit":
                    admitted = true;
                    value = "lot";
                    break;
                case "runWorkspace:openBrowserTestContext":
                    value = "context";
                    break;
                case "e2eFixtures:seedFramingScenario":
                    value = { runId: "run" };
                    break;
                case "qualificationCampaigns:bind":
                case "execution/fixtures:bindCampaignScenarios":
                case "execution/fixtures:activateWorkbench":
                    value = null;
                    break;
                case "visitors:current":
                    value = { status: "active" };
                    break;
                case "framing:startResearch":
                    return Response.json({
                        status: "error",
                        errorMessage: secret,
                    });
                case "workbench:snapshot":
                    value = {
                        research: {
                            started: false,
                            actions: {
                                start: {
                                    reason: "sources_configuration_unavailable",
                                },
                            },
                        },
                    };
                    break;
                case "qualificationCampaigns:beginCleanup":
                    value = null;
                    break;
                case "qualificationCampaigns:reconcile":
                    value = { reconciled: false, usage: manifest.perLot };
                    break;
                case "execution/piControl:publicationStatus":
                    value = { held: false, hasActiveWorkers: false };
                    break;
                case "auth:signIn":
                    value = {
                        tokens: {
                            token: `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.offline`,
                            refreshToken: "offline-refresh",
                        },
                    };
                    break;
                case "invitations:claim":
                    value = {};
                    break;
                case "auth:signOut":
                    value = null;
                    break;
                case "runWorkspace:closeBrowserTestContext":
                    contextClosed = true;
                    value = { done: true, cursor: null, cancelled: 0 };
                    break;
                case "execution/fixtures:qualificationSnapshot":
                    value = {
                        nativeSettled: true,
                        contextExpiresAt: manifest.expiresAt,
                        framing: { revision: 1 },
                        run: {
                            executionStatus: contextClosed ? "idle" : "running",
                            lifecycleState:
                                failure === "refusal" || failedCapture
                                    ? "framing"
                                    : "discovering_sources",
                        },
                        preparation: {
                            status: contextClosed ? "partial" : "started",
                            ...(failure === "deadline"
                                ? { deadlineAt: Date.now() - 60_000 }
                                : {}),
                        },
                        accounting: { pending: contextClosed ? 0 : 1 },
                    };
                    break;
                case "execution/fixtures:inspectQualificationPage":
                    if (
                        failedCapture &&
                        (failedCapture === "after_cleanup") === contextClosed &&
                        request.args[0].kind === "requests"
                    )
                        return Response.json({
                            status: "error",
                            errorMessage: `${secret} Function execution timed out (maximum duration: 10s)`,
                        });
                    value = {
                        page:
                            recovery && request.args[0].kind === "receipts"
                                ? [
                                      {
                                          status: contextClosed
                                              ? "failed"
                                              : "started",
                                          billing: {
                                              state: contextClosed
                                                  ? "confirmed"
                                                  : "pending",
                                          },
                                          reportedCost: contextClosed
                                              ? 0
                                              : null,
                                      },
                                  ]
                                : [],
                        isDone: true,
                        continueCursor: "",
                    };
                    break;
                case "execution/fixtures:inspectSourcesInvocations":
                    value = {
                        page: [],
                        payloads: [],
                        isDone: true,
                        continueCursor: "",
                    };
                    break;
                default:
                    throw new Error(
                        `Unexpected qualification I/O: ${request.path}`,
                    );
            }
            return Response.json({ status: "success", value });
        }),
    );
    const expected = recovery
        ? "Original interrupted generation"
        : failure === "deadline"
          ? "step_deadline_exceeded:handoff"
          : "start_refused:sources_configuration_unavailable";
    if (recovery) await runCampaign("close", root, {});
    else {
        const previousExitCode = process.exitCode;
        const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            await runQualificationCommand([
                "--campaign",
                "run",
                "--output",
                root,
            ]);
            expect(process.exitCode).toBe(1);
            expect(stderr.mock.calls.flat().join("\n")).toContain(expected);
            expect(stderr.mock.calls.flat().join("\n")).not.toContain(secret);
            if (failedCapture)
                expect(stderr.mock.calls.flat().join("\n")).toContain(
                    `${failedCapture}_capture:claims/requests-1`,
                );
        } finally {
            process.exitCode = previousExitCode;
            stderr.mockRestore();
        }
    }
    expect(closed).toBe(recovery);
    expect(contextClosed).toBe(true);
    expect(
        JSON.parse(readFileSync(join(root, "cleanup.json"), "utf8")),
    ).toMatchObject({ completed: true });
    const retainedResult = readFileSync(
        join(directory, "campaign-result.json"),
        "utf8",
    );
    expect(retainedResult).not.toContain(secret);
    const result = JSON.parse(retainedResult);
    expect(result).toMatchObject({
        failure: expected,
        completed: false,
        cleanupCompleted: true,
        evidenceCaptureFailed: recovery || failedCapture !== null,
        captureDiagnostics: failedCapture
            ? [
                  {
                      step: `${failedCapture}_capture:claims/requests-1`,
                      category: "timeout",
                      hostLoad: [
                          expect.any(Number),
                          expect.any(Number),
                          expect.any(Number),
                      ],
                      timeoutRetries: [
                          {
                              location: "claims/requests-1",
                              hostLoad: expect.any(Array),
                          },
                      ],
                  },
              ]
            : recovery
              ? [priorCaptureDiagnostic]
              : [],
    });
    if (prior)
        expect(
            readFileSync(
                join(
                    directory,
                    `evidence-index-${prior.first.evidenceHash}.json`,
                ),
                "utf8",
            ),
        ).toBe(prior.originalIndex);
    const latest = JSON.parse(
        readFileSync(join(directory, "review-template.json"), "utf8"),
    );
    expect(campaignReviewTemplate(directory)).toEqual(latest);
    expect(Object.fromEntries(flags)).toEqual(BOOTSTRAPPED_DEPLOYMENT);
    expect(paths.includes("qualificationCampaigns:admit")).toBe(!recovery);
    expect(paths.indexOf("qualificationCampaigns:beginCleanup")).toBeLessThan(
        paths.indexOf("runWorkspace:closeBrowserTestContext"),
    );
    if (failedCapture === "after_cleanup") {
        expect(result.cleanupObservation).toBeUndefined();
        return;
    }
    expect(typeof result.cleanupObservation).toBe("string");
    const retained = join(directory, result.cleanupObservation);
    expect(
        JSON.parse(
            readFileSync(join(retained, "claims/snapshot.json"), "utf8"),
        ),
    ).toMatchObject({
        preparation: { status: "partial" },
        accounting: { pending: 0 },
    });
    expect(
        JSON.parse(
            readFileSync(join(retained, "claims/receipts-1.json"), "utf8"),
        ).page,
    ).toEqual(
        recovery
            ? [
                  {
                      status: "failed",
                      billing: { state: "confirmed" },
                      reportedCost: 0,
                  },
              ]
            : [],
    );
    expect(
        JSON.parse(readFileSync(join(retained, "inspection.json"), "utf8")),
    ).toMatchObject({
        startedAt: expect.any(Number),
        completedAt: expect.any(Number),
    });
    const index = JSON.parse(
        readFileSync(
            join(directory, `evidence-index-${latest.evidenceHash}.json`),
            "utf8",
        ),
    );
    expect(
        Object.hasOwn(
            index,
            `${result.cleanupObservation}/claims/snapshot.json`,
        ),
    ).toBe(true);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    cli.mockReset();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

test("campaign environment inspection targets the verified loopback origin without cloud selection or credentials in arguments", async () => {
    const root = mkdtempSync(join(tmpdir(), "campaign-local-target-"));
    roots.push(root);
    writeFileSync(
        join(root, "campaign.json"),
        JSON.stringify({
            manifest: {
                ...configurableCampaign(),
                batteryHash: "a".repeat(64),
            },
            fingerprints: {},
        }),
    );
    vi.stubGlobal("fetch", async () =>
        Response.json({
            status: "success",
            value: { held: false, hasActiveWorkers: false },
        }),
    );
    // Stop at the external CLI boundary, before flags, admission or inference.
    cli.mockReturnValue({ status: 1, stdout: "", stderr: "" });
    await expect(runCampaign("authorize", root, {})).rejects.toThrow(
        "Local campaign operation failed",
    );
    expect(cli).toHaveBeenCalledOnce();
    expect(cli.mock.calls[0]?.[1]).toEqual([
        "node_modules/convex/bin/main.js",
        "env",
        "list",
        "--include-values",
        "--url",
        "http://127.0.0.1:3216",
    ]);
});
