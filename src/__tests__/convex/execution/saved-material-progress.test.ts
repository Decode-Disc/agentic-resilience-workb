import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { afterEach, expect, test, vi } from "vitest";
import {
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    seedInspectedEvidence,
    startRetainedInspection,
} from "@/__tests__/setup/source-preparation";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function captureReference(captureId: Id<"sourceCaptures">) {
    return documentaryReference({ issuer: "capture", captureId });
}

test("overlapping search results count each inspected passage only once", async () => {
    const text = [
        "# Recurring fees",
        "Subscription pricing includes recurring fees.",
        "# Annual cycles",
        "Subscription pricing follows annual cycles.",
    ].join("\n\n");
    const { t, args, captureId } = await seedInspectedEvidence({ text });
    vi.stubGlobal(
        "fetch",
        vi.fn(() => {
            throw new Error("Unexpected external I/O");
        }),
    );
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "overlapping-search-progress",
        expectedGeneration: 4,
    });

    const searchResults: string[][] = [];
    for (const [index, query] of [
        "subscription",
        "recurring",
        "annual",
    ].entries()) {
        const requestId = await t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration: 4,
                cause: `search-${index}`,
                input: {
                    kind: "search_available_material",
                    reference: captureReference(captureId),
                    query,
                },
            },
        );
        const outcome = await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 4,
        });
        expect(outcome.kind).toBe("success");
        if (outcome.kind === "success") {
            searchResults.push(
                JSON.parse(outcome.valueJson).passages.map(
                    (passage: { exactQuote: string }) => passage.exactQuote,
                ),
            );
        }
    }

    expect(searchResults.map((quotes) => quotes.length)).toEqual([2, 1, 1]);
    const mission = await t.run((ctx) => ctx.db.get(missionId));
    expect(mission?.progressKeys).toHaveLength(2);
});

test.each([
    "cold",
    "warm",
] as const)("a %s saved-material context read verifies and loads its capture once", async (indexState) => {
    const { t, args, userId, sourceId, captureId, text } =
        await seedInspectedEvidence();
    if (indexState === "warm")
        await t
            .withIdentity({ subject: userId })
            .action(api.sourceRetrievalActions.ensureApprovedSourceIndex, {
                runId: args.runId,
                corpusRevisionId: args.corpusRevisionId,
                sourceId,
            });
    const quotation =
        "ServiceNow provides workflow software through its platform.";
    const startOffset = text.indexOf(quotation);
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: `single-capture-context-read-${indexState}`,
        expectedGeneration: args.executionGeneration,
    });
    const searchRequestId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: args.executionGeneration,
            cause: "search-context",
            input: {
                kind: "search_available_material",
                reference: captureReference(captureId),
                query: "workflow",
            },
        },
    );
    const searchOutcome = await dispatchFixtureOperation(t, {
        requestId: searchRequestId,
        expectedGeneration: args.executionGeneration,
    });
    expect(searchOutcome.kind).toBe("success");
    if (searchOutcome.kind !== "success")
        throw new Error("Expected search passage");
    const passageReference: string = JSON.parse(searchOutcome.valueJson)
        .passages[0].reference;
    const readCapture = vi.spyOn(Blob.prototype, "text");
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: args.executionGeneration,
        cause: "read-context",
        input: { kind: "read_in_context", reference: passageReference },
    });

    const outcome = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: args.executionGeneration,
    });

    expect(outcome.kind).toBe("success");
    if (outcome.kind === "success") {
        const value = JSON.parse(outcome.valueJson);
        expect(value).toMatchObject({
            kind: "read_in_context",
            captureId: expect.any(String),
            contentHash: expect.any(String),
            indexedPassage: { passageOrder: 0, exactQuote: quotation },
        });
        expect(value.text).toContain(quotation);
        expect(value.range.startOffset).toBeLessThanOrEqual(startOffset);
        expect(value.range.endOffset).toBeGreaterThanOrEqual(
            startOffset + quotation.length,
        );
    }
    expect(readCapture).toHaveBeenCalledTimes(1);
});

