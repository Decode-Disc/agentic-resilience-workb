import "@/__tests__/setup/public-dns";
import { readFileSync } from "node:fs";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { MutationCtx } from "@convex/_generated/server";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { retainInvocationPayload } from "@convex/execution/journal";
import { settleLostProviderAttempt } from "@convex/execution/providerCallReceipts";
import {
    campaignManifestSchema,
    campaignPreparationSchema,
    emptyCampaignLimits,
    resolveFramingReplay,
} from "@convex/qualificationCampaignPolicy";
import {
    assertQualificationAllowance,
    readQualificationUsage,
    updateQualificationUsage,
} from "@convex/qualificationUsage";
import { compactFramingReplayDocuments } from "@evaluations/qualification/protocol";
import { makeFunctionReference } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import {
    claimFixturePiLease,
    recordFixtureAttempt,
} from "@/__tests__/setup/pi-mission";
import {
    admitCampaignLot,
    grantWorkbenchQualification,
    liveQualificationFixture,
} from "@/__tests__/setup/qualification-live-fixture";
import { configurableCampaign } from "@/__tests__/setup/qualification-v2";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";

vi.mock("@convex/sourceActions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@convex/sourceActions")>()),
    requestPinnedPublicSource: vi.fn(),
}));
restoreTestGlobalsAfterEach();
const manifest = () =>
    campaignManifestSchema.parse({
        ...configurableCampaign(),
        mode: "deterministic",
        perLot: emptyCampaignLimits(),
        total: emptyCampaignLimits(),
        maximumLots: 8,
        batteryHash: "a".repeat(64),
    });

test("four dossiers authorize one complete shared filing and reject changed or missing material", async () => {
    const f = await seedWorkbench(true);
    const raw = manifest();
    const text = readFileSync(
        "scripts/evaluations/qualification/fixtures/documentary-operations-20261121/nvidia-annual-report.txt",
        "utf8",
    );
    const baseline = raw.scenarios[0];
    assert(baseline);
    const scenarios = Array.from({ length: 4 }, (_, index) => ({
        ...baseline,
        id: `complete-${index}`,
        framingPublicContext: true,
        framingRequest: {
            text: "Investigate this complete filing.",
            receivedAt: "2026-11-21T16:00:00.000Z",
        },
        framingReplay: {
            materialHash: "a".repeat(64),
            case: "heldout",
            unavailable: false,
            documents: [
                {
                    url: "https://example.com/filing",
                    title: "Complete filing",
                    text,
                },
            ],
        },
        steps: [
            {
                id: "settled",
                action: "wait_for",
                state: "conversation_settled",
            },
        ],
    }));
    const compact = compactFramingReplayDocuments(
        campaignManifestSchema.parse({
            ...raw,
            scenarios,
            expectations: scenarios.map((s) => ({
                id: s.id,
                checks: ["complete-filing"],
            })),
        }),
    );
    assert(compact.sharedFramingDocuments);
    const sharedKey = Object.keys(compact.sharedFramingDocuments)[0];
    assert(sharedKey);
    const changed = structuredClone(compact);
    const document = changed.sharedFramingDocuments?.[sharedKey]?.[0];
    assert(document);
    document.text = "Changed after preparation";
    await expect(
        f.t.mutation(internal.qualificationCampaigns.authorize, {
            manifest: changed,
        }),
    ).rejects.toThrow("Frozen framing documents hash changed");
    const missing = structuredClone(compact);
    delete missing.sharedFramingDocuments?.[sharedKey];
    await expect(
        f.t.mutation(internal.qualificationCampaigns.authorize, {
            manifest: missing,
        }),
    ).rejects.toThrow("Frozen framing documents reference is missing");
    expect(
        await f.t.run((ctx) => ctx.db.query("qualificationCampaigns").take(1)),
    ).toEqual([]);
    const id = await f.t.mutation(internal.qualificationCampaigns.authorize, {
        manifest: compact,
    });
    const saved = await f.t.run((ctx) => ctx.db.get(id));
    assert(saved);
    expect(
        Object.keys(saved.manifest.sharedFramingDocuments ?? {}),
    ).toHaveLength(1);
    expect(
        new TextEncoder().encode(JSON.stringify(saved.manifest)).length,
    ).toBeLessThan(1024 * 1024);
    expect(saved.manifest.scenarios).toHaveLength(4);
    for (const scenario of saved.manifest.scenarios)
        expect(
            resolveFramingReplay(saved.manifest, scenario)?.documents[0]?.text,
        ).toBe(text);
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").take(1)),
    ).toEqual([]);
});
test("a passed profile does not finish a matrix and a correction requires both profiles on the new candidate", async () => {
    const { t } = await seedWorkbench(true);
    const campaignId = await t.mutation(
        internal.qualificationCampaigns.authorize,
        { manifest: manifest() },
    );
    const run = async (
        key: string,
        candidateHash: string,
        configurationId?: string,
        correction?: string,
    ) =>
        t.mutation(admitCampaignLot, {
            campaignId,
            key,
            candidateHash,
            configurationId,
            correction,
            changedPaths: correction ? ["convex/sourcesMission.ts"] : [],
        });
    const finish = async (
        lotId: Id<"qualificationLots">,
        verdict: "passed" | "failed",
    ) => {
        await t.mutation(internal.qualificationCampaigns.reconcile, {
            lotId,
            cleanupCompleted: true,
        });
        await t.mutation(internal.qualificationCampaigns.assess, {
            lotId,
            verdict,
            assessmentHash: "e".repeat(64),
        });
    };
    await expect(run("unknown", "b".repeat(64), "undeclared")).rejects.toThrow(
        "Undeclared",
    );
    const first = await run("first", "b".repeat(64), "first");
    await finish(first, "passed");
    const second = await run("second", "b".repeat(64));
    expect((await t.run((ctx) => ctx.db.get(second)))?.configurationId).toBe(
        "second",
    );
    await finish(second, "failed");
    const corrected = await run(
        "corrected-first",
        "c".repeat(64),
        undefined,
        "Correct the authorized Sources path",
    );
    expect((await t.run((ctx) => ctx.db.get(corrected)))?.configurationId).toBe(
        "first",
    );
    await finish(corrected, "passed");
    const last = await run("corrected-second", "c".repeat(64));
    expect((await t.run((ctx) => ctx.db.get(last)))?.configurationId).toBe(
        "second",
    );
    await finish(last, "passed");
    await expect(run("after-success", "c".repeat(64))).rejects.toThrow(
        "satisfied",
    );
});

async function startQualifiedSources(
    f: Awaited<ReturnType<typeof liveQualificationFixture>>,
) {
    const scenario = configurableCampaign().scenarios[0];
    assert(scenario);
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "duration-framing",
        content: scenario.framing,
    });
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: 2,
        requestKey: "duration-start",
    });
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    assert(
        run?.activeCorpusRevisionId &&
            run.researchStartedAt !== undefined &&
            run.sourcesEnvelope,
    );
    await f.t.mutation(internal.researchRuns.transition, {
        runId: f.runId,
        expectedExecutionGeneration: run.executionGeneration,
        lifecycleState: "checking_public_evidence",
        executionStatus: "running",
        stepKey: "check_public_evidence",
    });
    await f.t.mutation(internal.researchRuns.transition, {
        runId: f.runId,
        expectedExecutionGeneration: run.executionGeneration,
        lifecycleState: "discovering_sources",
        executionStatus: "running",
        stepKey: "prepare_sources",
    });
    await f.t.mutation(internal.researchPlanning.createForRun, {
        runId: f.runId,
        expectedExecutionGeneration: run.executionGeneration,
    });
    const claim = {
        runId: f.runId,
        corpusRevisionId: run.activeCorpusRevisionId,
        expectedGeneration: run.executionGeneration,
        envelope: run.sourcesEnvelope,
    };
    const preparationId = await f.t.mutation(
        internal.sourcesMission.claim,
        claim,
    );
    return {
        run: { ...run, researchStartedAt: run.researchStartedAt },
        claim,
        preparationId,
    };
}

test.each([
    25, 75,
])("explicit research authority (%i minutes) reaches preparation, mission and provider beyond the old cutoff without renewal", async (minutes) => {
    const duration = minutes * 60_000;
    const f = await liveQualificationFixture(
        23,
        false,
        "known_final_v1",
        duration,
    );
    const context = await f.t.run((ctx) => ctx.db.get(f.contextId));
    assert(context);
    vi.setSystemTime(Date.now() + 7000);
    const { run, claim, preparationId } = await startQualifiedSources(f);
    const deadline =
        minutes === 25 ? run.researchStartedAt + duration : context.expiresAt;
    expect(
        (await f.t.run((ctx) => ctx.db.get(preparationId)))?.deadlineAt,
    ).toBe(deadline);
    const start = {
        runId: f.runId,
        expectedGeneration: run.executionGeneration,
        definitionId: "sources_v1" as const,
        scope: { kind: "sources_v1" as const, preparationId },
        requestKey: "duration-mission",
    };
    const missionId = await f.t.mutation(
        internal.execution.missions.start,
        start,
    );
    await f.t.mutation(internal.execution.missions.resume, {
        missionId,
        expectedGeneration: run.executionGeneration,
    });
    expect((await f.t.run((ctx) => ctx.db.get(missionId)))?.deadlineAt).toBe(
        deadline,
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: run.executionGeneration,
            cause: "duration-state",
            input: { kind: "consult_mission_state" },
        },
    );
    expect((await f.t.run((ctx) => ctx.db.get(requestId)))?.deadlineAt).toBe(
        deadline,
    );
    vi.setSystemTime(run.researchStartedAt + 20 * 60_000);
    expect(
        await f.client.mutation(api.framing.startResearch, {
            runId: f.runId,
            expectedRevision: 2,
            requestKey: "duration-start",
        }),
    ).toBe(f.runId);
    expect(await f.t.mutation(internal.sourcesMission.claim, claim)).toBe(
        preparationId,
    );
    expect(await f.t.mutation(internal.execution.missions.start, start)).toBe(
        missionId,
    );
    expect(
        (await f.t.run((ctx) => ctx.db.get(preparationId)))?.deadlineAt,
    ).toBe(deadline);
    const inputJson = JSON.stringify({
        fixture: "authorized-beyond-old-window",
    });
    const sourceMission = await f.t.run((ctx) => ctx.db.get(missionId));
    assert(sourceMission);
    const invocationId = await f.t.run((ctx) =>
        ctx.db.insert("agentInvocations", {
            missionId,
            runId: f.runId,
            generation: run.executionGeneration,
            definitionVersion: sourceMission.definitionVersion,
            taskKey: "duration-probe",
            provenance: "live",
            status: "started",
            inputJson,
            createdAt: Date.now(),
        }),
    );
    const attempt = {
        runId: f.runId,
        missionId,
        invocationId,
        executionGeneration: run.executionGeneration,
        workflowVersion: sourceMission.definitionVersion,
        stepKey: "agent_reasoning",
        service: "model" as const,
        operation: "agent_reasoning",
        operationKey: `mission:${missionId}:invocation:${invocationId}:attempt:1`,
        attempt: 1,
        inputHash: sha256Hex(inputJson),
    };
    const admitted = await recordFixtureAttempt(f.t, {
        ...attempt,
        status: "started",
    });
    expect(admitted.shouldExecute).toBe(true);
    expect(admitted.deadlineAt).toBe(deadline);
    await recordFixtureAttempt(f.t, {
        ...attempt,
        status: "succeeded",
        reportedCost: 0,
        dispatchOutcome: "response_received",
    });
    vi.setSystemTime(deadline + 1);
    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            ...attempt,
            operationKey: `${attempt.operationKey}:expired`,
            status: "started",
        }),
    ).rejects.toThrow(/execution_deadline|paid_work_disabled/);
    expect(
        (await f.t.run((ctx) => ctx.db.get(preparationId)))?.deadlineAt,
    ).toBe(deadline);
    expect((await f.t.run((ctx) => ctx.db.get(missionId)))?.deadlineAt).toBe(
        deadline,
    );
});

