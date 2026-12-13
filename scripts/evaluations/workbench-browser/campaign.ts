import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
    cpSync,
    createReadStream,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
} from "node:fs";
import type { Server } from "node:http";
import {
    basename,
    dirname,
    isAbsolute,
    join,
    relative,
    resolve,
} from "node:path";
import { parseEnv } from "node:util";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import {
    type FunctionArgs,
    type FunctionReference,
    type FunctionReturnType,
    getFunctionName,
    makeFunctionReference,
} from "convex/server";
import { z } from "zod";
import { api, internal } from "../../../convex/_generated/api.js";
import type { Id } from "../../../convex/_generated/dataModel";
import {
    type CampaignManifest,
    campaignConfiguration,
    campaignManifestSchema,
    campaignPreparationSchema,
    qualificationPrerequisiteFailureSchema,
} from "../../../convex/qualificationCampaignPolicy.ts";
import { initialFixtureContent } from "../../../convex/qualificationInitialFixtures.ts";
import {
    PERSISTENCE_PAGE_SIZE,
    RESOURCE_POLICY_VERSION,
    QUALIFICATION_TOOLING_POLICY as TOOLING_POLICY,
} from "../../../convex/resourcePolicy.ts";
import { SOURCES_START_SETTINGS } from "../../../convex/sourcesStartSettings.ts";
import {
    type RuntimeOrigins,
    resolveLocalRuntime,
} from "../../local-runtime.ts";
import {
    configureCampaign,
    prepareCampaignModels,
    restoreCampaignConfiguration,
} from "./campaign-configuration.ts";
import { openQualificationJournal } from "./journal.ts";
import {
    openQualificationSession,
    qualificationClient,
    withQualificationAdministrator,
} from "./model-preparation.ts";
import {
    browserBatteryPath,
    candidateHash,
    compactFramingReplayDocuments,
    defaultPreflightCacheRoot,
    prepareFramingReplay,
    prepareSourcesReplay,
    preserveQualificationCandidate,
    qualificationFingerprints,
    sha256,
    sourcesBatterySchema,
    verifyQualificationCandidate,
} from "./protocol.ts";
import {
    type Diagnostic,
    QualificationFailure,
    qualificationDiagnostic,
    qualificationFailureCode,
} from "./qualification.ts";
import { createQualificationRelay } from "./relay.mjs";
import {
    inspectCampaignScenarios,
    prepareCampaignScenarios,
    runCampaignScenarios,
} from "./scenarios.ts";
import { sourcesQualificationPhase } from "./sources.ts";

function ref<R extends FunctionReference<"query" | "mutation", "internal">>(
    r: R,
) {
    return makeFunctionReference<
        R["_type"],
        FunctionArgs<R>,
        FunctionReturnType<R>
    >(getFunctionName(r));
}
const batteryPath = (m: CampaignManifest) =>
    m.capability === "sources"
        ? "scripts/evaluations/workbench-browser/sources-cases.json"
        : browserBatteryPath;

const fingerprints = qualificationFingerprints;

/** Closes every owned browser-test context page, following the backend cursor to completion. */
export async function closeCampaignContext(
    client: Pick<ConvexHttpClient, "mutation">,
    contextKey: string,
) {
    let cursor: string | undefined;
    for (;;) {
        const result: FunctionReturnType<
            typeof internal.runWorkspace.closeBrowserTestContext
        > = await client.mutation(
            ref(internal.runWorkspace.closeBrowserTestContext),
            { slotKey: "analyst-4", contextKey, cursor },
        );
        if (result.done) return;
        assert(
            result.cursor && result.cursor !== cursor,
            "Context cleanup cursor did not advance",
        );
        cursor = result.cursor;
    }
}

import {
    readCampaignJson as read,
    saveCampaignJson as save,
} from "./campaign-artifacts.ts";
import {
    assessCampaignLot,
    campaignReviewReport,
    campaignReviewTemplate,
    runCampaignReviewStage,
} from "./campaign-assessment.ts";

export {
    assessCampaignLot,
    CAMPAIGN_REVIEW_REPORT_PATH,
    CampaignReviewFormatError,
    campaignReviewNavigation,
    campaignReviewReport,
    campaignReviewTemplate,
    campaignReviewVerdicts,
    listCampaignReviewEvidence,
    readCampaignReviewEvidence,
    readCampaignReviewEvidenceWindow,
    retainCampaignReviewReport,
    runCampaignReviewStage,
    searchCampaignReviewEvidence,
    validateCampaignReview,
} from "./campaign-assessment.ts";

const campaignArchiveSchema = z.object({
    status: z.literal("verified"),
    archive: z.string(),
    record: z.string(),
});
type CampaignArchive = z.infer<typeof campaignArchiveSchema>;

function readCampaignArchiveRecord(records: string, archive: CampaignArchive) {
    const directory = dirname(archive.record);
    assert(
        isAbsolute(archive.archive) &&
            dirname(directory) === records &&
            basename(archive.record) === "record.json" &&
            lstatSync(records).isDirectory() &&
            lstatSync(directory).isDirectory() &&
            lstatSync(archive.record).isFile(),
        "Invalid campaign archive record path",
    );
    const record = z
        .object({
            verification: z.literal("restored_and_verified"),
            archive: z.object({
                path: z.string(),
                bytes: z.number().int().nonnegative(),
                sha256: z.string().regex(/^[a-f0-9]{64}$/),
            }),
        })
        .parse(read(archive.record));
    assert.equal(
        record.archive.path,
        archive.archive,
        "Campaign archive path changed",
    );
    return record.archive;
}

async function retainedCampaignArchive(
    receipt: string,
    records: string,
    inputsHash: string,
) {
    try {
        const archive = campaignArchiveSchema
            .extend({
                inputsHash: z.string(),
                archiveSha256: z.string(),
            })
            .parse(read(receipt));
        if (archive.inputsHash !== inputsHash) return false;
        const expected = readCampaignArchiveRecord(records, archive);
        const stat = lstatSync(archive.archive);
        if (
            !stat.isFile() ||
            stat.size !== expected.bytes ||
            expected.sha256 !== archive.archiveSha256
        )
            return false;
        const digest = createHash("sha256");
        for await (const chunk of createReadStream(archive.archive))
            digest.update(chunk);
        return digest.digest("hex") === expected.sha256;
    } catch {
        // Old, unavailable, or invalid receipts cannot vouch for the archive.
        return false;
    }
}

type WorkbenchRunner = (options: {
    mode?: string;
    output?: string;
    locked?: boolean;
    "maximum-requests"?: string;
    campaignLotId?: Id<"qualificationLots">;
    maximumCostUsd?: number;
}) => Promise<void>;
type CampaignBoundaries = {
    lock?: typeof acquireCampaignLock;
    modelRuntime?: import("@earendil-works/pi-coding-agent").ModelRuntime;
    reviewTransport?: import("./campaign-review.ts").CampaignReviewTransport;
    connect?: () => Promise<{
        client: ConvexHttpClient;
        origins: RuntimeOrigins;
    }>;
    archive?: (root: string, name: string) => CampaignArchive | undefined;
};

