import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import {
    type FunctionArgs,
    type FunctionReference,
    type FunctionReturnType,
    getFunctionName,
    makeFunctionReference,
} from "convex/server";
import { api, internal } from "../../../convex/_generated/api.js";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import {
    formatConditionalQuestion,
    framingQuestionCondition,
} from "../../../convex/domain/framingCondition.ts";
import {
    type ConfigurableCampaignManifest,
    campaignConfiguration,
    type QualificationScenario,
} from "../../../convex/qualificationCampaignPolicy.ts";
import {
    MAX_QUALIFICATION_CONTEXT_DURATION_MS,
    PERSISTENCE_PAGE_SIZE,
    QUALIFICATION_TOOLING_POLICY as TOOLING_POLICY,
} from "../../../convex/resourcePolicy.ts";
import { openQualificationJournal } from "./journal.ts";
import { qualificationClient } from "./model-preparation.ts";
import { sha256 } from "./protocol.ts";
import {
    isConvexFunctionTimeout,
    QualificationFailure,
    type QualificationFailureCode,
    qualificationFailureCause,
    qualificationFailureCode,
} from "./qualification.ts";
import { readRelayContinuation, readRelayFault } from "./relay.mjs";
import {
    beforeObservationDeadline,
    type ObservationDeadline,
    observeUntil,
    scenarioWaitDeadline,
    type WaitState,
} from "./scenario-observation.ts";
import {
    hydrateSourcesTranscriptPage,
    readVerifiedQualificationText,
} from "./sources.ts";

function ref<
    R extends FunctionReference<"query" | "mutation" | "action", "internal">,
>(r: R) {
    return makeFunctionReference<
        R["_type"],
        FunctionArgs<R>,
        FunctionReturnType<R>
    >(getFunctionName(r));
}
const save = (root: string, name: string, value: unknown) =>
    writeFileSync(
        join(root, `${name}.json`),
        `${JSON.stringify(value, null, 2)}\n`,
        { mode: 0o600 },
    );
type Dossier = { id: string; runId: Id<"researchRuns">; fixtureKey: string };
function prepared(root: string): { cases: Dossier[] } {
    return JSON.parse(readFileSync(join(root, "prepared.json"), "utf8"));
}
/** Creates one fresh, labelled dossier per declared path. No user action or provider is executed here. */
export async function prepareCampaignScenarios(
    client: ConvexHttpClient,
    root: string,
    manifest: ConfigurableCampaignManifest,
    lotId: Id<"qualificationLots">,
    configurationId: string,
    relayOrigin?: string,
) {
    assert(
        !existsSync(join(root, "prepared.json")),
        "Scenario preparation cannot be renewed",
    );
    const profile = campaignConfiguration(manifest, configurationId);
    const remainingMs = manifest.expiresAt - Date.now();
    assert(remainingMs > 0, "Campaign has expired");
    const contextKey = `campaign-${randomUUID()}`;
    const contextId = await client.mutation(
        ref(internal.runWorkspace.openBrowserTestContext),
        {
            slotKey: "analyst-4",
            contextKey,
            durationMs: Math.min(
                manifest.contextDurationMs ??
                    MAX_QUALIFICATION_CONTEXT_DURATION_MS,
                remainingMs,
            ),
        },
    );
    await client.mutation(ref(internal.qualificationCampaigns.bind), {
        lotId,
        contextId,
    });
    const cases: Dossier[] = [];
    // Persist incremental progress so cleanup and audit remain possible after a failed seed.
    save(root, "prepared", { cases });
    for (const scenario of manifest.scenarios) {
        const fixtureKey = `scenario-${randomUUID()}`;
        const result = await client.mutation(
            ref(internal.e2eFixtures.seedFramingScenario),
            {
                slotKey: "analyst-4",
                fixtureKey,
                company: {
                    name: scenario.company.name,
                    cik: scenario.company.cik,
                    ...(scenario.company.ticker
                        ? { ticker: scenario.company.ticker }
                        : {}),
                    ...(scenario.company.websiteUrl
                        ? { websiteUrl: scenario.company.websiteUrl }
                        : {}),
                },
                researchAngle:
                    scenario.framingRequest?.text ?? scenario.framing.scope,
                ...(scenario.coveragePreset
                    ? { coveragePreset: scenario.coveragePreset }
                    : {}),
            },
        );
        cases.push({ id: scenario.id, runId: result.runId, fixtureKey });
        save(root, "prepared", { cases });
    }
    const dossiers = cases.map((c) => ({
        runId: c.runId,
        fixtureKey: c.fixtureKey,
        scenarioId: c.id,
    }));
    if (manifest.mode === "deterministic")
        await client.mutation(
            ref(internal.execution.fixtures.bindCampaignScenarios),
            { dossiers },
        );
    else {
        const first = cases[0];
        assert(first);
        await client.mutation(
            ref(internal.execution.fixtures.authorizeWorkbenchQualification),
            {
                runId: first.runId,
                fixtureKey: first.fixtureKey,
                dossiers,
                relayOrigin,
                maximumRequests: manifest.perLot.model,
                maximumCostUsd: manifest.perLot.costUsd,
                ...(profile.controllerModel
                    ? { responseControllerModel: profile.controllerModel }
                    : {}),
                ...(manifest.capability === "sources"
                    ? {
                          sourcesLot: dossiers,
                          expectedModels: {
                              workbench: profile.models.workbench.model,
                              sources: profile.models.sources?.model ?? "",
                          },
                          reasoningSelection: {
                              workbench: profile.models.workbench.reasoning,
                              sources:
                                  profile.models.sources?.reasoning ??
                                  "recommended",
                          },
                      }
                    : {}),
            },
        );
    }
    if (relayOrigin) {
        const first = cases[0];
        assert(first);
        save(
            root,
            "relay-route",
            await client.query(
                ref(internal.execution.fixtures.qualificationRoute),
                { runId: first.runId, fixtureKey: first.fixtureKey },
            ),
        );
    }
}

