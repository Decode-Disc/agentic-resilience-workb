import { readingStepIdentity } from "@convex/domain/documentReadingPlan";
import "@/__tests__/setup/public-dns";
import { createHash } from "node:crypto";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import { buildMissionContext } from "@convex/execution/context";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { importRetainedDocument } from "@convex/sourceCaptureActions";
import { type FunctionArgs, getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import { insertRetainedPublicRead } from "@/__tests__/setup/framing-date-capture";
import { secFiling } from "@/__tests__/setup/framing-publisher";
import {
    claimFixtureOperation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import {
    rejectFixtureSource,
    seedCapturedSources,
    sourcesTestEnvelope,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import { seedWorkbench } from "@/__tests__/setup/workbench";

const registeredImport =
    importRetainedDocument as typeof importRetainedDocument & {
        _handler(
            ctx: ActionCtx,
            args: FunctionArgs<
                typeof internal.sourceCaptureActions.importRetainedDocument
            >,
        ): Promise<unknown>;
    };

vi.mock(import("@convex/sourceActions"), async (importOriginal) => ({
    ...(await importOriginal()),
    requestPinnedPublicSource: vi.fn(),
}));

restoreTestGlobalsAfterEach();

async function seedHistoricalRead(
    transactionLimits = false,
    prefix = "",
    legacyPublishedAt?: string,
    url = "https://example.com/historical-publication",
) {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Check a retained publication.",
        undefined,
        currentVersions.workbench_v1,
        "balanced",
        transactionLimits,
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

    const text =
        prefix +
        "  The insurer kept review rights. 🚗\n\nCaptured before Start.  ";
    const contentHash = createHash("sha256").update(text).digest("hex");
    const historical = await t.run(async (ctx) => {
        const run = await ctx.db.get(runId);
        const message = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", active.turnId))
            .first();
        assert(run?.currentFramingRevisionId && message);
        return insertRetainedPublicRead(ctx, {
            runId,
            missionId: active.missionId,
            messageId: message._id,
            framingRevisionId: run.currentFramingRevisionId,
            url,
            text,
            legacyPublishedAt,
        });
    });
    assert(historical);
    const fetch = vi.fn(() => {
        throw new Error("Document import must use retained bytes");
    });
    vi.stubGlobal("fetch", fetch);
    const context = await t.run((ctx) =>
        buildMissionContext(ctx, active.missionId, 1),
    );
    assert(context.kind === "ready");
    const materials = JSON.parse(context.inputJson).domain.availableMaterials;
    expect(materials).toEqual([
        expect.objectContaining({
            canonicalUrl: url,
            contentHash,
            readingReferences: [
                expect.objectContaining({ reference: expect.any(String) }),
            ],
        }),
    ]);
    const reference = materials[0].readingReferences[0].reference;
    return {
        t,
        client,
        runId,
        active,
        historical,
        reference,
        fetch,
        text,
        contentHash,
        url,
    };
}

test("a retained source rejected after pinning refuses re-dispatch as source_not_approved", async () => {
    const f = await seedCapturedSources();
    const { t } = f;
    const historical = await t.run(async (ctx) => {
        const framingRevisionId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Retained source check", questions: [] },
            requestKey: "retained-root-fixture",
            contentHash: "retained-root-fixture",
            origin: "initial",
            createdAt: 1,
        });
        const conversationId = await ctx.db.insert("agentConversations", {
            runId: f.runId,
            queuedCount: 0,
            createdAt: 1,
        });
        const messageId = await ctx.db.insert("agentMessageDeliveries", {
            runId: f.runId,
            conversationId,
            requestKey: "retained-root-message",
            contentHash: "retained-root-message",
            role: "user",
            delivery: "queue",
            status: "processed",
            createdAt: 1,
        });
        return insertRetainedPublicRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            messageId,
            framingRevisionId,
            url: "https://example.com/retained-rejected-source",
            text: "The insurer kept review rights for retained sources.\n\nCaptured before Start.",
        });
    });
    assert(historical);
    const fetch = vi.fn(() => {
        throw new Error("Retained import must use retained bytes");
    });
    vi.stubGlobal("fetch", fetch);
    const reference = documentaryReference({
        issuer: "retained_document",
        rootOperationId: historical._id,
    });
    const importRequestId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "import-retained-rejected-source",
            input: { kind: "read_in_context", reference },
        },
    );
    const retainedImport = await dispatchFixtureOperation(t, {
        requestId: importRequestId,
        expectedGeneration: 4,
    });
    expect(retainedImport).toMatchObject({ kind: "success" });
    const capture = await t.run(async (ctx) =>
        (await ctx.db.query("sourceCaptures").collect()).find(
            (candidate) =>
                candidate.retainedImport?.rootOperationId === historical._id,
        ),
    );
    assert(capture, "retained import capture");
    const searchRequestId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "search-retained-rejected-source",
            input: {
                kind: "search_available_material",
                reference,
                query: "review rights",
            },
        },
    );
    expect(await t.run((ctx) => ctx.db.get(searchRequestId))).toMatchObject({
        status: "pending",
        pin: {
            kind: "documentary_v1",
            target: {
                kind: "retained_document",
                rootOperationId: historical._id,
            },
        },
    });
    await rejectFixtureSource(
        {
            t,
            runId: f.runId,
            corpusRevisionId: capture.corpusRevisionId,
            sourceId: capture.sourceId,
        },
        "reject-retained-source",
    );
    expect(
        await dispatchFixtureOperation(t, {
            requestId: searchRequestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "source_not_approved" });
    expect(await t.run((ctx) => ctx.db.get(searchRequestId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "source_not_approved" },
    });
    expect(
        await dispatchFixtureOperation(t, {
            requestId: importRequestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "refused", code: "source_not_approved" });
    const retainedImportRow = await t.run((ctx) => ctx.db.get(importRequestId));
    expect(retainedImportRow?.outcome).toEqual(retainedImport);
    expect(retainedImportRow?.adoptionRefusalCode).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
});

