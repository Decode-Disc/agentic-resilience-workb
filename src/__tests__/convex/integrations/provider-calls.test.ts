import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import {
    filingIndexInputHash,
    readingStepIdentity,
    sourcesReadingInputHash,
} from "@convex/domain/documentReadingPlan";
import { SOURCES_MAX_EVIDENCE_REFERENCES } from "@convex/resourcePolicy";
import schema from "@convex/schema";
import {
    filingIndexRequestIdentity,
    filingIndexScope,
} from "@convex/secFilingIndex";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import { execute as executePublicContext } from "@convex/workbenchPublicContextActions";
import {
    type FunctionArgs,
    getFunctionName,
    makeFunctionReference,
} from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedAdmittedVisitor } from "@/__tests__/setup/admitted-visitor";
import {
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import { secFiling, secSubmissions } from "@/__tests__/setup/framing-publisher";
import {
    claimFixtureOperation,
    claimFixturePiLease,
    recordFixtureAttempt,
} from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import { createAdmittedPreflight } from "@/__tests__/setup/research-launch";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import { seedWorkbench } from "@/__tests__/setup/workbench";
import rateLimiterTest from "./rate-limiter-test-register.js";

vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    return { ...actual, default: { ...actual, lookup }, lookup };
});

const modules = import.meta.glob("/convex/**/*.ts");

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});
const reserveSecRateLimit = makeFunctionReference<
    "mutation",
    Record<string, never>,
    { retryAfter?: number }
>("providerCalls:reserveSecRateLimit");
const reserveExaWebsiteRateLimit = makeFunctionReference<
    "mutation",
    { authUserId: Id<"users"> },
    null
>("providerCalls:reserveExaWebsiteRateLimit");
const recordAttempt = makeFunctionReference<
    "mutation",
    {
        runId?: Id<"researchRuns">;
        corpusRevisionId?: Id<"corpusRevisions">;
        sourceId?: Id<"sources">;
        acceptedDecisionId?: Id<"sourceDecisions">;
        executionGeneration?: number;
        workflowVersion?: number;
        stepKey?: string;
        service: "sec" | "exa" | "url_metadata";
        operation: string;
        operationKey: string;
        status: "started" | "succeeded" | "failed";
        attempt: number;
        latencyMs?: number;
        errorCode?: string;
    },
    {
        providerCallId: Id<"providerCalls">;
        shouldExecute: boolean;
        status: "started" | "succeeded" | "failed";
    }
>("providerCalls:recordAttempt");

test("reserves SEC call slots through the rate-limiter component", async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);

    const reservations = await Promise.all([
        t.mutation(reserveSecRateLimit, {}),
        t.mutation(reserveSecRateLimit, {}),
        t.mutation(reserveSecRateLimit, {}),
    ]);

    // Token bucket with 8 tokens/sec — three calls should all succeed immediately
    expect(
        reservations.every(
            (r) =>
                typeof r.retryAfter === "number" || r.retryAfter === undefined,
        ),
    ).toBe(true);
    expect(reservations.filter((r) => (r.retryAfter ?? 0) > 0).length).toBe(0);
});

test("enforces SEC rate limit when bucket is exhausted", async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);

    // Exhaust the 8-token bucket with 9 concurrent calls
    const reservations = await Promise.all(
        Array.from({ length: 9 }, () => t.mutation(reserveSecRateLimit, {})),
    );

    // At least one call should have retryAfter > 0 (rate-limited)
    const rateLimited = reservations.filter((r) => (r.retryAfter ?? 0) > 0);
    expect(rateLimited.length).toBeGreaterThanOrEqual(1);
});

test("completes one persisted provider attempt", async () => {
    const t = convexTest(schema, modules);
    const input = {
        service: "sec" as const,
        operation: "resolve_company",
        operationKey: "resolve:CCCS",
        attempt: 1,
    };

    const started = await t.mutation(recordAttempt, {
        ...input,
        status: "started",
    });
    expect(started.shouldExecute).toBe(true);
    const replay = await t.mutation(recordAttempt, {
        ...input,
        status: "started",
    });
    expect(replay).toEqual({
        providerCallId: started.providerCallId,
        shouldExecute: false,
        status: "started",
    });
    await expect(
        t.mutation(recordAttempt, {
            ...input,
            status: "succeeded",
            latencyMs: 42,
        }),
    ).resolves.toEqual({
        providerCallId: started.providerCallId,
        shouldExecute: false,
        status: "succeeded",
    });
    await expect(
        t.run(async (ctx) => ctx.db.get(started.providerCallId)),
    ).resolves.toMatchObject({
        status: "succeeded",
        latencyMs: 42,
    });
});

test("a preparation capture cannot admit SEC work for an Exa source", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        { runId, corpusRevisionId, expectedExecutionGeneration: 3 },
    );
    const { capture } = await t.mutation(
        internal.sourceCaptures.reserveUpload,
        {
            preparationId,
            sourceId,
        },
    );
    const preparation = await t.run(({ db }) => db.get(preparationId));
    assert(preparation);
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            runId,
            corpusRevisionId,
            sourceId,
            preparationId,
            executionGeneration: 3,
            workflowVersion: preparation.workflowVersion,
            ...readingStepIdentity(
                {
                    preparationKey: preparation.operationKey,
                    sourceId,
                    captureId: capture._id,
                },
                "sec_filing_read",
                capture.requestedUrl,
            ),
            status: "started",
            attempt: 1,
            inputHash: capture.requestInputHash,
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(
        await t.run(({ db }) => db.query("providerCalls").collect()),
    ).toEqual([]);
});

