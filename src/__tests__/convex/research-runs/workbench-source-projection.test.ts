import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { expect, test } from "vitest";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";

test("source cards describe a public reference without exposing an internal intake key", async () => {
    const { t, runId, sourceId, userId } = await seedSourcePreparation();
    await t.run((ctx) => ctx.db.patch(sourceId, { origin: "analyst_url" }));
    const snapshot = await t
        .withIdentity({ subject: userId })
        .query(api.workbench.snapshot, { runId });
    expect(snapshot.sources[0]?.format).toBe("URL");
    expect(snapshot.sources[0]?.format).not.toContain("ANALYST_URL");
});

test("a retained committed capture takes priority over newer failed and orphaned attempts", async () => {
    const { seedInspectedEvidence } = await import(
        "@/__tests__/setup/source-preparation"
    );
    const { t, runId, userId, captureId } = await seedInspectedEvidence();
    await t.run(async (ctx) => {
        const retained = await ctx.db.get(captureId);
        if (!retained) throw new Error("Expected capture");
        const { _id, _creationTime, ...fields } = retained;
        for (const [i, status] of (
            ["unavailable", "orphaned"] as const
        ).entries())
            await ctx.db.insert("sourceCaptures", {
                ...fields,
                captureKey: `new-${status}`,
                status,
                mediaType: undefined,
                updatedAt: retained.updatedAt + i + 1,
            });
    });
    const result = await t
        .withIdentity({ subject: userId })
        .query(api.workbench.snapshot, { runId });
    expect(result.sources[0]).toMatchObject({
        state: "captured",
        format: "Text",
        unavailable: false,
    });
});

test("source cards give the publication date and offer passages only while the document library can show them", async () => {
    const { seedCapturedSources } = await import(
        "@/__tests__/setup/sources-mission"
    );
    const { t, runId, userId, preparationId, sourceId, captureId } =
        await seedCapturedSources();
    const card = async () =>
        (
            await t
                .withIdentity({ subject: userId })
                .query(api.workbench.snapshot, { runId })
        ).sources.find((source) => source.id === sourceId);
    await t.run((ctx) =>
        ctx.db.patch(sourceId, {
            dateEvidence: [
                {
                    kind: "publication",
                    value: "2026-05-07",
                    precision: "day",
                    origin: {
                        kind: "sec_field",
                        label: "filingDate",
                        raw: "2026-05-07",
                    },
                    captureId,
                },
            ],
        }),
    );
    expect(await card()).toMatchObject({
        state: "captured",
        passagesAvailable: true,
        publishedAt: Date.UTC(2026, 4, 7),
    });
    const mission = await t.run(async (ctx) => {
        const preparation = await ctx.db.get(preparationId);
        await ctx.db.patch(preparationId, { sourcesMission: undefined });
        return preparation?.sourcesMission;
    });
    expect(await card()).toMatchObject({ passagesAvailable: false });
    await t.run(async (ctx) => {
        await ctx.db.patch(preparationId, { sourcesMission: mission });
        // A saved document that no agent has searched or read yet.
        for (const table of [
            "sourceSearchCaptures",
            "sourceSearchPassages",
        ] as const)
            for (const row of await ctx.db.query(table).collect())
                await ctx.db.delete(row._id);
    });
    expect(await card()).toMatchObject({
        state: "captured",
        passagesAvailable: false,
    });
    const reader = await t
        .withIdentity({ subject: userId })
        .query(api.sourcesWorkspace.getSource, { runId, sourceId });
    expect(reader?.excerpts).toBe("none");
});

