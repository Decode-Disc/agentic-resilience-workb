import { internal } from "@convex/_generated/api";
import { openMissionPiStorage } from "@convex/integrations/piStorage";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
    createRegistry,
    type DocumentId,
    Harness,
    ROOT_CONVERSATION_ID,
    type StorageWrite,
} from "@earendil-works/pi-durable";
import { getFunctionName } from "convex/server";
import { assert, expect, test } from "vitest";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";

const claim = internal.execution.piStore.claim;
const append = internal.execution.piStore.append;

test("a real Pi Harness reopens its retained conversation through Convex operations", async () => {
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "pi-harness",
        expectedGeneration: args.executionGeneration,
    });
    async function openAndRead(write: boolean) {
        return t.action(async (ctx) => {
            const storage = await openMissionPiStorage(
                ctx,
                missionId,
                args.executionGeneration,
                "writer",
                BACKGROUND_CONTEXT,
            );
            const harness = await Harness.open(
                storage,
                { models: createModels(), registry: createRegistry() },
                BACKGROUND_CONTEXT,
            );
            try {
                const root = await harness.root(BACKGROUND_CONTEXT);
                if (write)
                    await root.submit(
                        {
                            type: "write",
                            requestId: "retained",
                            entry: {
                                kind: "workbench.note",
                                data: { text: "exact original".repeat(48000) },
                            },
                        },
                        BACKGROUND_CONTEXT,
                    );
                return await root.entries(
                    { order: "ascending" },
                    20,
                    undefined,
                    BACKGROUND_CONTEXT,
                );
            } finally {
                await harness.close(BACKGROUND_CONTEXT);
            }
        });
    }
    const original = await openAndRead(true);
    expect(await openAndRead(false)).toEqual(original);
    expect(original.items).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                kind: "workbench.note",
                data: { text: "exact original".repeat(48000) },
            }),
        ]),
    );
});

test("a mission admits only one Pi writer until its lease expires", async () => {
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "pi-writer",
        expectedGeneration: args.executionGeneration,
    });
    const input = {
        missionId,
        expectedGeneration: args.executionGeneration,
        writer: "first",
    };
    const first = await t.mutation(claim, input);
    expect(await t.mutation(claim, input)).toEqual(first);
    await expect(
        t.mutation(claim, { ...input, writer: "second" }),
    ).rejects.toThrow("pi_writer_busy");
    await t.run((ctx) =>
        ctx.db.patch(first.sessionId, { leaseUntil: Date.now() - 1 }),
    );
    expect(
        await t.mutation(claim, { ...input, writer: "second" }),
    ).toMatchObject({ sessionId: first.sessionId, epoch: first.epoch + 1 });
    await expect(
        t.mutation(append, {
            ...first,
            sequence: 1,
            key: "old-writer",
            payload: "[]",
        }),
    ).rejects.toThrow("pi_writer_fenced");
});

test("a committed Pi append is reused and neither a conflicting payload nor a stale generation can replace it", async () => {
    const { t, args, visitorId } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "pi-append",
        expectedGeneration: args.executionGeneration,
    });
    const lease = await t.mutation(claim, {
        missionId,
        expectedGeneration: args.executionGeneration,
        writer: "first",
    });
    const input = { ...lease, sequence: 1, key: "commit", payload: "[]" };
    expect(await t.mutation(append, input)).toBe(1);
    expect(await t.mutation(append, input)).toBe(1);
    await expect(
        t.mutation(append, { ...input, payload: "[{}]" }),
    ).rejects.toThrow("pi_commit_conflict");
    expect(
        await t.run((ctx) =>
            ctx.db
                .query("piCommits")
                .withIndex("by_session_and_sequence", (q) =>
                    q.eq("sessionId", lease.sessionId),
                )
                .collect(),
        ),
    ).toHaveLength(1);
    await t.run((ctx) => ctx.db.patch(visitorId, { status: "revoked" }));
    await expect(
        t.mutation(append, { ...input, sequence: 2, key: "revoked" }),
    ).rejects.toThrow("not_authorized");
    await t.run(async (ctx) => {
        await ctx.db.patch(visitorId, { status: "active" });
        await ctx.db.patch(missionId, {
            generation: args.executionGeneration + 1,
        });
    });
    await expect(
        t.mutation(append, { ...input, sequence: 2, key: "stale" }),
    ).rejects.toThrow("pi_writer_fenced");
});