test("separates runs and retry attempts", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const [runA, runB] = await t.run(async (ctx) =>
        Promise.all([
            ctx.db.insert("researchRuns", {
                purpose: "research",
                lifecycleState: "discovering_sources",
                executionStatus: "running",
                executionGeneration: 1,
                nextEventSequence: 1,
                createdAt: 1,
                updatedAt: 1,
            }),
            ctx.db.insert("researchRuns", {
                purpose: "research",
                lifecycleState: "discovering_sources",
                executionStatus: "running",
                executionGeneration: 1,
                nextEventSequence: 1,
                createdAt: 1,
                updatedAt: 1,
            }),
        ]),
    );

    const starts = await Promise.all([
        t.mutation(recordAttempt, {
            runId: runA,
            executionGeneration: 1,
            service: "sec",
            operation: "resolve_company",
            operationKey: "shared-logical-key",
            status: "started",
            attempt: 1,
        }),
        t.mutation(recordAttempt, {
            runId: runB,
            executionGeneration: 1,
            service: "sec",
            operation: "resolve_company",
            operationKey: "shared-logical-key",
            status: "started",
            attempt: 1,
        }),
    ]);
    const settlement = await t.mutation(internal.providerCalls.recordAttempt, {
        runId: runA,
        executionGeneration: 1,
        service: "sec",
        operation: "resolve_company",
        operationKey: "shared-logical-key",
        status: "failed",
        attempt: 1,
        httpStatus: 503,
        dispatchOutcome: "response_received",
    });
    expect(settlement.retryAt).toBeDefined();
    if (settlement.retryAt === undefined)
        throw new Error("Missing SEC cooldown");
    vi.setSystemTime(settlement.retryAt);
    starts.push(
        await t.mutation(recordAttempt, {
            runId: runA,
            executionGeneration: 1,
            service: "sec",
            operation: "resolve_company",
            operationKey: "shared-logical-key",
            status: "started",
            attempt: 2,
        }),
    );

    expect(
        new Set(starts.map(({ providerCallId }) => providerCallId)).size,
    ).toBe(3);
    expect(starts.every(({ shouldExecute }) => shouldExecute)).toBe(true);
});

test("refuses a new provider lease after execution cancellation", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run((ctx) =>
        ctx.db.insert("researchRuns", {
            purpose: "research",
            lifecycleState: "discovering_sources",
            executionStatus: "cancelled",
            executionGeneration: 2,
            nextEventSequence: 1,
            createdAt: 1,
            updatedAt: 2,
        }),
    );

    await expect(
        t.mutation(recordAttempt, {
            runId,
            executionGeneration: 1,
            service: "sec",
            operation: "discover_sources",
            operationKey: "cancelled-generation",
            status: "started",
            attempt: 2,
        }),
    ).rejects.toThrow("no longer active");
});

test("settles an expired SEC attempt without granting another dispatch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-06T00:00:00.000Z"));
    const t = convexTest(schema, modules);
    const input = {
        service: "sec" as const,
        operation: "resolve_company",
        operationKey: "lease:resolve:CCCS",
        attempt: 1,
        status: "started" as const,
    };

    const first = await t.mutation(recordAttempt, input);
    vi.setSystemTime(new Date("2026-08-06T00:00:15.001Z"));
    const reclaimed = await t.mutation(recordAttempt, input);

    expect(reclaimed).toEqual({
        providerCallId: first.providerCallId,
        shouldExecute: false,
        status: "failed",
        errorCode: "attempt_outcome_unknown",
    });
    await expect(
        t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).resolves.toEqual([
        expect.objectContaining({
            _id: first.providerCallId,
            status: "failed",
            errorCode: "attempt_outcome_unknown",
            retryable: false,
        }),
    ]);
});

test.each([
    {
        httpStatus: 503,
        dispatchOutcome: "response_received",
        errorCode: "http_503",
        retryAfter: 19_750,
        retryDelay: 19_750,
    },
    {
        httpStatus: 408,
        dispatchOutcome: "response_received",
        errorCode: "http_408",
        retryDelay: 15_000,
    },
    {
        httpStatus: 501,
        dispatchOutcome: "response_received",
        errorCode: "http_501",
    },
    {
        httpStatus: undefined,
        dispatchOutcome: "unknown",
        errorCode: "request_timeout",
    },
] as const)("SEC retry admission honors the persisted failure $errorCode", async ({
    httpStatus,
    dispatchOutcome,
    errorCode,
    ...timing
}) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-06T00:00:00.000Z"));
    const t = convexTest(schema, modules);
    const receipt = {
        service: "sec" as const,
        operation: "resolve_company",
        operationKey: "retry:resolve:CCCS",
    };
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...receipt,
        attempt: 1,
        status: "started",
    });
    const settledAt = Date.now();
    const settlement = await t.mutation(internal.providerCalls.recordAttempt, {
        ...receipt,
        attempt: 1,
        status: "failed",
        httpStatus,
        dispatchOutcome,
        errorCode,
        retryAfterAt:
            typeof timing.retryAfter === "number"
                ? settledAt + timing.retryAfter
                : undefined,
    });
    const admitRetry = () =>
        t.mutation(internal.providerCalls.recordAttempt, {
            ...receipt,
            attempt: 2,
            status: "started",
        });
    if (typeof timing.retryDelay !== "number") {
        vi.setSystemTime(settledAt + 30_000);
        await expect(admitRetry()).rejects.toThrow("sec_retry_not_admitted");
        return;
    }
    const retryAt = settledAt + timing.retryDelay;
    expect(settlement).toMatchObject({ retryAt });
    vi.setSystemTime(retryAt - 1);
    await expect(admitRetry()).rejects.toThrow("recovery_cooldown");
    vi.setSystemTime(retryAt);
    await expect(admitRetry()).resolves.toMatchObject({ shouldExecute: true });
});