test("new server authorization requires research duration but an existing legacy grant keeps its identity and clocks", async () => {
    const f = await liveQualificationFixture(
        23,
        false,
        "known_final_v1",
        25 * 60_000,
    );
    const campaign = await f.t.run((ctx) => ctx.db.get(f.campaignId));
    assert(campaign);
    const historical = { ...campaign.manifest };
    delete historical.researchDurationMs;
    await expect(
        f.t.mutation(internal.qualificationCampaigns.authorize, {
            manifest: { ...historical, key: "new-without-duration" },
        }),
    ).rejects.toThrow(/Explicit researchDurationMs/);
    // Construct an already-authorized historical record, not a runtime migration.
    const manifestHash = sha256Hex(stableStringify(historical));
    await f.t.run((ctx) =>
        ctx.db.patch(f.campaignId, { manifest: historical, manifestHash }),
    );
    const before = await f.t.run((ctx) => ctx.db.get(f.contextId));
    expect(
        await f.t.mutation(internal.qualificationCampaigns.authorize, {
            manifest: historical,
        }),
    ).toBe(f.campaignId);
    const { run, preparationId } = await startQualifiedSources(f);
    const legacyDeadline = run.researchStartedAt + 15 * 60_000;
    expect(
        (await f.t.run((ctx) => ctx.db.get(preparationId)))?.deadlineAt,
    ).toBe(legacyDeadline);
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        expectedGeneration: run.executionGeneration,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: "legacy-duration",
    });
    expect((await f.t.run((ctx) => ctx.db.get(missionId)))?.deadlineAt).toBe(
        legacyDeadline,
    );
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.contextId)))?.paidQualification,
    ).toEqual(before?.paidQualification);
    expect(
        (await f.t.run((ctx) => ctx.db.get(f.campaignId)))?.manifestHash,
    ).toBe(manifestHash);
});

test("the backend grants and enforces shared three-dossier budgets above historical caps", async () => {
    const f = await liveQualificationFixture();
    const { attempt } = f;
    for (let index = 0; index < 23; index++) {
        const args = await attempt(index);
        const started = await recordFixtureAttempt(f.t, args);
        expect(started.shouldExecute).toBe(true);
        expect((await recordFixtureAttempt(f.t, args)).shouldExecute).toBe(
            false,
        );
        await recordFixtureAttempt(f.t, {
            ...args,
            status: "succeeded",
            reportedCost: 0,
            dispatchOutcome: "response_received",
        });
    }
    await expect(recordFixtureAttempt(f.t, await attempt(23))).rejects.toThrow(
        "qualification_budget_exhausted",
    );
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect(),
        ),
    ).toHaveLength(23);
    for (const [index, binding] of f.bindings.slice(1).entries()) {
        for (let n = 0; n < (index === 0 ? 19 : 18); n++) {
            const args = await attempt(100 + index * 20 + n, binding.runId);
            await recordFixtureAttempt(f.t, args);
            await recordFixtureAttempt(f.t, {
                ...args,
                status: "succeeded",
                reportedCost: 0,
                dispatchOutcome: "response_received",
            });
        }
    }
    const second = f.bindings[1];
    if (!second) throw new Error("Missing second dossier");
    await expect(
        recordFixtureAttempt(f.t, await attempt(999, second.runId)),
    ).rejects.toThrow("qualification_budget_exhausted");

    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    await f.t.mutation(internal.runWorkspace.closeBrowserTestContext, {
        slotKey: "analyst-4",
        contextKey: "native-workbench",
    });
    expect(
        await f.t.mutation(internal.qualificationCampaigns.reconcile, {
            lotId: f.lotId,
            cleanupCompleted: true,
        }),
    ).toMatchObject({
        reconciled: true,
        usage: { model: 60, search: 0, acquisition: 0 },
    });
});

test("an expired unresolved attempt fences another dossier without claiming budget exhaustion", async () => {
    const f = await liveQualificationFixture(2);
    const args = await f.attempt(0);
    const first = await recordFixtureAttempt(f.t, args);
    await f.t.run((ctx) =>
        ctx.db.patch(first.providerCallId, { leaseExpiresAt: Date.now() - 1 }),
    );
    const other = f.bindings[1];
    assert(other);
    await expect(
        recordFixtureAttempt(f.t, await f.attempt(1, other.runId)),
    ).rejects.toThrow("qualification_outcome_unresolved");
    const calls = await f.t.run((ctx) =>
        ctx.db.query("providerCalls").collect(),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
        _id: first.providerCallId,
        status: "started",
    });
    const usage = await f.t.run((ctx) =>
        ctx.db
            .query("qualificationUsage")
            .withIndex("by_context_and_run", (q) =>
                q.eq("contextId", f.contextId).eq("runId", undefined),
            )
            .unique(),
    );
    expect(usage).toMatchObject({ pending: 1, usage: { model: 1 } });
    expect(usage?.usage.costUsd).toBeLessThan(3);
});

test("late billing updates retained consumption without reopening an unknown attempt", async () => {
    const f = await liveQualificationFixture(2);
    const args = await f.attempt(0);
    const piLease = await claimFixturePiLease(
        f.t,
        args.missionId,
        args.executionGeneration,
    );
    const started = await f.t.mutation(
        internal.execution.providerCallReceipts.recordMissionModelAttempt,
        { ...args, piLease },
    );
    await f.t.run(async (ctx) => {
        const invocation = await ctx.db.get(args.invocationId);
        if (!invocation) throw new Error("Missing admitted invocation");
        await retainInvocationPayload(
            ctx,
            invocation,
            "request",
            JSON.stringify({ model: "fixture/first-workbench", messages: [] }),
        );
    });
    await f.t.mutation(
        internal.execution.providerCallReceipts.observeGeneration,
        {
            invocationId: args.invocationId,
            generationId: "fixture-generation",
        },
    );
    await recordFixtureAttempt(f.t, {
        ...args,
        status: "failed",
        errorCode: "network_error",
        dispatchOutcome: "unknown",
    });
    await f.t.mutation(internal.execution.providerCallReceipts.requestBilling, {
        invocationId: args.invocationId,
    });
    await f.t.mutation(internal.providerCalls.claimBilling, {
        providerCallId: started.providerCallId,
        attempt: 1,
    });
    await f.t.mutation(internal.providerCalls.settleBilling, {
        providerCallId: started.providerCallId,
        attempt: 1,
        generationId: "fixture-generation",
        cost: 1,
    });
    const retained = await f.t.run((ctx) =>
        ctx.db
            .query("qualificationUsage")
            .withIndex("by_context_and_run", (q) =>
                q.eq("contextId", f.contextId).eq("runId", undefined),
            )
            .unique(),
    );
    expect(retained).toMatchObject({
        usage: { model: 1, costUsd: 1 },
        pending: 0,
        unknown: 1,
        overruns: 1,
    });
    await expect(recordFixtureAttempt(f.t, await f.attempt(1))).rejects.toThrow(
        "qualification_outcome_unresolved",
    );
});