export type ObservationTimeoutRetry = { location: string; hostLoad: number[] };

/**
 * Names the observation file a failed capture read was producing and the timeout retries this capture already made;
 * `cause` keeps the original error for classification.
 */
export class ObservationCaptureError extends Error {
    readonly location: string;
    readonly timeoutRetries: ObservationTimeoutRetry[];

    constructor(
        location: string,
        timeoutRetries: ObservationTimeoutRetry[],
        options: ErrorOptions,
    ) {
        super(`Observation capture failed at ${location}`, options);
        this.name = "ObservationCaptureError";
        this.location = location;
        this.timeoutRetries = timeoutRetries;
    }
}

/** Exports complete cursor-based inventories, transcripts and hash-checked captures, without retaining signed URLs. */
export async function inspectCampaignScenarios(
    client: ConvexHttpClient,
    root: string,
    destination = root,
    {
        mode = "full",
    }: { mode?: "full" | "before_cleanup" | "post_cleanup" } = {},
) {
    const startedAt = Date.now();
    mkdirSync(destination, { recursive: true, mode: 0o700 });
    save(destination, "inspection", { startedAt, completedAt: null });
    const cases = prepared(root).cases;
    const timeoutRetries: ObservationTimeoutRetry[] = [];
    const inspectScenario = async (c: (typeof cases)[number]) => {
        const args = { runId: c.runId, fixtureKey: c.fixtureKey };
        // A read refused by the Convex time limit lands on a fresh isolate; waiting lets a starved host recover first.
        // Other timeouts (capture downloads) are not retried. Each retry is announced on stderr with the host load,
        // recorded in inspection.json, and carried by the located failure when retries are exhausted.
        const capture = async <T>(file: string, read: () => Promise<T>) => {
            const location = `${c.id}/${file}`;
            for (let retry = 0; ; retry++) {
                try {
                    return await read();
                } catch (error) {
                    const delay =
                        TOOLING_POLICY.observationTimeoutRetryDelaysMs[retry];
                    if (delay === undefined || !isConvexFunctionTimeout(error))
                        throw new ObservationCaptureError(
                            location,
                            [...timeoutRetries],
                            { cause: error },
                        );
                    const trace = { location, hostLoad: loadavg() };
                    timeoutRetries.push(trace);
                    console.error(
                        JSON.stringify({
                            status: "evidence_capture_retry",
                            ...trace,
                        }),
                    );
                    await new Promise((resolve) => setTimeout(resolve, delay));
                }
            }
        };
        // Check before reading bytes. Work that settles during export can already have
        // changed an earlier page, so only pre-export quiescence permits reuse.
        const continuation =
            mode === "before_cleanup"
                ? await capture("continuation", () =>
                      client.query(
                          ref(
                              internal.execution.fixtures
                                  .qualificationContinuation,
                          ),
                          args,
                      ),
                  )
                : null;
        const reusableAfterCleanup =
            continuation?.scenarioQuiet === true &&
            continuation.accountingSettled &&
            !continuation.hasEngagedEffects;
        const directory = join(destination, c.id);
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        save(
            directory,
            "snapshot-before-inspection",
            await capture("snapshot-before-inspection", () =>
                client.query(
                    ref(internal.execution.fixtures.qualificationSnapshot),
                    args,
                ),
            ),
        );
        const kinds = [
            "receipts",
            "missions",
            "requests",
            "sources",
            "tasks",
            "captures",
            "messages",
        ] as const;
        // Sequential inventory reads keep concurrent cold isolate starts to one per scenario; warm pages take milliseconds.
        for (const kind of kinds) {
            let cursor: string | null = null;
            let pageNumber = 0;
            do {
                const file = `${kind}-${++pageNumber}`;
                const result = await capture(file, async () => {
                    const result: FunctionReturnType<
                        typeof internal.execution.fixtures.inspectQualificationPage
                    > = await client.query(
                        ref(
                            internal.execution.fixtures
                                .inspectQualificationPage,
                        ),
                        {
                            ...args,
                            kind,
                            paginationOpts: {
                                cursor,
                                numItems:
                                    PERSISTENCE_PAGE_SIZE.qualificationFixtures,
                            },
                        },
                    );
                    const { downloads: _, ...retained } = {
                        downloads: undefined,
                        ...result,
                    };
                    save(directory, file, retained);
                    if (mode !== "post_cleanup" && "downloads" in result) {
                        const downloads: Extract<
                            FunctionReturnType<
                                typeof internal.execution.fixtures.inspectQualificationPage
                            >,
                            { downloads: unknown }
                        >["downloads"] = result.downloads;
                        for (const capture of result.page) {
                            if (capture.status === "committed")
                                assert(
                                    capture.contentHash &&
                                        capture.storageId &&
                                        downloads.some(
                                            (download) =>
                                                download.captureId ===
                                                capture._id,
                                        ),
                                    "Capture bytes unavailable",
                                );
                        }
                        for (const download of downloads) {
                            const capture: Doc<"sourceCaptures"> | undefined =
                                result.page.find(
                                    (row) => row._id === download.captureId,
                                );
                            assert(
                                capture &&
                                    "contentHash" in capture &&
                                    capture.contentHash,
                                "Capture hash unavailable",
                            );
                            const response: Response = await fetch(
                                download.url,
                                {
                                    signal: AbortSignal.timeout(
                                        TOOLING_POLICY.captureDownloadTimeoutMs,
                                    ),
                                },
                            );
                            assert(response.ok, "Capture download failed");
                            const bytes: Buffer = Buffer.from(
                                await response.arrayBuffer(),
                            );
                            assert.equal(
                                sha256(bytes),
                                capture.contentHash,
                                "Capture bytes changed",
                            );
                            writeFileSync(
                                join(
                                    directory,
                                    `capture-${download.captureId}.txt`,
                                ),
                                bytes,
                                { mode: 0o600 },
                            );
                        }
                    }
                    return result;
                });
                if (result.isDone) break;
                assert(
                    result.continueCursor !== cursor,
                    "Audit cursor did not advance",
                );
                cursor = result.continueCursor;
            } while (cursor);
        }
        if (mode !== "post_cleanup") {
            let cursor: string | null = null;
            let pageNumber = 0;
            do {
                const file = `invocations-${++pageNumber}`;
                const page = await capture(file, async () => {
                    const page: FunctionReturnType<
                        typeof internal.execution.fixtures.inspectSourcesInvocations
                    > = await client.query(
                        ref(
                            internal.execution.fixtures
                                .inspectSourcesInvocations,
                        ),
                        { ...args, paginationOpts: { cursor, numItems: 1 } },
                    );
                    save(
                        directory,
                        file,
                        await hydrateSourcesTranscriptPage(page, (textArgs) =>
                            client.query(
                                ref(
                                    internal.execution.fixtures
                                        .inspectSourcesTextFragments,
                                ),
                                { ...args, ...textArgs },
                            ),
                        ),
                    );
                    return page;
                });
                if (page.isDone) break;
                assert(page.continueCursor !== cursor);
                cursor = page.continueCursor;
            } while (cursor);
        }
        save(
            directory,
            "snapshot",
            await capture("snapshot", () =>
                client.query(
                    ref(internal.execution.fixtures.qualificationSnapshot),
                    args,
                ),
            ),
        );
        return reusableAfterCleanup;
    };
    let reusableAfterCleanup = mode === "before_cleanup" && cases.length > 0;
    for (
        let offset = 0;
        offset < cases.length;
        offset += TOOLING_POLICY.observationExportConcurrency
    ) {
        const batch = await Promise.allSettled(
            cases
                .slice(
                    offset,
                    offset + TOOLING_POLICY.observationExportConcurrency,
                )
                .map(inspectScenario),
        );
        for (const scenario of batch) {
            if (scenario.status === "rejected") throw scenario.reason;
            reusableAfterCleanup &&= scenario.value;
        }
    }
    save(destination, "inspection", {
        startedAt,
        completedAt: Date.now(),
        reusableAfterCleanup,
        timeoutRetries,
    });
    return { reusableAfterCleanup };
}

