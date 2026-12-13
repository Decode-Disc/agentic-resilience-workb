import { internal } from "@convex/_generated/api";
import { readingTransports } from "@convex/domain/documentReadingPlan";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { nextPreparationAttempt } from "@convex/domain/sourcePreparationAuthority";
import { modelCallSettings } from "@convex/integrations/modelRouting";
import { afterEach, expect, test, vi } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

afterEach(() => vi.unstubAllEnvs());

async function activePreparation() {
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
            operation: "source_qualification",
            inputHash,
            operationKey: `${preparation.operationKey}:step:source_preparation:input:${inputHash}:attempt:${number}`,
            attempt: number,
        };
    };
    return { ...fixture, preparationId, preparation, attempt };
}

test("an explicit recovery can reserve a fourth lifetime attempt", async () => {
    const { t, preparationId, preparation, attempt } =
        await activePreparation();
    const input = attempt("recoverable", 4);
    await t.run(async (ctx) => {
        const { _id, _creationTime, ...previous } = preparation;
        const previousId = await ctx.db.insert(
            "sourceSelectionProposalRebuilds",
            {
                ...previous,
                operationKey: "previous-execution",
                status: "partial",
                createdAt: Date.now() - 30_000,
            },
        );
        await ctx.db.patch(preparationId, { resumesPreparationId: previousId });
        for (let number = 1; number <= 3; number++) {
            await ctx.db.insert("providerCalls", {
                ...attempt("recoverable", number),
                preparationId: previousId,
                status: "failed",
                errorCode: "transport_unavailable",
                dispatchOutcome: "response_received",
                httpStatus: 503,
                createdAt: Date.now() - 25_000,
                completedAt: Date.now() - 20_000,
            });
        }
    });
    expect(
        await t.query(internal.providerCalls.nextPreparationAttemptForInput, {
            preparationId,
            sourceId: input.sourceId,
            operation: input.operation,
            inputHash: input.inputHash,
            now: Date.now(),
        }),
    ).toMatchObject({ attempt: 4 });
    expect(
        await t.mutation(internal.providerCalls.recordAttempt, {
            ...input,
            status: "started",
        }),
    ).toMatchObject({ shouldExecute: true });
});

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
        "source_qualification",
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
        "source_qualification",
        "source_comparison",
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
    vi.stubEnv("SOURCE_PREPARATION_WORK_LIMIT", "1");
    vi.stubEnv("SOURCE_PREPARATION_INCIDENT_LIMIT", "2");
    const { t, runId, preparation, attempt } = await activePreparation();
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
    vi.stubEnv("SOURCE_PREPARATION_WORK_LIMIT", "1");
    const { t, runId, attempt } = await activePreparation();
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
    vi.stubEnv("SOURCE_PREPARATION_WORK_LIMIT", "1");
    const { t, runId, attempt } = await activePreparation();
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
    vi.stubEnv("SOURCE_PREPARATION_INCIDENT_LIMIT", "1");
    const { t, runId, attempt } = await activePreparation();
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
    vi.stubEnv("SOURCE_PREPARATION_WORK_LIMIT", "1");
    vi.stubEnv("SOURCE_PREPARATION_INCIDENT_LIMIT", "1");
    const { t, runId, attempt } = await activePreparation();
    vi.stubEnv("SOURCE_PREPARATION_WORK_LIMIT", "10");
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

test.each([
    "0",
    "-1",
    "1.2",
    "broken",
    "9007199254740992",
])("invalid limit %s prevents claiming an execution", async (value) => {
    vi.stubEnv("SOURCE_PREPARATION_WORK_LIMIT", value);
    await expect(activePreparation()).rejects.toThrow(
        "preparation_configuration_invalid",
    );
});

test("a clipped legacy history cannot create fresh allowance without a counter", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    await t.run(async (ctx) => {
        for (let index = 0; index < 122; index++) {
            const sent = index === 121;
            await ctx.db.insert("providerCalls", {
                runId,
                sourceId,
                service: "model",
                operation: "source_qualification",
                operationKey: `legacy:${index}`,
                inputHash: (sent ? "f" : "0").repeat(64),
                attempt: 1,
                status: sent ? "succeeded" : "failed",
                createdAt: 1,
                completedAt: 2,
                dispatchOutcome: sent ? "response_received" : "not_dispatched",
            });
        }
    });
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        sourcePreparationBudget: { reserved: 120, dispatches: 120 },
    });
    const preparation = await t.run((ctx) => ctx.db.get(preparationId));
    const inputHash = sha256Hex("new-input");
    await expect(
        t.mutation(internal.providerCalls.recordAttempt, {
            runId,
            sourceId,
            corpusRevisionId,
            preparationId,
            executionGeneration: 3,
            workflowVersion: 1,
            stepKey: "source_preparation",
            service: "model",
            operation: "source_qualification",
            inputHash,
            operationKey: `${preparation?.operationKey}:step:source_preparation:input:${inputHash}:attempt:1`,
            attempt: 1,
            status: "started",
        }),
    ).rejects.toThrow("work_budget_exhausted");
});

test("historical technical failures leave the productive allowance available", async () => {
    const { t, runId, sourceId, corpusRevisionId } =
        await seedSourcePreparation({ models: true });
    await t.run(async (ctx) => {
        for (let index = 0; index < 120; index++) {
            await ctx.db.insert("providerCalls", {
                runId,
                sourceId,
                service: "model",
                operation: "source_qualification",
                operationKey: `historical:${index}`,
                inputHash: sha256Hex(`historical:${index}`),
                attempt: 1,
                status: index < 100 ? "succeeded" : "failed",
                dispatchOutcome: "response_received",
                ...(index < 100
                    ? {}
                    : { httpStatus: 429, errorCode: "transport_unavailable" }),
                createdAt: 1,
                completedAt: 2,
            });
        }
        await ctx.db.patch(runId, { sourceQualificationAttemptCount: 120 });
    });
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    const preparation = await t.run((ctx) => ctx.db.get(preparationId));
    await t.mutation(internal.modelConfiguration.forPreparation, {
        preparationId,
        expectedGeneration: 3,
    });
    const inputHash = sha256Hex("unfinished-input");
    const result = await t.mutation(internal.providerCalls.recordAttempt, {
        runId,
        sourceId,
        corpusRevisionId,
        preparationId,
        executionGeneration: 3,
        workflowVersion: 1,
        stepKey: "source_preparation",
        service: "model",
        operation: "source_qualification",
        inputHash,
        operationKey: `${preparation?.operationKey}:step:source_preparation:input:${inputHash}:attempt:1`,
        attempt: 1,
        status: "started",
    });
    expect(result.shouldExecute).toBe(true);
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
        sourceQualificationAttemptCount: 121,
        sourcePreparationBudget: {
            work: 100,
            incidents: 20,
            reserved: 1,
            dispatches: 121,
        },
    });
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