test("simulation binds every declared scenario once and inspection pages retain more than legacy limits", async () => {
    const f = await seedWorkbench(true);
    const m = manifest();
    if (m.version !== 2) throw new Error("v2 required");
    const campaignId = await f.t.mutation(
        internal.qualificationCampaigns.authorize,
        { manifest: m },
    );
    const lotId = await f.t.mutation(admitCampaignLot, {
        campaignId,
        key: "paged",
        candidateHash: "d".repeat(64),
        changedPaths: [],
    });
    const original = await f.t.run((ctx) => ctx.db.get(f.runId));
    if (!original?.companySnapshot || !original.browserTestContextId)
        throw new Error("Missing context");
    await f.t.mutation(internal.qualificationCampaigns.bind, {
        lotId,
        contextId: original.browserTestContextId,
    });
    const companySnapshot = original.companySnapshot;
    const bindings = await f.t.run(async (ctx) => {
        const entries = [];
        const { _id, _creationTime, ...fields } = original;
        for (const [index, s] of m.scenarios.entries()) {
            const fixtureKey = `page-${s.id}`;
            const values = {
                ...fields,
                reservationKey: `browser:${fixtureKey}`,
                companySnapshot: {
                    ...companySnapshot,
                    cik: s.company.cik,
                },
            };
            const runId =
                index === 0
                    ? f.runId
                    : await ctx.db.insert("researchRuns", values);
            if (index === 0) await ctx.db.patch(runId, values);
            entries.push({ runId, fixtureKey, scenarioId: s.id });
        }
        return entries;
    });
    const bind = makeFunctionReference<
        "mutation",
        { dossiers: typeof bindings },
        null
    >("execution/fixtures:bindCampaignScenarios");
    await expect(
        f.t.mutation(bind, { dossiers: bindings.slice(0, 2) }),
    ).rejects.toThrow("scenario");
    await f.t.mutation(bind, { dossiers: bindings });
    await expect(
        f.t.mutation(bind, {
            dossiers: bindings.map((b, index) => ({
                ...b,
                scenarioId: index === 0 ? "outside" : b.scenarioId,
            })),
        }),
    ).rejects.toThrow("scenario");
    const first = bindings[0];
    if (!first) throw new Error("Missing binding");
    const snapshot = await f.t.query(
        internal.execution.fixtures.qualificationSnapshot,
        {
            runId: first.runId,
            fixtureKey: first.fixtureKey,
        },
    );
    expect(snapshot.accounting).toMatchObject({
        pending: 0,
        unknown: 0,
        overruns: 0,
    });
    const accounting = snapshot.accounting;
    if (!accounting) throw new Error("Missing simulation accounting");
    await f.t.run((ctx) => ctx.db.patch(accounting._id, { pending: 1 }));
    await f.t.mutation(bind, { dossiers: bindings });
    expect(await f.t.run((ctx) => ctx.db.get(accounting._id))).toMatchObject({
        pending: 1,
    });
    await f.t.run(async (ctx) => {
        for (let i = 0; i < 135; i++)
            await ctx.db.insert("providerCalls", {
                runId: f.runId,
                operationKey: `page-${i}`,
                stepKey: "inspection",
                service: "model",
                operation: "inspection",
                attempt: 1,
                inputHash: "f".repeat(64),
                status: "succeeded",
                executionGeneration: 0,
                workflowVersion: 1,
                createdAt: Date.now(),
            });
    });
    const inspect = makeFunctionReference<
        "query",
        {
            runId: Id<"researchRuns">;
            fixtureKey: string;
            kind: "receipts";
            paginationOpts: { numItems: number; cursor: string | null };
        },
        { page: unknown[]; isDone: boolean; continueCursor: string }
    >("execution/fixtures:inspectQualificationPage");
    let cursor: string | null = null;
    const rows: unknown[] = [];
    do {
        const result: {
            page: unknown[];
            isDone: boolean;
            continueCursor: string;
        } = await f.t.query(inspect, {
            runId: first.runId,
            fixtureKey: first.fixtureKey,
            kind: "receipts",
            paginationOpts: { numItems: 32, cursor },
        });
        rows.push(...result.page);
        if (result.isDone) break;
        cursor = result.continueCursor;
    } while (cursor);
    expect(rows).toHaveLength(135);
});

test("one catalogue model can serve different declared Workbench and Sources efforts", async () => {
    const f = await liveQualificationFixture(2, true);
    const context = await f.t.run((ctx) => ctx.db.get(f.contextId));
    expect(context?.paidQualification?.reasoningSelection).toEqual({
        workbench: "low",
        sources: "high",
    });
});

test("backend execution surface is retained in the immutable authorization and cannot replace browser authority", async () => {
    const { t } = await seedWorkbench(true);
    const input = manifest();
    assert(input.version === 2);
    const campaignId = await t.mutation(
        internal.qualificationCampaigns.authorize,
        {
            manifest: { ...input, executionSurface: "backend" },
        },
    );
    const retained = await t.run((ctx) => ctx.db.get(campaignId));
    expect(retained?.manifest).toMatchObject({ executionSurface: "backend" });
    await expect(
        t.mutation(internal.qualificationCampaigns.authorize, {
            manifest: input,
        }),
    ).rejects.toMatchObject({
        data: { code: "campaign_authorization_conflict" },
    });
});

test("future policy settles a final known cost and retains reservations for unknown or partial observations", async () => {
    const f = await liveQualificationFixture(23, false, "known_final_v1");
    const first = await f.attempt(0);
    const admitted = await recordFixtureAttempt(f.t, first);
    const pending = await f.t.run((ctx) => ctx.db.get(admitted.providerCallId));
    expect(pending?.qualificationReservationUsd).toBeGreaterThan(0);
    await recordFixtureAttempt(f.t, {
        ...first,
        status: "succeeded",
        reportedCost: 0.00001,
        dispatchOutcome: "response_received",
    });
    const usage = await f.t.run((ctx) =>
        ctx.db
            .query("qualificationUsage")
            .withIndex("by_context_and_run", (q) =>
                q.eq("contextId", f.contextId).eq("runId", f.runId),
            )
            .unique(),
    );
    expect(usage?.usage.costUsd).toBeCloseTo(0.00001, 10);
    expect(usage?.usage.model).toBe(1);
    const second = await f.attempt(1);
    const uncertain = await recordFixtureAttempt(f.t, second);
    await recordFixtureAttempt(f.t, {
        ...second,
        status: "partial",
        reportedCost: 0,
        dispatchOutcome: "response_received",
    });
    const receipt = await f.t.run((ctx) =>
        ctx.db.get(uncertain.providerCallId),
    );
    const after = await f.t.run((ctx) =>
        ctx.db
            .query("qualificationUsage")
            .withIndex("by_context_and_run", (q) =>
                q.eq("contextId", f.contextId).eq("runId", f.runId),
            )
            .unique(),
    );
    expect(after?.usage.costUsd).toBeCloseTo(
        0.00001 + (receipt?.qualificationReservationUsd ?? 0),
        10,
    );
    expect(after?.usage.model).toBe(2);
});

test.each([
    false,
    true,
])("current native reservation uses admitted model capacity (verified envelope=%s)", async (verified) => {
    const f = await liveQualificationFixture(23, false, "known_final_v1");
    const args = await f.attempt(0);
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(args.missionId);
        const invocation = await ctx.db.get(args.invocationId);
        assert(mission?.modelRevisionId && invocation);
        const model = await ctx.db.get(mission.modelRevisionId);
        assert(model);
        await ctx.db.patch(model._id, {
            descriptor: {
                ...model.descriptor,
                contextWindow: 32768,
                ...(verified ? { verifiedRouteMaxOutputTokens: 65536 } : {}),
            },
        });
        await ctx.db.patch(invocation._id, {
            generationBackend: { id: "pi-durable", version: 1 },
        });
        const native = await ctx.db.get(invocation._id);
        assert(native);
        await retainInvocationPayload(
            ctx,
            native,
            "request",
            JSON.stringify({ input: "small" }),
            undefined,
            { effectiveMaxOutputTokens: verified ? 65536 : 6144 },
        );
    });
    const admitted = await recordFixtureAttempt(f.t, args);
    const receipt = await f.t.run((ctx) => ctx.db.get(admitted.providerCallId));
    expect(receipt?.qualificationReservationUsd).toBeCloseTo(
        verified ? 0.0442368 : 0.0086016,
        10,
    );
    await recordFixtureAttempt(f.t, {
        ...args,
        status: "succeeded",
        reportedCost: 0.00001,
        dispatchOutcome: "response_received",
    });
    const expanded = await f.attempt(1);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(expanded.invocationId, {
            generationBackend: { id: "pi-durable", version: 1 },
        });
        const invocation = await ctx.db.get(expanded.invocationId);
        assert(invocation);
        await retainInvocationPayload(
            ctx,
            invocation,
            "request",
            JSON.stringify({ input: "x".repeat(140000) }),
            undefined,
            { effectiveMaxOutputTokens: 6144 },
        );
    });
    const reserve = recordFixtureAttempt(f.t, expanded);
    expect((await reserve).shouldExecute).toBe(true);
    if (verified) {
        const excessive = await f.attempt(2);
        await f.t.run(async (ctx) => {
            await ctx.db.patch(excessive.invocationId, {
                generationBackend: { id: "pi-durable", version: 1 },
            });
            const invocation = await ctx.db.get(excessive.invocationId);
            assert(invocation);
            await retainInvocationPayload(
                ctx,
                invocation,
                "request",
                JSON.stringify({ input: "uncapped" }),
                undefined,
                { effectiveMaxOutputTokens: 65537 },
            );
        });
        const snapshotAllowance = () =>
            f.t.run(async (ctx) => {
                const run = await ctx.db.get(excessive.runId);
                return {
                    calls: await ctx.db.query("providerCalls").collect(),
                    usage: await ctx.db.query("qualificationUsage").collect(),
                    budget: run?.sourcePreparationBudget,
                };
            });
        const before = await snapshotAllowance();
        await expect(recordFixtureAttempt(f.t, excessive)).rejects.toThrow(
            "invalid_model_output_limit",
        );
        expect(await snapshotAllowance()).toEqual(before);
    }
});

test.each([
    "succeeded",
    "partial",
] as const)("late %s cost settlement preserves finality and counts the attempt once", async (status) => {
    const f = await liveQualificationFixture(23, false, "known_final_v1");
    const attempt = await f.attempt(0);
    const admitted = await recordFixtureAttempt(f.t, attempt);
    await recordFixtureAttempt(f.t, {
        ...attempt,
        status,
        dispatchOutcome: "response_received",
    });
    const late = {
        ...attempt,
        status,
        dispatchOutcome: "response_received" as const,
        reportedCost: 0.00001,
    };
    await recordFixtureAttempt(f.t, late);
    await recordFixtureAttempt(f.t, late);
    await recordFixtureAttempt(f.t, {
        ...attempt,
        status,
        dispatchOutcome: "response_received",
    });
    const receipt = await f.t.run((ctx) => ctx.db.get(admitted.providerCallId));
    assert(receipt);
    const usage = await f.t.run((ctx) =>
        ctx.db
            .query("qualificationUsage")
            .withIndex("by_context_and_run", (q) =>
                q.eq("contextId", f.contextId).eq("runId", f.runId),
            )
            .unique(),
    );
    expect(receipt.reportedCost).toBe(0.00001);
    expect(receipt.reportedCostFinal ?? false).toBe(status === "succeeded");
    expect(usage?.usage.costUsd).toBeCloseTo(
        status === "succeeded"
            ? 0.00001
            : (receipt.qualificationReservationUsd ?? 0),
        10,
    );
    expect(usage?.usage.model).toBe(1);
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toHaveLength(1);
});