test("a retained source rejected after pinning refuses a workbench re-dispatch as source_not_approved", async () => {
    const f = await seedCapturedSources();
    const { t } = f;
    const historical = await t.run(async (ctx) => {
        const framingRevisionId = await ctx.db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Retained source check", questions: [] },
            requestKey: "retained-workbench-root-fixture",
            contentHash: "retained-workbench-root-fixture",
            origin: "initial",
            createdAt: 1,
        });
        const conversationId = await ctx.db.insert("agentConversations", {
            runId: f.runId,
            definitionId: "workbench_v1",
            definitionVersion: currentVersions.workbench_v1,
            queuedCount: 0,
            createdAt: 1,
        });
        const messageId = await ctx.db.insert("agentMessageDeliveries", {
            runId: f.runId,
            conversationId,
            requestKey: "retained-workbench-root-message",
            contentHash: "retained-workbench-root-message",
            role: "user",
            delivery: "queue",
            status: "processed",
            createdAt: 1,
        });
        return insertRetainedPublicRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            messageId,
            framingRevisionId,
            url: "https://example.com/retained-rejected-workbench-source",
            text: "The insurer kept review rights for retained sources.\n\nCaptured before Start.",
        });
    });
    assert(historical);
    const importRequestId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "import-retained-rejected-workbench-source",
            input: {
                kind: "read_in_context",
                reference: documentaryReference({
                    issuer: "retained_document",
                    rootOperationId: historical._id,
                }),
            },
        },
    );
    expect(
        await dispatchFixtureOperation(t, {
            requestId: importRequestId,
            expectedGeneration: 4,
        }),
    ).toMatchObject({ kind: "success" });
    const capture = await t.run(async (ctx) =>
        (await ctx.db.query("sourceCaptures").collect()).find(
            (candidate) =>
                candidate.retainedImport?.rootOperationId === historical._id,
        ),
    );
    assert(capture, "retained import capture");
    await t.run(async (ctx) => {
        await ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
        });
    });
    await t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "explain-retained-rejected-source",
            text: "Explain the retained material without acquiring other documents.",
            delivery: "queue",
        });
    const turnId = await t.mutation(
        internal.execution.conversations.claimTurn,
        { runId: f.runId, single: true },
    );
    assert(turnId);
    const workbenchId = await t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        conversationTurnId: turnId,
        expectedGeneration: 1,
        requestKey: "explain-retained-rejected-source",
    });
    const turn = await t.run(async (ctx) => {
        const message = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", turnId))
            .first();
        const claimed = await ctx.db.get(turnId);
        assert(message && claimed);
        return { message, claimed };
    });
    const wbSearchId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: workbenchId,
        expectedGeneration: 1,
        cause: "search-retained-rejected-workbench-source",
        input: {
            kind: "search_available_material",
            reference: documentaryReference({
                issuer: "retained_document",
                rootOperationId: historical._id,
                conversationCause: {
                    messageId: turn.message._id,
                    instructionVersion: turn.claimed.instructionVersion,
                },
            }),
            query: "review rights",
        },
    });
    await rejectFixtureSource(
        {
            t,
            runId: f.runId,
            corpusRevisionId: capture.corpusRevisionId,
            sourceId: capture.sourceId,
        },
        "reject-retained-workbench-source",
    );
    expect(
        await dispatchFixtureOperation(t, {
            requestId: wbSearchId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "source_not_approved" });
});