test("the Convex writer rejects a commit beyond retained replay capacity without advancing its sequence", async () => {
    const { PI_SESSION_MAX_BYTES } = await import("@convex/resourcePolicy");
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "pi-byte-limit",
        expectedGeneration: 4,
    });
    const lease = await t.mutation(claim, {
        missionId,
        expectedGeneration: 4,
        writer: "bounded",
    });
    await t.run((ctx) =>
        ctx.db.patch(lease.sessionId, {
            retainedBytes: PI_SESSION_MAX_BYTES - 1,
        }),
    );
    await expect(
        t.mutation(append, {
            ...lease,
            sequence: 1,
            key: "oversized",
            payload: "[]",
        }),
    ).rejects.toThrow("pi_storage_capacity");
    expect(await t.run((ctx) => ctx.db.get(lease.sessionId))).toMatchObject({
        sequence: 0,
        retainedBytes: PI_SESSION_MAX_BYTES - 1,
    });
    expect(await t.run((ctx) => ctx.db.query("piCommits").collect())).toEqual(
        [],
    );
});

test("a generation change fences an older mission writer without waiting for its obsolete lease", async () => {
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "generation-handover",
        expectedGeneration: args.executionGeneration,
    });
    const first = await t.mutation(claim, {
        missionId,
        expectedGeneration: args.executionGeneration,
        writer: "old-generation",
    });
    await t.run(async (ctx) => {
        await ctx.db.patch(args.runId, {
            executionGeneration: args.executionGeneration + 1,
        });
        await ctx.db.patch(missionId, {
            generation: args.executionGeneration + 1,
        });
    });
    const next = await t.mutation(claim, {
        missionId,
        expectedGeneration: args.executionGeneration + 1,
        writer: "new-generation",
    });
    expect(next.sessionId).toBe(first.sessionId);
    expect(next.epoch).toBe(first.epoch + 1);
    await expect(
        t.mutation(append, {
            ...first,
            sequence: 1,
            key: "late-generation",
            payload: "[]",
        }),
    ).rejects.toThrow("pi_writer_fenced");
});

test("fragment staging charges persisted bytes once, publishes only complete commits and fences a replaced writer", async () => {
    const { retainedTextParts } = await import(
        "@convex/execution/retainedText"
    );
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "staged-commit",
        expectedGeneration: 4,
    });
    const lease = await t.mutation(claim, {
        missionId,
        expectedGeneration: 4,
        writer: "fragment-writer",
    });
    const { manifest, parts } = retainedTextParts(
        JSON.stringify([{ id: 2, value: "🧭".repeat(180000) }]),
    );
    const first = {
        ...lease,
        key: "immutable",
        batch: { ...manifest, index: 0, contents: [parts[0] ?? ""] },
    };
    const textId = await t.mutation(
        internal.execution.piStore.stageCommit,
        first,
    );
    await t.mutation(internal.execution.piStore.stageCommit, first);
    expect(
        (await t.run((ctx) => ctx.db.get(lease.sessionId)))?.retainedBytes,
    ).toBe(new TextEncoder().encode(parts[0]).length);
    await expect(
        t.mutation(internal.execution.piStore.publishCommit, {
            ...lease,
            key: "immutable",
            sequence: 1,
            textId,
        }),
    ).rejects.toThrow("retained_text_incomplete");
    expect(
        (
            await t.query(internal.execution.piStore.scan, {
                ...lease,
                paginationOpts: { numItems: 1, cursor: null },
            })
        ).page,
    ).toHaveLength(0);
    // A batch that repeats the first fragment stores and charges only the new ones.
    await t.mutation(internal.execution.piStore.stageCommit, {
        ...first,
        batch: { ...manifest, index: 0, contents: parts },
    });
    const publication = {
        ...lease,
        key: "immutable",
        sequence: 1,
        textId,
    };
    expect(
        await t.mutation(internal.execution.piStore.publishCommit, publication),
    ).toBe(1);
    expect(
        await t.mutation(internal.execution.piStore.publishCommit, publication),
    ).toBe(1);
    expect(
        (await t.run((ctx) => ctx.db.get(lease.sessionId)))?.retainedBytes,
    ).toBe(manifest.sizeBytes);
    await t.run((ctx) =>
        ctx.db.patch(lease.sessionId, { leaseUntil: Date.now() - 1 }),
    );
    await t.mutation(claim, {
        missionId,
        expectedGeneration: 4,
        writer: "replacement",
    });
    await expect(
        t.mutation(internal.execution.piStore.stageCommit, first),
    ).rejects.toThrow("pi_writer_fenced");
    await expect(
        t.mutation(internal.execution.piStore.publishCommit, publication),
    ).rejects.toThrow("pi_writer_fenced");
});

type MissionStorage = Awaited<ReturnType<typeof openMissionPiStorage>>;