test.each([
    { service: "sec", rejectsEarly: true },
    { service: "exa", rejectsEarly: false },
] as const)("preparation retry applies the SEC cooldown only to $service", async ({
    service,
    rejectsEarly,
}) => {
    vi.useFakeTimers();
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    if (service === "sec") {
        await t.run(({ db }) =>
            db.patch(sourceId, {
                origin: "sec",
                canonicalUrl:
                    "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000001/filing.htm",
            }),
        );
    }
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    const preparation = await t.run((ctx) => ctx.db.get(preparationId));
    assert(preparation);
    const { capture } = await t.mutation(
        internal.sourceCaptures.reserveUpload,
        {
            preparationId,
            sourceId,
        },
    );
    const args = {
        ...readingStepIdentity(
            {
                preparationKey: preparation.operationKey,
                sourceId,
                captureId: capture._id,
            },
            service === "sec" ? "sec_filing_read" : "reading_direct",
            capture.requestedUrl,
        ),
        runId,
        corpusRevisionId,
        sourceId,
        preparationId,
        executionGeneration: 3,
        workflowVersion: preparation.workflowVersion,
        inputHash:
            service === "sec"
                ? capture.requestInputHash
                : sourcesReadingInputHash(
                      "reading_direct",
                      capture.requestedUrl,
                      capture.requestInputHash,
                  ),
    };
    const admit = (attempt: number) =>
        t.mutation(internal.providerCalls.recordAttempt, {
            ...args,
            attempt,
            status: "started",
        });
    await admit(1);
    const failedAt = Date.now();
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...args,
        attempt: 1,
        status: "failed",
        dispatchOutcome: "response_received",
        httpStatus: 503,
    });
    if (rejectsEarly) {
        vi.setSystemTime(failedAt + 14_999);
        await expect(admit(2)).rejects.toThrow("recovery_cooldown");
        vi.setSystemTime(failedAt + 15_000);
    }
    await expect(admit(2)).resolves.toMatchObject({ shouldExecute: true });
});

test("limits Exa website enrichment to twelve calls per session window", async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t);
    const authUserId = await t.run((ctx) =>
        ctx.db.insert("users", { isAnonymous: true }),
    );

    for (let index = 0; index < 12; index += 1) {
        await expect(
            t.mutation(reserveExaWebsiteRateLimit, { authUserId }),
        ).resolves.toBeNull();
    }
    await expect(
        t.mutation(reserveExaWebsiteRateLimit, { authUserId }),
    ).rejects.toThrow("rate limit reached");
});

test("records direct URL inspection telemetry without paid work gate", async () => {
    const t = convexTest(schema, modules);
    // Disable paid work globally
    await t.run(async (ctx) => {
        await ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: 100,
        });
    });

    // Exa started should return failed status and shouldExecute: false with paid work disabled error
    const exaAttempt = await t.mutation(recordAttempt, {
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:disabled:url",
        status: "started",
        attempt: 1,
    });
    expect(exaAttempt.shouldExecute).toBe(false);
    expect(exaAttempt.status).toBe("failed");

    // URL inspection is direct HTTPS retrieval, NOT paid work, so it should succeed
    const directAttempt = await t.mutation(recordAttempt, {
        service: "url_metadata",
        operation: "inspect_approved_manual_source",
        operationKey: "url_metadata:direct:url",
        status: "started",
        attempt: 1,
    });
    expect(directAttempt.shouldExecute).toBe(true);
    expect(directAttempt.status).toBe("started");

    await t.mutation(recordAttempt, {
        service: "url_metadata",
        operation: "inspect_approved_manual_source",
        operationKey: "url_metadata:direct:url",
        status: "succeeded",
        attempt: 1,
        latencyMs: 88,
    });

    await expect(
        t.run(async (ctx) => ctx.db.get(directAttempt.providerCallId)),
    ).resolves.toMatchObject({
        service: "url_metadata",
        status: "succeeded",
        latencyMs: 88,
    });
});

test("M9: paid-disabled gate atomically records failed providerCall row", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
        await ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: 100,
        });
    });

    const res = await t.mutation(recordAttempt, {
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:disabled:atomic:url",
        status: "started",
        attempt: 1,
    });
    expect(res.shouldExecute).toBe(false);
    expect(res.status).toBe("failed");

    const row = await t.run(async (ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_operation_key", (q) =>
                q.eq("operationKey", "exa:disabled:atomic:url"),
            )
            .first(),
    );

    expect(row).not.toBeNull();
    expect(row?.status).toBe("failed");
    expect(row?.errorCode).toBe("paid_work_disabled");
});

test("H2: exa get_contents attempt lease duration is at least 150 seconds and cannot be reclaimed while active", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();

    const started = await t.mutation(recordAttempt, {
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:lease:test:url",
        status: "started",
        attempt: 1,
    });

    const callDoc = await t.run(async (ctx) =>
        ctx.db.get(started.providerCallId),
    );
    expect(callDoc?.leaseExpiresAt).toBeGreaterThanOrEqual(now + 150_000);

    // Concurrent replay while lease is active cannot execute
    const replay = await t.mutation(recordAttempt, {
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:lease:test:url",
        status: "started",
        attempt: 1,
    });

    expect(replay.shouldExecute).toBe(false);
    expect(replay.status).toBe("started");
});