test.each([
    {
        label: "reading_direct",
        identity: (requestId: Id<"agentOperationRequests">) =>
            readingStepIdentity({ requestId }, "reading_direct"),
    },
    {
        label: "reading_exa_fallback",
        identity: (requestId: Id<"agentOperationRequests">) =>
            readingStepIdentity({ requestId }, "reading_exa_fallback"),
    },
    {
        // Earlier single Exa reads shared the batch ledger identity.
        label: "an earlier single Exa read",
        identity: (requestId: Id<"agentOperationRequests">) => ({
            service: "exa" as const,
            operation: "framing_context_read",
            stepKey: "framing_context_read",
            operationKey: `workbench:${requestId}:framing_context_read`,
        }),
    },
])("a retained import preserves retrieval time from $label", async ({
    identity,
}) => {
    const { t, active, historical, reference, fetch } =
        await seedHistoricalRead();
    const retrievedAt = Date.UTC(2026, 10, 17);
    await t.run(({ db }) =>
        db.insert("providerCalls", {
            runId: historical.runId,
            missionId: active.missionId,
            operationRequestId: historical._id,
            ...identity(historical._id),
            attempt: 1,
            status: "succeeded",
            dispatchOutcome: "response_received",
            createdAt: retrievedAt - 100,
            completedAt: retrievedAt,
        }),
    );
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "import-retained-reading-time",
        input: { kind: "read_in_context", reference },
    });
    const outcome = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).retrievedAt).toBe(retrievedAt);
    expect(fetch).not.toHaveBeenCalled();
});

test.each([
    { completeness: "partial" as const, kept: "reading_direct" as const },
    { completeness: "unknown" as const, kept: "reading_exa_fallback" as const },
])("a retained import attributes a text read twice to the reader that produced it ($completeness)", async ({
    completeness,
    kept,
}) => {
    const { t, active, historical, reference } = await seedHistoricalRead();
    const directAt = Date.UTC(2026, 10, 17);
    const exaAt = directAt + 1000;
    await t.run(async ({ db }) => {
        const request = await db.get(historical._id);
        assert(request?.outcome?.kind === "success");
        const value = JSON.parse(request.outcome.valueJson);
        value.document.acquisitionCompleteness = completeness;
        await db.patch(historical._id, {
            outcome: {
                ...request.outcome,
                valueJson: JSON.stringify(value),
            },
        });
        for (const [step, completedAt, textCut] of [
            ["reading_direct", directAt, true],
            ["reading_exa_fallback", exaAt, undefined],
        ] as const)
            await db.insert("providerCalls", {
                runId: historical.runId,
                missionId: active.missionId,
                operationRequestId: historical._id,
                ...readingStepIdentity({ requestId: historical._id }, step),
                attempt: 1,
                status: "succeeded",
                dispatchOutcome: "response_received",
                ...(textCut === undefined ? {} : { textCut }),
                createdAt: completedAt - 100,
                completedAt,
            });
    });
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "import-retained-reading-attribution",
        input: { kind: "read_in_context", reference },
    });

    const outcome = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });

    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).retrievedAt).toBe(
        kept === "reading_direct" ? directAt : exaAt,
    );
});

