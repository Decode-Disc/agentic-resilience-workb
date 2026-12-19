// biome-ignore assist/source/organizeImports: harness import must stay first to register the DNS mock
import {
    documentaryControlFixture,
    mockControlReply,
} from "@/__tests__/setup/documentary-control";

import {
    insertAiTaskResult,
    patchAiTaskResultOutput,
} from "@convex/aiTaskResults";
import { internal } from "@convex/_generated/api";
import { executionFailureCode } from "@convex/execution/errors";
import { CONVEX_MAX_DOCUMENT_BYTES } from "@convex/resourcePolicy";
import { getDocumentSize } from "convex/values";
import { assert, expect, test } from "vitest";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";
import { dispatchSourcesOperation } from "@/__tests__/setup/sources-mission";

test("insertAiTaskResult and patchAiTaskResultOutput enforce CONVEX_MAX_DOCUMENT_BYTES at the exact boundary", async () => {
    const f = await seedInspectedEvidence();
    const baseRecord = {
        runId: f.runId,
        corpusRevisionId: f.corpusRevisionId,
        taskType: "showcase_claim_extraction" as const,
        executionMode: "showcase" as const,
        fixtureId: "test-fixture",
        fixtureVersion: "1",
        schemaVersion: "v1",
        adapterVersion: "v1",
        inputHash: "",
        output: {
            kind: "claim_extraction" as const,
            claimCount: 0,
            claimIds: [],
        },
        createdAt: 1,
    };
    const overheadBytes = getDocumentSize(baseRecord);
    const exactPadding = CONVEX_MAX_DOCUMENT_BYTES - overheadBytes;
    assert(exactPadding > 0);
    const exactRecord = {
        ...baseRecord,
        inputHash: "a".repeat(exactPadding),
    };
    expect(getDocumentSize(exactRecord)).toBe(CONVEX_MAX_DOCUMENT_BYTES);
    const insertedId = await f.t.run((ctx) =>
        insertAiTaskResult(ctx, exactRecord),
    );
    expect(insertedId).toBeDefined();

    const oversizedRecord = {
        ...baseRecord,
        inputHash: "b".repeat(exactPadding + 1),
    };
    expect(getDocumentSize(oversizedRecord)).toBe(
        CONVEX_MAX_DOCUMENT_BYTES + 1,
    );

    const rejectedDefault = await f.t.run(async (ctx) => {
        try {
            await insertAiTaskResult(ctx, oversizedRecord);
            return null;
        } catch (error) {
            return executionFailureCode(error);
        }
    });
    expect(rejectedDefault).toBe("ai_task_result_capacity");

    const rejectedCustom = await f.t.run(async (ctx) => {
        try {
            await insertAiTaskResult(
                ctx,
                oversizedRecord,
                "sources_result_capacity",
            );
            return null;
        } catch (error) {
            return executionFailureCode(error);
        }
    });
    expect(rejectedCustom).toBe("sources_result_capacity");

    const storedRows = await f.t.run((ctx) =>
        ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
    );
    expect(storedRows.map((row) => row._id)).toEqual([insertedId]);

    const smallRecord = {
        ...baseRecord,
        inputHash: "c",
    };
    const patchTargetId = await f.t.run((ctx) =>
        insertAiTaskResult(ctx, smallRecord),
    );
    const smallDoc = await f.t.run((ctx) => ctx.db.get(patchTargetId));
    assert(smallDoc);
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    assert(run?.sourcePreparationId);
    const preparationId = run.sourcePreparationId;
    const makeControlOutput = (hashLength: number) => ({
        kind: "documentary_control" as const,
        preparationId,
        evidence: [],
        inputHash: "k".repeat(hashLength),
        examination: {
            state: "examined" as const,
            contractVersion: 3 as const,
            control: { restrictions: [], findings: {} },
        },
    });
    const basePatchBytes = getDocumentSize({
        ...smallDoc,
        output: makeControlOutput(0),
    });
    const exactPatchPadding = CONVEX_MAX_DOCUMENT_BYTES - basePatchBytes;
    assert(exactPatchPadding > 0);
    const exactPatchOutput = makeControlOutput(exactPatchPadding);
    expect(getDocumentSize({ ...smallDoc, output: exactPatchOutput })).toBe(
        CONVEX_MAX_DOCUMENT_BYTES,
    );
    await f.t.run((ctx) =>
        patchAiTaskResultOutput(ctx, patchTargetId, exactPatchOutput),
    );
    const oversizedPatchOutput = makeControlOutput(exactPatchPadding + 1);
    expect(getDocumentSize({ ...smallDoc, output: oversizedPatchOutput })).toBe(
        CONVEX_MAX_DOCUMENT_BYTES + 1,
    );
    const patchRejected = await f.t.run(async (ctx) => {
        try {
            await patchAiTaskResultOutput(
                ctx,
                patchTargetId,
                oversizedPatchOutput,
            );
            return null;
        } catch (error) {
            return executionFailureCode(error);
        }
    });
    expect(patchRejected).toBe("ai_task_result_capacity");
    const persistedAfterRejectedPatch = await f.t.run((ctx) =>
        ctx.db.get(patchTargetId),
    );
    expect(persistedAfterRejectedPatch?.output).toEqual(exactPatchOutput);
});

test("Sources refuses a multi-byte qualification exceeding CONVEX_MAX_DOCUMENT_BYTES before documentary control", async () => {
    const passageText = `Workflow ${"€".repeat(2400)}`;
    const f = await documentaryControlFixture("asserted_fact", passageText);
    mockControlReply("documentary");

    const oversizedChanges = Array.from({ length: 15 }, (_, index) => ({
        contribution: {
            needIds: ["common-context"],
            statement: `S${index}-${"€".repeat(3990)}`,
            period: "FY2025",
            modality: "description",
            attribution: `A-${"€".repeat(8000)}`,
            kind: "asserted_fact" as const,
            evidence: Array.from({ length: 5 }, () => ({
                readRequestId: f.readRequestId,
                passageOrder: f.passage.order,
            })),
        },
    }));

    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "oversized-utf8-qualification",
            input: {
                ...f.input,
                changes: oversizedChanges,
            },
        },
    );
    const outcome = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(outcome).toMatchObject({
        kind: "unavailable",
        code: "sources_result_capacity",
    });

    const state = await f.t.run(async (ctx) => ({
        calls: await ctx.db
            .query("providerCalls")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
        results: await ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
        preparation: await ctx.db.get(f.preparationId),
    }));
    expect(state.calls).toEqual([]);
    expect(state.results).toEqual([]);
    expect(state.preparation?.sourcesMission?.qualifications).toEqual([]);
    expect(state.preparation?.sourcesMission?.work).toEqual([]);
    expect(state.preparation?.sourcesMission?.controls).toBe(0);
});