test("a proven local refusal is not a Sources input observation despite its HTTP status", async () => {
    const f = await liveQualificationFixture();
    const first = f.bindings[0];
    if (!first) throw new Error("Missing first binding");
    const started = await startQualifiedSources(f);
    const context = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(first.runId);
        const sourceMission = await ctx.db
            .query("agentMissions")
            .withIndex("by_run_and_request_key", (q) =>
                q.eq("runId", first.runId),
            )
            .first();
        if (!run || !sourceMission) throw new Error("Missing fixture mission");
        const prepId = started.preparationId;
        await ctx.db.patch(run._id, { sourcePreparationId: prepId });
        await ctx.db.patch(sourceMission._id, {
            requestKey: `sources:${prepId}`,
        });
        const invocationId = await ctx.db.insert("agentInvocations", {
            runId: run._id,
            missionId: sourceMission._id,
            generation: run.executionGeneration,
            definitionVersion: 1,
            taskKey: "first-refused",
            status: "started",
            provenance: "live",
            inputJson: "{}",
            createdAt: Date.now(),
        });
        const receiptId = await ctx.db.insert("providerCalls", {
            runId: run._id,
            invocationId,
            operationKey: "refused-local",
            stepKey: "fixture",
            executionGeneration: run.executionGeneration,
            attempt: 1,
            service: "model",
            operation: "agent_reasoning",
            status: "failed",
            dispatchOutcome: "not_dispatched",
            providerObservation: { httpStatus: 400, observedAt: Date.now() },
            createdAt: Date.now(),
        });
        await ctx.db.patch(sourceMission._id, {
            firstProviderInput: {
                invocationId,
                providerCallId: receiptId,
                contentHash: "a".repeat(64),
            },
        });
        return { runId: run._id, fixtureKey: first.fixtureKey };
    });
    const snapshot = await f.t.query(
        internal.execution.fixtures.qualificationSnapshot,
        context,
    );
    expect(snapshot.firstSourcesInput?.dispatch).toBe("not_dispatched");
});

test("the input pointer advances past proven non-dispatch but keeps an uncertain first attempt", async () => {
    const f = await liveQualificationFixture();
    const a = await f.attempt(0);
    const b = await f.attempt(1);
    const [first, second] = await f.t.run(async (ctx) => {
        const ids = [];
        for (const attempt of [a, b]) {
            const receiptId = await ctx.db.insert("providerCalls", {
                ...attempt,
                status: "failed",
                createdAt: Date.now(),
                dispatchOutcome:
                    attempt === a ? "not_dispatched" : "response_received",
            });
            await ctx.db.patch(attempt.invocationId, {
                providerCallId: receiptId,
            });
            ids.push(receiptId);
        }
        return ids;
    });
    assert(first && second);
    await f.t.run(async (ctx) => {
        const invocation = await ctx.db.get(a.invocationId);
        assert(invocation);
        await retainInvocationPayload(
            ctx,
            invocation,
            "request",
            JSON.stringify({ wire: 1 }),
        );
        const next = await ctx.db.get(b.invocationId);
        assert(next);
        await retainInvocationPayload(
            ctx,
            next,
            "request",
            JSON.stringify({ wire: 2 }),
        );
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(a.missionId)))?.firstProviderInput
            ?.invocationId,
    ).toBe(b.invocationId);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(a.missionId, { firstProviderInput: undefined });
        await ctx.db.patch(first, { dispatchOutcome: "unknown" });
        const one = await ctx.db.get(a.invocationId);
        const two = await ctx.db.get(b.invocationId);
        assert(one && two);
        await retainInvocationPayload(
            ctx,
            one,
            "request",
            JSON.stringify({ wire: 1 }),
        );
        await retainInvocationPayload(
            ctx,
            two,
            "request",
            JSON.stringify({ wire: 2 }),
        );
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(a.missionId)))?.firstProviderInput
            ?.invocationId,
    ).toBe(a.invocationId);
});

test.each([
    "matched",
    "missing",
    "changed",
])("native financial reservations require a correlated relay acknowledgement (proof=%s)", async (proof) => {
    const f = await liveQualificationFixture();
    vi.stubEnv("OPENROUTER_API_KEY", "offline-only");
    await f.t.run(async (ctx) => {
        const context = await ctx.db.get(f.contextId);
        assert(context?.paidQualification);
        await ctx.db.patch(context._id, {
            paidQualification: {
                ...context.paidQualification,
                relayOrigin: "http://127.0.0.1:43210",
            },
        });
    });
    let dispatches = 0;
    const seen: string[] = [];
    vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            seen.push(
                JSON.stringify({
                    url: request.url,
                    headers: [...request.headers.keys()],
                    originalHeaders:
                        input instanceof Request
                            ? [...input.headers.keys()]
                            : null,
                    initHeaders: [...new Headers(init?.headers).keys()],
                    redirect: init?.redirect,
                }),
            );
            expect(new URL(request.url).origin).toBe("http://127.0.0.1:43210");
            expect(request.headers.has("authorization")).toBe(false);
            expect(init?.redirect).toBe("error");
            const correlation = request.headers.get(
                "x-workbench-relay-dispatch",
            );
            assert(correlation);
            expect(JSON.parse(correlation).bodyHash).toBe(
                sha256Hex(await request.text()),
            );
            dispatches++;
            return Response.json(
                { error: { message: "Local deterministic refusal" } },
                {
                    status: 400,
                    headers:
                        proof === "missing"
                            ? {}
                            : {
                                  "x-workbench-relay-not-dispatched":
                                      proof === "matched"
                                          ? correlation
                                          : JSON.stringify({
                                                ...JSON.parse(correlation),
                                                generation: 999,
                                            }),
                              },
                },
            );
        },
    );
    const mission = await f.t.run(async (ctx) => {
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .unique();
        const turn = conversation?.activeTurnId
            ? await ctx.db.get(conversation.activeTurnId)
            : null;
        return turn?.missionId ? ctx.db.get(turn.missionId) : null;
    });
    assert(mission);
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: mission._id,
        expectedGeneration: mission.generation,
        simulation: false,
    });
    const ready = await f.t.run((ctx) => ctx.db.get(mission._id));
    assert(ready?.piWakeToken);
    await f.t.action(internal.execution.piWorker.run, {
        missionId: mission._id,
        expectedGeneration: mission.generation,
        token: ready.piWakeToken,
    });
    const state = await f.t.run(async (ctx) => ({
        calls: await ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
        usage: await ctx.db
            .query("qualificationUsage")
            .withIndex("by_context_and_run", (q) =>
                q.eq("contextId", f.contextId).eq("runId", f.runId),
            )
            .unique(),
    }));
    const endMission = await f.t.run((ctx) => ctx.db.get(mission._id));
    if (!dispatches) {
        const invs = await f.t.run((ctx) =>
            ctx.db
                .query("agentInvocations")
                .withIndex("by_mission", (q) => q.eq("missionId", mission._id))
                .collect(),
        );
        throw new Error(
            JSON.stringify({
                code: endMission?.blockCode,
                seen,
                fixtureRun: f.runId,
                missionRun: mission.runId,
                last: endMission?.lastInvocationId,
                allReceipts: await f.t.run(async (ctx) =>
                    (await ctx.db.query("providerCalls").collect()).map(
                        (c) => ({
                            id: c._id,
                            runId: c.runId,
                            invocationId: c.invocationId,
                            status: c.status,
                        }),
                    ),
                ),
                invocations: invs.map((i) => ({
                    status: i.status,
                    providerCallId: i.providerCallId,
                    output: i.outputJson,
                    raw: i.rawOutputJson,
                    received: i.receivedOutputJson,
                })),
            }),
        );
    }
    expect({
        dispatches,
        blockCode: endMission?.blockCode,
        requests: state.calls.map((c) => ({
            status: c.status,
            errorCode: c.errorCode,
        })),
    }).toMatchObject({ dispatches: 1 });
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.dispatchOutcome).toBe(
        proof === "matched" ? "not_dispatched" : "response_received",
    );
    expect(state.usage?.usage.model).toBe(1);
    if (proof === "matched") expect(state.usage?.usage.costUsd).toBe(0);
    else expect(state.usage?.usage.costUsd).toBeGreaterThan(0);
}, 30000);