test("imports adopted historical public text once without changing its bytes or provenance", async () => {
    const { t, active, historical, reference, fetch, text, contentHash, url } =
        await seedHistoricalRead();
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "import-retained-publication",
        input: { kind: "read_in_context", reference },
    });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        pin: {
            target: {
                kind: "retained_document",
                rootOperationId: historical._id,
                contentHash,
            },
        },
    });
    expect(
        await t.run((ctx) => ctx.db.query("sourceCaptures").first()),
    ).toBeNull();
    const result = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: url,
        contentHash,
        text,
        retrievedAt: null,
        range: { startOffset: 0, endOffset: text.length },
        representationCompleteness: "unknown",
        document: {
            dates: { publication: { status: "conflict" } },
            publishedAt: null,
        },
    });
    const capture = await t.run((ctx) =>
        ctx.db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const source = await t.run((ctx) => ctx.db.get(capture.sourceId));
    expect(source?.dateEvidence).toEqual(
        ["2024-04-01", "2024-04-03"].map((value) => ({
            kind: "publication",
            precision: "day",
            value,
            origin: { kind: "metadata", label: "publication", raw: value },
        })),
    );

    const storageId = capture.storageId;
    expect(
        await t.run(
            async (ctx) => (await ctx.storage.get(storageId))?.text() ?? null,
        ),
    ).toBe(text);
    expect(await t.run((ctx) => ctx.db.get(historical._id))).toEqual(
        historical,
    );
    expect(fetch).not.toHaveBeenCalled();
});

test.each([
    [
        "a publisher page",
        "https://example.com/historical-publication",
        "analyst_url",
        "public_context",
    ],
    ["an SEC filing", secFiling, "sec", "analyst_supplied"],
] as const)("importing a supplied framing read of %s keeps analyst provenance", async (_kind, url, origin, category) => {
    const { t, active, reference } = await seedHistoricalRead(
        false,
        "",
        undefined,
        url,
    );
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "import-supplied-read",
        input: { kind: "read_in_context", reference },
    });
    const result = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });
    assert(result.kind === "success", JSON.stringify(result));
    const capture = await t.run((ctx) =>
        ctx.db.query("sourceCaptures").unique(),
    );
    assert(capture);
    expect(await t.run((ctx) => ctx.db.get(capture.sourceId))).toMatchObject({
        canonicalUrl: url,
        origin,
        category,
    });
});