test("H1: recordAttempt atomically enforces execution fence for extracting_evidence attempts", async () => {
    const t = convexTest(schema, modules);
    const seed = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-phase-5-h1",
            role: "analyst",
            codeDigest: "digest-h1",
            status: "claimed",
            createdAt: 100,
        });
        const visitorId = await seedAdmittedVisitor(ctx, {
            authUserId: userId,
            invitationId,
            role: "analyst",
            analysesReserved: 1,
            admittedAt: 100,
        });
        const companyId = await ctx.db.insert("companies", {
            legalName: "Test Co",
            ticker: "TEST",
            cik: "1234567",
            exchange: "NASDAQ",
            canonicalizedAt: 100,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "extracting_evidence",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 100,
            updatedAt: 100,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "approved",
            approvedByVisitorId: visitorId,
            approvedAt: 100,
            createdAt: 100,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });

        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/item",
            title: "Test Item",
            category: "analyst_research",
            origin: "exa",
            createdAt: 100,
        });

        const acceptedDecisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            decisionKey: `dec-${sourceId}-1`,
            occurredAt: 100,
        });

        await ctx.db.insert("sourceReviewItems", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            latestDecisionId: acceptedDecisionId,
            decisionRank: 1,
            decisionOccurredAt: 100,
            sourceCreatedAt: 100,
        });

        await ctx.db.insert("evidenceSourceStatuses", {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            executionGeneration: 1,
            status: "queued",
            createdAt: 100,
            updatedAt: 100,
        });

        return { runId, corpusRevisionId, sourceId, acceptedDecisionId };
    });

    // Valid fence call succeeds
    const validAttempt = await t.mutation(recordAttempt, {
        runId: seed.runId,
        corpusRevisionId: seed.corpusRevisionId,
        sourceId: seed.sourceId,
        acceptedDecisionId: seed.acceptedDecisionId,
        executionGeneration: 1,
        stepKey: "extracting_evidence",
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:fence:valid",
        status: "started",
        attempt: 1,
    });
    expect(validAttempt.shouldExecute).toBe(true);

    // When run is cancelled or idle, recordAttempt throws
    await t.run(async (ctx) => {
        await ctx.db.patch(seed.runId, { executionStatus: "idle" });
    });

    await expect(
        t.mutation(recordAttempt, {
            runId: seed.runId,
            corpusRevisionId: seed.corpusRevisionId,
            sourceId: seed.sourceId,
            acceptedDecisionId: seed.acceptedDecisionId,
            executionGeneration: 1,
            stepKey: "extracting_evidence",
            service: "exa",
            operation: "get_contents",
            operationKey: "exa:fence:cancelled",
            status: "started",
            attempt: 1,
        }),
    ).rejects.toThrow(/execution fence violation/i);
});

test("Task5: recordAttempt runs execution fence BEFORE paidWorkControls check and creates NO telemetry for unauthorized calls", async () => {
    const t = convexTest(schema, modules);
    const seed = await t.run(async (ctx) => {
        await ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: 100,
        });
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-task5-pwc",
            role: "analyst",
            codeDigest: "digest-task5-pwc",
            status: "claimed",
            createdAt: 100,
        });
        const visitorId = await seedAdmittedVisitor(ctx, {
            authUserId: userId,
            invitationId,
            role: "analyst",
            analysesReserved: 1,
            admittedAt: 100,
        });
        const companyId = await ctx.db.insert("companies", {
            legalName: "Test Co",
            ticker: "TEST",
            cik: "1234567",
            exchange: "NASDAQ",
            canonicalizedAt: 100,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "extracting_evidence",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 100,
            updatedAt: 100,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "approved",
            approvedByVisitorId: visitorId,
            approvedAt: 100,
            createdAt: 100,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });

        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/item",
            title: "Test Item",
            category: "analyst_research",
            origin: "exa",
            createdAt: 100,
        });

        const acceptedDecisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            decisionKey: `dec-${sourceId}-1`,
            occurredAt: 100,
        });

        await ctx.db.insert("sourceReviewItems", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            latestDecisionId: acceptedDecisionId,
            decisionRank: 1,
            decisionOccurredAt: 100,
            sourceCreatedAt: 100,
        });

        await ctx.db.insert("evidenceSourceStatuses", {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            executionGeneration: 1,
            status: "queued",
            createdAt: 100,
            updatedAt: 100,
        });

        // An unauthorized / rejected source
        const rejectedSourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/rejected",
            title: "Rejected Item",
            category: "analyst_research",
            origin: "exa",
            createdAt: 100,
        });
        const rejectedDecisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId: rejectedSourceId,
            decision: "rejected",
            decisionKey: `dec-${rejectedSourceId}-1`,
            occurredAt: 100,
        });
        await ctx.db.insert("sourceReviewItems", {
            runId,
            corpusRevisionId,
            sourceId: rejectedSourceId,
            decision: "rejected",
            latestDecisionId: rejectedDecisionId,
            decisionRank: 2,
            decisionOccurredAt: 100,
            sourceCreatedAt: 100,
        });

        return {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            rejectedSourceId,
            rejectedDecisionId,
        };
    });

    // 1. Unauthorized/rejected call with paidWork disabled MUST throw fence violation and create NO providerCalls row
    await expect(
        t.mutation(recordAttempt, {
            runId: seed.runId,
            corpusRevisionId: seed.corpusRevisionId,
            sourceId: seed.rejectedSourceId,
            acceptedDecisionId: seed.rejectedDecisionId,
            executionGeneration: 1,
            stepKey: "extracting_evidence",
            service: "exa",
            operation: "get_contents",
            operationKey: "exa:fence:rejected-source",
            status: "started",
            attempt: 1,
        }),
    ).rejects.toThrow(/execution fence violation/i);

    // Verify zero providerCalls rows were created for the rejected source
    const rejectedCalls = await t.run(async (ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_operation_key", (q) =>
                q.eq("operationKey", "exa:fence:rejected-source"),
            )
            .collect(),
    );
    expect(rejectedCalls.length).toBe(0);

    // 2. Authorized call with paidWork disabled succeeds fence, creates paid_work_disabled row, returns failed
    const authorizedPaidDisabled = await t.mutation(recordAttempt, {
        runId: seed.runId,
        corpusRevisionId: seed.corpusRevisionId,
        sourceId: seed.sourceId,
        acceptedDecisionId: seed.acceptedDecisionId,
        executionGeneration: 1,
        stepKey: "extracting_evidence",
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:fence:authorized-paid-disabled",
        status: "started",
        attempt: 1,
    });
    expect(authorizedPaidDisabled.shouldExecute).toBe(false);
    expect(authorizedPaidDisabled.status).toBe("failed");

    const authorizedCalls = await t.run(async (ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_operation_key", (q) =>
                q.eq("operationKey", "exa:fence:authorized-paid-disabled"),
            )
            .collect(),
    );
    expect(authorizedCalls.length).toBe(1);
    expect(authorizedCalls[0]?.errorCode).toBe("paid_work_disabled");
    expect(authorizedCalls[0]?.status).toBe("failed");
});

