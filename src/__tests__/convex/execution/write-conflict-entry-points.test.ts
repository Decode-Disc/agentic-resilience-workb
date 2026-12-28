import { internal } from "@convex/_generated/api";
import type { ActionCtx } from "@convex/_generated/server";
import { sha256Hex } from "@convex/domain/sourcePassages";
import type { ScheduledOperationArgs } from "@convex/execution/executionProtocol";
import { requestApprovalFixture } from "@convex/execution/fixtures";
import {
    dispatch,
    executeScheduledOperation,
} from "@convex/execution/operations";
import { run as runPiWorker } from "@convex/execution/piWorker";
import { execute as firstReply } from "@convex/firstReplyActions";
import { reconcile } from "@convex/integrations/openRouterGeneration";
import { SOURCE_EMBEDDING_PROFILE } from "@convex/integrations/sourceEmbeddings";
import { step as producerCheck } from "@convex/producerCheckActions";
import { RESOURCE_POLICY_VERSION } from "@convex/resourcePolicy";
import { execute as responseControl } from "@convex/responseControlActions";
import { acquireDocument } from "@convex/sourceCaptureActions";
import {
    indexCapture,
    readApprovedMaterialForMission,
    readDocumentaryForOperation,
    retrieve,
} from "@convex/sourceRetrievalActions";
import { execute as sourcesOperation } from "@convex/sourcesMissionActions";
import { execute as publicContextSearch } from "@convex/workbenchPublicContextActions";
import { type FunctionReference, getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const CONTROLLER_MODEL = "typesafe/jev-1.14";
const CAPTURE_TEXT =
    "The company describes workflow software for finance teams.";
const capture = {
    _id: "capture",
    sourceId: "source",
    storageId: "blob",
    contentHash: sha256Hex(CAPTURE_TEXT),
    byteCount: CAPTURE_TEXT.length,
    requestedUrl: "https://example.com/report",
};

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const key of [
        "OPENROUTER_API_KEY",
        "EXA_API_KEY",
        "CLOUDFLARE_ACCOUNT_ID",
        "CLOUDFLARE_AI_TOKEN",
    ])
        vi.stubEnv(key, "offline-only");
    // Only the response controller reads its model catalogue before its first mutation.
    vi.stubGlobal("fetch", async () =>
        Response.json({
            data: [
                {
                    id: CONTROLLER_MODEL,
                    context_length: 8_000,
                    pricing: { prompt: "0", completion: "0" },
                },
            ],
        }),
    );
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const invoke = (action: object, args: object) => (ctx: ActionCtx) =>
    (
        action as { _handler(ctx: ActionCtx, args: object): Promise<unknown> }
    )._handler(ctx, args);

const scheduled = {
    requestId: "request",
    expectedGeneration: 1,
    epoch: 1,
};
const beginsScheduled = {
    [getFunctionName(internal.execution.operations.beginScheduledExecution)]:
        true,
};

/** Only what an action touches before its contested mutation. */
const platform = (parts: object) => parts as ActionCtx;

type EntryPoint = {
    entry: string;
    call: (ctx: ActionCtx) => Promise<unknown>;
    /** The mutation that loses to concurrent work on its first run. */
    mutation: FunctionReference<"mutation", "internal">;
    /** What each function returns, by name; anything else returns null. */
    queries?: Record<string, unknown>;
    mutations?: Record<string, unknown>;
};