async function executeCampaign(
    action: string,
    output: string,
    options: {
        manifest?: string;
        review?: string;
        correction?: string;
        configuration?: string;
    },
    runWorkbench?: WorkbenchRunner,
    boundaries: CampaignBoundaries = {},
) {
    assert(
        ["prepare", "authorize", "run", "status", "assess", "close"].includes(
            action,
        ),
        "Unknown campaign operation",
    );
    const root = resolve(output);
    assert(
        relative(process.cwd(), root).startsWith(".."),
        "Campaign evidence must be outside the checkout",
    );
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const statePath = join(root, "campaign.json");
    if (action === "prepare") {
        assert(
            options.manifest && !existsSync(statePath),
            "A fresh campaign and manifest are required",
        );
        const input = read(options.manifest);
        let resolvedInput = input;
        if (
            input &&
            typeof input === "object" &&
            "version" in input &&
            (input.version === 2 || input.version === 3 || input.version === 4)
        ) {
            let values = { executionSurface: "backend", ...input } as Record<
                string,
                unknown
            >;
            assert(
                values.executionSurface !== "backend" || "scenarios" in values,
                "Backend evaluation requires explicit targeted scenarios",
            );
            if (!("scenarios" in values)) {
                const sourceDefaults = read(
                    "scripts/evaluations/workbench-browser/sources-cases.json",
                ) as {
                    cases: Array<{
                        id: string;
                        companyCik: string;
                        companyName: string;
                        ticker: string;
                        websiteUrl: string;
                        scope: string;
                        questions: unknown[];
                        steps: unknown[];
                        expectations: string[];
                    }>;
                };
                const entries =
                    values.capability === "sources"
                        ? sourceDefaults.cases
                        : (
                              read(browserBatteryPath) as {
                                  cases: Array<{
                                      id: string;
                                      modes: string[];
                                      steps: unknown[];
                                      expectations: string[];
                                  }>;
                              }
                          ).cases.filter((c) =>
                              c.modes.includes(String(values.mode)),
                          );
                values = {
                    ...values,
                    scenarios: entries.map((c) => {
                        const base =
                            "companyCik" in c ? c : sourceDefaults.cases[0];
                        assert(base);
                        return {
                            id: c.id,
                            company: {
                                cik: base.companyCik,
                                name: base.companyName,
                                ticker: base.ticker,
                                websiteUrl: base.websiteUrl,
                            },
                            framing: {
                                scope: base.scope,
                                questions: base.questions,
                            },
                            steps: c.steps,
                        };
                    }),
                    expectations:
                        values.expectations ??
                        entries.map((c) => ({
                            id: c.id,
                            checks: c.expectations,
                        })),
                };
            }
            if (Array.isArray(values.scenarios))
                values.scenarios = values.scenarios.map(
                    (scenario: Record<string, unknown>) => ({
                        ...scenario,
                        ...(scenario.sourcesReplay
                            ? {
                                  sourcesReplay: prepareSourcesReplay(
                                      scenario.sourcesReplay,
                                  ),
                              }
                            : {}),
                        ...(scenario.framingReplay
                            ? {
                                  framingReplay: prepareFramingReplay(
                                      scenario.framingReplay,
                                  ),
                              }
                            : {}),
                    }),
                );
            if (
                values.analysis &&
                typeof values.analysis === "object" &&
                !Array.isArray(values.analysis)
            ) {
                const { completeDefaultReviewerAnalysis } = await import(
                    "./campaign-review.ts"
                );
                values.analysis = await completeDefaultReviewerAnalysis(
                    values.analysis as Record<string, unknown>,
                    boundaries.modelRuntime,
                );
            }
            resolvedInput = {
                ...values,
                batteryHash: sha256(JSON.stringify(values.scenarios)),
            };
        }
        const manifest = campaignPreparationSchema.parse(
            compactFramingReplayDocuments(
                campaignPreparationSchema.parse(resolvedInput),
            ),
        );
        if ("analysis" in manifest) {
            const { prepareCampaignReviewer } = await import(
                "./campaign-review.ts"
            );
            await prepareCampaignReviewer(manifest, boundaries.modelRuntime);
        }
        if (manifest.version !== 1) {
            for (const scenario of manifest.scenarios)
                if (scenario.initialFixture)
                    assert.equal(
                        scenario.initialFixture.hash,
                        sha256(
                            initialFixtureContent(scenario.initialFixture.id),
                        ),
                        "Initial fixture content changed",
                    );
            manifest.batteryHash = sha256(JSON.stringify(manifest.scenarios));
        }
        if (manifest.version === 1)
            assert.equal(
                sha256(readFileSync(batteryPath(manifest))),
                manifest.batteryHash,
                "Campaign battery changed",
            );
        assert(manifest.expiresAt > Date.now(), "Campaign expired");
        save(root, "campaign", {
            manifest,
            fingerprints: fingerprints(),
            boundary: "prepared_without_authorization",
            prerequisiteReservation:
                manifest.mode === "live"
                    ? "requires_bound_startup_profile"
                    : "not_applicable",
        });
        return;
    }
    const state = read(statePath) as {
        manifest: CampaignManifest;
        fingerprints: Record<string, string>;
        campaignId?: Id<"qualificationCampaigns">;
    };
    const manifest = campaignManifestSchema.parse(state.manifest);
    if (action === "run" && options.configuration)
        campaignConfiguration(manifest, options.configuration);
    const backend =
        manifest.version !== 1 && manifest.executionSurface === "backend";
    const connection = boundaries.connect
        ? await boundaries.connect()
        : await (async () => {
              const runtime = await resolveLocalRuntime(process.cwd(), {
                  requiredOrigins: ["convex"],
                  verificationScope: backend ? "required" : "all",
              });
              const client = qualificationClient(runtime.origins.convex);
              const config = read(".convex/local/default/config.json") as {
                  adminKey: string;
              };
              (
                  client as ConvexHttpClient & {
                      setAdminAuth(key: string): void;
                  }
              ).setAdminAuth(config.adminKey);
              return { client, origins: runtime.origins };
          })();
    const runtime = { origins: connection.origins };
    const web = runtime.origins.web;
    const client = connection.client;
    const command = (args: string[]) => {
        const result = spawnSync(
            process.execPath,
            [
                "node_modules/convex/bin/main.js",
                ...args,
                "--url",
                runtime.origins.convex,
            ],
            { encoding: "utf8", timeout: TOOLING_POLICY.localCommandTimeoutMs },
        );
        assert.equal(
            result.status,
            0,
            "Local campaign operation failed; sensitive diagnostics withheld",
        );
        return result.stdout.trim();
    };
    const inspectCampaign = async (
        campaignId: Id<"qualificationCampaigns">,
    ) => {
        const snapshot = await client.query(
            ref(internal.qualificationCampaigns.inspect),
            { campaignId },
        );
        const lots = [...snapshot.lots];
        let cursor = snapshot.continueCursor;
        while (cursor) {
            const next = await client.query(
                ref(internal.qualificationCampaigns.inspect),
                {
                    campaignId,
                    paginationOpts: {
                        numItems: PERSISTENCE_PAGE_SIZE.qualificationLots,
                        cursor,
                    },
                },
            );
            lots.push(...next.lots);
            assert(
                next.continueCursor !== cursor,
                "Campaign audit cursor did not advance",
            );
            cursor = next.continueCursor;
        }
        return {
            ...snapshot,
            lots: lots.sort((a, b) => a.createdAt - b.createdAt),
        };
    };
    const archiveCampaignInputs = async (
        lotRoot: string,
        name: string,
        kind: "run" | "assessment" | "diagnostic" | "manual-assessment",
        selected: string[],
    ) => {
        const records = join(root, "archives");
        const receipt = join(records, `${basename(lotRoot)}-${kind}.json`);
        const files: Record<string, string> = {};
        const collect = (path: string) => {
            const stat = lstatSync(path);
            assert(!stat.isSymbolicLink(), "Symlink refused in archive inputs");
            if (stat.isDirectory()) {
                for (const item of readdirSync(path)) collect(join(path, item));
            } else {
                assert(stat.isFile(), "Unsupported archive input");
                files[relative(lotRoot, path)] = sha256(readFileSync(path));
            }
        };
        for (const path of selected) collect(path);
        // Log files created by a failed submission do not change the assessment evidence.
        if (kind === "assessment") {
            for (const path of Object.keys(files)) {
                if (/^campaign-diagnostic-[^/]+\.json$/.test(path))
                    delete files[path];
            }
        }
        if (kind === "run") delete files["archive-result.json"];
        const inputsHash = candidateHash(files);
        if (await retainedCampaignArchive(receipt, records, inputsHash)) return;
        let archive: CampaignArchive | undefined;
        if (boundaries.archive) archive = boundaries.archive(lotRoot, name);
        else {
            const archived = spawnSync(
                "pnpm",
                [
                    "evaluation:archive",
                    "--name",
                    name,
                    "--record-dir",
                    records,
                    ...selected.flatMap((path, index) => [
                        "--external",
                        `${kind === "diagnostic" || kind === "assessment" ? `review${index}` : "qualification"}=${path}`,
                    ]),
                ],
                {
                    encoding: "utf8",
                    timeout: TOOLING_POLICY.backendCommandTimeoutMs,
                },
            );
            assert.equal(
                archived.status,
                0,
                "Campaign archive failed; original evidence retained",
            );
            archive = campaignArchiveSchema.parse(
                JSON.parse(archived.stdout.trim().split("\n").at(-1) ?? ""),
            );
        }
        if (archive) {
            const { sha256: archiveSha256 } = readCampaignArchiveRecord(
                records,
                archive,
            );
            save(records, `${basename(lotRoot)}-${kind}`, {
                ...archive,
                inputsHash,
                archiveSha256,
            });
        }
    };
    const reviewLot = async (
        lot: {
            _id: Id<"qualificationLots">;
            key: string;
            candidateHash: string;
        },
        reconciled: boolean,
        evidenceHash?: string,
    ) => {
        const lotRoot = join(root, "lots", lot.key);
        const captured = read(join(lotRoot, "campaign-lot.json")) as {
            manifest: CampaignManifest;
            candidateHash: string;
        };
        assert.deepEqual(
            captured.manifest,
            manifest,
            "Captured review mandate changed",
        );
        assert.equal(
            captured.candidateHash,
            lot.candidateHash,
            "Captured review candidate differs from authorized lot",
        );
        const retainedPath = join(lotRoot, "automated-review-result.json");
        const missionPath = join(lotRoot, "automated-review-mission.json");
        const pinned = existsSync(retainedPath)
            ? retainedPath
            : existsSync(missionPath)
              ? missionPath
              : undefined;
        const revision = pinned
            ? z.object({ evidenceHash: z.string() }).parse(read(pinned))
                  .evidenceHash
            : (evidenceHash ?? campaignReviewTemplate(lotRoot).evidenceHash);
        assert(revision, "Review evidence revision unavailable");
        assert(state.campaignId, "Authorized campaign required");
        const campaignId = state.campaignId;
        const { runAccountableCampaignReview } = await import(
            "./campaign-review.ts"
        );
        const review = (evidenceRoot: string) =>
            runAccountableCampaignReview({
                root: lotRoot,
                evidenceRoot,
                template: campaignReviewTemplate(evidenceRoot),
                manifest,
                campaignId,
                lotId: lot._id,
                client,
                modelRuntime: boundaries.modelRuntime,
                transport: boundaries.reviewTransport,
            });
        if (
            !boundaries.reviewTransport &&
            !existsSync(retainedPath) &&
            !(
                "analysis" in manifest &&
                (manifest.analysis.accounting === "native_subscription" ||
                    manifest.analysis.accounting === "api_cost")
            )
        ) {
            const pending = await review(lotRoot);
            save(lotRoot, "automated-review-status", pending);
            return pending;
        }
        const archiveReview = async (kind: "assessment" | "diagnostic") => {
            const name = `campaign-${manifest.key}-${lot.key}-${kind}`.slice(
                0,
                64,
            );
            const selected =
                kind === "assessment"
                    ? [lotRoot]
                    : [
                          ...readdirSync(lotRoot, { withFileTypes: true })
                              .filter(
                                  (item) =>
                                      item.isFile() &&
                                      item.name !==
                                          "automated-review-diagnostic-archive.json" &&
                                      (item.name.startsWith(
                                          "automated-review-",
                                      ) ||
                                          item.name === "progress.jsonl"),
                              )
                              .map((item) => join(lotRoot, item.name)),
                          ...[
                              ".complete",
                              "review-template.json",
                              `evidence-index-${revision}.json`,
                          ].map((file) =>
                              join(
                                  lotRoot,
                                  `automated-review-evidence-${revision}`,
                                  file,
                              ),
                          ),
                      ];
            await archiveCampaignInputs(lotRoot, name, kind, selected);
        };
        let assessmentArchived = false;
        let step = "review";
        const diagnostics: Diagnostic[] = [];
        const failures: unknown[] = [];
        let result:
            | Awaited<ReturnType<typeof runCampaignReviewStage>>
            | undefined;
        try {
            result = await runCampaignReviewStage({
                root: lotRoot,
                evidenceHash: revision,
                reconciled,
                review,
                assess: async (assessment) => {
                    step = "archive-assessment";
                    await archiveReview("assessment");
                    assessmentArchived = true;
                    step = "submit-assessment";
                    for (let attempt = 1; ; attempt++) {
                        try {
                            await client.mutation(
                                ref(internal.qualificationCampaigns.assess),
                                {
                                    lotId: lot._id,
                                    assessmentHash: assessment.assessmentHash,
                                    verdict: assessment.verdict,
                                },
                            );
                            break;
                        } catch (error) {
                            const { code } = qualificationDiagnostic(
                                step,
                                error,
                            );
                            if (
                                action !== "close" ||
                                attempt >=
                                    TOOLING_POLICY.assessmentSubmitMaxAttempts ||
                                ![
                                    "ECONNREFUSED",
                                    "ECONNRESET",
                                    "ETIMEDOUT",
                                ].includes(code ?? "")
                            )
                                throw error;
                            await new Promise((resolve) =>
                                setTimeout(
                                    resolve,
                                    TOOLING_POLICY.assessmentSubmitRetryDelayMs,
                                ),
                            );
                        }
                    }
                    step = "retain-assessment";
                },
            });
        } catch (error) {
            failures.push(error);
            diagnostics.push(qualificationDiagnostic(step, error));
        }
        try {
            step = "read-review-report";
            const report = campaignReviewReport(lotRoot);
            if (report) {
                console.log(
                    JSON.stringify({
                        status: "diagnostic_available",
                        report: {
                            ...report,
                            path: join(lotRoot, report.path),
                        },
                    }),
                );
                if (!assessmentArchived) {
                    step = "archive-diagnostic";
                    await archiveReview("diagnostic");
                }
            }
        } catch (error) {
            diagnostics.push(qualificationDiagnostic(step, error));
            failures.push(error);
        }
        if (diagnostics.length) {
            const name = `campaign-diagnostic-${randomUUID()}`;
            console.error(
                JSON.stringify({
                    status: "campaign_failed",
                    diagnostics,
                    path: join(lotRoot, `${name}.json`),
                }),
            );
            try {
                save(lotRoot, name, { diagnostics });
            } catch (error) {
                throw new AggregateError(
                    [...failures, error],
                    "Campaign failure diagnostics could not be retained",
                );
            }
        }
        if (failures.length) throw failures[0];
        assert(result, "Review outcome missing");
        return result;
    };
    const reportLot = (
        lotRoot: string | undefined,
        result?: Awaited<ReturnType<typeof reviewLot>>,
    ) => {
        if (result?.status === "assessed") {
            const { verdict } = result.assessment;
            process.exitCode =
                verdict === "passed" ? 0 : verdict === "failed" ? 1 : 2;
            console.log(
                JSON.stringify({ status: "assessed", verdict, root: lotRoot }),
            );
        } else {
            process.exitCode = 2;
            console.log(
                JSON.stringify({
                    status:
                        result?.status === "awaiting_reconciliation"
                            ? result.status
                            : "awaiting_review",
                    ...(result?.status === "pending"
                        ? { reason: result.reason }
                        : {}),
                    root: lotRoot,
                }),
            );
        }
    };
    const verifyBattery = () =>
        assert.equal(
            manifest.version !== 1
                ? sha256(JSON.stringify(manifest.scenarios))
                : sha256(readFileSync(batteryPath(manifest))),
            manifest.batteryHash,
            "Campaign battery changed",
        );
    const existingCampaign = state.campaignId
        ? await inspectCampaign(state.campaignId)
        : null;
    if (existingCampaign && action !== "close")
        assert.deepEqual(
            manifest,
            existingCampaign.campaign.manifest,
            "Local mandate differs from the server authorization",
        );
    if (
        "analysis" in manifest &&
        existingCampaign &&
        ["run", "close"].includes(action)
    )
        for (const lot of existingCampaign.lots)
            if (lot.status === "finished")
                campaignReviewReport(join(root, "lots", lot.key));
    if (action === "status") {
        const inspected = state.campaignId
            ? await inspectCampaign(state.campaignId)
            : null;
        const snapshot = inspected
            ? {
                  ...inspected,
                  diagnosticReports: inspected.lots.flatMap((lot) => {
                      const report = campaignReviewReport(
                          join(root, "lots", lot.key),
                      );
                      return report
                          ? [
                                {
                                    ...report,
                                    lot: lot.key,
                                    path: join(
                                        root,
                                        "lots",
                                        lot.key,
                                        report.path,
                                    ),
                                },
                            ]
                          : [];
                  }),
              }
            : { status: "not_authorized" };
        save(root, "status", snapshot);
        console.log(JSON.stringify(snapshot, null, 2));
        return;
    }
    // One process owns temporary flags, model settings and the shared browser slot.
    if (action === "assess") {
        assert(
            state.campaignId && options.review,
            "Authorized campaign and review required",
        );
        const snapshot = await inspectCampaign(state.campaignId);
        const lot = snapshot.lots.find(
            (l) => l._id === snapshot.campaign.activeLotId,
        );
        assert(lot?.status === "review", "A reconciled lot must await review");
        const result = assessCampaignLot(
            join(root, "lots", lot.key),
            read(options.review),
        );
        const lotRoot = join(root, "lots", lot.key);
        try {
            await archiveCampaignInputs(
                lotRoot,
                `campaign-${state.manifest.key}-${lot.key}-assessment`.slice(
                    0,
                    64,
                ),
                "manual-assessment",
                [lotRoot],
            );
            save(root, `assessment-archive-${lot.key}`, { completed: true });
        } catch (error) {
            save(root, `assessment-archive-${lot.key}`, { completed: false });
            throw error;
        }
        await client.mutation(ref(internal.qualificationCampaigns.assess), {
            lotId: lot._id,
            assessmentHash: result.assessmentHash,
            verdict: result.verdict,
        });
        save(root, "summary", await inspectCampaign(state.campaignId));
        console.log(JSON.stringify(result));
        process.exitCode =
            result.verdict === "passed"
                ? 0
                : result.verdict === "inconclusive"
                  ? 2
                  : 1;
        return;
    }
    if (
        "analysis" in manifest &&
        existingCampaign &&
        ["run", "close"].includes(action)
    ) {
        let pending =
            existingCampaign.lots.find(
                (lot) =>
                    lot._id === existingCampaign.campaign.activeLotId &&
                    lot.status === "review",
            ) ??
            [...existingCampaign.lots]
                .reverse()
                .find(
                    (lot) =>
                        lot.status === "finished" &&
                        existsSync(
                            join(
                                root,
                                "lots",
                                lot.key,
                                "automated-review-result.json",
                            ),
                        ) &&
                        !existsSync(
                            join(
                                root,
                                "lots",
                                lot.key,
                                "automated-review-assessment.json",
                            ),
                        ),
                );
        const activeLot = existingCampaign.lots.find(
            (lot) => lot._id === existingCampaign.campaign.activeLotId,
        );
        if (action === "close" && activeLot?.status === "closing") {
            const lotRoot = join(root, "lots", activeLot.key);
            const cleanupPath = join(root, "cleanup.json");
            const resultPath = join(lotRoot, "campaign-result.json");
            if (
                existsSync(cleanupPath) &&
                existsSync(resultPath) &&
                existsSync(join(lotRoot, "automated-review-result.json"))
            ) {
                const cleanup = read(cleanupPath) as { completed?: boolean };
                const result = read(resultPath) as {
                    cleanupCompleted?: boolean;
                    cleanupObservation?: string;
                    evidenceCaptureFailed?: boolean;
                };
                if (
                    cleanup.completed === true &&
                    result.cleanupCompleted === true &&
                    result.cleanupObservation &&
                    !result.evidenceCaptureFailed
                ) {
                    assert.deepEqual(
                        manifest,
                        existingCampaign.campaign.manifest,
                        "Local mandate differs from the server authorization",
                    );
                    const reconciliation = await client.mutation(
                        ref(internal.qualificationCampaigns.reconcile),
                        { lotId: activeLot._id, cleanupCompleted: true },
                    );
                    if (!reconciliation.reconciled) {
                        process.exitCode = 2;
                        console.log(
                            JSON.stringify({
                                status: "awaiting_reconciliation",
                                root: lotRoot,
                            }),
                        );
                        return;
                    }
                    save(lotRoot, "reconciliation", reconciliation);
                    pending = activeLot;
                }
            }
        }
        if (pending) {
            assert.deepEqual(
                manifest,
                existingCampaign.campaign.manifest,
                "Local mandate differs from the server authorization",
            );
            const result = await reviewLot(pending, true);
            if (action === "close")
                await client.mutation(
                    ref(internal.qualificationCampaigns.close),
                    { campaignId: existingCampaign.campaign._id },
                );
            reportLot(join(root, "lots", pending.key), result);
            return;
        }
    }
    let recovering = false;
    if (action === "close" && state.campaignId)
        await client.mutation(ref(internal.qualificationCampaigns.close), {
            campaignId: state.campaignId,
        });
    if (
        action === "close" &&
        (!existingCampaign?.campaign.activeLotId ||
            existingCampaign.lots.some(
                (l) =>
                    l._id === existingCampaign.campaign.activeLotId &&
                    ["review", "finished"].includes(l.status),
            ))
    )
        return;
    let validationRoot: string | undefined;
    if (action === "run" && state.campaignId) {
        const currentState = await inspectCampaign(state.campaignId);
        if (currentState.campaign.activeLotId) {
            const pending = currentState.lots.find(
                (l) => l._id === currentState.campaign.activeLotId,
            );
            assert(
                pending && ["running", "closing"].includes(pending.status),
                "Review the preceding lot before another run",
            );
            recovering = true;
            await client.mutation(
                ref(internal.qualificationCampaigns.beginCleanup),
                { lotId: currentState.campaign.activeLotId },
            );
        } else {
            validationRoot = join(
                root,
                "preflight",
                candidateHash(fingerprints()),
            );
            mkdirSync(validationRoot, { recursive: true, mode: 0o700 });
            const candidate = preserveQualificationCandidate(validationRoot, {
                preserveCode: false,
            });
            await verifyQualificationCandidate(
                validationRoot,
                candidate,
                undefined,
                { sharedCacheRoot: defaultPreflightCacheRoot() },
            );
        }
    }
    const publication = await client.query(
        ref(internal.execution.piControl.publicationStatus),
        {},
    );
    assert(
        action === "close" ||
            recovering ||
            (!publication.held && !publication.hasActiveWorkers),
        "Quiet unheld local execution required",
    );
    const readSettings = () =>
        parseEnv(command(["env", "list", "--include-values"]));
    const previousFlags = readSettings();
    if (action === "run" && !recovering && manifest.mode === "live") {
        const startsResearch =
            manifest.version === 1
                ? manifest.capability === "sources"
                : manifest.scenarios.some((scenario) =>
                      scenario.steps.some(
                          (step) => step.action === "start_research",
                      ),
                  );
        const required = [
            "OPENROUTER_API_KEY",
            ...(startsResearch
                ? [
                      "SEC_USER_AGENT",
                      "EXA_API_KEY",
                      ...Object.keys(SOURCES_START_SETTINGS),
                  ]
                : []),
        ];
        const missing = required.filter((name) => !previousFlags[name]?.trim());
        const invalid = startsResearch
            ? Object.entries(SOURCES_START_SETTINGS).flatMap(
                  ([name, parse]) => {
                      const value = previousFlags[name];
                      return value?.trim() && parse(value) === undefined
                          ? [name]
                          : [];
                  },
              )
            : [];
        const failures = [
            ...missing.map((name) => `configuration_missing:${name}` as const),
            ...invalid.map((name) => `configuration_invalid:${name}` as const),
        ];
        save(root, "configuration-readiness", {
            checkedAt: Date.now(),
            required,
            missing,
            invalid,
            failures,
        });
        if (failures[0]) throw new QualificationFailure(failures[0]);
    }
    const flagNames = ["E2E_FIXTURES_ENABLED", "WORKBENCH_AGENT_ENABLED"];
    // Intent survives process death; never replace a retained flag snapshot during recovery.
    const flagsPath = join(root, "flags.json");
    const flags: Array<{ name: string; previous: string | null }> =
        existsSync(flagsPath) &&
        !(
            existsSync(join(root, "cleanup.json")) &&
            (read(join(root, "cleanup.json")) as { completed: boolean })
                .completed
        )
            ? (read(flagsPath) as Array<{
                  name: string;
                  previous: string | null;
              }>)
            : flagNames.map((name) => ({
                  name,
                  previous: previousFlags[name] ?? null,
              }));
    save(root, "flags", flags);
    save(root, "cleanup", {
        completed: false,
        diagnostics: ["operation_pending"],
    });
    let browser: Browser | undefined;
    let session:
        | Awaited<ReturnType<typeof openQualificationSession>>
        | undefined;
    let page: Page | null = null;
    let relay: Server | undefined;
    let lot:
        | FunctionReturnType<
              typeof internal.qualificationCampaigns.inspect
          >["lots"][number]
        | undefined = existingCampaign?.lots.find(
        (l) => l._id === existingCampaign.campaign.activeLotId,
    );
    let lotRoot: string | undefined = lot
        ? join(root, "lots", lot.key)
        : undefined;
    let reviewOutcome: Awaited<ReturnType<typeof reviewLot>> | undefined;
    let completed = false;
    let cleanupCompleted = false;
    let failure: unknown;
    let evidenceCaptureFailed = false;
    let cleanupObservation: string | undefined;
    let interrupted = false;
    const onSignal = () => {
        interrupted = true;
    };
    const material = read("invitation-otp-codes.local") as {
        invitations: Array<{ slotKey: string; code: string }>;
    };
    const adminCode = material.invitations.find(
        (i) => i.slotKey === "admin",
    )?.code;
    const prepareBoundModels = async (
        selection: Parameters<typeof prepareCampaignModels>[2],
    ) => {
        assert(adminCode);
        const prepared = await withQualificationAdministrator(
            browser ?? null,
            { web, convex: runtime.origins.convex },
            adminCode,
            (admin) => prepareCampaignModels(admin, manifest, selection),
        );
        save(root, "model-readiness", { preparedAt: Date.now(), prepared });
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
        for (const flag of flags)
            if (previousFlags[flag.name] !== "true")
                command(["env", "set", flag.name, "true"]);
        const analyst = material.invitations.find(
            (i) => i.slotKey === "analyst-4",
        );
        assert(analyst);
        if (backend) {
            session = await openQualificationSession(
                runtime.origins.convex,
                analyst.code,
            );
        } else {
            assert(
                web,
                "Web service unavailable; backend cleanup will still run",
            );
            browser = await chromium.launch({
                ...(process.env.WORKBENCH_UI_BROWSER_PATH
                    ? { executablePath: process.env.WORKBENCH_UI_BROWSER_PATH }
                    : {}),
            });
            const admission = await browser.newContext({
                reducedMotion: "reduce",
                viewport: { width: 1440, height: 1000 },
            });
            page = await admission.newPage();
            await page.route("https://api.poly.io/og**", (route) =>
                route.fulfill({
                    headers: { "access-control-allow-origin": "*" },
                    json: { ok: false, imageOk: false },
                }),
            );
            await page.route(
                /https:\/\/(www\.google\.com\/s2\/favicons|t[0-9]\.gstatic\.com\/faviconV2).*/,
                (route) =>
                    route.fulfill({
                        status: 200,
                        contentType: "image/png",
                        body: Buffer.from(
                            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
                            "base64",
                        ),
                    }),
            );
            await page.goto(`${runtime.origins.web}/workspace/dossiers`);
            page.setDefaultTimeout(TOOLING_POLICY.browserInteractionTimeoutMs);
            await page.locator("#invitation-code").fill(analyst.code);
            await page
                .locator("form:has(#invitation-code) button[type=submit]")
                .click();
            await expect(page.locator("#invitation-code")).toHaveCount(0, {
                timeout: TOOLING_POLICY.browserInteractionTimeoutMs,
            });
        }
        if (action === "authorize") {
            verifyBattery();
            if (
                manifest.mode === "live" &&
                manifest.version !== 1 &&
                !existingCampaign
            )
                await prepareBoundModels({ nativeOnly: true });
            state.campaignId = await client.mutation(
                ref(internal.qualificationCampaigns.authorize),
                { manifest },
            );
            save(root, "campaign", state);
            return;
        }
        assert(state.campaignId, "Campaign has no explicit authorization");
        const snapshot = await inspectCampaign(state.campaignId);
        lot = snapshot.lots.find(
            (l) => l._id === snapshot.campaign.activeLotId,
        );
        if (action === "close")
            await client.mutation(ref(internal.qualificationCampaigns.close), {
                campaignId: state.campaignId,
            });
        if (lot) {
            lotRoot = join(root, "lots", lot.key);
            assert(
                action === "close" ||
                    ["running", "closing"].includes(lot.status),
                "Review the preceding lot before another run",
            );
            // Recovery performs cleanup only. The caller can review retained evidence before admitting another lot.
            if (action !== "close")
                failure = new Error(
                    "Interrupted lot retained; cleanup only, no replay",
                );
            if (failure) throw failure;
            return;
        }
        if (action === "close") return;
        verifyBattery();
        if (manifest.mode === "live")
            await prepareBoundModels({
                configurationId: options.configuration,
            });
        const current = fingerprints();
        const previous = snapshot.lots.at(-1);
        const baseline = previous
            ? (
                  read(
                      join(root, "lots", previous.key, "campaign-lot.json"),
                  ) as { fingerprints: Record<string, string> }
              ).fingerprints
            : state.fingerprints;
        const changedPaths = [
            ...new Set([...Object.keys(current), ...Object.keys(baseline)]),
        ].filter((path) => current[path] !== baseline[path]);
        const key = `lot-${snapshot.campaign.lots + 1}`;
        const lotId = await client.mutation(
            ref(internal.qualificationCampaigns.admit),
            {
                campaignId: state.campaignId,
                key,
                candidateHash: candidateHash(current),
                correction: options.correction,
                configurationId: options.configuration,
                changedPaths,
            },
        );
        lotRoot = join(root, "lots", key);
        mkdirSync(lotRoot, { recursive: true, mode: 0o700 });
        if (manifest.mode === "live")
            cpSync(
                join(root, "model-readiness.json"),
                join(lotRoot, "model-readiness.json"),
            );
        save(lotRoot, "campaign-lot", {
            manifest,
            candidateHash: candidateHash(current),
            fingerprints: current,
            configurationId: options.configuration,
        });
        const active = await inspectCampaign(state.campaignId);
        lot = active.lots.find((l) => l._id === lotId);
        assert(lot, "Admitted lot unavailable");
        save(lotRoot, "campaign-lot", {
            manifest,
            candidateHash: candidateHash(current),
            fingerprints: current,
            configurationId: lot.configurationId,
        });
        if (validationRoot) {
            cpSync(
                join(validationRoot, "validation.json"),
                join(lotRoot, "validation.json"),
            );
            cpSync(join(validationRoot, "checks"), join(lotRoot, "checks"), {
                recursive: true,
            });
        }
        const validatedFingerprints = preserveQualificationCandidate(lotRoot);
        assert.equal(
            candidateHash(validatedFingerprints),
            candidateHash(current),
            "Candidate changed before validation",
        );
        await verifyQualificationCandidate(
            lotRoot,
            validatedFingerprints,
            undefined,
            { sharedCacheRoot: defaultPreflightCacheRoot() },
        );
        if (manifest.mode === "live") {
            assert(adminCode);
            await withQualificationAdministrator(
                browser ?? null,
                { web: web, convex: runtime.origins.convex },
                adminCode,
                (admin) =>
                    configureCampaign(
                        admin,
                        manifest,
                        join(root, "lots", key),
                        lot?.configurationId,
                    ),
            );
        }
        assert(!interrupted, "Campaign interrupted before dispatch");
        if (manifest.version !== 1) {
            assert(lot?.configurationId, "Declared configuration required");
            save(lotRoot, "protocol", {
                version: 3,
                resourcePolicy: RESOURCE_POLICY_VERSION,
                manifest,
                configurationId: lot.configurationId,
                maximumRequests: manifest.perLot.model,
                maximumCostUsd: manifest.perLot.costUsd,
                boundary: `protected_local_${backend ? "backend" : "browser"}_${manifest.mode === "deterministic" ? "simulated" : "real"}_providers`,
            });
            let relayOrigin: string | undefined;
            if (
                manifest.mode === "live" &&
                manifest.capability === "workbench"
            ) {
                relay = createQualificationRelay(
                    lotRoot,
                    previousFlags.OPENROUTER_API_KEY,
                );
                relay.listen(0, "127.0.0.1");
                await once(relay, "listening");
                const address = relay.address();
                assert(address && typeof address !== "string");
                relayOrigin = `http://127.0.0.1:${address.port}`;
            }
            await prepareCampaignScenarios(
                client,
                lotRoot,
                manifest,
                lotId,
                lot.configurationId,
                relayOrigin,
            );
            await runCampaignScenarios(
                page,
                client,
                web,
                runtime.origins.convex,
                lotRoot,
                manifest,
                () => interrupted,
                session?.client,
            );
            completed = true;
        } else if (manifest.capability === "workbench") {
            assert(runWorkbench);
            await runWorkbench({
                mode: manifest.mode,
                output: lotRoot,
                locked: true,
                "maximum-requests": String(Math.max(1, manifest.perLot.model)),
                maximumCostUsd: manifest.perLot.costUsd,
                campaignLotId: lotId,
            });
            const report = read(join(lotRoot, "report.json")) as {
                executionIntegrity?: string;
                cleanup?: { completed: boolean };
            };
            completed =
                report.executionIntegrity === "passed" &&
                report.cleanup?.completed === true;
            process.exitCode = 0;
        } else {
            const profile = campaignConfiguration(
                manifest,
                lot?.configurationId,
            );
            const sourcesChoice = profile.models.sources;
            assert(sourcesChoice, "Sources model required");
            const sourceBattery = sourcesBatterySchema.parse({
                ...(read(batteryPath(manifest)) as object),
                version: 3,
                mode: manifest.mode,
                reasoningEffort: undefined,
                modelRole: "harness_stress",
                model: sourcesChoice.model,
                workbenchModel: profile.models.workbench.model,
                provider: sourcesChoice.provider,
                responseControllerModel: profile.controllerModel,
                reasoningByRole: {
                    workbench: profile.models.workbench.reasoning,
                    sources: sourcesChoice.reasoning,
                },
                maximumModelAttempts: manifest.perLot.model,
                maximumSearchAttempts: manifest.perLot.search,
                maximumAcquisitions: manifest.perLot.acquisition,
                maximumCostUsd: manifest.perLot.costUsd,
            });
            await sourcesQualificationPhase("prepare", lotRoot, {
                battery: sourceBattery,
                lotId,
            });
            assert(
                page && web,
                "Legacy Sources qualification requires browser execution",
            );
            await runSourcesBrowser(
                page,
                web,
                runtime.origins.convex,
                lotRoot,
                client,
                sourceBattery,
                () => interrupted,
            );
            await sourcesQualificationPhase("inspect", lotRoot);
            completed = true;
        }
        assert.equal(
            candidateHash(fingerprints()),
            candidateHash(current),
            "Candidate changed during qualification",
        );
    } catch (error) {
        const prerequisite = qualificationPrerequisiteFailureSchema.safeParse(
            error && typeof error === "object" && "data" in error
                ? error.data
                : undefined,
        );
        if (prerequisite.success) {
            save(root, "prerequisite-reservation", prerequisite.data);
            console.error(
                JSON.stringify({
                    status: "prerequisite_unfunded",
                    ...prerequisite.data,
                }),
            );
        }
        completed = false;
        failure = error;
    } finally {
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        const diagnostics: string[] = [];
        let dispatchRevoked = false;
        if (lot) {
            try {
                await client.mutation(
                    ref(internal.qualificationCampaigns.beginCleanup),
                    { lotId: lot._id },
                );
                dispatchRevoked = true;
            } catch {
                diagnostics.push("dispatch_revocation_failed");
            }
        }
        let reusableAfterCleanup = false;
        if (lotRoot && existsSync(join(lotRoot, "prepared.json"))) {
            try {
                if (manifest.version !== 1) {
                    const observation = await inspectCampaignScenarios(
                        client,
                        lotRoot,
                        join(
                            lotRoot,
                            "observations",
                            `before-cleanup-${randomUUID()}`,
                        ),
                        {
                            mode:
                                completed && dispatchRevoked
                                    ? "before_cleanup"
                                    : "full",
                        },
                    );
                    reusableAfterCleanup = observation.reusableAfterCleanup;
                } else await sourcesQualificationPhase("inspect", lotRoot);
            } catch {
                completed = false;
                evidenceCaptureFailed = true;
            }
        }
        if (lot?.contextId || lot?._id) {
            try {
                const latest = state.campaignId
                    ? await inspectCampaign(state.campaignId)
                    : null;
                const contextId = latest?.lots.find(
                    (l) => l._id === lot?._id,
                )?.contextId;
                if (contextId) {
                    // The retained context key is backend-owned; never infer another active context.
                    const key = latest?.lots.find(
                        (l) => l._id === lot?._id,
                    )?.contextKey;
                    if (key) {
                        await closeCampaignContext(client, key);
                    } else diagnostics.push("context_key_unavailable");
                }
            } catch {
                diagnostics.push("context_cleanup_failed");
            }
        }
        if (
            lotRoot &&
            manifest.version !== 1 &&
            existsSync(join(lotRoot, "prepared.json"))
        ) {
            const observation = join(
                "observations",
                `after-cleanup-${randomUUID()}`,
            );
            try {
                await inspectCampaignScenarios(
                    client,
                    lotRoot,
                    join(lotRoot, observation),
                    {
                        mode:
                            completed &&
                            reusableAfterCleanup &&
                            !evidenceCaptureFailed
                                ? "post_cleanup"
                                : "full",
                    },
                );
                cleanupObservation = observation;
            } catch {
                completed = false;
                evidenceCaptureFailed = true;
            }
        }
        if (
            lotRoot &&
            (backend || (browser && web)) &&
            existsSync(join(lotRoot, "configuration.json"))
        ) {
            try {
                const code = material.invitations.find(
                    (i) => i.slotKey === "admin",
                )?.code;
                assert(code);
                await withQualificationAdministrator(
                    browser ?? null,
                    { web: web, convex: runtime.origins.convex },
                    code,
                    (admin) =>
                        restoreCampaignConfiguration(
                            admin,
                            join(root, "lots", lot?.key ?? "unavailable"),
                        ),
                );
            } catch {
                diagnostics.push("configuration_restore_failed");
            }
        }
        if (
            lotRoot &&
            !backend &&
            (!browser || !web) &&
            existsSync(join(lotRoot, "configuration.json"))
        )
            diagnostics.push("configuration_restore_unavailable");
        try {
            relay?.closeAllConnections();
            if (relay)
                await new Promise<void>((resolve) =>
                    relay?.close(() => resolve()),
                );
        } catch {
            diagnostics.push("relay_close_failed");
        }
        try {
            await browser?.close();
        } catch {
            diagnostics.push("browser_close_failed");
        }
        try {
            await session?.close();
        } catch {
            diagnostics.push("qualification_signout_failed");
        }
        for (const flag of flags) {
            try {
                const current = readSettings()[flag.name];
                if (
                    current === flag.previous ||
                    (current === undefined && flag.previous === null)
                )
                    continue;
                assert(
                    current === "true",
                    "Temporary flag changed concurrently",
                );
                command(
                    flag.previous === null
                        ? ["env", "remove", flag.name]
                        : ["env", "set", flag.name, flag.previous],
                );
            } catch {
                diagnostics.push(`restore_${flag.name}_failed`);
            }
        }
        cleanupCompleted = diagnostics.length === 0;
        save(root, "cleanup", { completed: cleanupCompleted, diagnostics });
        if (lot && lotRoot) {
            const resultPath = join(lotRoot, "campaign-result.json");
            const previous =
                (recovering || action === "close") && existsSync(resultPath)
                    ? (read(resultPath) as {
                          completed: boolean;
                          evidenceCaptureFailed?: boolean;
                          cleanupObservation?: string;
                          failure: string | null;
                          diagnostics: string[];
                      })
                    : undefined;
            save(lotRoot, "campaign-result", {
                completed: previous?.completed ?? completed,
                cleanupCompleted,
                cleanupObservation:
                    cleanupObservation ?? previous?.cleanupObservation,
                evidenceCaptureFailed:
                    previous?.evidenceCaptureFailed || evidenceCaptureFailed,
                failure: previous
                    ? previous.failure
                    : failure
                      ? qualificationFailureCode(failure)
                      : null,
                diagnostics: [
                    ...new Set([
                        ...(previous?.diagnostics ?? []),
                        ...diagnostics,
                    ]),
                ],
            });
            const result = await client.mutation(
                ref(internal.qualificationCampaigns.reconcile),
                { lotId: lot._id, cleanupCompleted },
            );
            save(lotRoot, "reconciliation", result);
            try {
                await archiveCampaignInputs(
                    lotRoot,
                    `campaign-${manifest.key}-${lot.key}`.slice(0, 64),
                    "run",
                    [lotRoot],
                );
                save(lotRoot, "archive-result", { completed: true });
            } catch (error) {
                save(lotRoot, "archive-result", { completed: false });
                process.exitCode = 1;
                failure ??= error;
            }
            const template = campaignReviewTemplate(lotRoot, {
                recovery: recovering || action === "close",
            });
            save(lotRoot, "review-template", template);
            if ("analysis" in manifest) {
                reviewOutcome = await reviewLot(
                    lot,
                    result.reconciled,
                    template.evidenceHash,
                );
            }
            if (!result.reconciled)
                reviewOutcome = { status: "awaiting_reconciliation" };
        }
        if (!cleanupCompleted || failure) process.exitCode = 1;
    }
    if (lotRoot) reportLot(lotRoot, reviewOutcome);
    if (failure) {
        process.exitCode = 1;
        if (failure instanceof QualificationFailure) throw failure;
        throw new Error(
            "Campaign stopped; inspect retained evidence and cleanup diagnostics",
            { cause: failure },
        );
    }
}