test("Task5: recordAttempt prevents expired-lease reclaim on unauthorized or revoked sources", async () => {
    const t = convexTest(schema, modules);
    const seed = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-task5-reclaim",
            role: "analyst",
            codeDigest: "digest-task5-reclaim",
            status: "claimed",
            createdAt: 100,
        });
        const visitorId = await seedAdmittedVisitor(ctx, {
            authUserId: userId,
            invitationId,
            role: "analyst",
            analysesReserved: 1,
            admittedAt: 100,
        });
        const companyId = await ctx.db.insert("companies", {
            legalName: "Test Co",
            ticker: "TEST",
            cik: "1234567",
            exchange: "NASDAQ",
            canonicalizedAt: 100,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "extracting_evidence",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 100,
            updatedAt: 100,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "approved",
            approvedByVisitorId: visitorId,
            approvedAt: 100,
            createdAt: 100,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });

        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/reclaim-item",
            title: "Reclaim Item",
            category: "analyst_research",
            origin: "exa",
            createdAt: 100,
        });

        const acceptedDecisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            decisionKey: `dec-${sourceId}-1`,
            occurredAt: 100,
        });

        await ctx.db.insert("sourceReviewItems", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            latestDecisionId: acceptedDecisionId,
            decisionRank: 1,
            decisionOccurredAt: 100,
            sourceCreatedAt: 100,
        });

        await ctx.db.insert("evidenceSourceStatuses", {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            executionGeneration: 1,
            status: "queued",
            createdAt: 100,
            updatedAt: 100,
        });

        // Insert an expired started call
        const expiredCallId = await ctx.db.insert("providerCalls", {
            runId,
            corpusRevisionId,
            executionGeneration: 1,
            workflowVersion: 2,
            stepKey: "extracting_evidence",
            service: "exa",
            operation: "get_contents",
            operationKey: "exa:reclaim:test",
            status: "started",
            attempt: 1,
            leaseExpiresAt: 50, // expired relative to now
            createdAt: 50,
        });

        return {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            expiredCallId,
        };
    });

    // Revoke the source decision
    await t.run(async (ctx) => {
        const revDecisionId = await ctx.db.insert("sourceDecisions", {
            runId: seed.runId,
            corpusRevisionId: seed.corpusRevisionId,
            sourceId: seed.sourceId,
            decision: "rejected",
            decisionKey: `dec-${seed.sourceId}-2`,
            occurredAt: 200,
        });
        const item = await ctx.db
            .query("sourceReviewItems")
            .withIndex("by_revision_and_source", (q) =>
                q
                    .eq("corpusRevisionId", seed.corpusRevisionId)
                    .eq("sourceId", seed.sourceId),
            )
            .unique();
        if (item) {
            await ctx.db.patch(item._id, {
                decision: "rejected",
                latestDecisionId: revDecisionId,
            });
        }
    });

    // Reclaim attempt on revoked source MUST throw fence error
    await expect(
        t.mutation(recordAttempt, {
            runId: seed.runId,
            corpusRevisionId: seed.corpusRevisionId,
            sourceId: seed.sourceId,
            acceptedDecisionId: seed.acceptedDecisionId,
            executionGeneration: 1,
            stepKey: "extracting_evidence",
            service: "exa",
            operation: "get_contents",
            operationKey: "exa:reclaim:test",
            status: "started",
            attempt: 1,
        }),
    ).rejects.toThrow(/execution fence violation/i);

    // Lease on expired call must NOT have been refreshed
    const callAfter = await t.run(async (ctx) =>
        ctx.db.get(seed.expiredCallId),
    );
    expect(callAfter?.leaseExpiresAt).toBe(50);
});

test("Task5 defect 1: terminal telemetry unchanged after run cancellation", async () => {
    const t = convexTest(schema, modules);
    const seed = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-task5-cancel-term",
            role: "analyst",
            codeDigest: "digest-task5-cancel-term",
            status: "claimed",
            createdAt: 100,
        });
        const visitorId = await seedAdmittedVisitor(ctx, {
            authUserId: userId,
            invitationId,
            role: "analyst",
            analysesReserved: 1,
            admittedAt: 100,
        });
        const companyId = await ctx.db.insert("companies", {
            legalName: "Test Co",
            ticker: "TEST",
            cik: "1234567",
            exchange: "NASDAQ",
            canonicalizedAt: 100,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "extracting_evidence",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 100,
            updatedAt: 100,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "approved",
            approvedByVisitorId: visitorId,
            approvedAt: 100,
            createdAt: 100,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });

        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/cancel-item",
            title: "Cancel Item",
            category: "analyst_research",
            origin: "exa",
            createdAt: 100,
        });

        const acceptedDecisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            decisionKey: `dec-${sourceId}-1`,
            occurredAt: 100,
        });

        await ctx.db.insert("sourceReviewItems", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            latestDecisionId: acceptedDecisionId,
            decisionRank: 1,
            decisionOccurredAt: 100,
            sourceCreatedAt: 100,
        });

        await ctx.db.insert("evidenceSourceStatuses", {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            executionGeneration: 1,
            status: "queued",
            createdAt: 100,
            updatedAt: 100,
        });

        return { runId, corpusRevisionId, sourceId, acceptedDecisionId };
    });

    // 1. Start provider attempt while running
    const startResult = await t.mutation(recordAttempt, {
        runId: seed.runId,
        corpusRevisionId: seed.corpusRevisionId,
        sourceId: seed.sourceId,
        acceptedDecisionId: seed.acceptedDecisionId,
        executionGeneration: 1,
        stepKey: "extracting_evidence",
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:cancel-test",
        status: "started",
        attempt: 1,
    });
    expect(startResult.shouldExecute).toBe(true);

    const callBefore = await t.run(async (ctx) =>
        ctx.db.get(startResult.providerCallId),
    );
    expect(callBefore?.status).toBe("started");

    // 2. Cancel run
    await t.run(async (ctx) => {
        await ctx.db.patch(seed.runId, {
            executionStatus: "idle",
            lifecycleState: "awaiting_evidence_sufficiency_review",
        });
    });

    // 3. Attempt terminal recordAttempt (succeeded) on cancelled run -> MUST throw fence error
    await expect(
        t.mutation(recordAttempt, {
            runId: seed.runId,
            corpusRevisionId: seed.corpusRevisionId,
            sourceId: seed.sourceId,
            acceptedDecisionId: seed.acceptedDecisionId,
            executionGeneration: 1,
            stepKey: "extracting_evidence",
            service: "exa",
            operation: "get_contents",
            operationKey: "exa:cancel-test",
            status: "succeeded",
            attempt: 1,
            latencyMs: 150,
        }),
    ).rejects.toThrow(/execution fence violation/i);

    // 4. Verify providerCalls row is UNCHANGED (still started, no latency, no completedAt)
    const callAfter = await t.run(async (ctx) =>
        ctx.db.get(startResult.providerCallId),
    );
    expect(callAfter?.status).toBe("started");
    expect(callAfter?.completedAt).toBeUndefined();
    expect(callAfter?.latencyMs).toBeUndefined();
});