test("a blocked and paused Sources scenario stops only once nothing can still produce a result", async () => {
    const f = await liveQualificationFixture(12);
    const first = f.bindings[0];
    assert(first);
    const { preparationId, run: startedRun } = await startQualifiedSources(f);
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: first.runId,
        expectedGeneration: startedRun.executionGeneration,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: `sources:${preparationId}`,
    });
    // The provider connection drops after dispatch, so no response is ever known.
    vi.stubEnv("OPENROUTER_API_KEY", "offline-only");
    vi.stubGlobal("fetch", async () => {
        throw new TypeError("connection cut");
    });
    const scope = {
        missionId,
        expectedGeneration: startedRun.executionGeneration,
    };
    await f.t.mutation(internal.execution.missions.resume, {
        ...scope,
        simulation: false,
    });
    const woken = await f.t.run((ctx) => ctx.db.get(missionId));
    assert(woken?.piWakeToken);
    await f.t.action(internal.execution.piWorker.run, {
        ...scope,
        token: woken.piWakeToken,
    });
    await f.t.mutation(internal.sourcesMission.finish, {
        ...scope,
        preparationId,
    });
    const state = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(first.runId);
        const mission = await ctx.db.get(missionId);
        const conversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", first.runId))
            .unique();
        assert(conversation?.activeTurnId);
        const turn = await ctx.db.get(conversation.activeTurnId);
        assert(turn?.missionId);
        await ctx.db.patch(conversation._id, {
            activeTurnId: undefined,
            queuedCount: 0,
        });
        const prior = await ctx.db
            .query("piSessions")
            .withIndex("by_conversation", (q) =>
                q.eq("conversationId", conversation._id),
            )
            .unique();
        if (prior)
            await ctx.db.patch(prior._id, {
                settledSequence: prior.sequence,
                leaseUntil: Date.now() - 1,
            });
        else
            await ctx.db.insert("piSessions", {
                conversationId: conversation._id,
                missionId: turn.missionId,
                generation: startedRun.executionGeneration,
                epoch: 1,
                writer: "settled",
                leaseUntil: Date.now() - 1,
                sequence: 1,
                settledSequence: 1,
            });
        const total = await ctx.db
            .query("qualificationUsage")
            .withIndex("by_context_and_run", (q) =>
                q.eq("contextId", f.contextId).eq("runId", undefined),
            )
            .unique();
        assert(run && mission?.lastInvocationId && total);
        const invocation = await ctx.db.get(mission.lastInvocationId);
        const conversationId = conversation._id;
        return { run, total, mission, invocation, conversationId };
    });
    const continuation = () =>
        f.t.query(internal.execution.fixtures.qualificationContinuation, {
            runId: first.runId,
            fixtureKey: first.fixtureKey,
        });
    const observe = async () => (await continuation()).terminalSourcesStop;
    expect([
        state.mission.blockCode,
        state.run.pauseReason,
        state.invocation?.status,
    ]).toEqual(["attempt_outcome_unknown", "execution_interrupted", "started"]);
    // Only lot cleanup accounts the cut call's open receipt, so that receipt does not hold the stop.
    expect(await continuation()).toMatchObject({
        accountingSettled: false,
        terminalSourcesStop: true,
    });
    // A result wake on a blocked mission is never prepared, so it cannot settle the scenario.
    await f.t.run((ctx) =>
        ctx.db.patch(state.mission._id, { piResultWakePending: true }),
    );
    expect(await observe()).toBe(true);
    await f.t.run((ctx) =>
        ctx.db.patch(state.mission._id, { piResultWakePending: undefined }),
    );
    // The recorded block is the reason to stop, whatever its code and however much allowance remains.
    await f.t.run((ctx) =>
        ctx.db.patch(state.mission._id, { blockCode: "transport_unavailable" }),
    );
    expect(await observe()).toBe(true);
    await f.t.run((ctx) =>
        ctx.db.patch(first.runId, { executionStatus: "running" }),
    );
    expect(await observe()).toBe(false);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(first.runId, { executionStatus: "paused" });
        await ctx.db.patch(state.mission._id, { status: "waiting" });
    });
    expect(await observe()).toBe(false);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(state.mission._id, { status: "blocked" });
        await ctx.db.patch(preparationId, {
            settlementRequestedAt: Date.now(),
        });
        await ctx.db.patch(first.runId, { pauseReason: "analyst" });
    });
    // A requested settlement still hands off what the preparation retained.
    expect(await observe()).toBe(false);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(preparationId, { settlementRequestedAt: undefined });
        await ctx.db.patch(first.runId, {
            pauseReason: "execution_interrupted",
        });
    });
    expect(await observe()).toBe(true);
    // Unresolved usage, an overrun or a second open receipt still holds the stop.
    for (const held of [{ pending: 2 }, { overruns: 1 }, { unknown: 1 }]) {
        await f.t.run((ctx) => ctx.db.patch(state.total._id, held));
        expect(await observe()).toBe(false);
        await f.t.run((ctx) => ctx.db.replace(state.total._id, state.total));
    }
    // So does a single open receipt that is not the one of the preparation's own cut call.
    const cutCallId = state.invocation?.providerCallId;
    const cutId = state.mission.lastInvocationId;
    assert(cutCallId && cutId);
    const holds = async (change: (ctx: MutationCtx) => Promise<void>) => {
        await f.t.run(change);
        expect(await observe()).toBe(false);
        await f.t.run(async (ctx) => {
            await ctx.db.patch(cutId, { status: "started" });
            await ctx.db.patch(cutCallId, {
                status: "started",
                qualificationContextId: f.contextId,
            });
        });
    };
    await holds((ctx) => ctx.db.patch(cutId, { status: "returned" }));
    await holds((ctx) => ctx.db.patch(cutCallId, { status: "failed" }));
    await holds((ctx) =>
        ctx.db.patch(cutCallId, { qualificationContextId: undefined }),
    );
    await f.t.run(async (ctx) => {
        await ctx.db.patch(state.mission._id, {
            piActiveWriter: "pending-writer",
        });
    });
    expect(await observe()).toBe(false);
    const wake = await f.t.run(async (ctx) => {
        const m = state.mission;
        const id = await ctx.scheduler.runAfter(
            60_000,
            internal.execution.missions.resume,
            {
                missionId: m._id,
                expectedGeneration: m.generation,
                simulation: true,
            },
        );
        await ctx.db.patch(m._id, { piActiveWriter: undefined, piWakeId: id });
        return id;
    });
    expect(await observe()).toBe(false);
    const effect = await f.t.run(async (ctx) => {
        const m = state.mission;
        await ctx.scheduler.cancel(wake);
        await ctx.db.patch(m._id, { piWakeId: undefined });
        return ctx.db.insert("agentOperationRequests", {
            protocolVersion: 3,
            runId: m.runId,
            missionId: m._id,
            actor: "agent",
            cause: "awaiting-authorized-effect",
            input: { kind: "consult_mission_state" },
            operationVersion: 3,
            expectedGeneration: m.generation,
            logicalKey: "qualification-stop-test",
            status: "waiting",
            createdAt: Date.now(),
        });
    });
    expect(await observe()).toBe(false);
    // The state two interrupted preparations left: requests of an unsettled turn that only an explicit Resume can run.
    await f.t.run(async (ctx) => {
        const m = state.mission;
        await ctx.db.patch(effect, {
            status: "observed",
            outcome: { kind: "unavailable", code: "stale_execution" },
        });
        const observed = await ctx.db.get(effect);
        assert(observed);
        const { _id, _creationTime, outcome: _outcome, ...request } = observed;
        const pending = await ctx.db.insert("agentOperationRequests", {
            ...request,
            logicalKey: "qualification-stop-test-pending",
            status: "pending",
        });
        const id = await ctx.db.insert("agentInvocations", {
            missionId: m._id,
            runId: m.runId,
            status: "returned",
            definitionVersion: m.definitionVersion,
            generation: m.generation,
            taskKey: "interrupted-turn",
            inputJson: "{}",
            outputJson: stableStringify({ kind: "operations", requests: [] }),
            requestIds: [effect, pending],
            provenance: "live",
            createdAt: Date.now(),
        });
        await ctx.db.patch(m._id, { lastInvocationId: id });
    });
    // The open receipt is no longer the last invocation's own.
    expect(await observe()).toBe(false);
    await f.t.run(async (ctx) => {
        const call = await ctx.db.get(cutCallId);
        assert(call);
        await settleLostProviderAttempt(ctx, call, Date.now());
    });
    expect(await observe()).toBe(true);
    // A generation in flight has an active writer; the status of its call alone holds nothing.
    await f.t.run(async (ctx) => {
        const m = await ctx.db.get(state.mission._id);
        assert(m?.lastInvocationId);
        await ctx.db.patch(m.lastInvocationId, { status: "started" });
        await ctx.db.patch(m._id, { piActiveWriter: "in-flight" });
    });
    expect(await observe()).toBe(false);
    await f.t.run((ctx) =>
        ctx.db.patch(state.mission._id, { piActiveWriter: undefined }),
    );
    expect(await observe()).toBe(true);
    // With no allowance left, the workflow hands off what an interrupted preparation retained.
    const setAllowanceExhausted = (exhausted: boolean) =>
        f.t.run(async (ctx) => {
            const preparation = await ctx.db.get(preparationId);
            assert(preparation?.sourcesMission);
            const { sourcesMission } = preparation;
            const { envelope } = sourcesMission;
            await ctx.db.patch(first.runId, {
                pauseReason: "execution_interrupted",
            });
            await ctx.db.patch(preparationId, {
                sourcesMission: {
                    ...sourcesMission,
                    searches: exhausted ? envelope.initialSearches : 0,
                    acquisitions: exhausted ? envelope.acquisitions : 0,
                    controls: exhausted ? envelope.controls : 0,
                },
            });
        });
    await setAllowanceExhausted(true);
    expect(await observe()).toBe(false);
    // An analyst pause waits for the analyst even with nothing left to spend.
    await f.t.run((ctx) =>
        ctx.db.patch(first.runId, { pauseReason: "analyst" }),
    );
    expect(await observe()).toBe(true);
    await setAllowanceExhausted(false);
    expect(await observe()).toBe(true);
    // A rebinding preparation, a prepared run or a queued reply each hold the stop by itself.
    await f.t.run((ctx) =>
        ctx.db.patch(state.mission._id, { piRebinding: true }),
    );
    expect(await observe()).toBe(false);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(state.mission._id, { piRebinding: undefined });
        await ctx.db.patch(first.runId, { lifecycleState: "sources_prepared" });
    });
    expect(await observe()).toBe(false);
    await f.t.run(async (ctx) => {
        const { lifecycleState } = state.run;
        await ctx.db.patch(first.runId, { lifecycleState });
        await ctx.db.patch(state.conversationId, { queuedCount: 1 });
    });
    expect(await observe()).toBe(false);
    await f.t.run((ctx) =>
        ctx.db.patch(state.conversationId, { queuedCount: 0 }),
    );
    expect(await observe()).toBe(true);
    // An expired lot authorizes nothing, this stop included.
    await f.t.run((ctx) =>
        ctx.db.patch(f.contextId, { expiresAt: Date.now() - 1 }),
    );
    expect(await observe()).toBe(false);
}, 30000);