/** Finite action interpreter. Configuration supplies domain actions and text, never executable code or selectors. */
export async function runCampaignScenarios(
    page: Page | null,
    client: ConvexHttpClient,
    web: string | undefined,
    convex: string,
    root: string,
    manifest: ConfigurableCampaignManifest,
    interrupted: () => boolean,
    backendClient?: ConvexHttpClient,
) {
    const { expect } = await import("@playwright/test");
    assert(
        page
            ? manifest.executionSurface !== "backend"
            : manifest.executionSurface === "backend",
        "Execution surface mismatch",
    );
    const protocol = JSON.parse(
        readFileSync(join(root, "protocol.json"), "utf8"),
    );
    const journal = openQualificationJournal(root, protocol);
    const errors: string[] = [];
    let admitted = backendClient;
    if (page) {
        assert(web);
        page.on("pageerror", () => errors.push("page_error"));
        page.on("console", (m) => {
            if (m.type() === "error") errors.push("console_error");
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
        assert(token, "Admitted session required");
        admitted = qualificationClient(convex);
        admitted.setAuth(token);
    }
    assert(admitted, "Admitted backend session required");
    await expect
        .poll(() => admitted.query(api.visitors.current), {
            timeout: TOOLING_POLICY.browserInteractionTimeoutMs,
        })
        .toMatchObject({ status: "active" });
    assert.equal(errors.length, 0, "Browser initialization failed");
    const failedScenarios: string[] = [];
    let firstFailure: QualificationFailure | undefined;
    try {
        for (const c of prepared(root).cases) {
            const scenario = manifest.scenarios.find((s) => s.id === c.id);
            assert(scenario);
            assert(journal.begin(c.id), "Scenario already completed");
            const directory = join(root, c.id);
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            let activeStep = "initialize";
            const errorStart: number = errors.length;
            let failed = false;
            let held = false;
            let armed:
                | undefined
                | "malformed_response"
                | "http_refusal"
                | "concurrent_edit";
            let controlKey: string | undefined;
            const requiredFaults: Array<{
                key: string;
                event: string;
                recipe: string;
            }> = [];
            const requestKey = () =>
                `qualification:${sha256(JSON.stringify([c.fixtureKey, activeStep]))}`;
            type Snapshot = FunctionReturnType<
                typeof internal.execution.fixtures.qualificationSnapshot
            >;
            let latestSnapshot: Snapshot | undefined;
            let savedFraming: string | undefined;
            const hydratedInputs = new Set<string>();
            const inspect = async ({
                includePublishedReply,
                analystMessageAfter,
                deadline,
            }: {
                includePublishedReply?: true;
                analystMessageAfter?: number;
                deadline?: ObservationDeadline;
            } = {}): Promise<Snapshot> => {
                const read = <T>(request: () => Promise<T>) =>
                    deadline
                        ? beforeObservationDeadline(deadline, request)
                        : request();
                const snapshot = await read(() =>
                    client.query(
                        ref(internal.execution.fixtures.qualificationSnapshot),
                        {
                            runId: c.runId,
                            fixtureKey: c.fixtureKey,
                            includePublishedReply,
                            analystMessageAfter,
                        },
                    ),
                );
                latestSnapshot = snapshot;
                if (
                    scenario.framingRequest &&
                    snapshot.framing?.origin === "workbench" &&
                    savedFraming !== snapshot.framing._id
                ) {
                    save(directory, "agent-saved-framing", snapshot.framing);
                    save(
                        directory,
                        `saved-framing-${snapshot.framing._id}`,
                        snapshot.framing,
                    );
                    savedFraming = snapshot.framing._id;
                }
                const first = snapshot.firstSourcesInput;
                if (first) {
                    save(directory, "sources-input-observation", first);
                    const key = `${first.invocationId}:${first.contentHash}`;
                    if (
                        first.dispatch === "observed" &&
                        first.contentHash &&
                        !hydratedInputs.has(key)
                    ) {
                        const transcript = await read(() =>
                            client.query(
                                ref(
                                    internal.execution.fixtures
                                        .inspectSourcesInvocations,
                                ),
                                {
                                    runId: c.runId,
                                    fixtureKey: c.fixtureKey,
                                    invocationId: first.invocationId,
                                    paginationOpts: {
                                        cursor: null,
                                        numItems: 1,
                                    },
                                },
                            ),
                        );
                        assert(
                            transcript.page.length === 1 &&
                                transcript.page[0]?._id === first.invocationId,
                            "First Sources input identity changed",
                        );
                        const request = transcript.payloads.find(
                            (p) => p.part === "request",
                        );
                        assert(
                            request?.contentHash === first.contentHash,
                            "First Sources request hash changed",
                        );
                        const hydrated = await hydrateSourcesTranscriptPage(
                            {
                                ...transcript,
                                page: transcript.page.map((i) => ({
                                    ...i,
                                    visibleOutput: undefined,
                                })),
                                payloads: [request],
                            },
                            (args) =>
                                read(() =>
                                    client.query(
                                        ref(
                                            internal.execution.fixtures
                                                .inspectSourcesTextFragments,
                                        ),
                                        {
                                            ...args,
                                            runId: c.runId,
                                            fixtureKey: c.fixtureKey,
                                        },
                                    ),
                                ),
                        );
                        save(directory, "actual-start-input", {
                            binding: first,
                            transcript: hydrated,
                        });
                        hydratedInputs.add(key);
                    }
                }
                return snapshot;
            };
            const settled = (s: Snapshot) =>
                s.nativeSettled &&
                !s.conversation?.activeTurnId &&
                !s.conversation?.queuedCount;
            const wait = async (
                state: WaitState,
                declaredDeadline?: ObservationDeadline,
            ) => {
                const startedAt = Date.now();
                const deadline = declaredDeadline ?? {
                    step: activeStep,
                    at: scenarioWaitDeadline(
                        manifest,
                        state,
                        startedAt,
                        latestSnapshot,
                    ),
                };
                if (!declaredDeadline)
                    journal.step(
                        c.id,
                        activeStep,
                        state,
                        deadline.at,
                        "wait_started",
                    );
                await observeUntil(deadline, interrupted, async () => {
                    const s = await inspect({ deadline });
                    const at = scenarioWaitDeadline(
                        manifest,
                        state,
                        startedAt,
                        s,
                    );
                    if (at < deadline.at) {
                        deadline.at = at;
                        journal.step(
                            c.id,
                            activeStep,
                            state,
                            at,
                            "deadline_updated",
                        );
                        if (Date.now() >= at)
                            throw new QualificationFailure(
                                `step_deadline_exceeded:${activeStep}`,
                            );
                    }
                    if (
                        state !== "conversation_settled" &&
                        (s.run.executionStatus === "failed" ||
                            s.run.executionStatus === "cancelled")
                    )
                        throw new QualificationFailure(
                            `research_${s.run.executionStatus}`,
                        );
                    if (
                        (state === "conversation_settled" ||
                            state === "sources_prepared") &&
                        s.conversation?.queuePaused &&
                        s.conversation.admissionFailure &&
                        !s.conversation.activeTurnId
                    )
                        throw new QualificationFailure(
                            `conversation_admission_blocked:${s.conversation.admissionFailure.code}`,
                        );
                    if (
                        (state === "conversation_settled" ||
                            state === "sources_prepared") &&
                        s.conversation?.activeTurnId &&
                        s.mission?.status === "blocked" &&
                        !s.mission.piActiveWriter
                    )
                        throw new QualificationFailure(
                            `conversation_blocked:${s.mission.blockCode ?? "mission_blocked"}`,
                        );
                    if (
                        state === "sources_prepared" &&
                        scenario.initialFixture?.id === "sources_correction" &&
                        s.run.lifecycleState !== "sources_prepared" &&
                        s.sourcesMission &&
                        ["completed", "blocked"].includes(
                            s.sourcesMission.status,
                        )
                    ) {
                        await beforeObservationDeadline(deadline, () =>
                            client.mutation(
                                ref(
                                    internal.qualificationInitialFixtureSetup
                                        .finish,
                                ),
                                {
                                    runId: c.runId,
                                    fixtureKey: c.fixtureKey,
                                    scenarioId: c.id,
                                },
                            ),
                        );
                        return false;
                    }
                    if (
                        state === "sources_prepared" &&
                        s.run.lifecycleState !== "sources_prepared" &&
                        s.run.executionStatus === "paused" &&
                        s.sourcesMission?.status === "blocked" &&
                        !s.sourcesMission.piActiveWriter &&
                        (s.sourcesMission.deadlineAt <= Date.now() ||
                            (s.sourcesMission.blockCode ===
                                "qualification_budget_exhausted" &&
                                (
                                    await beforeObservationDeadline(
                                        deadline,
                                        () =>
                                            client.query(
                                                ref(
                                                    internal.execution.fixtures
                                                        .qualificationContinuation,
                                                ),
                                                {
                                                    runId: c.runId,
                                                    fixtureKey: c.fixtureKey,
                                                },
                                            ),
                                    )
                                ).terminalModelBudgetStop))
                    )
                        throw new QualificationFailure(
                            `sources_blocked:${s.sourcesMission.blockCode ?? "mission_blocked"}`,
                        );
                    if (state === "conversation_settled") return settled(s);
                    if (state === "sources_material_available") {
                        if (
                            (s.preparation?.sourcesMission?.captureIds.length ??
                                0) > 0
                        )
                            return true;
                        if (
                            s.sourcesMission &&
                            ["completed", "failed", "cancelled"].includes(
                                s.sourcesMission.status,
                            )
                        )
                            throw new QualificationFailure(
                                "sources_material_unavailable",
                            );
                        return false;
                    }
                    if (state === "sources_prepared")
                        return (
                            settled(s) &&
                            s.run.lifecycleState === "sources_prepared" &&
                            s.run.executionStatus === "idle" &&
                            !!s.sourcesMission &&
                            [
                                "completed",
                                "blocked",
                                "failed",
                                "cancelled",
                            ].includes(s.sourcesMission.status)
                        );
                    return s.run.executionStatus === state;
                });
                if (state === "sources_prepared")
                    save(
                        directory,
                        "sources-prepared-observation",
                        latestSnapshot,
                    );
            };
            const release = () => {
                if (controlKey)
                    writeFileSync(
                        join(root, `release-${controlKey}`),
                        "release",
                        {
                            mode: 0o600,
                        },
                    );
            };
            const verifyEffect = async (
                deadline: ObservationDeadline,
                code: QualificationFailureCode,
                probe: () => Promise<boolean>,
            ) => {
                try {
                    await observeUntil(deadline, interrupted, probe);
                } catch (error) {
                    if (
                        error instanceof QualificationFailure &&
                        !error.code.startsWith("step_deadline_exceeded:")
                    )
                        throw error;
                    throw new QualificationFailure(code, { cause: error });
                }
            };
            const framing = async (
                content: QualificationScenario["framing"],
                before: Snapshot,
                deadline: ObservationDeadline,
            ) => {
                assert(before.framing);
                const request = requestKey();
                const previousRevision = before.framing.revision;
                let revision: number;
                try {
                    revision = await beforeObservationDeadline(deadline, () =>
                        admitted.mutation(api.framing.save, {
                            runId: c.runId,
                            expectedRevision: previousRevision,
                            requestKey: request,
                            content,
                        }),
                    );
                } catch (cause) {
                    throw new QualificationFailure(
                        `framing_save_refused:${qualificationFailureCode(cause)}`,
                        { cause },
                    );
                }
                await verifyEffect(
                    deadline,
                    "framing_save_refused:effect_unobserved",
                    async () => {
                        const { framing } = await inspect({ deadline });
                        return (
                            revision > previousRevision &&
                            framing?.revision === revision &&
                            framing.requestKey === request
                        );
                    },
                );
                const question = content.questions[0];
                assert(question);
                if (page)
                    await expect(
                        page.getByRole("button", {
                            name: question.shortLabel,
                            exact: true,
                        }),
                    ).toBeVisible({
                        timeout: TOOLING_POLICY.browserInteractionTimeoutMs,
                    });
            };
            try {
                save(root, "control", {
                    runId: c.runId,
                    mode: manifest.mode,
                    scenario: `${c.id}-initial`,
                });
                save(
                    directory,
                    "retrieval-mode",
                    scenario.framingReplay
                        ? {
                              mode: "frozen_replay",
                              materialHash: scenario.framingReplay.materialHash,
                              case: scenario.framingReplay.case,
                              modelMode: manifest.mode,
                              framingExternalRetrievalCalls: 0,
                              scope: "pre_start_framing",
                          }
                        : { mode: "live_discovery", modelMode: manifest.mode },
                );
                if (scenario.initialFixture) {
                    activeStep = "initial-fixture";
                    save(
                        directory,
                        "initial-fixture-intent",
                        scenario.initialFixture,
                    );
                    const scope = {
                        runId: c.runId,
                        fixtureKey: c.fixtureKey,
                        scenarioId: c.id,
                    };
                    const initial = await client.action(
                        ref(internal.qualificationInitialFixtureSetup.install),
                        scope,
                    );
                    save(directory, "initial-fixture", {
                        ...scenario.initialFixture,
                        ...initial,
                        provenance:
                            "retained_illustrative_material_not_live_evidence",
                    });
                    if (scenario.initialFixture.id === "sources_correction")
                        await client.mutation(
                            ref(
                                internal.qualificationInitialFixtureSetup
                                    .activate,
                            ),
                            scope,
                        );
                } else
                    await client.mutation(
                        ref(internal.execution.fixtures.activateWorkbench),
                        {
                            runId: c.runId,
                            fixtureKey: c.fixtureKey,
                            researchAngle:
                                scenario.framingRequest?.text ??
                                scenario.framing.scope,
                        },
                    );
                if (page) {
                    await page.setViewportSize({ width: 1440, height: 1000 });
                    await page.goto(`${web}/workspace/${c.runId}`);
                }
                await wait("conversation_settled");
                if (scenario.framingRequest) {
                    const saved = await inspect();
                    assert(
                        saved.framing && saved.framing.origin === "workbench",
                        "Fresh framing must be saved by Workbench before scenario actions",
                    );
                    save(directory, "agent-saved-framing", saved.framing);
                }
                for (const step of scenario.steps) {
                    activeStep = step.id;
                    assert(!interrupted(), "Campaign interrupted");
                    const startedAt = Date.now();
                    const deadline = {
                        step: step.id,
                        at:
                            step.action === "wait_for"
                                ? scenarioWaitDeadline(
                                      manifest,
                                      step.state,
                                      startedAt,
                                      latestSnapshot,
                                  )
                                : Math.min(
                                      startedAt +
                                          TOOLING_POLICY.browserInteractionTimeoutMs,
                                      manifest.expiresAt,
                                      latestSnapshot?.contextExpiresAt ??
                                          Infinity,
                                  ),
                    };
                    journal.step(
                        c.id,
                        step.id,
                        step.action,
                        deadline.at,
                        "step_started",
                    );
                    const before = await inspect({ deadline });
                    save(directory, `${step.id}-before`, before);
                    switch (step.action) {
                        case "save_framing":
                            assert(
                                !scenario.framingRequest,
                                "Fresh framing cannot use a scripted save",
                            );
                            await framing(
                                step.content ?? scenario.framing,
                                before,
                                deadline,
                            );
                            break;
                        case "send_message": {
                            const contentHash = sha256(
                                step.text.replace(/\r\n?/g, "\n").trim(),
                            );
                            let submitted:
                                | Id<"agentMessageDeliveries">
                                | undefined;
                            controlKey = `${c.id}-${step.id}`;
                            save(root, "control", {
                                runId: c.runId,
                                mode: manifest.mode,
                                scenario: controlKey,
                                hold: armed === "concurrent_edit",
                                injectInvalidFraming:
                                    armed === "malformed_response",
                                injectHttpRefusal: armed === "http_refusal",
                            });
                            const expectedFault = armed;
                            if (expectedFault)
                                requiredFaults.push({
                                    key: controlKey,
                                    event:
                                        expectedFault === "concurrent_edit"
                                            ? "gate_armed"
                                            : "fault_applied",
                                    recipe: expectedFault,
                                });
                            armed = undefined;
                            if (page) {
                                await expect
                                    .poll(
                                        async () =>
                                            (await page
                                                .getByRole("textbox")
                                                .isVisible()) ||
                                            (await page
                                                .getByRole("button", {
                                                    name: "Ask AI",
                                                    exact: true,
                                                })
                                                .isVisible()),
                                        {
                                            timeout:
                                                TOOLING_POLICY.browserInteractionTimeoutMs,
                                        },
                                    )
                                    .toBe(true);
                                if (
                                    !(await page
                                        .getByRole("textbox")
                                        .isVisible())
                                )
                                    await page
                                        .getByRole("button", {
                                            name: "Ask AI",
                                            exact: true,
                                        })
                                        .click();
                                await expect(
                                    page.getByRole("textbox"),
                                ).toBeVisible({
                                    timeout:
                                        TOOLING_POLICY.browserInteractionTimeoutMs,
                                });
                                await page.getByRole("textbox").fill(step.text);
                                await page
                                    .getByRole("button", {
                                        name: /Send (message|refinement)/,
                                    })
                                    .click();
                            } else {
                                try {
                                    submitted = await beforeObservationDeadline(
                                        deadline,
                                        () =>
                                            admitted.mutation(
                                                api.execution.conversations
                                                    .submit,
                                                {
                                                    runId: c.runId,
                                                    requestKey: requestKey(),
                                                    text: step.text,
                                                    delivery: "queue",
                                                },
                                            ),
                                    );
                                } catch (cause) {
                                    throw new QualificationFailure(
                                        `message_not_admitted:${qualificationFailureCode(cause)}`,
                                        { cause },
                                    );
                                }
                            }
                            await verifyEffect(
                                deadline,
                                "message_not_admitted:effect_unobserved",
                                async () => {
                                    const snapshot = await inspect({
                                        deadline,
                                        analystMessageAfter:
                                            before.lastMessage?._creationTime ??
                                            0,
                                    });
                                    const message = snapshot.lastAnalystMessage;
                                    return (
                                        !!message &&
                                        message._id !==
                                            before.lastMessage?._id &&
                                        (page
                                            ? message.bodyContentHash ===
                                              contentHash
                                            : message._id === submitted) &&
                                        message.status !== "removed" &&
                                        (step.wait !== "started" ||
                                            (!!message.turnId &&
                                                snapshot.conversation
                                                    ?.activeTurnId ===
                                                    message.turnId))
                                    );
                                },
                            );
                            if (step.wait !== "started") {
                                assert(
                                    expectedFault !== "concurrent_edit",
                                    "Concurrent edit requires a started turn before the configured framing edit",
                                );
                                await wait("conversation_settled");
                            } else {
                                if (expectedFault === "concurrent_edit")
                                    await expect
                                        .poll(
                                            () =>
                                                existsSync(
                                                    join(
                                                        root,
                                                        `gate-${controlKey}.json`,
                                                    ),
                                                ),
                                            {
                                                timeout:
                                                    TOOLING_POLICY.gateObservationTimeoutMs,
                                            },
                                        )
                                        .toBe(true);
                            }
                            break;
                        }
                        case "start_research": {
                            const readStartBlock = async () => {
                                const snapshot =
                                    await beforeObservationDeadline(
                                        deadline,
                                        () =>
                                            admitted.query(
                                                api.workbench.snapshot,
                                                { runId: c.runId },
                                            ),
                                    );
                                const reason =
                                    snapshot.research.actions.start.reason;
                                if (reason && !snapshot.research.started)
                                    throw new QualificationFailure(
                                        `start_refused:${reason}`,
                                    );
                            };
                            if (page) await readStartBlock();
                            try {
                                await beforeObservationDeadline(
                                    deadline,
                                    async () => {
                                        if (page) {
                                            await page
                                                .getByRole("button", {
                                                    name: "Start research",
                                                    exact: true,
                                                })
                                                .click({
                                                    timeout: Math.max(
                                                        1,
                                                        deadline.at -
                                                            Date.now(),
                                                    ),
                                                });
                                            return;
                                        }
                                        assert(
                                            before.framing,
                                            "Current framing required before research start",
                                        );
                                        await admitted.mutation(
                                            api.framing.startResearch,
                                            {
                                                runId: c.runId,
                                                expectedRevision:
                                                    before.framing.revision,
                                                requestKey: requestKey(),
                                            },
                                        );
                                    },
                                );
                            } catch (cause) {
                                if (Date.now() < deadline.at)
                                    await readStartBlock();
                                throw new QualificationFailure(
                                    "start_refused:effect_unobserved",
                                    { cause },
                                );
                            }
                            await verifyEffect(
                                deadline,
                                "start_refused:effect_unobserved",
                                async () => {
                                    const state = await inspect({ deadline });
                                    if (
                                        state.run.lifecycleState !==
                                            "framing" &&
                                        (state.run.fixedFramingRevisionId ||
                                            state.preparation)
                                    )
                                        return true;
                                    await readStartBlock();
                                    return false;
                                },
                            );
                            break;
                        }
                        case "pause_research":
                            if (page)
                                await page
                                    .getByRole("button", {
                                        name: "Pause research",
                                        exact: true,
                                    })
                                    .click();
                            else
                                await admitted.mutation(
                                    api.execution.researchControl.pause,
                                    {
                                        runId: c.runId,
                                        expectedGeneration:
                                            before.run.executionGeneration,
                                    },
                                );
                            await wait("paused");
                            break;
                        case "resume_research":
                            if (page)
                                await page
                                    .getByRole("button", {
                                        name: "Resume research",
                                        exact: true,
                                    })
                                    .click();
                            else
                                await admitted.mutation(
                                    api.execution.researchControl.resume,
                                    {
                                        runId: c.runId,
                                        expectedGeneration:
                                            before.run.executionGeneration,
                                    },
                                );
                            await verifyEffect(
                                deadline,
                                "resume_refused:effect_unobserved",
                                async () => {
                                    const { run } = await inspect({ deadline });
                                    return (
                                        run.executionGeneration >
                                            before.run.executionGeneration &&
                                        (run.executionStatus === "running" ||
                                            run.executionStatus === "idle")
                                    );
                                },
                            );
                            break;
                        case "stop_response": {
                            const turnId = before.conversation?.activeTurnId;
                            if (!turnId)
                                throw new QualificationFailure(
                                    "stop_refused:active_turn_required",
                                );
                            if (page)
                                await page
                                    .getByRole("button", {
                                        name: "Stop generation",
                                        exact: true,
                                    })
                                    .click();
                            else
                                await admitted.mutation(
                                    api.execution.conversations.stopResponse,
                                    { runId: c.runId, turnId },
                                );
                            await verifyEffect(
                                deadline,
                                "stop_refused:effect_unobserved",
                                async () => {
                                    const { turn } =
                                        await beforeObservationDeadline(
                                            deadline,
                                            () =>
                                                admitted.query(
                                                    api.workbench.turnWork,
                                                    { runId: c.runId, turnId },
                                                ),
                                        );
                                    return turn.status === "interrupted";
                                },
                            );
                            if (held) {
                                await client.mutation(
                                    ref(
                                        internal.execution.piControl
                                            .holdPublication,
                                    ),
                                    { held: false },
                                );
                                held = false;
                            }
                            release();
                            await wait("conversation_settled");
                            break;
                        }
                        case "reload":
                            assert(page, "Reload requires browser execution");
                            await page.reload();
                            await expect(
                                page
                                    .getByRole("textbox")
                                    .or(
                                        page.getByRole("button", {
                                            name: "Ask AI",
                                            exact: true,
                                        }),
                                    )
                                    .first(),
                            ).toBeVisible({
                                timeout:
                                    TOOLING_POLICY.browserInteractionTimeoutMs,
                            });
                            break;
                        case "navigate":
                            assert(
                                page,
                                "Navigation requires browser execution",
                            );
                            if (step.target === "dossier_list")
                                await page.goto(`${web}/workspace/dossiers`);
                            else if (step.target === "dossier")
                                await page.goto(`${web}/workspace/${c.runId}`);
                            else if (step.target === "sources") {
                                await page.goto(
                                    `${web}/workspace/${c.runId}?section=sources`,
                                );
                                // The section first renders a loading skeleton; capture the loaded matrix.
                                await expect(
                                    page.getByRole("searchbox", {
                                        name: "Search sources",
                                    }),
                                ).toBeVisible({
                                    timeout:
                                        TOOLING_POLICY.browserInteractionTimeoutMs,
                                });
                            } else
                                await page.goto(
                                    `${web}/workspace/${c.runId}?section=progress&detail=${step.target}`,
                                );
                            break;
                        case "viewport":
                            assert(page, "Viewport requires browser execution");
                            await page.setViewportSize({
                                width: step.width,
                                height: step.height,
                            });
                            break;
                        case "wait_for":
                            if (step.state === "conversation_settled")
                                release();
                            await wait(step.state, deadline);
                            if (
                                step.state === "sources_prepared" &&
                                scenario.framingRequest
                            ) {
                                const handoff = latestSnapshot;
                                assert(handoff);
                                const fixed = handoff.framing;
                                const sources =
                                    handoff.preparation?.sourcesMission;
                                assert(
                                    fixed &&
                                        sources &&
                                        handoff.run.fixedFramingRevisionId ===
                                            fixed._id,
                                    "The actual Start must fix the agent-saved revision",
                                );
                                if (
                                    sources.coveragePolicy?.preset !==
                                    (scenario.coveragePreset ??
                                        handoff.run.coveragePreset)
                                )
                                    throw new QualificationFailure(
                                        "start_handoff_mismatch",
                                    );
                                for (const question of fixed.content
                                    .questions) {
                                    // Sources renders the fixed revision's
                                    // condition; compare against that same rule.
                                    const condition: string | undefined =
                                        framingQuestionCondition(
                                            fixed.eventBasis,
                                            question.id,
                                        )?.hypothesis;
                                    if (
                                        sources.needs.find((need) =>
                                            need.questionIds.includes(
                                                question.id,
                                            ),
                                        )?.information !==
                                        formatConditionalQuestion(
                                            question.text,
                                            condition,
                                        )
                                    )
                                        throw new QualificationFailure(
                                            "start_handoff_mismatch",
                                        );
                                }
                                assert(
                                    sources.needs.some(
                                        (need) =>
                                            need.commonContext &&
                                            need.information.includes(
                                                fixed.content.scope,
                                            ),
                                    ),
                                );
                                save(directory, "actual-start-handoff", {
                                    fixed,
                                    coveragePolicy: sources.coveragePolicy,
                                    needs: sources.needs,
                                    mission: handoff.sourcesMission,
                                });
                            }
                            break;
                        case "fault": {
                            if (step.recipe === "stop_before_generation") {
                                assert(!held, "Publication gate already held");
                                await client.mutation(
                                    ref(
                                        internal.execution.piControl
                                            .holdPublication,
                                    ),
                                    { held: true },
                                );
                                held = true;
                            } else {
                                assert(
                                    manifest.mode === "live" &&
                                        manifest.capability === "workbench",
                                    "Transport faults require live Workbench relay",
                                );
                                assert(
                                    !armed,
                                    "Consume the preceding fault before arming another",
                                );
                                armed = step.recipe;
                            }
                            break;
                        }
                    }
                    save(directory, `${step.id}-after`, await inspect());
                    if (page)
                        await page.screenshot({
                            path: join(directory, `${step.id}.png`),
                            fullPage: true,
                        });
                }
                activeStep = "post_scenario_verification";
                assert(!armed && !held, "Unconsumed fault recipe");
                release();
                await wait("conversation_settled");
                for (const required of requiredFaults) {
                    const fault = readRelayFault(
                        root,
                        required.key,
                        required.event,
                    );
                    // The model never produced the call the fault targets, so the scenario did not exercise it.
                    if (fault === "unreachable")
                        throw new QualificationFailure(
                            `fault_unreachable:${required.recipe}`,
                        );
                    assert(
                        fault === "applied",
                        "Declared transport fault did not fire",
                    );
                }
                if (page)
                    save(directory, "published-ui", {
                        text: await page.locator("body").innerText(),
                    });
                const published = await inspect({
                    includePublishedReply: true,
                });
                const reply = published.publishedReply;
                const publishedReply = reply && {
                    ...reply,
                    text: await readVerifiedQualificationText(
                        (paginationOpts) =>
                            client.query(
                                ref(
                                    internal.execution.fixtures
                                        .inspectPublishedReplyFragments,
                                ),
                                {
                                    runId: c.runId,
                                    fixtureKey: c.fixtureKey,
                                    messageId: reply.messageId,
                                    paginationOpts,
                                },
                            ),
                        reply.contentHash,
                    ),
                };
                save(directory, "published-backend", {
                    ...published,
                    publishedReply,
                });

                assert.equal(
                    errors.length - errorStart,
                    0,
                    "Browser errors retained in scenario failure",
                );
                journal.finish(c.id, {
                    executionIntegrity: "passed",
                    semanticTask: "not_assessed",
                });
            } catch (error) {
                failed = true;
                if (
                    !failedScenarios.length &&
                    error instanceof QualificationFailure
                )
                    firstFailure = error;
                const code = qualificationFailureCode(error);
                const cause = qualificationFailureCause(error);
                journal.finish(c.id, {
                    executionIntegrity: "failed",
                    semanticTask: "not_assessed",
                    failure: code,
                    ...(cause && { failureCause: cause }),
                });
                failedScenarios.push(c.id);
                if (latestSnapshot)
                    save(directory, "latest-snapshot", latestSnapshot);
                save(directory, "failure", {
                    step: activeStep,
                    errors: errors.slice(errorStart),
                    reason: code,
                    ...(cause && { cause }),
                });
                if (page)
                    await page.screenshot({
                        path: join(directory, "failure.png"),
                        fullPage: true,
                    });
            } finally {
                release();
                if (held)
                    await client.mutation(
                        ref(internal.execution.piControl.holdPublication),
                        { held: false },
                    );
            }
            if (failed) {
                assert(
                    !interrupted(),
                    "Campaign interrupted after scenario failure",
                );
                const [publication, continuation] = await Promise.all([
                    client.query(
                        ref(internal.execution.piControl.publicationStatus),
                        {},
                    ),
                    client.query(
                        ref(
                            internal.execution.fixtures
                                .qualificationContinuation,
                        ),
                        { runId: c.runId, fixtureKey: c.fixtureKey },
                    ),
                ]);
                const accounting = continuation.accounting;
                const relay = readRelayContinuation(root);
                assert(
                    continuation.scenarioQuiet &&
                        accounting &&
                        continuation.accountingSettled &&
                        continuation.authorized &&
                        !continuation.hasEngagedEffects &&
                        relay.safe &&
                        manifest.expiresAt > Date.now() &&
                        (manifest.mode !== "live" ||
                            (accounting.usage &&
                                (manifest.perLot.model === undefined ||
                                    accounting.usage.model <
                                        manifest.perLot.model) &&
                                accounting.usage.costUsd <
                                    manifest.perLot.costUsd)) &&
                        !publication.held &&
                        !publication.hasActiveWorkers,
                    "Failed scenario is not quiet and reconciled; independent continuation refused",
                );
                save(directory, "independent-continuation", {
                    executionStatus: continuation.executionStatus,
                    sourcesStatus: continuation.sourcesStatus,
                    conversation: continuation.conversation,
                    pending: accounting.pending,
                    unknown: accounting.unknown,
                    overruns: accounting.overruns,
                    conflicts: accounting.conflicts,
                    relay,
                    publication,
                });
            }
        }
    } catch (error) {
        journal.leaveUnrun(
            prepared(root).cases.map((c) => c.id),
            "independent_continuation_refused",
        );
        throw firstFailure ?? error;
    }
    await inspectCampaignScenarios(client, root);
    if (manifest.mode === "deterministic")
        for (const c of prepared(root).cases) {
            const directory = join(root, c.id);
            const receiptPage = JSON.parse(
                readFileSync(join(directory, "receipts-1.json"), "utf8"),
            );
            assert.equal(
                receiptPage.page.length,
                0,
                "Simulation dispatched a provider",
            );
        }
    if (firstFailure) throw firstFailure;
    assert.equal(
        failedScenarios.length,
        0,
        "Scenarios failed; independent results and original failures retained",
    );
}