test("protects an active historical attachment and resumes it after its first worker stops", async () => {
    const { t, active, reference, fetch, text } = await seedHistoricalRead();
    const scope = { missionId: active.missionId, expectedGeneration: 1 };
    const first = {
        expectedGeneration: 1,
        requestId: await t.mutation(internal.execution.operations.enqueue, {
            ...scope,
            cause: "import-then-interrupt",
            input: { kind: "read_in_context", reference },
        }),
    };
    const second = {
        expectedGeneration: 1,
        requestId: await t.mutation(internal.execution.operations.enqueue, {
            ...scope,
            cause: "competing-import",
            input: {
                kind: "search_available_material",
                reference,
                query: "review rights",
            },
        }),
    };
    expect(await claimFixtureOperation(t, first)).toMatchObject({
        kind: "execute",
    });
    const reserved = await t.mutation(
        internal.sourceCaptures.reserveRetainedImport,
        first,
    );
    assert(reserved.status === "claimed" && reserved.capture.retainedImport);
    expect(
        await t.mutation(internal.sourceCaptures.reserveRetainedImport, first),
    ).toEqual({
        status: "unavailable",
        reason: "documentary_import_in_progress",
    });
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now - 7 * 24 * 60 * 60 * 1000);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])));
    const owner = {
        captureId: reserved.capture._id,
        operationRequestId: first.requestId,
        attemptRevision: reserved.capture.retainedImport.attemptRevision,
    };
    await t.mutation(internal.sourceCaptures.attachStorage, {
        ...owner,
        storageId,
    });
    vi.setSystemTime(now);
    await t.mutation(internal.evidenceArtifacts.reconcileArtifactStorage, {});
    expect(await t.run((ctx) => ctx.db.get(owner.captureId))).toMatchObject({
        status: "uploaded",
        storageId,
    });
    expect(await t.run((ctx) => ctx.db.system.get(storageId))).not.toBeNull();
    await t.mutation(internal.execution.operations.recordResult, {
        ...first,
        outcome: { kind: "unavailable", code: "operation_outcome_unknown" },
    });
    const claim = await claimFixtureOperation(t, second);
    assert(claim.kind === "execute", JSON.stringify(claim));
    let lost = false;
    const resumed = await t.action((ctx) =>
        registeredImport._handler(
            {
                ...ctx,
                async runMutation(reference, ...parameters) {
                    const result = await ctx.runMutation(
                        reference,
                        ...parameters,
                    );
                    if (
                        getFunctionName(reference) === "sourceCaptures:finalize"
                    ) {
                        lost = true;
                        throw new Error("Import commit acknowledgement lost");
                    }
                    return result;
                },
            },
            second,
        ),
    );
    expect(lost).toBe(true);
    expect(resumed).toEqual({ status: "ready", captureId: owner.captureId });
    await expect(
        t.mutation(internal.sourceCaptures.attachStorage, {
            ...owner,
            storageId,
        }),
    ).rejects.toThrow("capture_missing");
    expect(
        await t.action(
            internal.sourceCaptureActions.importRetainedDocument,
            second,
        ),
    ).toEqual(resumed);
    expect(await t.run((ctx) => ctx.db.get(owner.captureId))).toMatchObject({
        status: "committed",
        storageId,
        retainedImport: { attemptRevision: 2 },
    });
    const committed = await t.run((ctx) => ctx.db.get(owner.captureId));
    assert(committed);
    const source = await t.run((ctx) => ctx.db.get(committed.sourceId));
    expect(source?.dateEvidence).toEqual(
        ["2024-04-01", "2024-04-03"].map((value) => ({
            kind: "publication",
            precision: "day",
            value,
            origin: { kind: "metadata", label: "publication", raw: value },
        })),
    );
    expect(fetch).not.toHaveBeenCalled();
});