async function seedNumberingMission() {
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "pi-numbering",
        expectedGeneration: args.executionGeneration,
    });
    const open = (
        ctx: Parameters<typeof openMissionPiStorage>[0],
        writer = "writer",
    ) =>
        openMissionPiStorage(
            ctx,
            missionId,
            args.executionGeneration,
            writer,
            BACKGROUND_CONTEXT,
        );
    return { t, open };
}

const note = async (
    storage: MissionStorage,
    text: string,
): Promise<StorageWrite & { type: "entry" }> => ({
    type: "entry",
    value: {
        id: await storage.mintId(),
        conversationId: ROOT_CONVERSATION_ID,
        kind: "workbench.note",
        data: { text },
    },
});

const store = (storage: MissionStorage, writes: StorageWrite[]) =>
    storage.commit([writes], () => {}, BACKGROUND_CONTEXT);

const rootConversation: StorageWrite = {
    type: "conversation",
    value: { id: ROOT_CONVERSATION_ID },
};

test("records are numbered without a backend call and a reopen continues above the last stored document", async () => {
    const { t, open } = await seedNumberingMission();
    await t.action(async (ctx) => {
        const calls: string[] = [];
        const storage = await open({
            ...ctx,
            runQuery: async (reference, ...args) => {
                calls.push(getFunctionName(reference));
                return ctx.runQuery(reference, ...args);
            },
            runMutation: async (reference, ...args) => {
                calls.push(getFunctionName(reference));
                return ctx.runMutation(reference, ...args);
            },
        });
        const opened = calls.length;
        const entry = await note(storage, "first");
        const documentId = await storage.mintId<DocumentId>();
        expect(calls.slice(opened)).toEqual([]);
        await store(storage, [rootConversation, entry]);
        await store(storage, [
            {
                type: "document.create",
                record: {
                    id: documentId,
                    kind: "workbench.numbering",
                    key: "last",
                    scope: { kind: "session" },
                },
                content: { kind: "base", version: 1, value: {} },
            },
        ]);
        await storage.close(BACKGROUND_CONTEXT);
        const reopened = await open(ctx);
        await expect(reopened.mintId()).resolves.toBe(documentId + 1);
        await reopened.close(BACKGROUND_CONTEXT);
    });
});

test("a commit recovered after its lost acknowledgement is not numbered again", async () => {
    const { t, open } = await seedNumberingMission();
    await t.action(async (ctx) => {
        let lost = false;
        const storage = await open({
            ...ctx,
            runMutation: async (reference, ...args) => {
                const result = await ctx.runMutation(reference, ...args);
                if (
                    !lost &&
                    getFunctionName(reference) === "execution/piStore:append"
                ) {
                    lost = true;
                    throw new Error("lost_acknowledgement");
                }
                return result;
            },
        });
        const entry = await note(storage, "retained");
        await expect(
            store(storage, [rootConversation, entry]),
        ).resolves.toEqual({ kind: "stored", stored: 1 });
        expect(lost).toBe(true);
        await expect(storage.mintId()).resolves.toBe(entry.value.id + 1);
        await storage.close(BACKGROUND_CONTEXT);
        const reopened = await open(ctx);
        await expect(reopened.mintId()).resolves.toBe(entry.value.id + 1);
        await reopened.close(BACKGROUND_CONTEXT);
    });
});

test("a superseded writer cannot store a record it numbered and the replacement's records stay intact", async () => {
    const { t, open } = await seedNumberingMission();
    await t.action(async (ctx) => {
        const superseded = await open(ctx, "superseded");
        const late = await note(superseded, "late");
        const { sessionId } = superseded;
        assert(sessionId);
        await t.run((db) =>
            db.db.patch(sessionId, { leaseUntil: Date.now() - 1 }),
        );
        const replacement = await open(ctx, "replacement");
        const kept = await note(replacement, "kept");
        expect(kept.value.id).toBe(late.value.id);
        await store(replacement, [rootConversation, kept]);
        await expect(
            store(superseded, [rootConversation, late]),
        ).rejects.toThrow("pi_writer_fenced");
        await replacement.close(BACKGROUND_CONTEXT);
        const reopened = await open(ctx, "replacement");
        expect(
            await reopened.entry(kept.value.id, BACKGROUND_CONTEXT),
        ).toMatchObject({ entry: { data: { text: "kept" } } });
        await reopened.close(BACKGROUND_CONTEXT);
    });
});

test("a closed storage refuses to number records", async () => {
    const { t, open } = await seedNumberingMission();
    await t.action(async (ctx) => {
        const storage = await open(ctx);
        await storage.close(BACKGROUND_CONTEXT);
        await expect(storage.mintId()).rejects.toThrow("pi_storage_closed");
    });
});