test("Task5 defect 1: terminal telemetry unchanged after decision revocation", async () => {
    const t = convexTest(schema, modules);
    const seed = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-task5-revoke-term",
            role: "analyst",
            codeDigest: "digest-task5-revoke-term",
            status: "claimed",
            createdAt: 100,
        });
        const visitorId = await seedAdmittedVisitor(ctx, {
            authUserId: userId,
            invitationId,
            role: "analyst",
            analysesReserved: 1,
            admittedAt: 100,
        });
        const companyId = await ctx.db.insert("companies", {
            legalName: "Test Co",
            ticker: "TEST",
            cik: "1234567",
            exchange: "NASDAQ",
            canonicalizedAt: 100,
        });
        const runId = await ctx.db.insert("researchRuns", {
            purpose: "research",
            ownerVisitorId: visitorId,
            companyId,
            coveragePreset: "balanced",
            lifecycleState: "extracting_evidence",
            executionStatus: "running",
            executionGeneration: 1,
            nextEventSequence: 1,
            createdAt: 100,
            updatedAt: 100,
        });
        const corpusRevisionId = await ctx.db.insert("corpusRevisions", {
            runId,
            revision: 1,
            status: "approved",
            approvedByVisitorId: visitorId,
            approvedAt: 100,
            createdAt: 100,
        });
        await ctx.db.patch(runId, { activeCorpusRevisionId: corpusRevisionId });

        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId,
            canonicalUrl: "https://example.com/revoke-item",
            title: "Revoke Item",
            category: "analyst_research",
            origin: "exa",
            createdAt: 100,
        });

        const acceptedDecisionId = await ctx.db.insert("sourceDecisions", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            decisionKey: `dec-${sourceId}-1`,
            occurredAt: 100,
        });

        await ctx.db.insert("sourceReviewItems", {
            runId,
            corpusRevisionId,
            sourceId,
            decision: "accepted",
            latestDecisionId: acceptedDecisionId,
            decisionRank: 1,
            decisionOccurredAt: 100,
            sourceCreatedAt: 100,
        });

        await ctx.db.insert("evidenceSourceStatuses", {
            runId,
            corpusRevisionId,
            sourceId,
            acceptedDecisionId,
            executionGeneration: 1,
            status: "queued",
            createdAt: 100,
            updatedAt: 100,
        });

        return { runId, corpusRevisionId, sourceId, acceptedDecisionId };
    });

    // 1. Start provider attempt while valid
    const startResult = await t.mutation(recordAttempt, {
        runId: seed.runId,
        corpusRevisionId: seed.corpusRevisionId,
        sourceId: seed.sourceId,
        acceptedDecisionId: seed.acceptedDecisionId,
        executionGeneration: 1,
        stepKey: "extracting_evidence",
        service: "exa",
        operation: "get_contents",
        operationKey: "exa:revoke-test",
        status: "started",
        attempt: 1,
    });
    expect(startResult.shouldExecute).toBe(true);

    // 2. Revoke decision
    await t.run(async (ctx) => {
        const revDecisionId = await ctx.db.insert("sourceDecisions", {
            runId: seed.runId,
            corpusRevisionId: seed.corpusRevisionId,
            sourceId: seed.sourceId,
            decision: "rejected",
            decisionKey: `dec-${seed.sourceId}-2`,
            occurredAt: 200,
        });
        const item = await ctx.db
            .query("sourceReviewItems")
            .withIndex("by_revision_and_source", (q) =>
                q
                    .eq("corpusRevisionId", seed.corpusRevisionId)
                    .eq("sourceId", seed.sourceId),
            )
            .unique();
        if (item) {
            await ctx.db.patch(item._id, {
                decision: "rejected",
                latestDecisionId: revDecisionId,
            });
        }
    });

    // 3. Attempt terminal recordAttempt (failed) on revoked decision -> MUST throw fence error
    await expect(
        t.mutation(recordAttempt, {
            runId: seed.runId,
            corpusRevisionId: seed.corpusRevisionId,
            sourceId: seed.sourceId,
            acceptedDecisionId: seed.acceptedDecisionId,
            executionGeneration: 1,
            stepKey: "extracting_evidence",
            service: "exa",
            operation: "get_contents",
            operationKey: "exa:revoke-test",
            status: "failed",
            attempt: 1,
            errorCode: "provider_error",
        }),
    ).rejects.toThrow(/execution fence violation/i);

    // 4. Verify providerCalls row is UNCHANGED (still started, no completedAt)
    const callAfter = await t.run(async (ctx) =>
        ctx.db.get(startResult.providerCallId),
    );
    expect(callAfter?.status).toBe("started");
    expect(callAfter?.completedAt).toBeUndefined();
    expect(callAfter?.errorCode).toBeUndefined();
});