test.each([
    ["missing", "refused", "capture_identity_conflict"],
    ["corrupt", "unavailable", "capture_corrupt"],
    ["revoked", "refused", "not_authorized"],
] as const)("saved-material context reads preserve the %s capture refusal", async (condition, kind, code) => {
    const { t, args, captureId, visitorId } = await seedInspectedEvidence();
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: `context-refusal-${condition}`,
        expectedGeneration: args.executionGeneration,
    });
    if (condition === "corrupt")
        await t.run((ctx) =>
            ctx.db.patch(captureId, { contentHash: "corrupt" }),
        );
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: args.executionGeneration,
        cause: `context-refusal-${condition}`,
        input: {
            kind: "read_in_context",
            reference: captureReference(captureId),
        },
    });
    if (condition === "missing")
        await t.run(async (ctx) => {
            const capture = await ctx.db.get(captureId);
            if (!capture?.storageId) throw new Error("Missing fixture capture");
            await ctx.storage.delete(capture.storageId);
        });
    const piLease = await claimFixturePiLease(
        t,
        missionId,
        args.executionGeneration,
    );
    if (condition === "revoked")
        await t.run((ctx) => ctx.db.patch(visitorId, { status: "revoked" }));

    expect(
        await dispatchFixtureOperation(t, {
            requestId,
            piLease,
            expectedGeneration: args.executionGeneration,
        }),
    ).toMatchObject({ kind, code });
});

test("Workbench records the unit progress key of a successful contextual reading", async () => {
    const { t, args, sourceId, userId } = await seedInspectedEvidence();
    await t.run(async (ctx) => {
        const framingId = await ctx.db.insert("framingRevisions", {
            runId: args.runId,
            revision: 1,
            content: { scope: "Workflow platform", questions: [] },
            contentHash: "fixture",
            requestKey: "fixed",
            origin: "analyst",
            createdAt: Date.now(),
        });
        await ctx.db.patch(args.runId, {
            startMode: "framed",
            fixedFramingRevisionId: framingId,
            currentFramingRevisionId: framingId,
        });
    });
    const client = t.withIdentity({ subject: userId });
    await client.mutation(api.execution.conversations.submit, {
        runId: args.runId,
        requestKey: "reading",
        text: "Inspect the retained passage",
        delivery: "queue",
    });
    const turn = await t.mutation(internal.execution.conversations.startTurn, {
        runId: args.runId,
        definitionId: "workbench_v1",
        scope: { kind: "workbench_v1" },
        simulation: false,
    });
    if (!turn) throw new Error("Expected Workbench turn");
    const context = await t.query(internal.execution.context.build, {
        missionId: turn.missionId,
        expectedGeneration: 1,
    });
    if (context.kind !== "ready") throw new Error("Expected Workbench context");
    const material = JSON.parse(
        context.inputJson,
    ).domain.availableMaterials.find(
        (item: { sourceId: string }) => item.sourceId === sourceId,
    );
    const readingReference: string = material.readingReferences[0].reference;
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId: turn.missionId,
        expectedGeneration: 1,
        cause: "context-reading",
        input: { kind: "read_in_context", reference: readingReference },
    });
    const outcome = await dispatchFixtureOperation(t, {
        requestId,
        expectedGeneration: 1,
    });
    expect(outcome).toMatchObject({
        kind: "success",
        progressKey: expect.any(String),
    });
    if (
        outcome.kind !== "success" ||
        !("progressKey" in outcome) ||
        !outcome.progressKey
    )
        throw new Error("Expected successful reading");
    expect(await t.run((ctx) => ctx.db.get(turn.missionId))).toMatchObject({
        progressKeys: [outcome.progressKey],
    });
});

