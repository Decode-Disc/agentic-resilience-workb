import { internal } from "@convex/_generated/api";
import { readingTransports } from "@convex/domain/documentReadingPlan";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { nextPreparationAttempt } from "@convex/domain/sourcePreparationAuthority";
import { SPENDING_LIMIT_REACHED } from "@convex/domain/spendingLimit";
import { modelCallSettings } from "@convex/integrations/modelRouting";
import { afterEach, expect, test, vi } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

afterEach(() => vi.unstubAllEnvs());

async function activePreparation(modelLimits = { work: 120, incidents: 40 }) {
    const fixture = await seedSourcePreparation({ models: true });
    const { t, runId, corpusRevisionId, sourceId } = fixture;
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    await t.mutation(internal.modelConfiguration.forPreparation, {
        preparationId,
        expectedGeneration: 3,
    });
    await t.run((ctx) => ctx.db.patch(preparationId, { modelLimits }));
    const preparation = await t.run((ctx) => ctx.db.get(preparationId));
    if (!preparation) throw new Error("Missing preparation");
    const attempt = (label: string, number = 1) => {
        const inputHash = sha256Hex(label);
        return {
            runId,
            sourceId,
            corpusRevisionId,
            preparationId,
            executionGeneration: 3,
            workflowVersion: 1,
            stepKey: "source_preparation",
            service: "model" as const,
            operation: "source_documentary_control",
            inputHash,
            operationKey: `${preparation.operationKey}:step:source_preparation:input:${inputHash}:attempt:${number}`,
            attempt: number,
        };
    };
    return { ...fixture, preparationId, preparation, attempt };
}

test.each([
    ["a document read", "get_contents", 4, { attempt: 3 }],
    [
        "a document read in the same generation",
        "get_contents",
        3,
        { errorCode: "explicit_recovery_required" },
    ],
    [
        "a paid model assessment",
        "source_documentary_control",
        4,
        { errorCode: "explicit_recovery_required" },
    ],
])("only resuming research grants a third attempt, and only to a read (%s)", async (_case, operation, executionGeneration, plan) => {
    const { t, preparationId, preparation, attempt } =
        await activePreparation();
    const now = Date.now();
    const calls = await t.run(async ({ db }) => {
        for (const number of [1, 2])
            await db.insert("providerCalls", {
                ...attempt("read", number),
                operation,
                preparationId,
                status: "failed",
                dispatchOutcome: "response_received",
                httpStatus: 503,
                createdAt: now - 60_000,
                completedAt: now - 60_000,
            });
        return db.query("providerCalls").collect();
    });
    expect(
        nextPreparationAttempt(
            calls,
            { ...preparation, executionGeneration },
            now,
        ),
    ).toEqual(plan);
});

const readingOperations: string[] = [
    ...new Set(
        Object.values(readingTransports).map(({ operation }) => operation),
    ),
];
const lost = { status: "failed", dispatchOutcome: "unknown" } as const;
const unanswered = (expiresIn: number) => ({
    status: "started" as const,
    leaseExpiresAt: Date.now() + expiresIn,
});

test.each([
    ...readingOperations.flatMap((operation) => [
        { operation, observed: lost, resumed: true, attempt: 2 },
        { operation, observed: lost, resumed: false, attempt: undefined },
        ...[true, false].flatMap((resumed) => [
            { operation, observed: unanswered(0), resumed, attempt: 2 },
            {
                operation,
                observed: unanswered(60_000),
                resumed,
                attempt: undefined,
            },
        ]),
    ]),
    ...[
        "source_documentary_control",
        "source_embedding",
        "source_need_search",
    ].flatMap((operation) =>
        [lost, unanswered(0)].map((observed) => ({
            operation,
            observed,
            resumed: true,
            attempt: undefined,
        })),
    ),
])("an unanswered $operation is repeated only as a read that has ended ($observed.status, resumed: $resumed, attempt: $attempt)", async ({
    operation,
    observed,
    resumed,
    attempt: expected,
}) => {
    const { t, preparationId, preparation, attempt } =
        await activePreparation();
    const now = Date.now();
    const calls = await t.run(async ({ db }) => {
        await db.insert("providerCalls", {
            ...attempt("read"),
            operation,
            preparationId,
            createdAt: now - 60_000,
            ...observed,
        });
        return db.query("providerCalls").collect();
    });
    expect(
        nextPreparationAttempt(
            calls,
            { ...preparation, executionGeneration: resumed ? 4 : 3 },
            now,
        ),
    ).toEqual(
        expected
            ? { attempt: expected }
            : {
                  errorCode: "attempt_outcome_unknown",
                  ...(readingOperations.includes(operation) &&
                  observed.status === "started"
                      ? { retryAt: observed.leaseExpiresAt }
                      : {}),
              },
    );
});

