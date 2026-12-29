import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { completeSources } from "@convex/domain/sources";
import type { qualificationSubmissionInput } from "@convex/domain/sourcesContracts";
import type { Infer } from "convex/values";
import { assert, expect, test, vi } from "vitest";
import { longDocumentFixture } from "@/__tests__/setup/documentary-control";
import { documentaryReply } from "@/__tests__/setup/model-stream";
import {
    addIndependentCapture,
    extendDeadlines,
    type IndependentDocument,
} from "@/__tests__/setup/parallel-controls";
import {
    dispatchSourcesOperation,
    gapDeclaration,
    startSourcesOperation,
} from "@/__tests__/setup/sources-mission";

/** Fifteen contributions of eight passages: from 3,100 characters a passage, a handoff holds five such documents, not six. */
const DOCUMENTS_THE_HANDOFF_HOLDS = 5;

async function retainedDossier(count: number, passageChars: number) {
    const f = await longDocumentFixture(15, passageChars);
    await extendDeadlines(f);
    let examinations = 0;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
        examinations++;
        return documentaryReply(init);
    });
    const enqueue = (
        document: IndependentDocument,
        cause: string,
        changes: Infer<typeof qualificationSubmissionInput>["changes"] = f.input
            .changes,
        expectedTaskId: Id<"aiTaskResults"> | null = null,
    ) =>
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause,
            input: {
                ...f.input,
                expectedTaskId,
                sourceId: document.sourceId,
                captureId: document.captureId,
                changes: changes.map((change) => ({
                    ...change,
                    contribution: {
                        ...change.contribution,
                        evidence: change.contribution.evidence.map((e) => ({
                            ...e,
                            readRequestId: document.readRequestId,
                        })),
                    },
                })),
            },
        });
    const dispatch = (requestId: Id<"agentOperationRequests">) =>
        dispatchSourcesOperation(f.t, { requestId, expectedGeneration: 4 });
    /** Holds one admitted control in flight: reserved, its answer not received. */
    const hold = async (requestId: Id<"agentOperationRequests">) => {
        await startSourcesOperation(f.t, { requestId, expectedGeneration: 4 });
        await f.t.mutation(internal.sourcesMission.reserve, {
            epoch: 1,
            requestId,
            expectedGeneration: 4,
        });
    };
    const firstRead =
        f.input.changes[0]?.contribution.evidence[0]?.readRequestId;
    assert(firstRead);
    const documents: IndependentDocument[] = [
        {
            sourceId: f.sourceId,
            captureId: f.captureId,
            readRequestId: firstRead,
        },
    ];
    while (documents.length < count + 2)
        documents.push(await addIndependentCapture(f, `${documents.length}`));
    const requestIds: Id<"agentOperationRequests">[] = [];
    for (const [index, document] of documents.slice(0, count).entries()) {
        const requestId = await enqueue(document, `retained-${index}`);
        expect(await dispatch(requestId)).toMatchObject({ kind: "success" });
        requestIds.push(requestId);
    }
    const complete = (workRequestIds: Id<"agentOperationRequests">[]) =>
        f.t.run((ctx) =>
            completeSources(ctx, f.preparationId, {
                kind: "complete",
                needListRevision: 1,
                needs: [
                    {
                        needId: "common-context",
                        gap: gapDeclaration(),
                        unperformed: ["A correction failed before retention."],
                        workRequestIds,
                    },
                ],
            }),
        );
    return {
        ...f,
        enqueue,
        dispatch,
        hold,
        complete,
        requestIds,
        next: documents.slice(count),
        examinations: () => examinations,
    };
}

/** A pending correction of the dossier's first retained qualification. */
async function enqueueCorrection(
    f: Awaited<ReturnType<typeof retainedDossier>>,
) {
    const firstChange = f.input.changes[0];
    assert(firstChange);
    const correction = await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const taskId = preparation?.sourcesMission?.qualifications[0];
        const task = taskId ? await ctx.db.get(taskId) : null;
        assert(task?.output.kind === "documentary_qualification");
        const [contribution] = task.output.contributions;
        assert(contribution);
        return { taskId: task._id, contribution };
    });
    const first = {
        sourceId: f.sourceId,
        captureId: f.captureId,
        readRequestId: firstChange.contribution.evidence[0]?.readRequestId,
    };
    assert(first.readRequestId);
    return f.enqueue(
        { ...first, readRequestId: first.readRequestId },
        "partial-correction",
        [
            {
                contributionId: correction.contribution.id,
                expectedVersion: correction.contribution.version,
                contribution: {
                    ...firstChange.contribution,
                    statement: "A corrected statement of the same passages.",
                },
            },
        ],
        correction.taskId,
    );
}

test("a control is refused before payment when the documents still being controlled fill the handoff", async () => {
    const f = await retainedDossier(DOCUMENTS_THE_HANDOFF_HOLDS - 1, 3100);
    const [fifth, sixth] = f.next;
    assert(fifth && sixth);
    const held = await f.enqueue(fifth, "fifth");
    await f.hold(held);
    const paid = f.examinations();
    expect(await f.dispatch(await f.enqueue(sixth, "sixth"))).toMatchObject({
        kind: "unavailable",
        code: "source_review_capacity",
    });
    expect(f.examinations()).toBe(paid);
}, 60_000);

test("a document that fits after its sibling settles is also accepted while that sibling is in flight", async () => {
    // Slightly shorter passages leave room for a sixth document.
    const f = await retainedDossier(DOCUMENTS_THE_HANDOFF_HOLDS - 1, 2950);
    const [fifth, sixth] = f.next;
    assert(fifth && sixth);
    await f.hold(await f.enqueue(fifth, "fifth"));
    expect(await f.dispatch(await f.enqueue(sixth, "sixth"))).toMatchObject({
        kind: "success",
    });
}, 60_000);

test("a correction in flight counts its document once, so the last place stays available", async () => {
    const f = await retainedDossier(DOCUMENTS_THE_HANDOFF_HOLDS - 1, 3400);
    const [fifth] = f.next;
    assert(fifth);
    const held = await enqueueCorrection(f);
    await f.hold(held);
    const added = await f.enqueue(fifth, "fifth");
    expect(await f.dispatch(added)).toMatchObject({ kind: "success" });
    // The correction then fails: the qualification it would have replaced is handed over with the new one.
    await f.t.run((ctx) =>
        ctx.db.patch(held, {
            status: "completed",
            outcome: { kind: "unavailable", code: "missing_configuration" },
        }),
    );
    expect(
        (await f.complete([...f.requestIds, held, added])).documents,
    ).toHaveLength(DOCUMENTS_THE_HANDOFF_HOLDS);
}, 60_000);

test("a correction already retained but not yet reported does not refuse an independent control", async () => {
    const f = await retainedDossier(1, 1000);
    const [second] = f.next;
    assert(second);
    const correction = await enqueueCorrection(f);
    expect(await f.dispatch(correction)).toMatchObject({ kind: "success" });
    // The instant between retaining the correction and recording its outcome.
    await f.t.run((ctx) =>
        ctx.db.patch(correction, { status: "waiting", outcome: undefined }),
    );
    expect(await f.dispatch(await f.enqueue(second, "second"))).toMatchObject({
        kind: "success",
    });
}, 60_000);
