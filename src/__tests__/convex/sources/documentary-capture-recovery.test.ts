import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ActionCtx } from "@convex/_generated/server";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { buildMissionContext } from "@convex/execution/context";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { acquireDocument } from "@convex/sourceCaptureActions";
import { type FunctionArgs, getFunctionName } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import { enqueueLookup } from "@/__tests__/setup/framing-lookup";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { createAdmittedPreflight } from "@/__tests__/setup/research-launch";
import {
    rejectFixtureSource,
    seedCapturedSources,
    sourcesTestEnvelope,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const registeredAcquisition = acquireDocument as typeof acquireDocument & {
    _handler(
        ctx: ActionCtx,
        args: FunctionArgs<
            typeof internal.sourceCaptureActions.acquireDocument
        >,
    ): Promise<unknown>;
};

restoreTestGlobalsAfterEach();

const url = "https://example.com/insurer-review";
const text = "The insurer kept review rights.";

async function framingAcquisition() {
    const f = await enqueueLookup(url, 2);
    simulatePublisher(
        () =>
            new Response(`<html><body><p>${text}</p></body></html>`, {
                headers: { "content-type": "text/html" },
            }),
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-review-page",
            input: { kind: "acquire_document", reference: url },
        },
    );
    const scheduled = { requestId, expectedGeneration: 1 };
    expect(await dispatchFixtureOperation(f.t, scheduled)).toMatchObject({
        kind: "waiting",
    });
    return { ...f, scheduled, action: { ...scheduled, epoch: 1 } };
}

test("a sources reading rejected after pinning refuses re-dispatch as source_not_approved", async () => {
    const f = await seedCapturedSources();
    const { t } = f;
    const reference = documentaryReference({
        issuer: "capture",
        captureId: f.captureId,
    });
    const enqueue = (
        cause: string,
        input:
            | { kind: "read_in_context"; reference: string }
            | {
                  kind: "search_available_material";
                  reference: string;
                  query: string;
              },
    ) =>
        t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause,
            input,
        });
    const dispatch = (requestId: Id<"agentOperationRequests">) =>
        dispatchFixtureOperation(t, { requestId, expectedGeneration: 4 });

    const readId = await enqueue("read-before-rejection", {
        kind: "read_in_context",
        reference,
    });
    const read = await dispatch(readId);
    expect(read).toMatchObject({ kind: "success" });
    const searchId = await enqueue("search-before-rejection", {
        kind: "search_available_material",
        reference,
        query: "review",
    });
    await rejectFixtureSource(f, "reject-pinned-source");

    expect(await dispatch(searchId)).toMatchObject({
        kind: "refused",
        code: "source_not_approved",
    });
    expect(await t.run((ctx) => ctx.db.get(searchId))).toMatchObject({
        status: "completed",
        outcome: { kind: "refused", code: "source_not_approved" },
    });
    expect(await dispatch(readId)).toMatchObject({
        kind: "refused",
        code: "source_not_approved",
    });
    const readRow = await t.run((ctx) => ctx.db.get(readId));
    expect(readRow?.outcome).toEqual(read);
    expect(readRow?.adoptionRefusalCode).toBeUndefined();
});

test("a workbench reading rejected after pinning refuses dispatch as source_not_approved", async () => {
    const f = await seedCapturedSources();
    const { t } = f;
    await t.run((ctx) =>
        ctx.db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
        }),
    );
    await t
        .withIdentity({ subject: f.userId })
        .mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "explain-rejected-source",
            text: "Explain the saved material without acquiring other documents.",
            delivery: "queue",
        });
    const turnId = await t.mutation(
        internal.execution.conversations.claimTurn,
        { runId: f.runId, single: true },
    );
    assert(turnId);
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        conversationTurnId: turnId,
        expectedGeneration: 1,
        requestKey: "explain-rejected-source",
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
    const searchId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 1,
        cause: "search-rejected-workbench-source",
        input: {
            kind: "search_available_material",
            reference: documentaryReference({
                issuer: "capture",
                captureId: f.captureId,
                conversationCause: {
                    messageId: turn.message._id,
                    instructionVersion: turn.claimed.instructionVersion,
                },
            }),
            query: "review",
        },
    });

    await rejectFixtureSource(f, "reject-pinned-workbench-source");

    expect(
        await dispatchFixtureOperation(t, {
            requestId: searchId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code: "source_not_approved" });
});