test("search_public_context with a settled receipt and lost acknowledgement does not repeat dispatch", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const paidFetch = vi.fn(async () =>
        Response.json({
            results: [
                {
                    id: "lead",
                    url: "https://example.com/lead",
                    title: "Observed lead",
                    text: "Retained source text.",
                },
            ],
            costDollars: { total: 0.01 },
        }),
    );
    vi.stubGlobal("fetch", paidFetch);
    const { t, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Read the public announcement.",
        undefined,
        undefined,
        undefined,
        false,
        { publicContextBudget: { searches: 1, readings: 1 } },
    );
    const active = await t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        },
    );
    assert(active);
    const message = await t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
            .first(),
    );
    assert(message);
    const input = {
        kind: "search_public_context" as const,
        messageId: message._id,
        query: "public event",
    };
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "lost-framing-lookup-ack",
        input,
    });
    const piLease = await claimFixturePiLease(t, active.missionId, 1);
    const args = { requestId, expectedGeneration: 1, piLease };
    expect(await claimFixtureOperation(t, args)).toMatchObject({
        kind: "execute",
    });

    const registered = executePublicContext as typeof executePublicContext & {
        _handler(
            ctx: ActionCtx,
            args: FunctionArgs<
                typeof internal.workbenchPublicContextActions.execute
            >,
        ): Promise<unknown>;
    };
    await expect(
        t.action((ctx) =>
            registered._handler(
                {
                    ...ctx,
                    runMutation: async (reference, values) => {
                        const result = await ctx.runMutation(reference, values);
                        if (
                            getFunctionName(reference) ===
                                "providerCalls:recordAttempt" &&
                            values &&
                            typeof values === "object" &&
                            "status" in values &&
                            values.status === "succeeded"
                        )
                            throw Error(
                                "lost provider receipt acknowledgement",
                            );
                        return result;
                    },
                },
                args,
            ),
        ),
    ).rejects.toThrow("lost provider receipt acknowledgement");

    const receipts = await t.run((ctx) =>
        ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", runId))
            .collect(),
    );
    expect(
        receipts.filter((receipt) => receipt.operationRequestId === requestId),
    ).toEqual([
        expect.objectContaining({
            status: "succeeded",
            operation: "framing_context_search",
            reportedCost: 0.01,
            operationRequestId: requestId,
        }),
    ]);
    await expect(
        t.action(internal.workbenchPublicContextActions.execute, args),
    ).resolves.toEqual({
        kind: "unavailable",
        code: "operation_outcome_unknown",
    });
    expect(paidFetch).toHaveBeenCalledTimes(1);
    expect(
        await t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", runId))
                .collect(),
        ),
    ).toEqual(receipts);
});

test.each([
    ["searchQuery", { searchQuery: "another query" }],
    ["inputHash", { inputHash: "f".repeat(64) }],
])("search admission refuses a different %s than the authorized one", async (_field, mismatch) => {
    const f = await enqueueLookup("public event", 1);
    const piLease = await claimFixturePiLease(f.t, f.missionId, 1);
    const args = { requestId: f.requestId, expectedGeneration: 1, piLease };
    await claimFixtureOperation(f.t, args);
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        args,
    );
    const authorized = {
        service: "exa" as const,
        operation: "framing_context_search",
        stepKey: "framing_context_search",
        operationKey: `workbench:${f.requestId}:framing_context_search`,
        status: "started" as const,
        attempt: 1,
        executionGeneration: 1,
        operationRequestId: f.requestId,
        missionId: f.missionId,
        runId: f.runId,
        workflowVersion: authority.workflowVersion,
        corpusRevisionId: authority.corpusRevisionId,
        searchQuery: authority.query,
        inputHash: framingProviderInputHash({
            query: authority.query,
            limit: SOURCES_MAX_EVIDENCE_REFERENCES,
        }),
        piLease,
    };
    await expect(
        recordFixtureAttempt(f.t, { ...authorized, ...mismatch }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await providerReceipts(f)).toEqual([]);
    // The unchanged identity is admitted, so only the mismatch was refused.
    await expect(recordFixtureAttempt(f.t, authorized)).resolves.toMatchObject({
        shouldExecute: true,
    });
});

test.each([
    ["sec", "unrecognized"],
] as const)("SEC filing read admission refuses %s / %s", async (service, stepKey) => {
    const f = await enqueueLookup(secFiling, 1);
    await f.t.run((ctx) => ctx.db.patch(f.requestId, { status: "running" }));
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        { requestId: f.requestId, expectedGeneration: 1 },
    );
    await expect(
        recordFixtureAttempt(f.t, {
            service,
            stepKey,
            operation: "framing_context_read",
            operationKey: `workbench:${f.requestId}:${stepKey}`,
            status: "started",
            attempt: 1,
            executionGeneration: 1,
            operationRequestId: f.requestId,
            missionId: f.missionId,
            runId: f.runId,
            inputHash: framingProviderInputHash(
                {
                    cik: "1818201",
                    accession: "000095017025000001",
                    url: "https://data.sec.gov/submissions/CIK0001818201.json",
                },
                authority.acquisitionInputHash,
            ),
            workflowVersion: authority.workflowVersion,
            corpusRevisionId: authority.corpusRevisionId,
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await providerReceipts(f)).toEqual([]);
});

const indexCik = "1818201";
const filingIndexAttempt = {
    service: "sec" as const,
    operation: "refresh_filing_index",
    attempt: 1,
};

test("SEC index preflight authenticates the receipt key before admitting a dispatch", async () => {
    const t = convexTest(schema, modules);
    const { userId } = await createAdmittedPreflight(t);
    const actor = t.withIdentity({ subject: `${userId}|index-preflight` });
    const started = {
        ...filingIndexAttempt,
        stepKey: "filing_index_preflight",
        ...filingIndexRequestIdentity(
            filingIndexScope({
                kind: "preflight",
                authUserId: userId,
                cik: indexCik,
                startedAt: "11",
            }),
            indexCik,
            secSubmissions,
        ),
        status: "started" as const,
    };
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, started),
    ).rejects.toThrow("Not authenticated");
    await expect(
        actor.mutation(internal.providerCalls.recordAttempt, {
            ...started,
            operationKey: started.operationKey.replace(
                userId,
                "different-user",
            ),
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    const anonymousId = await t.run((ctx) =>
        ctx.db.insert("users", { isAnonymous: true }),
    );
    const anonymous = t.withIdentity({
        subject: `${anonymousId}|index-preflight`,
    });
    await expect(
        anonymous.mutation(internal.providerCalls.recordAttempt, {
            ...started,
            operationKey: started.operationKey.replace(userId, anonymousId),
        }),
    ).rejects.toThrow("not_authorized");
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
    const admitted = await actor.mutation(
        internal.providerCalls.recordAttempt,
        started,
    );
    expect(admitted).toMatchObject({ shouldExecute: true });
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            _id: admitted.providerCallId,
            stepKey: "filing_index_preflight",
            status: "started",
        },
    ]);
});