test("documentary search pages reach passages beyond the first response and refuse a changed search scope", async () => {
    const text = Array.from(
        { length: 90 },
        (_, index) =>
            `# Section ${index}\n\nSubscription revenue relates to section ${index}. ${"Subscription conditions remain specific. ".repeat(50)}`,
    ).join("\n\n");
    const { t, args, captureId } = await seedInspectedEvidence({ text });
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "paged-search",
        expectedGeneration: 4,
    });
    let readCount = 0;
    const read = async (query: string, continuation?: string) => {
        const requestId = await t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration: 4,
                cause: `search:${++readCount}`,
                input: {
                    kind: "search_available_material",
                    reference: captureReference(captureId),
                    query,
                    ...(continuation ? { continuation } : {}),
                },
            },
        );
        return dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 4,
        });
    };
    const first = await read("Subscription");
    expect(first.kind).toBe("success");
    if (first.kind !== "success") throw new Error("Expected material");
    const page = JSON.parse(first.valueJson);
    expect(page.continuation).toEqual(expect.any(String));
    const seen = new Set<number>(
        page.passages.map(
            (passage: { passageOrder: number }) => passage.passageOrder,
        ),
    );
    let continuation: string | null = page.continuation;
    while (continuation) {
        const result = await read("Subscription", continuation);
        if (result.kind !== "success") throw new Error(JSON.stringify(result));
        const next = JSON.parse(result.valueJson);
        for (const passage of next.passages) {
            expect(seen.has(passage.passageOrder)).toBe(false);
            seen.add(passage.passageOrder);
        }
        continuation = next.continuation;
    }
    expect(seen.size).toBeGreaterThan(64);
    expect(await read("Annual", page.continuation)).toMatchObject({
        kind: "refused",
        code: "material_continuation_invalid",
    });
});

test("requested context ranges continue with exact Unicode offsets", async () => {
    const text = `# Documentary context\n\n${"Reported qualification 🧭 with a specific limitation. ".repeat(1000)}`;
    const { t, args, captureId } = await seedInspectedEvidence({ text });
    const missionId = await startRetainedInspection(t, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        requestKey: "context-pages",
        expectedGeneration: 4,
    });
    let count = 0;
    const read = async (reference: string) => {
        const requestId = await t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration: 4,
                cause: `context-page-${++count}`,
                input: {
                    kind: "read_in_context",
                    reference,
                },
            },
        );
        const result = await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 4,
        });
        if (result.kind !== "success") throw new Error(JSON.stringify(result));
        return JSON.parse(result.valueJson);
    };
    const searchRequestId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 4,
            cause: "context-page-search",
            input: {
                kind: "search_available_material",
                reference: captureReference(captureId),
                query: "Reported",
            },
        },
    );
    const searchOutcome = await dispatchFixtureOperation(t, {
        requestId: searchRequestId,
        expectedGeneration: 4,
    });
    if (searchOutcome.kind !== "success")
        throw new Error(JSON.stringify(searchOutcome));
    const focalReference: string = JSON.parse(searchOutcome.valueJson)
        .passages[0].reference;
    await read(focalReference);
    const before = await t.run((ctx) => ctx.db.get(missionId));
    let page = await read(captureReference(captureId));
    expect(page.range.startOffset).toBe(0);
    let recovered = page.text;
    let end = page.range.endOffset;
    while (page.nextReference) {
        page = await read(page.nextReference);
        expect(page.range.startOffset).toBe(end);
        recovered += page.text;
        end = page.range.endOffset;
    }
    expect(recovered).toBe(text);
    const afterKeys = (await t.run((ctx) => ctx.db.get(missionId)))
        ?.progressKeys;
    expect(afterKeys).toEqual(
        expect.arrayContaining(before?.progressKeys ?? []),
    );
});