const entryPoints: EntryPoint[] = [
    {
        entry: "a scheduled operation",
        call: (ctx) =>
            executeScheduledOperation(
                ctx,
                scheduled as ScheduledOperationArgs,
                async () => ({ kind: "success", valueJson: "{}" }),
            ),
        mutation: internal.execution.operations.beginScheduledExecution,
    },
    {
        entry: "operation dispatch",
        call: invoke(dispatch, scheduled),
        mutation: internal.execution.operations.claim,
    },
    {
        entry: "the callback of a Sources operation",
        call: invoke(sourcesOperation, scheduled),
        mutation: internal.sourcesMission.reserve,
        mutations: beginsScheduled,
    },
    {
        entry: "the callback of a document acquisition",
        call: invoke(acquireDocument, scheduled),
        mutation: internal.sourcesMission.reserve,
        mutations: beginsScheduled,
        queries: {
            [getFunctionName(internal.execution.operations.readScheduledInput)]:
                {
                    pin: { kind: "documentary_v1", scope: { kind: "sources" } },
                },
        },
    },
    {
        entry: "capture indexing",
        call: invoke(indexCapture, {
            preparationId: "preparation",
            captureId: "capture",
            mode: "lexical",
        }),
        mutation: internal.sourceRetrieval.putBatch,
        queries: {
            [getFunctionName(internal.sourceRetrieval.getCapture)]: capture,
        },
    },
    {
        entry: "hybrid retrieval",
        call: invoke(retrieve, {
            preparationId: "preparation",
            captureIds: ["capture"],
            queries: ["workflow software"],
            mode: "hybrid",
        }),
        mutation: internal.providerCalls.recordAttempt,
        queries: {
            [getFunctionName(internal.sourcePreparation.getForExecution)]: {},
            [getFunctionName(internal.sourceRetrieval.getCaptureIndexBatch)]: [
                {
                    capture,
                    state: {
                        candidateCount: 1,
                        scopeKey: "scope",
                        embeddingProfile: SOURCE_EMBEDDING_PROFILE.id,
                    },
                },
            ],
            [getFunctionName(internal.sourceRetrieval.getCapture)]: capture,
            [getFunctionName(internal.sourceRetrieval.cachedVectors)]: [null],
        },
    },
    {
        entry: "a documentary read",
        call: invoke(readDocumentaryForOperation, scheduled),
        mutation: internal.sourceRetrieval.putDocumentaryBatch,
        queries: {
            [getFunctionName(
                internal.sourceRetrieval.documentaryCaptureForOperation,
            )]: {
                capture,
                state: null,
                input: { kind: "search_available_material" },
            },
        },
    },
    {
        entry: "an approved material read",
        call: invoke(readApprovedMaterialForMission, {
            missionId: "mission",
            runId: "run",
            expectedGeneration: 1,
            sourceId: "source",
            request: { kind: "search", query: "workflow" },
        }),
        mutation: internal.sourceRetrieval.putApprovedBatchForMission,
        queries: {
            [getFunctionName(
                internal.sourceRetrieval.approvedCaptureForMission,
            )]: { status: "available", capture, state: null },
        },
    },
    {
        entry: "the public context search",
        call: invoke(publicContextSearch, scheduled),
        mutation: internal.providerCalls.recordAttempt,
        queries: {
            [getFunctionName(internal.workbenchPublicContext.forExecution)]: {
                query: "public event",
                deadlineAt: Number.MAX_SAFE_INTEGER,
            },
        },
    },
    {
        entry: "the first reply",
        call: invoke(firstReply, {
            missionId: "mission",
            expectedGeneration: 1,
        }),
        mutation: internal.providerCalls.recordAttempt,
        queries: {
            [getFunctionName(internal.firstReply.forExecution)]: {},
        },
    },
    {
        entry: "the response control",
        call: invoke(responseControl, scheduled),
        mutation: internal.providerCalls.recordAttempt,
        queries: {
            [getFunctionName(internal.responseControl.forExecution)]: {
                requestId: "request",
                policy: { model: CONTROLLER_MODEL },
                authority: {
                    resourcePolicy: RESOURCE_POLICY_VERSION,
                    deadlineAt: Number.MAX_SAFE_INTEGER,
                },
            },
        },
    },
    {
        entry: "the producer check",
        call: invoke(producerCheck, {
            preparationId: "preparation",
            index: 0,
            attempt: 1,
        }),
        mutation: internal.producerCheck.open,
    },
    {
        entry: "billing reconciliation",
        call: invoke(reconcile, { providerCallId: "call", attempt: 1 }),
        mutation: internal.providerCalls.claimBilling,
    },
    {
        entry: "the approval fixture",
        call: invoke(requestApprovalFixture, {
            runId: "run",
            fixtureKey: "approval",
        }),
        mutation: internal.execution.fixtures.prepareRequestApprovalFixture,
        mutations: {
            [getFunctionName(
                internal.execution.fixtures.prepareRequestApprovalFixture,
            )]: { kind: "done" },
        },
    },
    {
        entry: "the mission worker",
        call: invoke(runPiWorker, scheduled),
        mutation: internal.execution.piControl.prepare,
    },
];

test.each(
    entryPoints,
)("$entry runs a mutation again after it lost to concurrent work", async ({
    call,
    mutation,
    queries = {},
    mutations = {},
}) => {
    const contested = getFunctionName(mutation);
    const runs: string[] = [];
    const ctx = platform({
        runQuery: async (reference: FunctionReference<"query", "internal">) =>
            queries[getFunctionName(reference)] ?? null,
        runMutation: async (
            reference: FunctionReference<"mutation", "internal">,
        ) => {
            const name = getFunctionName(reference);
            runs.push(name);
            if (name === contested && runs.indexOf(name) === runs.length - 1)
                // Recorded from the local backend on 2026-12-27.
                throw new Error(
                    'Documents read from or written to the "agentOperationRequests" table changed while this mutation was being run and on every subsequent retry. A call to "execution/operations.js:recordResult" changed the document with ID "rd7". See https://docs.convex.dev/error#1',
                );
            return mutations[name] ?? null;
        },
        storage: { get: async () => new Blob([CAPTURE_TEXT]) },
    });

    // The minimal platform only has to reach the contested mutation; the action may fail after it.
    await Promise.allSettled([call(ctx)]);

    const first = runs.indexOf(contested);
    expect(runs.slice(first, first + 2)).toEqual([contested, contested]);
});