test("SEC index revalidation rejects mixed authority and settles one immutable receipt", async () => {
    const { t, runId, companyId, corpusRevisionId } =
        await seedSourcePreparation();
    await t.run((ctx) => ctx.db.patch(companyId, { cik: "1818201" }));
    vi.useFakeTimers();
    const started = {
        ...filingIndexAttempt,
        stepKey: "filing_index_revalidation",
        ...filingIndexRequestIdentity(
            filingIndexScope({
                kind: "revalidation",
                runId,
                executionGeneration: 3,
            }),
            indexCik,
            secSubmissions,
        ),
        status: "started" as const,
        runId,
        executionGeneration: 3,
        workflowVersion: 2,
    };
    const admitted = await t.mutation(
        internal.providerCalls.recordAttempt,
        started,
    );
    const mixed = {
        ...started,
        stepKey: "filing_index_preflight",
        corpusRevisionId,
    };
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, mixed),
    ).rejects.toThrow("attempt_identity_conflict");
    const settled = {
        ...started,
        status: "succeeded" as const,
        dispatchOutcome: "response_received" as const,
        httpStatus: 200,
    };
    await t.mutation(internal.providerCalls.recordAttempt, settled);
    const before = await t.run((ctx) => ctx.db.get(admitted.providerCallId));
    vi.setSystemTime(Date.now() + 1);
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, settled),
    ).resolves.toMatchObject({
        providerCallId: admitted.providerCallId,
        shouldExecute: false,
    });
    expect(await t.run((ctx) => ctx.db.get(admitted.providerCallId))).toEqual(
        before,
    );
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...settled,
            httpStatus: 201,
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await t.run((ctx) => ctx.db.get(admitted.providerCallId))).toEqual(
        before,
    );
});

test("SEC index revalidation refuses an unqualified browser dossier", async () => {
    const { t, runId, companyId } = await seedSourcePreparation();
    await t.run(async (ctx) => {
        await ctx.db.patch(runId, { purpose: "browser_test" });
        await ctx.db.patch(companyId, { cik: "1818201" });
    });
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...filingIndexAttempt,
            stepKey: "filing_index_revalidation",
            ...filingIndexRequestIdentity(
                filingIndexScope({
                    kind: "revalidation",
                    runId,
                    executionGeneration: 3,
                }),
                indexCik,
                secSubmissions,
            ),
            runId,
            executionGeneration: 3,
            workflowVersion: 2,
            status: "started",
        }),
    ).rejects.toThrow("paid_work_disabled");
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

test.each([
    {
        changed: "generation",
        companyCik: indexCik,
        executionGeneration: 2,
        code: "stale_execution",
    },
    {
        changed: "CIK",
        companyCik: "320193",
        executionGeneration: 3,
        code: "attempt_identity_conflict",
    },
])("SEC index revalidation refuses a mismatched $changed before recording an attempt", async ({
    companyCik,
    executionGeneration,
    code,
}) => {
    const { t, runId, companyId } = await seedSourcePreparation();
    await t.run((ctx) => ctx.db.patch(companyId, { cik: companyCik }));
    const identity = filingIndexRequestIdentity(
        filingIndexScope({ kind: "revalidation", runId, executionGeneration }),
        indexCik,
        secSubmissions,
    );
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...filingIndexAttempt,
            ...identity,
            stepKey: "filing_index_revalidation",
            runId,
            executionGeneration,
            workflowVersion: 2,
            status: "started",
        }),
    ).rejects.toThrow(code);
    expect(
        await t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

test("an acquisition miss can settle under its mission and cannot take a second SEC attempt", async () => {
    const seed = await enqueueLookup(secFiling, 2);
    const acquireId = await seed.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: seed.missionId,
            expectedGeneration: 1,
            cause: "acquire-sec-filing",
            input: { kind: "acquire_document", reference: secFiling },
        },
    );
    const f = { ...seed, requestId: acquireId };
    await f.t.run((ctx) => ctx.db.patch(f.requestId, { status: "running" }));
    const piLease = await claimFixturePiLease(f.t, f.missionId, 1);
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        {
            requestId: f.requestId,
            expectedGeneration: 1,
        },
    );
    const started = {
        ...filingIndexAttempt,
        ...readingStepIdentity(f, "index_download_on_miss", secSubmissions),
        inputHash: filingIndexInputHash(indexCik, secSubmissions),
        status: "started" as const,
        operationRequestId: f.requestId,
        runId: f.runId,
        missionId: f.missionId,
        corpusRevisionId: authority.corpusRevisionId,
        executionGeneration: 1,
        workflowVersion: authority.workflowVersion,
    };
    const admitted = await f.t.mutation(internal.providerCalls.recordAttempt, {
        ...started,
        piLease,
    });
    expect(admitted).toMatchObject({ shouldExecute: true });
    await f.t.mutation(internal.providerCalls.recordAttempt, {
        ...started,
        status: "failed",
        httpStatus: 503,
        dispatchOutcome: "response_received",
    });
    vi.setSystemTime(Date.now() + 15_000);
    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            ...started,
            piLease,
            attempt: 2,
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await providerReceipts(f)).toMatchObject([
        { _id: admitted.providerCallId, status: "failed", httpStatus: 503 },
    ]);
});