test("a preparation never repeats a read another one left unanswered", async () => {
    const { t, preparation, preparationId, attempt } =
        await activePreparation();
    const calls = await t.run(async ({ db }) => {
        await db.insert("providerCalls", {
            ...attempt("read"),
            operation: "get_contents",
            preparationId,
            createdAt: Date.now() - 60_000,
            ...unanswered(0),
        });
        return db.query("providerCalls").collect();
    });
    const { _id, ...later } = preparation;
    expect(
        nextPreparationAttempt(
            calls,
            { ...later, resumesPreparationId: _id, executionGeneration: 4 },
            Date.now(),
        ),
    ).toEqual({ errorCode: "attempt_outcome_unknown" });
});

test("settlement is idempotent and technical failures do not consume work", async () => {
    const { t, runId, preparation, attempt } = await activePreparation({
        work: 1,
        incidents: 2,
    });
    const first = attempt("first");
    const started = await t.mutation(internal.providerCalls.recordAttempt, {
        ...first,
        status: "started",
    });
    const receipt = await t.run((ctx) => ctx.db.get(started.providerCallId));
    if (preparation.deadlineAt === undefined)
        throw new Error("Missing preparation deadline");
    expect(receipt?.leaseExpiresAt).toBe(preparation.deadlineAt + 10000);
    expect(
        modelCallSettings({ model: "fixture/ordinary-model" }).generation
            .timeout,
    ).toBeUndefined();
    const failure = {
        ...first,
        status: "failed" as const,
        errorCode: "transport_unavailable",
        dispatchOutcome: "response_received" as const,
        httpStatus: 503,
    };
    await t.mutation(internal.providerCalls.recordAttempt, failure);
    await t.mutation(internal.providerCalls.recordAttempt, failure);
    const second = attempt("first", 2);
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...second,
        status: "started",
    });
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...second,
        status: "succeeded",
    });
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...second,
        status: "succeeded",
    });
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        sourcePreparationBudget: {
            work: 1,
            incidents: 1,
            reserved: 0,
            dispatches: 2,
        },
    });
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...attempt("next"),
            status: "started",
        }),
    ).rejects.toThrow("work_budget_exhausted");
});

test("a pending or unknown call retains capacity and cannot be replayed", async () => {
    const { t, runId, attempt } = await activePreparation({
        work: 1,
        incidents: 40,
    });
    const input = attempt("unknown");
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "started",
    });
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...attempt("other"),
            status: "started",
        }),
    ).rejects.toThrow("work_budget_exhausted");
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "failed",
        errorCode: "request_timeout",
        dispatchOutcome: "unknown",
    });
    expect(
        await t.mutation(internal.providerCalls.recordAttempt, {
            ...input,
            status: "started",
        }),
    ).toMatchObject({ shouldExecute: false });
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        sourcePreparationBudget: {
            work: 0,
            incidents: 0,
            reserved: 1,
            dispatches: 1,
        },
    });
});

test("two concurrent reservations cannot spend the same final unit", async () => {
    const { t, runId, attempt } = await activePreparation({
        work: 1,
        incidents: 40,
    });
    const results = await Promise.allSettled(
        ["left", "right"].map((label) =>
            t.mutation(internal.providerCalls.recordAttempt, {
                ...attempt(label),
                status: "started",
            }),
        ),
    );
    expect(
        results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
        results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        sourcePreparationBudget: { reserved: 1, dispatches: 1 },
    });
});

test("received invalid output exhausts only the technical allowance", async () => {
    const { t, runId, attempt } = await activePreparation({
        work: 120,
        incidents: 1,
    });
    const input = attempt("invalid");
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "started",
    });
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "failed",
        errorCode: "invalid_output",
        dispatchOutcome: "response_received",
        httpStatus: 200,
    });
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        sourcePreparationBudget: {
            work: 0,
            incidents: 1,
            reserved: 0,
            dispatches: 1,
        },
    });
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...attempt("other"),
            status: "started",
        }),
    ).rejects.toThrow("incident_budget_exhausted");
});