test("an upload interrupted before attachment reclaims the blob and retries the same import", async () => {
    const { t, active, reference, fetch, text, contentHash } =
        await seedHistoricalRead();
    const first = {
        requestId: await t.mutation(internal.execution.operations.enqueue, {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "import-interrupted-before-attachment",
            input: { kind: "read_in_context", reference },
        }),
        expectedGeneration: 1,
    };
    expect(await claimFixtureOperation(t, first)).toMatchObject({
        kind: "execute",
    });
    let abandoned:
        | FunctionArgs<
              typeof internal.sourceCaptures.attachStorage
          >["storageId"]
        | undefined;
    await expect(
        t.action((ctx) =>
            registeredImport._handler(
                {
                    ...ctx,
                    async runMutation(reference, ...parameters) {
                        if (
                            getFunctionName(reference) ===
                            "sourceCaptures:attachStorage"
                        ) {
                            const args = parameters[0] as FunctionArgs<
                                typeof internal.sourceCaptures.attachStorage
                            >;
                            abandoned = args.storageId;
                            throw new Error(
                                "Controlled attachment interruption",
                            );
                        }
                        return ctx.runMutation(reference, ...parameters);
                    },
                },
                first,
            ),
        ),
    ).rejects.toThrow("Controlled attachment interruption");
    assert(abandoned);
    const storageId = abandoned;
    expect(await t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
    const initial = await t.run((ctx) =>
        ctx.db.query("sourceCaptures").unique(),
    );
    expect(initial).toMatchObject({ status: "unavailable", contentHash });
    expect(initial?.storageId).toBeUndefined();
    assert(initial);
    expect(await t.run((ctx) => ctx.db.get(initial.sourceId))).toMatchObject({
        dateEvidence: [],
    });
    await t.mutation(internal.execution.operations.recordResult, {
        ...first,
        outcome: { kind: "unavailable", code: "operation_outcome_unknown" },
    });
    const remaining = {
        requestId: await t.mutation(internal.execution.operations.enqueue, {
            missionId: active.missionId,
            expectedGeneration: 1,
            cause: "import-after-interrupted-attachment",
            input: {
                kind: "search_available_material",
                reference,
                query: "insurer review rights",
            },
        }),
        expectedGeneration: 1,
    };
    const result = await dispatchFixtureOperation(t, remaining);
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        captureId: initial?._id,
        contentHash,
        passages: [
            expect.objectContaining({
                exactQuote: expect.stringContaining(
                    "The insurer kept review rights.",
                ),
            }),
        ],
    });
    const recovered = await t.run((ctx) =>
        ctx.db.query("sourceCaptures").unique(),
    );
    expect(recovered).toMatchObject({
        _id: initial?._id,
        status: "committed",
        retainedImport: { attemptRevision: 2 },
    });
    const recoveredStorage = recovered?.storageId;
    assert(recoveredStorage);
    expect(
        await t.run(async (ctx) =>
            (await ctx.storage.get(recoveredStorage))?.text(),
        ),
    ).toBe(text);
    expect(fetch).not.toHaveBeenCalled();
});

test.each([
    ["missing", "retained_text_invalid"],
    ["incomplete", "retained_text_incomplete"],
] as const)("%s historical text leaves Workbench usable with an explicit unavailable document", async (failure, reason) => {
    const { t, active, historical, reference, fetch, url } =
        await seedHistoricalRead();
    await t.run(async (ctx) => {
        const retained = await ctx.db
            .query("retainedTexts")
            .withIndex("by_key", (q) =>
                q.eq("key", `operation:${historical._id}:observation`),
            )
            .unique();
        assert(retained);
        if (failure === "missing") await ctx.db.delete(retained._id);
        else await ctx.db.patch(retained._id, { received: 0 });
    });
    const context = await t.run((ctx) =>
        buildMissionContext(ctx, active.missionId, 1),
    );
    assert(context.kind === "ready");
    expect(JSON.parse(context.inputJson).domain).toMatchObject({
        availableMaterials: [],
        unavailableDocumentaryMaterials: [{ canonicalUrl: url, reason }],
    });
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "try-unavailable-document",
        input: { kind: "read_in_context", reference },
    });
    expect(
        await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ code: reason });
    expect(fetch).not.toHaveBeenCalled();
});

