import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { afterEach, expect, test, vi } from "vitest";
import { beginFixtureInvocation } from "@/__tests__/setup/pi-mission";
import {
    seedCapturedSources,
    startSourcesOperation,
} from "@/__tests__/setup/sources-mission";

afterEach(() => vi.useRealTimers());

test("acquisitions of one mission start one at a time, and deferred ones leave the allowance untouched", async () => {
    const f = await seedCapturedSources();
    const requests: Id<"agentOperationRequests">[] = [];
    for (let i = 0; i < 3; i++) {
        const sourceId = await f.t.run((ctx) =>
            ctx.db.insert("sources", {
                dateEvidence: [],
                runId: f.runId,
                canonicalUrl: `https://example.com/concurrent-${i}`,
                title: `Candidate ${i}`,
                origin: "exa",
                category: "research_lead",
                createdAt: 1,
            }),
        );
        requests.push(
            await f.t.mutation(internal.execution.operations.enqueue, {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause: `acquire-${i}`,
                input: {
                    kind: "acquire_document",
                    reference: documentaryReference({
                        issuer: "source",
                        sourceId,
                    }),
                },
            }),
        );
    }
    const [first, second, third] = requests as [
        Id<"agentOperationRequests">,
        Id<"agentOperationRequests">,
        Id<"agentOperationRequests">,
    ];
    const start = (requestId: Id<"agentOperationRequests">) =>
        startSourcesOperation(f.t, { requestId, expectedGeneration: 4 });
    const deferred = {
        kind: "outcome",
        outcome: { kind: "unavailable", code: "operation_in_progress" },
    };
    const statuses = () =>
        f.t.run(async (ctx) =>
            Promise.all(
                requests.map(async (id) => (await ctx.db.get(id))?.status),
            ),
        );
    const consumed = async () => {
        const mission = (await f.t.run((ctx) => ctx.db.get(f.preparationId)))
            ?.sourcesMission;
        return { acquisitions: mission?.acquisitions, work: mission?.work };
    };
    const before = await consumed();

    expect(await start(first)).toMatchObject({
        kind: "outcome",
        outcome: { kind: "waiting" },
    });
    expect(await start(second)).toMatchObject(deferred);
    expect(await start(third)).toMatchObject(deferred);
    expect(await statuses()).toEqual(["waiting", "pending", "pending"]);
    expect(await consumed()).toEqual(before);

    await f.t.mutation(internal.execution.operations.recordResult, {
        requestId: first,
        expectedGeneration: 4,
        epoch: 1,
        outcome: { kind: "unavailable", code: "capture_unavailable" },
    });
    expect(await start(second)).toMatchObject({
        kind: "outcome",
        outcome: { kind: "waiting" },
    });
    expect(await start(third)).toMatchObject(deferred);
    expect(await statuses()).toEqual(["completed", "waiting", "pending"]);
});

test("a framed research pause is applied before admitting Sources' next operation", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const frameId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Fixed workflow", questions: [] },
            requestKey: "fixed",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            fixedFramingRevisionId: frameId,
        });
    });
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.researchControl.pause, {
            runId: f.runId,
            expectedGeneration: 4,
        });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "next-query",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "interoperability",
            },
        },
    );
    const claim = await startSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(claim).toMatchObject({
        kind: "outcome",
        outcome: { kind: "unavailable", code: "research_paused" },
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "paused",
        pauseReason: "analyst",
        researchPauseRequested: false,
    });
    expect(await f.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        status: "pending",
    });
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .take(1),
        ),
    ).toEqual([]);
    const paused = await f.t.run((ctx) => ctx.db.get(f.runId));
    if (!paused) throw new Error("Missing paused dossier");
    const generation = await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.researchControl.resume, {
            runId: f.runId,
            expectedGeneration: paused.executionGeneration,
        });
    await f.t.mutation(internal.execution.missions.resume, {
        missionId: f.missionId,
        expectedGeneration: generation,
    });
    await f.t.mutation(internal.execution.piControl.rebind, {
        missionId: f.missionId,
        expectedGeneration: generation,
        stage: 0,
        cursor: null,
    });
    expect(
        await startSourcesOperation(f.t, {
            requestId,
            expectedGeneration: generation,
        }),
    ).toMatchObject({ kind: "outcome", outcome: { kind: "waiting" } });
    const reserved = await f.t.mutation(internal.sourcesMission.reserve, {
        epoch: 1,
        requestId,
        expectedGeneration: generation,
    });
    expect(reserved.input).toMatchObject({
        kind: "discover_sources_for_need",
        query: "interoperability",
    });
});

test("a pending analyst pause also blocks the next research model invocation", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const frameId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Fixed workflow", questions: [] },
            requestKey: "fixed",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            fixedFramingRevisionId: frameId,
        });
    });
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.researchControl.pause, {
            runId: f.runId,
            expectedGeneration: 4,
        });
    expect(
        await beginFixtureInvocation(f.t, {
            missionId: f.missionId,
            expectedGeneration: 4,
            taskKey: "after-pause",
            provenance: "simulation",
        }),
    ).toEqual({ kind: "blocked", code: "research_paused" });
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "paused",
        pauseReason: "analyst",
    });
});

test("a requested pause refuses new native research dispatch while an engaged operation drains", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    await f.t.run(async (ctx) => {
        const frameId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Fixed workflow", questions: [] },
            requestKey: "fixed",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            fixedFramingRevisionId: frameId,
        });
    });
    const enqueue = (query: string) =>
        f.t.mutation(internal.execution.operations.enqueueNative, {
            runId: f.runId,
            expectedGeneration: 4,
            cause: query,
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query,
            },
        });
    const engagedId = await enqueue("engaged-search");
    const nextId = await enqueue("next-search");
    expect(
        await startSourcesOperation(f.t, {
            requestId: engagedId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "outcome", outcome: { kind: "waiting" } });
    await f.t.mutation(internal.execution.piStore.claim, {
        missionId: f.missionId,
        expectedGeneration: 4,
        writer: "pause-writer",
    });
    await f.t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.researchControl.pause, {
            runId: f.runId,
            expectedGeneration: 4,
        });
    expect(
        await startSourcesOperation(f.t, {
            requestId: nextId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({
        kind: "outcome",
        outcome: { kind: "unavailable", code: "research_paused" },
    });
    expect(await f.t.run((ctx) => ctx.db.get(nextId))).toMatchObject({
        status: "pending",
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "running",
        researchPauseRequested: true,
        executionGeneration: 4,
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.missionId, { piActiveWriter: "pause-writer" }),
    );
    await f.t.mutation(internal.execution.piControl.closeWorker, {
        missionId: f.missionId,
        expectedGeneration: 4,
        writer: "pause-writer",
        error: "research_paused",
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "waiting",
    });
    await f.t.mutation(internal.execution.operations.recordResult, {
        requestId: engagedId,
        expectedGeneration: 4,
        epoch: 1,
        outcome: { kind: "unavailable", code: "missing_configuration" },
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.runId))).toMatchObject({
        executionStatus: "paused",
        researchPauseRequested: false,
        executionGeneration: 5,
    });
});