test("qualificationContinuation treats a quiet local generation block as safe while refusing active, retrying or systemic blocks", async () => {
    const f = await liveQualificationFixture();
    const first = f.bindings[0];
    if (!first) throw new Error("Missing first binding");
    const setup = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(first.runId);
        const mission = await ctx.db
            .query("agentMissions")
            .withIndex("by_run_and_request_key", (q) =>
                q.eq("runId", first.runId),
            )
            .first();
        if (!run || !mission) throw new Error("Missing fixture run or mission");
        const now = Date.now();
        const existingConversation = await ctx.db
            .query("agentConversations")
            .withIndex("by_run", (q) => q.eq("runId", run._id))
            .unique();
        const conversationId =
            existingConversation?._id ??
            (await ctx.db.insert("agentConversations", {
                runId: run._id,

                queuedCount: 0,
                createdAt: now,
            }));
        await ctx.db.patch(conversationId, { queuedCount: 0 });
        const turnId = await ctx.db.insert("agentConversationTurns", {
            runId: run._id,
            conversationId,
            status: "active",
            instructionVersion: 1,
            generation: run.executionGeneration,
            messageCount: 1,
            missionId: mission._id,
            createdAt: now,
        });
        await ctx.db.patch(conversationId, { activeTurnId: turnId });
        const existingSession = await ctx.db
            .query("piSessions")
            .withIndex("by_conversation", (q) =>
                q.eq("conversationId", conversationId),
            )
            .unique();
        const sessionId =
            existingSession?._id ??
            (await ctx.db.insert("piSessions", {
                missionId: mission._id,
                conversationId,
                generation: run.executionGeneration,
                writer: "worker-1",
                epoch: 1,
                leaseUntil: now - 1_000,
                sequence: 2,
            }));
        await ctx.db.patch(sessionId, {
            leaseUntil: now - 1_000,
            settlementFailureCode: undefined,
        });
        await ctx.db.patch(mission._id, {
            status: "blocked",
            blockCode: "repetition_stop",
            piActiveWriter: undefined,
            piWakeId: undefined,
        });
        return {
            runId: run._id,
            fixtureKey: first.fixtureKey,
            missionId: mission._id,
            generation: run.executionGeneration,
            sessionId,
            conversationId,
            now,
        };
    });

    const queryContinuation = () =>
        f.t.query(internal.execution.fixtures.qualificationContinuation, {
            runId: setup.runId,
            fixtureKey: setup.fixtureKey,
        });

    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: true,
        executionStatus: "idle",
        sourcesStatus: null,
        conversation: { kind: "quiet_blocked", code: "repetition_stop" },
    });

    await f.t.run((ctx) =>
        ctx.db.patch(setup.conversationId, { queuedCount: 1 }),
    );
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: false,
        conversation: { kind: "unsettled" },
    });
    await f.t.run((ctx) =>
        ctx.db.patch(setup.conversationId, { queuedCount: 0 }),
    );

    const wakeId = await f.t.run(async (ctx) => {
        const id = await ctx.scheduler.runAfter(
            60_000,
            internal.execution.missions.resume,
            {
                missionId: setup.missionId,
                expectedGeneration: setup.generation,
                simulation: true,
            },
        );
        await ctx.db.patch(setup.missionId, { piWakeId: id });
        return id;
    });
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: false,
        conversation: { kind: "unsettled" },
    });
    await f.t.run(async (ctx) => {
        await ctx.scheduler.cancel(wakeId);
        await ctx.db.patch(setup.missionId, {
            piWakeId: undefined,
            status: "running",
            blockCode: undefined,
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: setup.missionId,
            expectedGeneration: setup.generation,
            cause: "engaged-continuation",
            input: { kind: "consult_run_state" },
        },
    );
    await f.t.run((ctx) =>
        ctx.db.patch(setup.missionId, {
            status: "blocked",
            blockCode: "repetition_stop",
        }),
    );
    for (const status of ["running", "waiting", "unknown"] as const) {
        await f.t.run((ctx) => ctx.db.patch(requestId, { status }));
        expect(await queryContinuation(), status).toMatchObject({
            scenarioQuiet: true,
            hasEngagedEffects: true,
        });
    }
    await f.t.run((ctx) => ctx.db.patch(requestId, { status: "pending" }));
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: true,
        hasEngagedEffects: false,
    });

    // Active lease must stay unsettled.
    await f.t.run((ctx) =>
        ctx.db.patch(setup.sessionId, { leaseUntil: Date.now() + 60_000 }),
    );
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: false,
        conversation: { kind: "unsettled", code: "repetition_stop" },
    });
    await f.t.run((ctx) =>
        ctx.db.patch(setup.sessionId, { leaseUntil: setup.now - 1_000 }),
    );

    // Active writer must stay unsettled.
    await f.t.run((ctx) =>
        ctx.db.patch(setup.missionId, { piActiveWriter: "worker-2" }),
    );
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: false,
        conversation: { kind: "unsettled", code: "repetition_stop" },
    });
    await f.t.run((ctx) =>
        ctx.db.patch(setup.missionId, { piActiveWriter: undefined }),
    );

    // Settlement failure must stay unsettled.
    await f.t.run((ctx) =>
        ctx.db.patch(setup.sessionId, {
            settlementFailureCode: "native_settlement_incomplete",
        }),
    );
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: false,
        conversation: { kind: "unsettled", code: "repetition_stop" },
    });
    await f.t.run((ctx) =>
        ctx.db.patch(setup.sessionId, { settlementFailureCode: undefined }),
    );

    // Systemic / non-generation block codes must stay unsettled.
    await f.t.run((ctx) =>
        ctx.db.patch(setup.missionId, {
            blockCode: "qualification_budget_exhausted",
        }),
    );
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: false,
        conversation: {
            kind: "unsettled",
            code: "qualification_budget_exhausted",
        },
    });
    await f.t.run((ctx) =>
        ctx.db.patch(setup.missionId, { blockCode: "repetition_stop" }),
    );

    // Non-idle run status must refuse scenarioQuiet even with a quiet_blocked conversation.
    await f.t.run((ctx) =>
        ctx.db.patch(setup.runId, { executionStatus: "running" }),
    );
    expect(await queryContinuation()).toMatchObject({
        scenarioQuiet: false,
        executionStatus: "running",
        conversation: { kind: "quiet_blocked", code: "repetition_stop" },
    });
});

test("fresh native reservations gate a lot and case before campaign authorization, and recheck its binding at open", async () => {
    const f = await seedWorkbench(true);
    const raw = configurableCampaign();
    const profile = raw.configurations[0];
    const initial = raw.scenarios[0];
    assert(profile && initial);
    profile.models.workbench.model = "z-ai/glm-5.3-flash";
    const installed = await installModel(
        f.t,
        { model: profile.models.workbench.model },
        "workbench",
        { contextWindow: 1048576, maxTokens: 943717 },
    );
    await installModel(f.t, { model: profile.models.sources.model }, "sources");
    const authorize = (
        key: string,
        costUsd: number,
        limits?: { model?: number; costUsd?: number },
    ) =>
        f.t.mutation(internal.qualificationCampaigns.authorize, {
            manifest: campaignManifestSchema.parse({
                ...raw,
                key,
                configurations: [profile],
                scenarios: [{ ...initial, limits }, ...raw.scenarios.slice(1)],
                perLot: { ...raw.perLot, costUsd },
                batteryHash: "a".repeat(64),
            }),
        });
    const required = 0.7235166;
    for (const [key, lot, limits, scope, resource, need, available] of [
        ["frozen", 0.65, undefined, "lot", "costUsd", required, 0.65],
        [
            "next-below",
            0.7235165,
            undefined,
            "lot",
            "costUsd",
            required,
            0.7235165,
        ],
        [
            "case-ceiling",
            1,
            { costUsd: 0.65 },
            "case",
            "costUsd",
            required,
            0.65,
        ],
        ["case-count", 1, { model: 0 }, "case", "model", 1, 0],
    ] as const)
        await expect(authorize(key, lot, limits)).rejects.toMatchObject({
            data: expect.objectContaining({
                code: "qualification_prerequisite_unfunded",
                resource,
                required: need,
                available,
                scope,
            }),
        });
    expect(
        await f.t.run(async (ctx) => ({
            campaigns: await ctx.db.query("qualificationCampaigns").collect(),
            lots: await ctx.db.query("qualificationLots").collect(),
            calls: await ctx.db.query("providerCalls").collect(),
            review: await ctx.db
                .query("qualificationAnalysisAttempts")
                .collect(),
        })),
    ).toEqual({ campaigns: [], lots: [], calls: [], review: [] });

    const campaignId = await authorize("exact", required);
    const open = {
        campaignId,
        key: "lot-1",
        candidateHash: "b".repeat(64),
        changedPaths: [],
    };
    const revision = await f.t.run(async (ctx) => {
        const catalog = await ctx.db.get(installed.catalogId);
        assert(catalog?.currentRevisionId);
        const record = await ctx.db.get(catalog.currentRevisionId);
        assert(record);
        await ctx.db.patch(record._id, {
            descriptor: {
                ...record.descriptor,
                maxTokens: record.descriptor.maxTokens + 1,
            },
        });
        return record;
    });
    await expect(f.t.mutation(admitCampaignLot, open)).rejects.toThrow(
        "Campaign route or price drift",
    );
    expect(
        await f.t.run((ctx) => ctx.db.query("qualificationLots").collect()),
    ).toEqual([]);
    await f.t.run((ctx) =>
        ctx.db.patch(revision._id, { descriptor: revision.descriptor }),
    );
    const [first, second] = await Promise.all([
        f.t.mutation(admitCampaignLot, open),
        f.t.mutation(admitCampaignLot, open),
    ]);
    expect(first).toBe(second);
    expect(
        await f.t.run((ctx) => ctx.db.query("qualificationLots").collect()),
    ).toHaveLength(1);

    await f.t.run(async (ctx) => {
        for (const row of await ctx.db.query("nativeInputProfiles").collect())
            await ctx.db.patch(row._id, {
                effectiveMaxOutputTokens: undefined,
            });
    });
    // Older, byte-only profiles can establish a minimum input reservation only.
    await expect(authorize("unknown-output", 0.65)).resolves.toBeDefined();
    await expect(authorize("known-minimum", 0.15)).rejects.toMatchObject({
        data: expect.objectContaining({
            basis: "minimum",
            required: 0.157287,
            resource: "costUsd",
            available: 0.15,
        }),
    });
});