type SourceBattery = ReturnType<typeof sourcesBatterySchema.parse>;
async function runSourcesBrowser(
    page: Page,
    web: string,
    convex: string,
    root: string,
    internalClient: ConvexHttpClient,
    battery: SourceBattery,
    interrupted: () => boolean,
) {
    const journal = openQualificationJournal(
        root,
        read(join(root, "protocol.json")) as Record<string, unknown>,
    );
    const prepared = read(join(root, "prepared.json")) as {
        cases: Array<{
            id: string;
            runId: Id<"researchRuns">;
            fixtureKey: string;
        }>;
    };
    const errors: string[] = [];
    let step = "initialize";
    try {
        await page.setViewportSize({ width: 1440, height: 1000 });
        page.on("pageerror", () => errors.push("page_error"));
        page.on("console", (message) => {
            if (message.type() === "error") errors.push("console_error");
        });
        await page.goto(`${web}/workspace/dossiers`);
        const token = await page.evaluate(() => {
            const keys = Object.keys(localStorage).filter((k) =>
                k.startsWith("__convexAuthJWT"),
            );
            return keys.length === 1
                ? localStorage.getItem(keys[0] ?? "")
                : null;
        });
        assert(token);
        const admitted = qualificationClient(convex);
        admitted.setAuth(token);
        await expect
            .poll(() => admitted.query(api.visitors.current), {
                timeout: TOOLING_POLICY.browserInteractionTimeoutMs,
            })
            .toMatchObject({ status: "active" });
        for (const item of prepared.cases) {
            assert(journal.begin(item.id), "Source scenario already completed");
            step = `${item.id}:framing`;
            const scenario = battery.cases.find((c) => c.id === item.id);
            assert(scenario);
            const inspect = () =>
                internalClient.query(
                    ref(internal.execution.fixtures.inspectWorkbench),
                    { runId: item.runId, fixtureKey: item.fixtureKey },
                );
            const settle = async (requireSources = false) => {
                await expect
                    .poll(
                        async () => {
                            assert(!interrupted(), "Campaign interrupted");
                            const s = await inspect();
                            return (
                                (!requireSources ||
                                    (s.missions.some(
                                        (m) => m.definitionId === "sources_v1",
                                    ) &&
                                        s.phase === "sources_prepared" &&
                                        s.executionStatus === "idle")) &&
                                s.missions.length > 0 &&
                                s.nativeSettled &&
                                s.queuedCount === 0 &&
                                s.missions.every((m) =>
                                    [
                                        "completed",
                                        "blocked",
                                        "failed",
                                        "cancelled",
                                    ].includes(m.status),
                                )
                            );
                        },
                        {
                            timeout:
                                battery.mode === "deterministic"
                                    ? TOOLING_POLICY.deterministicObservationTimeoutMs
                                    : TOOLING_POLICY.liveObservationTimeoutMs,
                            intervals: [
                                ...TOOLING_POLICY.legacyObservationIntervalsMs,
                            ],
                        },
                    )
                    .toBe(true);
                return inspect();
            };
            await internalClient.mutation(
                ref(internal.execution.fixtures.activateWorkbench),
                {
                    runId: item.runId,
                    fixtureKey: item.fixtureKey,
                    researchAngle: scenario.scope,
                },
            );
            await page.goto(`${web}/workspace/${item.runId}`);
            const framing = await settle();
            save(root, `${item.id}-framing`, framing);
            assert(framing.framing);
            // Public save uses the genuinely admitted browser principal; Start is exercised through the UI.
            await admitted.mutation(api.framing.save, {
                runId: item.runId,
                expectedRevision: framing.framing.revision,
                requestKey: `campaign-${item.id}-framing`,
                content: {
                    scope: scenario.scope,
                    questions: scenario.questions,
                },
            });
            const firstQuestion = scenario.questions[0];
            assert(
                firstQuestion,
                "Sources qualification requires a framed question",
            );
            await expect(
                page.getByRole("button", {
                    name: firstQuestion.shortLabel,
                    exact: true,
                }),
            ).toBeVisible({
                timeout: TOOLING_POLICY.browserInteractionTimeoutMs,
            });
            step = `${item.id}:start`;
            await page
                .getByRole("button", { name: "Start research", exact: true })
                .click();
            if (item.id === "ccc") {
                step = `${item.id}:pause`;
                await page
                    .getByRole("button", {
                        name: "Pause research",
                        exact: true,
                    })
                    .click();
                await expect
                    .poll(async () => (await inspect()).executionStatus, {
                        timeout: TOOLING_POLICY.sourcePauseTimeoutMs,
                    })
                    .toBe("paused");
                save(root, `${item.id}-paused`, await inspect());
                step = `${item.id}:reconnect`;
                await page.goto(`${web}/workspace/dossiers`);
                await page.setViewportSize({ width: 390, height: 844 });
                await page.goto(`${web}/workspace/${item.runId}`);
                step = `${item.id}:resume`;
                await page
                    .getByRole("button", {
                        name: "Resume research",
                        exact: true,
                    })
                    .click();
            }
            step = `${item.id}:settle-sources`;
            const after = await settle(true);
            save(root, `${item.id}-after`, after);
            if (battery.mode === "deterministic") {
                assert.equal(
                    after.providerCallCount,
                    0,
                    "Simulated Sources dispatched a provider",
                );
                assert(
                    after.allMissionsSimulated,
                    "Live mission in simulation",
                );
                assert(
                    after.missions.some(
                        (m) =>
                            m.definitionId === "sources_v1" &&
                            m.status === "completed",
                    ),
                    "Sources did not complete",
                );
                const state = await internalClient.query(
                    ref(
                        internal.execution.fixtures.inspectSourcesQualification,
                    ),
                    { runId: item.runId, fixtureKey: item.fixtureKey },
                );
                save(root, `${item.id}-deterministic-assertions`, state);
                for (const kind of [
                    "discover_sources_for_need",
                    "acquire_document",
                    "search_available_material",
                    "submit_documentary_qualification",
                ])
                    assert(
                        state.requests.some(
                            (r) =>
                                r.input.kind === kind &&
                                r.status === "completed" &&
                                r.outcome?.kind === "success" &&
                                r.adoptedAt !== undefined &&
                                !r.adoptionRefusalCode,
                        ),
                        `Missing adopted Sources operation: ${kind}`,
                    );
                assert(
                    state.captures.some(
                        (c) => c.status === "committed" && c.contentHash,
                    ),
                    "No retained capture",
                );
                assert(
                    state.tasks.some(
                        (t) =>
                            t.taskType === "documentary_control" &&
                            t.executionMode === "showcase" &&
                            !t.providerCallId,
                    ),
                    "Missing labelled simulated control",
                );
                assert.equal(
                    state.preparation?.sourcesMission?.result?.outcome,
                    "partial",
                    "Simulation must preserve unfinished real research",
                );
                assert(
                    state.preparation?.sourcesMission?.result?.documents.length,
                    "No prepared documentary handoff",
                );
            }
            step = `${item.id}:follow-up`;
            const beforeCount = after.missions.length;
            if (!(await page.getByRole("textbox").isVisible()))
                await page
                    .getByRole("button", { name: "Ask AI", exact: true })
                    .click();
            await expect(page.getByRole("textbox")).toBeVisible({
                timeout: TOOLING_POLICY.browserInteractionTimeoutMs,
            });
            await page
                .getByRole("textbox")
                .fill(
                    "Explain the available documentary material, unfinished work and limitations without starting new research.",
                );
            await page
                .getByRole("button", { name: /Send (message|refinement)/ })
                .click();
            await expect
                .poll(async () => (await inspect()).missions.length, {
                    timeout: TOOLING_POLICY.browserInteractionTimeoutMs,
                })
                .toBeGreaterThan(beforeCount);
            save(root, `${item.id}-published`, await settle());
            await page.screenshot({
                path: join(root, `${item.id}-final.png`),
                fullPage: true,
            });
            await page.setViewportSize({ width: 1440, height: 1000 });
            journal.finish(item.id, {
                executionIntegrity: "passed",
                semanticTask: "not_assessed",
            });
        }
        step = "completed";
        journal.finish("qualification", {
            executionIntegrity: "captured",
            semanticTask: "not_assessed",
        });
        assert.equal(errors.length, 0, "Browser errors observed");
    } finally {
        try {
            save(root, "browser-final-state", {
                step,
                url: page.url(),
                buttons: await page.getByRole("button").allTextContents(),
                text: await page.locator("body").innerText(),
            });
            await page.screenshot({
                path: join(root, "browser-final-state.png"),
                fullPage: true,
                mask: [page.locator("#invitation-code")],
            });
        } finally {
            try {
                save(root, "browser-errors", errors);
            } finally {
                await page.close();
            }
        }
    }
}