test("each engaged Source preparation step names the document it works on, and only while it works", async () => {
    const { seedCapturedSources } = await import(
        "@/__tests__/setup/sources-mission"
    );
    const f = await seedCapturedSources();
    const openedUrl = "https://example.test/opened";
    const { openedId, steps } = await f.t.run(async (ctx) => {
        const capture = await ctx.db.get(f.captureId);
        const source = await ctx.db.get(f.sourceId);
        if (!capture?.contentHash || !source)
            throw new Error("Expected a captured source");
        const { _id, _creationTime, ...fields } = source;
        const openedId = await ctx.db.insert("sources", {
            ...fields,
            canonicalUrl: openedUrl,
        });
        const scope = {
            kind: "sources" as const,
            preparationId: f.preparationId,
            needListRevision: 1,
        };
        const captured = {
            kind: "documentary_v1" as const,
            scope,
            target: {
                kind: "capture" as const,
                sourceId: f.sourceId,
                captureId: f.captureId,
                contentHash: capture.contentHash,
            },
        };
        const acquisition = (canonicalUrl: string) => ({
            kind: "documentary_v1" as const,
            scope,
            target: {
                kind: "acquisition" as const,
                canonicalUrl,
                requestInputHash: "hash",
            },
        });
        const check = {
            kind: "submit_documentary_qualification" as const,
            sourceId: f.sourceId,
            captureId: f.captureId,
            expectedTaskId: null,
            changes: [],
        };
        const open = { kind: "acquire_document" as const, reference: "result" };
        const read = { kind: "read_in_context" as const, reference: "passage" };
        const jobId = await ctx.scheduler.runAfter(
            3_600_000,
            internal.execution.operations.wakeStructuredExecution,
            {
                requestId: f.readRequestId,
                expectedGeneration: 4,
                epoch: 1,
            },
        );
        const epoch = { epoch: 2, dispatchGeneration: 4, jobId };
        const running = {
            ...epoch,
            phase: "running" as const,
            startedAt: 9_000,
            platformDeadlineAt: 10_000,
        };
        const add = (
            name: string,
            request: Pick<
                Doc<"agentOperationRequests">,
                | "input"
                | "status"
                | "pin"
                | "completedAt"
                | "scheduledExecution"
            >,
        ) =>
            ctx.db.insert("agentOperationRequests", {
                protocolVersion: 3,
                runId: f.runId,
                missionId: f.missionId,
                actor: "agent",
                cause: "fixture",
                logicalKey: name,
                expectedGeneration: 4,
                operationVersion: 1,
                createdAt: 1_000,
                ...request,
            });
        const steps = {
            checking: await add("checking", {
                input: check,
                status: "waiting",
                scheduledExecution: running,
            }),
            rechecking: await add("rechecking", {
                input: {
                    kind: "request_documentary_check",
                    sourceId: f.sourceId,
                    proposition: "The product coordinates claims.",
                    needId: "common-context",
                    evidence: [],
                },
                status: "waiting",
                scheduledExecution: running,
            }),
            held: await add("held", { input: check, status: "pending" }),
            queued: await add("queued", {
                input: check,
                status: "waiting",
                scheduledExecution: { ...epoch, phase: "queued" },
            }),
            unconfirmed: await add("unconfirmed", {
                input: check,
                status: "unknown",
            }),
            opening: await add("opening", {
                input: open,
                status: "running",
                pin: acquisition(openedUrl),
            }),
            openingUnlisted: await add("openingUnlisted", {
                input: open,
                status: "running",
                pin: acquisition("https://example.test/not-listed"),
            }),
            reading: await add("reading", {
                input: read,
                status: "running",
                pin: captured,
            }),
            searching: await add("searching", {
                input: {
                    kind: "search_available_material",
                    reference: "capture",
                    query: "claims",
                },
                status: "running",
                pin: captured,
            }),
            finding: await add("finding", {
                input: {
                    kind: "discover_sources_for_need",
                    needId: "common-context",
                    query: "claims workflow",
                },
                status: "running",
            }),
            read: await add("read", {
                input: read,
                status: "completed",
                completedAt: 5_000,
                pin: captured,
            }),
        };
        // An earlier attempt and the read's own call: only the read has no recorded start of its own.
        for (const [operationRequestId, createdAt] of [
            [steps.checking, 2_000],
            [steps.reading, 3_000],
        ] as const)
            await ctx.db.insert("providerCalls", {
                runId: f.runId,
                missionId: f.missionId,
                operationRequestId,
                service: "model",
                operation: "fixture",
                operationKey: `call:${createdAt}`,
                status: "started",
                attempt: 1,
                createdAt,
            });
        return { openedId, steps };
    });
    const snapshot = await f.t
        .withIdentity({ subject: f.userId })
        .query(api.workbench.snapshot, { runId: f.runId });
    const shown = (id: Id<"agentOperationRequests">) => {
        const operation = snapshot.sourcesWork?.operations.find(
            (candidate) => candidate.id === id,
        );
        if (!operation) throw new Error("Expected the step");
        return operation;
    };
    // Created long before, attempted once already: the time is that of the attempt under way.
    for (const id of [steps.checking, steps.rechecking])
        expect(shown(id).documentStep).toEqual({
            sourceId: f.sourceId,
            step: "checking",
            startedAt: 9_000,
        });
    expect(shown(steps.opening).documentStep).toMatchObject({
        sourceId: openedId,
        step: "opening",
        startedAt: 1_000,
    });
    expect(shown(steps.reading).documentStep).toEqual({
        sourceId: f.sourceId,
        step: "reading",
        startedAt: 3_000,
    });
    expect(shown(steps.searching).documentStep).toMatchObject({
        sourceId: f.sourceId,
        step: "reading",
    });
    expect(shown(steps.finding)).toMatchObject({ needId: "common-context" });
    for (const id of [
        steps.held,
        steps.queued,
        steps.unconfirmed,
        steps.openingUnlisted,
        steps.read,
    ])
        expect(shown(id).documentStep).toBeUndefined();
    expect(shown(steps.read).completedAt).toBe(5_000);
    // The conversation tells steps apart by these fields; a read keeps its wording there.
    expect(shown(steps.reading).sourceId).toBeUndefined();
    expect(shown(steps.reading).subject).toBeUndefined();
});