test("a tighter run grant refuses the lot's native prerequisite before opening paid work", async () => {
    await expect(
        liveQualificationFixture(23, false, "known_final_v1", undefined, 0.001),
    ).rejects.toMatchObject({
        data: expect.objectContaining({
            code: "qualification_prerequisite_unfunded",
            scope: "grant",
            resource: "costUsd",
            required: 0.024576,
            available: 0.001,
        }),
    });
});

test("cost-bounded configurable qualifications allow omitting the numeric model cap while enforcing explicit caps and counting every call", async () => {
    const base = configurableCampaign();
    base.configurations = base.configurations.slice(0, 1);
    const basePerLot = {
        search: base.perLot.search,
        acquisition: base.perLot.acquisition,
        costUsd: 2,
    };
    const baseTotal = {
        search: base.total.search,
        acquisition: base.total.acquisition,
        costUsd: 8,
    };
    const scenariosWithoutCap = base.scenarios.map((scenario) => ({
        ...scenario,
    }));

    const uncappedManifest = campaignPreparationSchema.parse({
        ...base,
        batteryHash: "a".repeat(64),
        key: "uncapped-cost-bounded",
        scenarios: scenariosWithoutCap,
        perLot: basePerLot,
        total: baseTotal,
    });
    expect(uncappedManifest.perLot.model).toBeUndefined();
    expect(uncappedManifest.total.model).toBeUndefined();

    expect(() =>
        campaignManifestSchema.parse({
            ...base,
            batteryHash: "a".repeat(64),
            key: "mismatched-lot-only",
            scenarios: scenariosWithoutCap,
            perLot: { ...basePerLot, model: 5 },
            total: baseTotal,
        }),
    ).toThrow();
    expect(() =>
        campaignManifestSchema.parse({
            ...base,
            batteryHash: "a".repeat(64),
            key: "mismatched-total-only",
            scenarios: scenariosWithoutCap,
            perLot: basePerLot,
            total: { ...baseTotal, model: 5 },
        }),
    ).toThrow();

    const setupCampaign = async (
        key: string,
        modelCap: number | undefined,
        costUsd: number,
    ) => {
        const f = await seedWorkbench(true);
        const profile = base.configurations[0];
        assert(profile);
        await installModel(f.t, { model: profile.models.workbench.model });
        await installModel(
            f.t,
            { model: profile.models.sources.model },
            "sources",
        );
        const prepared = campaignPreparationSchema.parse({
            ...base,
            batteryHash: "a".repeat(64),
            key,
            scenarios: scenariosWithoutCap,
            perLot: {
                ...basePerLot,
                costUsd,
                ...(modelCap !== undefined ? { model: modelCap } : {}),
            },
            total: {
                ...baseTotal,
                costUsd: costUsd * base.maximumLots,
                ...(modelCap !== undefined
                    ? { model: modelCap * base.maximumLots }
                    : {}),
            },
        });
        const campaignId = await f.t.mutation(
            internal.qualificationCampaigns.authorize,
            { manifest: prepared },
        );
        const lotId = await f.t.mutation(admitCampaignLot, {
            campaignId,
            key: "lot-1",
            candidateHash: "b".repeat(64),
            changedPaths: [],
        });
        const original = await f.t.run((ctx) => ctx.db.get(f.runId));
        assert(original?.companySnapshot && original.browserTestContextId);
        const contextId = original.browserTestContextId;
        await f.t.mutation(internal.qualificationCampaigns.bind, {
            lotId,
            contextId,
        });
        const bindings = await f.t.run(async (ctx) => {
            const entries: {
                runId: Id<"researchRuns">;
                fixtureKey: string;
                scenarioId: string;
            }[] = [];
            const {
                _id: _omitId,
                _creationTime: _omitTime,
                ...rest
            } = original;
            const companySnapshot = original.companySnapshot;
            assert(companySnapshot);
            for (const [index, scenario] of prepared.scenarios.entries()) {
                const fixtureKey = `fixture-${key}-${index}`;
                const values = {
                    ...rest,
                    reservationKey: `browser:${fixtureKey}`,
                    coveragePreset: scenario.coveragePreset,
                    companySnapshot: {
                        ...companySnapshot,
                        cik: scenario.company.cik,
                        legalName: scenario.company.name,
                        ticker: scenario.company.ticker,
                        websiteUrl: scenario.company.websiteUrl,
                    },
                };
                let runId: Id<"researchRuns">;
                if (index === 0) {
                    await ctx.db.patch(f.runId, values);
                    runId = f.runId;
                } else {
                    runId = await ctx.db.insert("researchRuns", values);
                }
                entries.push({ runId, fixtureKey, scenarioId: scenario.id });
            }
            return entries;
        });
        const first = bindings[0];
        assert(first);
        await f.t.mutation(grantWorkbenchQualification, {
            runId: first.runId,
            fixtureKey: first.fixtureKey,
            ...(modelCap !== undefined ? { maximumRequests: modelCap } : {}),
            maximumCostUsd: costUsd,
            sourcesLot: bindings,
        });
        return { f, contextId, first };
    };

    const recordModelCall = async (
        t: Awaited<ReturnType<typeof seedWorkbench>>["t"],
        contextId: Id<"browserTestContexts">,
        runId: Id<"researchRuns">,
        index: number,
        costUsd: number,
    ) => {
        await t.run(async (ctx) => {
            await assertQualificationAllowance(
                ctx,
                contextId,
                runId,
                { service: "model", operation: "workbench_turn" },
                costUsd,
            );
            const id = await ctx.db.insert("providerCalls", {
                runId,
                qualificationContextId: contextId,
                service: "model",
                operation: "workbench_turn",
                operationKey: `call-${contextId}-${index}`,
                attempt: 1,
                status: "succeeded",
                dispatchOutcome: "response_received",
                qualificationReservationUsd: costUsd,
                reportedCost: costUsd,
                reportedCostFinal: true,
                costAccountingPolicy: "known_final_v1",
                createdAt: Date.now(),
                completedAt: Date.now(),
            });
            const call = await ctx.db.get(id);
            assert(call);
            await updateQualificationUsage(ctx, null, call);
        });
    };

    // Uncapped by call count: continues past 3 calls within costUsd, counts all calls, stops on costUsd.
    const uncapped = await setupCampaign("uncapped-runtime", undefined, 0.25);
    for (let i = 0; i < 4; i++) {
        await recordModelCall(
            uncapped.f.t,
            uncapped.contextId,
            uncapped.first.runId,
            i,
            0.05,
        );
    }
    const uncappedUsage = await uncapped.f.t.run((ctx) =>
        readQualificationUsage(ctx, uncapped.contextId),
    );
    expect(uncappedUsage?.usage.model).toBe(4);
    expect(uncappedUsage?.usage.costUsd).toBeCloseTo(0.2, 6);
    await expect(
        recordModelCall(
            uncapped.f.t,
            uncapped.contextId,
            uncapped.first.runId,
            4,
            0.06,
        ),
    ).rejects.toThrow("qualification_budget_exhausted");

    // Explicit numeric cap: strictly refuses the first excess call even with ample costUsd headroom.
    const capped = await setupCampaign("capped-runtime", 2, 2);
    await recordModelCall(
        capped.f.t,
        capped.contextId,
        capped.first.runId,
        0,
        0.05,
    );
    await recordModelCall(
        capped.f.t,
        capped.contextId,
        capped.first.runId,
        1,
        0.05,
    );
    const cappedUsage = await capped.f.t.run((ctx) =>
        readQualificationUsage(ctx, capped.contextId),
    );
    expect(cappedUsage?.usage.model).toBe(2);
    await expect(
        recordModelCall(
            capped.f.t,
            capped.contextId,
            capped.first.runId,
            2,
            0.05,
        ),
    ).rejects.toThrow("qualification_budget_exhausted");
});

test("dispatched company index receipts are technical and a proven refusal restores the projection", async () => {
    const f = await liveQualificationFixture(23, false, "known_final_v1");
    await f.t.run(async (ctx) => {
        for (const [stepKey, dispatched] of [
            ["filing_index_preflight", true],
            ["filing_index_revalidation", true],
            ["filing_index_framing_miss", false],
        ] as const) {
            const id = await ctx.db.insert("providerCalls", {
                runId: f.runId,
                qualificationContextId: f.contextId,
                service: "sec",
                operation: "refresh_filing_index",
                operationKey: stepKey,
                stepKey,
                attempt: 1,
                status: "started",
                createdAt: Date.now(),
            });
            const before = await ctx.db.get(id);
            assert(before);
            await updateQualificationUsage(ctx, null, before);
            await ctx.db.patch(
                id,
                dispatched
                    ? {
                          status: "succeeded",
                          dispatchOutcome: "response_received",
                      }
                    : {
                          status: "failed",
                          dispatchOutcome: "not_dispatched",
                          errorCode: "sec_rate_limit",
                      },
            );
            const after = await ctx.db.get(id);
            assert(after);
            await updateQualificationUsage(ctx, before, after);
        }
        for (const run of [f.runId, undefined]) {
            expect(
                await readQualificationUsage(ctx, f.contextId, run),
            ).toMatchObject({
                usage: { acquisition: 0, search: 0, model: 0, costUsd: 0 },
                technical: 2,
                pending: 0,
                unknown: 0,
            });
        }
    });
});

async function closeQualificationContext(
    f: Awaited<ReturnType<typeof liveQualificationFixture>>,
) {
    await f.t.mutation(internal.runWorkspace.closeBrowserTestContext, {
        slotKey: "analyst-4",
        contextKey: "native-workbench",
    });
}