/** Holds the OS lock throughout configuration, execution and cleanup; process death releases it. */
export async function acquireCampaignLock(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const child = spawn(
        "flock",
        [
            "--exclusive",
            "--nonblock",
            path,
            process.execPath,
            "-e",
            "process.stdout.write('locked\\n'); process.stdin.resume()",
        ],
        { stdio: ["pipe", "pipe", "ignore"] },
    );
    await new Promise<void>((resolveLock, reject) => {
        child.once("error", reject);
        child.once("exit", () =>
            reject(new Error("Another qualification is active")),
        );
        child.stdout.once("data", () => resolveLock());
    });
    return async () => {
        const exit = once(child, "exit");
        child.stdin.end();
        await exit;
    };
}
export async function runCampaign(
    action: string,
    output: string,
    options: {
        manifest?: string;
        review?: string;
        correction?: string;
        configuration?: string;
    },
    runWorkbench?: WorkbenchRunner,
    boundaries: CampaignBoundaries = {},
) {
    if (["prepare", "status"].includes(action))
        return executeCampaign(
            action,
            output,
            options,
            runWorkbench,
            boundaries,
        );
    const release = await (boundaries.lock ?? acquireCampaignLock)(
        join(process.cwd(), ".local-runtime", "workbench-qualification.lock"),
    );
    try {
        await executeCampaign(
            action,
            output,
            options,
            runWorkbench,
            boundaries,
        );
    } finally {
        await release();
    }
}