test("proved non-dispatch releases capacity and configuration is frozen per execution", async () => {
    const { t, runId, attempt } = await activePreparation({
        work: 1,
        incidents: 1,
    });
    const input = attempt("not-sent");
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "started",
    });
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "failed",
        errorCode: "missing_configuration",
        dispatchOutcome: "not_dispatched",
    });
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        sourcePreparationBudget: {
            work: 0,
            incidents: 0,
            reserved: 0,
            dispatches: 0,
        },
    });
    const other = attempt("other");
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...other,
        status: "started",
    });
    await t.mutation(internal.providerCalls.recordAttempt, {
        ...other,
        status: "succeeded",
    });
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...attempt("beyond-snapshot"),
            status: "started",
        }),
    ).rejects.toThrow("work_budget_exhausted");
});

test("retains rejected-output diagnostics without settling an incident twice", async () => {
    const { t, runId, attempt } = await activePreparation();
    const input = attempt("invalid-received");
    const started = await t.mutation(internal.providerCalls.recordAttempt, {
        ...input,
        status: "started",
    });
    const diagnostic = {
        reason: "reporting_period_invalid",
        output: "{}",
        originalBytes: 2,
        truncated: false,
    };
    const failed = {
        ...input,
        status: "failed" as const,
        errorCode: "invalid_output",
        retryable: true,
        dispatchOutcome: "response_received" as const,
        httpStatus: 200,
        diagnostic,
    };
    await t.mutation(internal.providerCalls.recordAttempt, failed);
    await t.mutation(internal.providerCalls.recordAttempt, failed);
    expect(
        await t.run((ctx) => ctx.db.get(started.providerCallId)),
    ).toMatchObject({ status: "failed", diagnostic });
    expect(
        (await t.run((ctx) => ctx.db.get(runId)))?.sourcePreparationBudget,
    ).toMatchObject({ work: 0, incidents: 1, reserved: 0, dispatches: 1 });
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            ...failed,
            diagnostic: { ...diagnostic, output: "x".repeat(65537) },
        }),
    ).rejects.toThrow("Invalid provider output diagnostic");
});

test("a budget refusal does not use up the normal retries", async () => {
    const { t, preparationId, preparation, attempt } =
        await activePreparation();
    const now = Date.now();
    const refused = {
        ...attempt("budget", 1),
        preparationId,
        status: "failed" as const,
        errorCode: SPENDING_LIMIT_REACHED,
        retryable: false,
        dispatchOutcome: "response_received" as const,
        httpStatus: 403,
        spendingLimit: {
            limit: "workspace" as const,
            limitUsd: 30,
            spentUsd: 30.02,
            resetsAt: Date.UTC(2027, 0, 4),
        },
        createdAt: now - 60_000,
        completedAt: now - 60_000,
    };
    const calls = await t.run(async ({ db }) => {
        await db.insert("providerCalls", refused);
        return db.query("providerCalls").collect();
    });
    expect(
        nextPreparationAttempt(
            calls,
            { ...preparation, executionGeneration: 3 },
            now,
        ),
    ).toEqual({ errorCode: SPENDING_LIMIT_REACHED });
    expect(
        nextPreparationAttempt(
            calls,
            { ...preparation, executionGeneration: 4 },
            now,
        ),
    ).toEqual({ attempt: 2 });
    const withTransient = await t.run(async ({ db }) => {
        await db.insert("providerCalls", {
            ...attempt("resumed", 2),
            preparationId,
            executionGeneration: 4,
            status: "failed",
            errorCode: "transport_unavailable",
            retryable: true,
            dispatchOutcome: "response_received",
            httpStatus: 503,
            createdAt: now - 30_000,
            completedAt: now - 30_000,
        });
        return db.query("providerCalls").collect();
    });
    expect(
        nextPreparationAttempt(
            withTransient,
            { ...preparation, executionGeneration: 4 },
            now,
        ),
    ).toEqual({ attempt: 3 });
    const withTerminal = await t.run(async ({ db }) => {
        await db.insert("providerCalls", {
            ...attempt("terminal", 3),
            preparationId,
            executionGeneration: 4,
            status: "failed",
            errorCode: "access_unavailable",
            retryable: false,
            dispatchOutcome: "response_received",
            httpStatus: 403,
            createdAt: now - 10_000,
            completedAt: now - 10_000,
        });
        return db.query("providerCalls").collect();
    });
    expect(
        nextPreparationAttempt(
            withTerminal,
            { ...preparation, executionGeneration: 5 },
            now,
        ),
    ).toEqual({ errorCode: "access_unavailable" });
});