test("the upload of an active acquisition survives storage reconciliation", async () => {
    const f = await framingAcquisition();
    assert(
        await f.t.mutation(
            internal.execution.operations.beginScheduledExecution,
            f.action,
        ),
    );
    const { capture } = await f.t.mutation(
        internal.sourceCaptures.reserveFramingUpload,
        f.scheduled,
    );
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now - 7 * 24 * 60 * 60 * 1000);
    const storageId = await f.t.run((ctx) =>
        ctx.storage.store(new Blob([text])),
    );
    await f.t.mutation(internal.sourceCaptures.attachStorage, {
        captureId: capture._id,
        operationRequestId: f.scheduled.requestId,
        storageId,
    });
    vi.setSystemTime(now);

    await f.t.mutation(internal.evidenceArtifacts.reconcileArtifactStorage, {});

    expect(await f.t.run((ctx) => ctx.db.get(capture._id))).toMatchObject({
        status: "uploaded",
        storageId,
    });
    expect(await f.t.run((ctx) => ctx.db.system.get(storageId))).not.toBeNull();
});

test("a lost commit acknowledgement returns the committed capture without reading again", async () => {
    const f = await framingAcquisition();
    let lost = false;

    const outcome = await f.t.action((ctx) =>
        registeredAcquisition._handler(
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
                        throw new Error("Commit acknowledgement lost");
                    }
                    return result;
                },
            },
            f.action,
        ),
    );

    expect(lost).toBe(true);
    expect(outcome).toMatchObject({ kind: "success" });
    expect(
        await f.t.run((ctx) => ctx.db.query("sourceCaptures").unique()),
    ).toMatchObject({ status: "committed" });
    expect(vi.mocked(requestPinnedPublicSource)).toHaveBeenCalledTimes(1);
});