function reconcileLot(f: Awaited<ReturnType<typeof liveQualificationFixture>>) {
    return f.t.mutation(internal.qualificationCampaigns.reconcile, {
        lotId: f.lotId,
        cleanupCompleted: true,
    });
}

test("a cancelled reserved model attempt reconciles at its reservation instead of staying started", async () => {
    const f = await liveQualificationFixture(2);
    const admitted = await recordFixtureAttempt(f.t, await f.attempt(0));
    const reserved = await f.t.run((ctx) =>
        ctx.db.get(admitted.providerCallId),
    );
    const reservation = reserved?.qualificationReservationUsd;
    assert(reservation !== undefined && reservation > 0);
    await f.client.mutation(api.workflowControls.cancel, { runId: f.runId });
    await closeQualificationContext(f);
    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    expect(await reconcileLot(f)).toMatchObject({
        reconciled: true,
        usage: { model: 1, costUsd: reservation },
    });
    const settled = await f.t.run((ctx) => ctx.db.get(admitted.providerCallId));
    expect(settled).toMatchObject({
        status: "failed",
        errorCode: "attempt_outcome_unknown",
    });
    expect(settled?.dispatchOutcome).toBeUndefined();
    expect(settled?.reportedCost).toBeUndefined();
    for (const runId of [undefined, f.runId])
        expect(
            await f.t.run((ctx) =>
                readQualificationUsage(ctx, f.contextId, runId),
            ),
        ).toMatchObject({
            pending: 0,
            unknown: 0,
            overruns: 0,
            usage: { model: 1, costUsd: reservation },
        });
    expect((await f.t.run((ctx) => ctx.db.get(f.lotId)))?.status).toBe(
        "review",
    );
    const allocated = (await f.t.run((ctx) => ctx.db.get(f.campaignId)))
        ?.allocated;
    expect(allocated).toMatchObject({ model: 1, search: 0, acquisition: 0 });
    expect(allocated?.costUsd).toBeCloseTo(reservation, 10);
});

test("an already-expired reserved attempt on a cancelled mission is settled by reconciliation", async () => {
    const f = await liveQualificationFixture(2);
    const args = await f.attempt(0);
    const admitted = await recordFixtureAttempt(f.t, args);
    const reserved = await f.t.run((ctx) =>
        ctx.db.get(admitted.providerCallId),
    );
    const reservation = reserved?.qualificationReservationUsd;
    assert(reservation !== undefined && reservation > 0);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(admitted.providerCallId, {
            leaseExpiresAt: Date.now() - 1,
        });
        await ctx.db.patch(args.missionId, {
            status: "cancelled",
            blockCode: "run_cancelled",
        });
        await ctx.db.patch(f.contextId, { status: "closed" });
    });
    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    expect(await reconcileLot(f)).toMatchObject({
        reconciled: true,
        usage: { model: 1, costUsd: reservation },
    });
    expect(
        await f.t.run((ctx) => ctx.db.get(admitted.providerCallId)),
    ).toMatchObject({
        status: "failed",
        errorCode: "attempt_outcome_unknown",
    });
    expect((await f.t.run((ctx) => ctx.db.get(f.lotId)))?.status).toBe(
        "review",
    );
});

test("more settled receipts than the Sources capacity do not block a scenario reconciliation", async () => {
    const f = await liveQualificationFixture(2);
    const admitted = await recordFixtureAttempt(f.t, await f.attempt(0));
    await f.t.run(async (ctx) => {
        for (let index = 0; index < 129; index++)
            await ctx.db.insert("providerCalls", {
                runId: f.runId,
                service: "model",
                operation: "agent_reasoning",
                operationKey: `settled-${index}`,
                status: "succeeded",
                attempt: 1,
                dispatchOutcome: "response_received",
                qualificationReservationUsd: 0.001,
                reportedCost: 0.001,
                createdAt: Date.now(),
            });
        await ctx.db.patch(admitted.providerCallId, {
            leaseExpiresAt: Date.now() - 1,
        });
        await ctx.db.patch(f.contextId, { status: "closed" });
    });
    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    expect(await reconcileLot(f)).toMatchObject({
        reconciled: true,
        usage: { model: 1 },
    });
});

test.each([
    "running",
    "blocked",
    "completed",
] as const)("an expired reserved attempt settles when its mission is %s", async (status) => {
    const f = await liveQualificationFixture(2);
    const args = await f.attempt(0);
    const admitted = await recordFixtureAttempt(f.t, args);
    const reserved = await f.t.run((ctx) =>
        ctx.db.get(admitted.providerCallId),
    );
    const reservation = reserved?.qualificationReservationUsd;
    assert(reservation !== undefined && reservation > 0);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(admitted.providerCallId, {
            leaseExpiresAt: Date.now() - 1,
        });
        await ctx.db.patch(args.missionId, { status });
        await ctx.db.patch(f.contextId, { status: "closed" });
    });
    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    expect(await reconcileLot(f)).toMatchObject({
        reconciled: true,
        usage: { model: 1, costUsd: reservation },
    });
    expect(
        await f.t.run((ctx) => ctx.db.get(admitted.providerCallId)),
    ).toMatchObject({ status: "failed", errorCode: "attempt_outcome_unknown" });
});

test("a live reserved attempt with an unexpired lease keeps reconciliation blocked", async () => {
    const f = await liveQualificationFixture(2);
    const admitted = await recordFixtureAttempt(f.t, await f.attempt(0));
    await f.t.run((ctx) => ctx.db.patch(f.contextId, { status: "closed" }));
    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    expect(await reconcileLot(f)).toMatchObject({ reconciled: false });
    expect(
        await f.t.run((ctx) => ctx.db.get(admitted.providerCallId)),
    ).toMatchObject({ status: "started" });
    expect(
        await f.t.run((ctx) => readQualificationUsage(ctx, f.contextId)),
    ).toMatchObject({ pending: 1 });
    expect((await f.t.run((ctx) => ctx.db.get(f.lotId)))?.status).toBe(
        "closing",
    );
});

async function settledLot() {
    const f = await liveQualificationFixture(2);
    const args = await f.attempt(0);
    const admitted = await recordFixtureAttempt(f.t, args);
    const reserved = await f.t.run((ctx) =>
        ctx.db.get(admitted.providerCallId),
    );
    const reservation = reserved?.qualificationReservationUsd;
    assert(reservation !== undefined && reservation > 0);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(admitted.providerCallId, {
            leaseExpiresAt: Date.now() - 1,
        });
        await ctx.db.patch(args.missionId, { status: "cancelled" });
        await ctx.db.patch(f.contextId, { status: "closed" });
    });
    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    expect(await reconcileLot(f)).toMatchObject({ reconciled: true });
    return { f, args, admitted, reservation };
}

test("an assessment refuses usage that a late overrun reopened after reconciliation", async () => {
    const { f, args, reservation } = await settledLot();
    expect((await f.t.run((ctx) => ctx.db.get(f.lotId)))?.status).toBe(
        "review",
    );
    await recordFixtureAttempt(f.t, {
        ...args,
        status: "succeeded",
        dispatchOutcome: "response_received",
        reportedCost: reservation + 0.5,
    });
    expect(
        await f.t.run((ctx) => readQualificationUsage(ctx, f.contextId)),
    ).toMatchObject({ overruns: 1, usage: { model: 1 } });
    await expect(
        f.t.mutation(internal.qualificationCampaigns.assess, {
            lotId: f.lotId,
            assessmentHash: "e".repeat(64),
            verdict: "failed",
        }),
    ).rejects.toThrow("Campaign usage is unresolved");
    expect((await f.t.run((ctx) => ctx.db.get(f.lotId)))?.status).toBe(
        "review",
    );
});

test("a late success within the reservation stays accounted after settlement", async () => {
    const { f, args, admitted, reservation } = await settledLot();
    const actual = reservation / 2;
    await recordFixtureAttempt(f.t, {
        ...args,
        status: "succeeded",
        dispatchOutcome: "response_received",
        reportedCost: actual,
    });
    expect(
        await f.t.run((ctx) => ctx.db.get(admitted.providerCallId)),
    ).toMatchObject({
        status: "succeeded",
        dispatchOutcome: "response_received",
        reportedCost: actual,
    });
    expect(
        await f.t.run((ctx) => readQualificationUsage(ctx, f.contextId)),
    ).toMatchObject({
        pending: 0,
        unknown: 0,
        overruns: 0,
        usage: { model: 1, costUsd: actual },
    });
});

test("a late timeout with an unknown dispatch cannot overwrite the accounted settlement", async () => {
    const { f, args, admitted, reservation } = await settledLot();
    await expect(
        recordFixtureAttempt(f.t, {
            ...args,
            status: "failed",
            errorCode: "request_timeout",
            dispatchOutcome: "unknown",
        }),
    ).rejects.toThrow("attempt_result_conflict");
    const receipt = await f.t.run((ctx) => ctx.db.get(admitted.providerCallId));
    expect(receipt).toMatchObject({
        status: "failed",
        errorCode: "attempt_outcome_unknown",
    });
    expect(receipt?.dispatchOutcome).toBeUndefined();
    expect(
        await f.t.run((ctx) => readQualificationUsage(ctx, f.contextId)),
    ).toMatchObject({
        pending: 0,
        unknown: 0,
        usage: { model: 1, costUsd: reservation },
    });
});

test("an expired-lease replay settles accounted and admits the next attempt", async () => {
    const f = await liveQualificationFixture(2);
    const first = await f.attempt(0);
    const admitted = await recordFixtureAttempt(f.t, first);
    await f.t.run((ctx) =>
        ctx.db.patch(admitted.providerCallId, {
            leaseExpiresAt: Date.now() - 1,
        }),
    );
    expect(await recordFixtureAttempt(f.t, first)).toMatchObject({
        shouldExecute: false,
        status: "failed",
        errorCode: "attempt_outcome_unknown",
    });
    expect(
        await f.t.run((ctx) => readQualificationUsage(ctx, f.contextId)),
    ).toMatchObject({ pending: 0, unknown: 0 });
    expect(await recordFixtureAttempt(f.t, await f.attempt(1))).toMatchObject({
        shouldExecute: true,
    });
});