test("Start exposes a historical import without inventing its retrieval date", async () => {
    const { t, client, runId, active, reference, fetch } =
        await seedHistoricalRead(false, "\uFEFF");
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "import-before-start",
        input: { kind: "read_in_context", reference },
    });
    const result = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });
    assert(result.kind === "success", JSON.stringify(result));
    const read = JSON.parse(result.valueJson);
    expect(read.retrievedAt).toBeNull();
    const revision = await client.mutation(api.framing.save, {
        runId,
        expectedRevision: 1,
        requestKey: "reviewed-program",
        content: {
            scope: "Insurer review rights",
            questions: [
                {
                    id: "authority",
                    shortLabel: "Authority",
                    text: "Who can approve review outcomes?",
                    rationale: "Identify who controls the process.",
                },
            ],
        },
    });
    await client.mutation(api.framing.startResearch, {
        runId,
        expectedRevision: revision,
        requestKey: "start-with-import",
    });
    const run = await t.run((ctx) => ctx.db.get(runId));
    assert(run?.activeCorpusRevisionId);
    for (const state of [
        {
            lifecycleState: "checking_public_evidence",
            stepKey: "check_public_evidence",
        },
        { lifecycleState: "discovering_sources", stepKey: "prepare_sources" },
    ] as const) {
        await t.mutation(internal.researchRuns.transition, {
            ...state,
            runId,
            expectedExecutionGeneration: run.executionGeneration,
            executionStatus: "running",
        });
    }
    const preparationId = await t.mutation(internal.sourcesMission.claim, {
        runId,
        corpusRevisionId: run.activeCorpusRevisionId,
        expectedGeneration: run.executionGeneration,
        envelope: sourcesTestEnvelope,
    });
    expect(
        (await t.run((ctx) => ctx.db.get(preparationId)))?.sourcesMission,
    ).toMatchObject({
        captureIds: [read.captureId],
        acquisitions: 0,
        qualifications: [],
    });
    const index = await t.action(internal.sourceRetrievalActions.indexCapture, {
        preparationId,
        captureId: read.captureId,
        mode: "lexical",
    });
    expect(index.candidateCount).toBeGreaterThan(0);
    expect(
        await t.query(internal.sourceRetrieval.search, {
            preparationId,
            captureId: read.captureId,
            query: "insurer",
        }),
    ).toEqual([
        expect.objectContaining({
            captureId: read.captureId,
            contentHash: read.contentHash,
            quotation: expect.stringContaining(
                "The insurer kept review rights.",
            ),
        }),
    ]);
    expect(fetch).not.toHaveBeenCalled();
});

test("Workbench inventory skips historical continuation bodies within the transaction limit", async () => {
    const f = await seedHistoricalRead(true);
    const excerpt = "界".repeat(8192);
    for (let start = 0; start < 700; start += 20)
        await f.t.run(async (ctx) => {
            const root = await ctx.db.get(f.historical._id);
            assert(root?.input.kind === "read_public_context");
            const { _id, _creationTime, ...record } = root;
            for (let page = start; page < start + 20; page++) {
                const readId = await ctx.db.insert("agentOperationRequests", {
                    ...record,
                    logicalKey: `continuation-${page}`,
                    input: { ...root.input, continuation: _id },
                });
                await ctx.db.patch(readId, {
                    outcome: {
                        kind: "success",
                        valueJson: JSON.stringify({
                            readId,
                            status: "observed",
                            document: {
                                readId: _id,
                                characters: 8192 * 700,
                                contentHash: f.contentHash,
                                acquisitionCompleteness: "complete",
                            },
                            reference: {
                                url: f.url,
                                publisher: "example.com",
                                excerpt,
                            },
                            range: {
                                start: page * 8192,
                                end: (page + 1) * 8192,
                            },
                        }),
                    },
                });
            }
        });
    const context = await f.t.query(internal.execution.context.build, {
        missionId: f.active.missionId,
        expectedGeneration: 1,
    });
    assert(context.kind === "ready");
    expect(JSON.parse(context.inputJson).domain.availableMaterials).toEqual([
        expect.objectContaining({
            canonicalUrl: f.url,
            contentHash: f.contentHash,
        }),
    ]);
});

test.each([
    "legacy alias",
    "SEC publication",
] as const)("imports the known documentary day from a historical %s", async (source) => {
    const { t, active, reference } = await seedHistoricalRead(
        false,
        "",
        source === "legacy alias" ? "2024-04-01T00:00:00.000Z" : undefined,
        source === "SEC publication" ? secFiling : undefined,
    );
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: active.missionId,
        expectedGeneration: 1,
        cause: "legacy-date",
        input: { kind: "read_in_context", reference },
    });
    const result = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });
    assert(result.kind === "success");
    expect(JSON.parse(result.valueJson).document).toMatchObject({
        publishedAt: Date.UTC(2024, 3, 1),
        dates: {
            publication: {
                status: "known",
                evidence: [{ value: "2024-04-01", precision: "day" }],
            },
        },
    });
});