test.each([
    "native-message",
    "native-data",
    "unexpected",
] as const)("documentary continuation leaves native cursor failures unavailable (%s)", async (failure) => {
    const f = await seedInspectedEvidence({
        text: Array.from(
            { length: 70 },
            (_, index) =>
                `# Section ${index}\n\nSubscription revenue depends on section ${index}.`,
        ).join("\n\n"),
    });
    const missionId = await startRetainedInspection(f.t, {
        runId: f.args.runId,
        corpusRevisionId: f.args.corpusRevisionId,
        requestKey: "invalid-documentary-continuation",
        expectedGeneration: 4,
    });
    let sequence = 0;
    const read = async (input: {
        kind: "search_available_material";
        reference: string;
        query: string;
        continuation?: string;
    }) => {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration: 4,
                cause: `continuation-${++sequence}`,
                input,
            },
        );
        return dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 4,
        });
    };
    const initial = await read({
        kind: "search_available_material",
        reference: captureReference(f.captureId),
        query: "Subscription",
    });
    if (initial.kind !== "success") throw new Error("Expected initial search");
    const continuation: string = JSON.parse(initial.valueJson).continuation;
    expect(continuation).toEqual(expect.any(String));
    const before = await f.t.run((ctx) => ctx.db.get(missionId));
    const { searchApprovedSourceForMission } = await import(
        "@convex/sourceRetrieval"
    );
    const registered =
        searchApprovedSourceForMission as typeof searchApprovedSourceForMission & {
            _handler(
                ctx: QueryCtx,
                args: FunctionArgs<
                    typeof internal.sourceRetrieval.searchApprovedSourceForMission
                >,
            ): Promise<
                FunctionReturnType<
                    typeof internal.sourceRetrieval.searchApprovedSourceForMission
                >
            >;
        };
    const original = registered._handler;
    const nativeError =
        failure === "native-data"
            ? new ConvexError({
                  isConvexSystemError: true,
                  paginationError: "InvalidCursor",
              })
            : new Error(
                  failure === "unexpected"
                      ? "database_unavailable"
                      : "InvalidCursor: malformed pagination cursor",
              );
    // convex-test uses JSON cursors; emulate only the native database error at paginate.
    const observeDatabase = (target: object): object =>
        new Proxy(target, {
            get(object, key, receiver) {
                const value: unknown = Reflect.get(object, key, receiver);
                if (typeof value !== "function") return value;
                return (...params: unknown[]) => {
                    if (key === "paginate") throw nativeError;
                    const result: unknown = Reflect.apply(
                        value,
                        object,
                        params,
                    );
                    return ["query", "withSearchIndex"].includes(String(key)) &&
                        result &&
                        typeof result === "object"
                        ? observeDatabase(result)
                        : result;
                };
            },
        });
    const spy = vi
        .spyOn(registered, "_handler")
        .mockImplementation((ctx, args) =>
            original(
                { ...ctx, db: observeDatabase(ctx.db) as QueryCtx["db"] },
                args,
            ),
        );
    try {
        const outcome = await read({
            kind: "search_available_material",
            reference: captureReference(f.captureId),
            query: "Subscription",
            continuation: JSON.stringify({
                ...JSON.parse(continuation),
                cursor: "malformed-native",
            }),
        });
        expect(outcome).toMatchObject({
            kind: "unavailable",
            code: "operation_outcome_unknown",
        });
        expect(
            (await f.t.run((ctx) => ctx.db.get(missionId)))?.progressKeys,
        ).toEqual(before?.progressKeys);
    } finally {
        spy.mockRestore();
    }
});

test("an empty search leaves inspection incomplete until a passage is displayed", async () => {
    const { t, args, captureId } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        expectedGeneration: 4,
        requestKey: "inspect-missing-then-observed",
    });
    const reference = JSON.stringify({
        issuer: "capture",
        captureId,
        version: 2,
    });
    for (const [query, matched] of [
        ["zxrmq", false],
        ["workflow", true],
    ] as const) {
        const requestId = await t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration: 4,
                cause: query,
                input: { kind: "search_available_material", reference, query },
            },
        );
        const outcome = await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: 4,
        });
        expect(outcome.kind, JSON.stringify(outcome)).toBe("success");
        if (outcome.kind !== "success")
            throw Error("Expected completed search");
        const result = JSON.parse(outcome.valueJson);
        expect(result.captureId).toBe(captureId);
        expect(result.passages.length > 0).toBe(matched);
        expect(
            (await t.run((ctx) => ctx.db.get(missionId)))?.obligations,
        ).toEqual(matched ? [] : ["inspect_saved_material"]);
    }
});