test("an upload interrupted before attachment reclaims the blob", async () => {
    const f = await framingAcquisition();
    let abandoned:
        | FunctionArgs<
              typeof internal.sourceCaptures.attachStorage
          >["storageId"]
        | undefined;

    await f.t.action((ctx) =>
        registeredAcquisition._handler(
            {
                ...ctx,
                async runMutation(reference, ...parameters) {
                    if (
                        getFunctionName(reference) ===
                        "sourceCaptures:attachStorage"
                    ) {
                        abandoned = (
                            parameters[0] as FunctionArgs<
                                typeof internal.sourceCaptures.attachStorage
                            >
                        ).storageId;
                        throw new Error("Controlled attachment interruption");
                    }
                    return ctx.runMutation(reference, ...parameters);
                },
            },
            f.action,
        ),
    );

    assert(abandoned);
    const storageId = abandoned;
    expect(await f.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
    const capture = await f.t.run((ctx) =>
        ctx.db.query("sourceCaptures").unique(),
    );
    expect(capture).toMatchObject({ status: "unavailable" });
    expect(capture?.storageId).toBeUndefined();
});

test("Start admits a framing capture committed before launch", async () => {
    const f = await framingAcquisition();
    const outcome = await f.t.action(
        internal.sourceCaptureActions.acquireDocument,
        f.action,
    );
    assert(outcome?.kind === "success", JSON.stringify(outcome));
    const acquired = JSON.parse(outcome.valueJson);
    const revision = await f.client.mutation(api.framing.save, {
        runId: f.runId,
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
    await f.client.mutation(api.framing.startResearch, {
        runId: f.runId,
        expectedRevision: revision,
        requestKey: "start-with-capture",
    });
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    assert(run?.activeCorpusRevisionId);
    for (const state of [
        {
            lifecycleState: "checking_public_evidence",
            stepKey: "check_public_evidence",
        },
        { lifecycleState: "discovering_sources", stepKey: "prepare_sources" },
    ] as const)
        await f.t.mutation(internal.researchRuns.transition, {
            ...state,
            runId: f.runId,
            expectedExecutionGeneration: run.executionGeneration,
            executionStatus: "running",
        });
    const preparationId = await f.t.mutation(internal.sourcesMission.claim, {
        runId: f.runId,
        corpusRevisionId: run.activeCorpusRevisionId,
        expectedGeneration: run.executionGeneration,
        envelope: sourcesTestEnvelope,
    });
    expect(
        (await f.t.run((ctx) => ctx.db.get(preparationId)))?.sourcesMission,
    ).toMatchObject({
        captureIds: [acquired.captureId],
        acquisitions: 0,
        qualifications: [],
    });
    const index = await f.t.action(
        internal.sourceRetrievalActions.indexCapture,
        { preparationId, captureId: acquired.captureId, mode: "lexical" },
    );
    expect(index.candidateCount).toBeGreaterThan(0);
    expect(
        await f.t.query(internal.sourceRetrieval.search, {
            preparationId,
            captureId: acquired.captureId,
            query: "insurer",
        }),
    ).toEqual([
        expect.objectContaining({
            captureId: acquired.captureId,
            contentHash: acquired.contentHash,
            quotation: expect.stringContaining(text),
        }),
    ]);
});

test.each([
    { kind: "read_in_context" as const },
    { kind: "search_available_material" as const, query: "insurer" },
])("$kind refuses a capture held by another dossier still in framing", async (operation) => {
    const owner = await framingAcquisition();
    const acquisition = await owner.t.action(
        internal.sourceCaptureActions.acquireDocument,
        owner.action,
    );
    assert(acquisition?.kind === "success", JSON.stringify(acquisition));
    const { captureId } = JSON.parse(acquisition.valueJson);
    const { t } = owner;
    const { userId, preflightId } = await createAdmittedPreflight(t);
    const { runId } = await t
        .withIdentity({ subject: userId })
        .mutation(api.framing.confirmCompany, {
            preflightId,
            idempotencyKey: "other-dossier",
            coveragePreset: "balanced",
            researchAngle: "Explain the saved material.",
        });
    const other = await t.mutation(internal.execution.conversations.startTurn, {
        runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        simulation: false,
    });
    assert(other);
    const read = async (missionId: Id<"agentMissions">) => {
        const cause = await t.run(async (ctx) => {
            const mission = await ctx.db.get(missionId);
            assert(mission?.conversationTurnId);
            const turn = await ctx.db.get(mission.conversationTurnId);
            const message = await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_turn", (q) =>
                    q.eq("turnId", mission.conversationTurnId),
                )
                .first();
            assert(turn && message);
            return {
                messageId: message._id,
                instructionVersion: turn.instructionVersion,
            };
        });
        const requestId = await t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration: 1,
                cause: "read-saved-capture",
                input: {
                    ...operation,
                    reference: documentaryReference({
                        issuer: "capture",
                        captureId,
                        conversationCause: cause,
                    }),
                },
            },
        );
        return dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 1,
        });
    };
    const inventory = async (missionId: Id<"agentMissions">) => {
        const context = await t.run((ctx) =>
            buildMissionContext(ctx, missionId, 1),
        );
        assert(context.kind === "ready");
        return JSON.parse(context.inputJson).domain.availableMaterials;
    };

    const owned = await read(owner.missionId);
    expect(owned).toMatchObject({ kind: "success" });
    expect(JSON.stringify(owned)).toContain(text);
    expect(await inventory(owner.missionId)).toEqual([
        expect.objectContaining({ captureId }),
    ]);

    const foreign = await read(other.missionId);
    expect(foreign).toMatchObject({
        kind: "refused",
        code: "capture_identity_conflict",
    });
    expect(JSON.stringify(foreign)).not.toContain(text);
    expect(await inventory(other.missionId)).toEqual([]);
});
