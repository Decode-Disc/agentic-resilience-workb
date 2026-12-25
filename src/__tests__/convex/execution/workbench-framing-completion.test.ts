import { readFramingChronology } from "@convex/domain/framingChronology";
import { verifyFramingPublication } from "@/__tests__/setup/framing-chronology";
import {
    ignoringFirstReply,
    nativePiFixtureRoute,
    nativeTextReply,
} from "@/__tests__/setup/pi-native";

const dnsLookup = vi.hoisted(() =>
    vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
);
vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    return {
        ...actual,
        default: { ...actual, lookup: dnsLookup },
        lookup: dnsLookup,
    };
});

import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { currentVersions } from "@convex/execution/agentAuthorityCatalog";
import {
    retainedTextParts,
    stageRetainedText,
} from "@convex/execution/retainedText";
import {
    MAX_VALIDATION_FEEDBACK_ISSUES,
    PERSISTENCE_PAGE_SIZE,
    TEXT_FRAGMENT_CHARACTERS,
} from "@convex/resourcePolicy";
import { readResponseFacts } from "@convex/responseControlCore";
import { readVerifiedQualificationText } from "@evaluations/qualification/sources";
import type { FunctionArgs } from "convex/server";
import { assert, expect, test, vi } from "vitest";
import savedEvidence from "@/__tests__/setup/fixtures/nvidia-citation-review.json";
import {
    beginFixtureInvocation,
    claimFixturePiLease,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import { readConversationPageWithBodies } from "@/__tests__/setup/retained-messages";
import { activateSourcesMission } from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";
import {
    seedWorkbench,
    workbenchAdmissionInput,
} from "@/__tests__/setup/workbench";

restoreTestGlobalsAfterEach();

// Spans, for this fixture: review skipped, review out of capacity, review complete.
const EVIDENCE_PADDING_ROWS = 40;
const SWEPT_DOCUMENT_LIMITS = { from: 100, to: 210 };

async function initialFraming(
    angle = "Can insurers bypass CCC during estimate review after the latest announcement?",
    simulation = true,
    enableResponseControl = false,
) {
    const version = currentVersions.workbench_v1;
    const f = await seedWorkbench(
        simulation,
        simulation ? undefined : nativePiFixtureRoute,
        undefined,
        angle,
        undefined,
        currentVersions.workbench_v1,
    );
    if (enableResponseControl) {
        await f.t.run((ctx) =>
            ctx.db.insert("responseControlSettings", {
                key: "global",
                revision: 1,
                enabled: true,
                model: "typesafe/jev-1.14",
                contradictionThreshold: 0.9,
                supportThreshold: 0.8,
                updatedAt: Date.now(),
            }),
        );
    }
    const turn = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation,
        },
    );
    assert(turn);
    expect(
        (await f.t.run((ctx) => ctx.db.get(turn.missionId)))?.definitionVersion,
    ).toBe(version);
    return { ...f, ...turn };
}

async function complete(
    f: Awaited<ReturnType<typeof initialFraming>>,
    taskKey = "prose-only",
) {
    const provenance =
        (await f.t.run((ctx) => ctx.db.get(f.missionId)))?.provenance ??
        "simulation";
    const invocation = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 1,
        taskKey,
        provenance,
        nativeInput: await workbenchAdmissionInput(f.t, f.missionId),
    });
    assert(invocation.kind === "ready");
    return f.t.mutation(internal.execution.invocations.finish, {
        invocationId: invocation.invocationId,
        expectedGeneration: 1,
        response: {
            kind: "complete",
            text: "I propose examining workflow control, alternatives and the announcement. Which announcement do you mean?",
        },
    });
}

test("initial framing cannot publish a prose-only program", async () => {
    const f = await initialFraming();
    const before = await f.t.run((ctx) => ctx.db.get(f.runId));
    const finished = await complete(f);
    expect(finished).toMatchObject({
        kind: "blocked",
        code: "completion_correction_required",
        correction: { code: "framing_program_required" },
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1, content: { scope: "", questions: [] } });
    const messages = await readConversationPageWithBodies(f.client, {
        runId: f.runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        messages.page.filter((message) => message.role === "assistant"),
    ).toEqual([]);
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    expect(run?.reservationStatus).toBe(before?.reservationStatus);
    expect(run?.researchStartedAt).toBeUndefined();
    expect(run?.fixedFramingRevisionId).toBeUndefined();
});

const content = {
    scope: "Insurer estimate review",
    questions: [
        {
            id: "control",
            shortLabel: "Control",
            text: "Who can change validation rules?",
            rationale: "Locate workflow authority.",
        },
    ],
};

test("initial completion preserves an already saved analyst program", async () => {
    const f = await initialFraming();
    await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: 1,
        requestKey: "analyst-program",
        content,
    });
    expect(await complete(f)).toMatchObject({ kind: "completed" });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 2, content });
});

test("repeated missing-program completion permits correction beyond three invocations", async () => {
    const f = await initialFraming();
    for (let attempt = 0; attempt < 5; attempt++) {
        expect(await complete(f, `prose-${attempt}`)).toMatchObject({
            kind: "blocked",
            code: "completion_correction_required",
        });
    }
    expect(await f.t.run((ctx) => ctx.db.get(f.missionId))).toMatchObject({
        status: "ready",
        noProgressTurns: 5,
    });
    const message = await f.t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", f.turnId))
            .first(),
    );
    assert(message);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "corrected-program",
            input: {
                kind: "adjust_framing",
                messageId: message._id,
                expectedRevision: 1,
                content,
                eventBasis: { kind: "none" },
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "success" });
    expect(await complete(f, "saved-completion")).toMatchObject({
        kind: "completed",
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 2, content });
    const history = await readConversationPageWithBodies(f.client, {
        runId: f.runId,
        paginationOpts: { numItems: 20, cursor: null },
    });
    expect(
        history.page.filter((message) => message.role === "assistant"),
    ).toHaveLength(1);
});

test.each([
    "cancel",
    "start",
] as const)("%s wins over a pending initial completion correction", async (action) => {
    const f = await initialFraming();
    expect(await complete(f)).toMatchObject({
        code: "completion_correction_required",
    });
    const invocation = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 1,
        taskKey: "pending-correction",
        provenance: "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, f.missionId),
    });
    assert(invocation.kind === "ready");
    if (action === "cancel") {
        await f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: f.turnId,
        });
    } else {
        await activateSourcesMission(f.t);
        await f.client.mutation(api.framing.save, {
            runId: f.runId,
            expectedRevision: 1,
            requestKey: "analyst-before-start",
            content,
        });
        await f.client.mutation(api.framing.startResearch, {
            runId: f.runId,
            expectedRevision: 2,
            requestKey: "start-during-correction",
        });
    }
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: invocation.invocationId,
        expectedGeneration: 1,
        response: { kind: "complete", text: "The obsolete proposal is ready." },
    });
    expect(finished).toMatchObject({ kind: "blocked" });
    expect(
        (
            await readConversationPageWithBodies(f.client, {
                runId: f.runId,
                paginationOpts: { numItems: 20, cursor: null },
            })
        ).page.filter((message) => message.role === "assistant"),
    ).toEqual([]);
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject(
        action === "start"
            ? { revision: 2, content }
            : { revision: 1, content: { scope: "", questions: [] } },
    );
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    if (action === "start")
        expect(run?.fixedFramingRevisionId).toBe(run?.currentFramingRevisionId);
    else expect(run?.researchStartedAt).toBeUndefined();
});

test("preservation steering during initial correction leaves the empty draft untouched", async () => {
    const f = await initialFraming();
    expect(await complete(f)).toMatchObject({
        code: "completion_correction_required",
    });
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        turnId: f.turnId,
        requestKey: "preserve-after-proposal",
        text: "Keep the research program unchanged.",
        delivery: "steer",
    });
    expect(await complete(f, "preservation")).toMatchObject({
        kind: "completed",
    });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1, content: { scope: "", questions: [] } });
});

async function saveAmbiguousProgram(simulation: boolean) {
    const angle = "Insurer estimate review after the latest announcement";
    const f = await initialFraming(angle, simulation);
    const message = await f.t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", f.turnId))
            .first(),
    );
    assert(message);
    const id = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 1,
        cause: "save-ambiguous",
        input: {
            kind: "adjust_framing",
            expectedRevision: 1,
            messageId: message._id,
            content: { ...content, scope: angle },
            eventBasis: {
                kind: "unresolved_event",
                activityExcerpt: angle,
                eventPhrase: "latest announcement",
                candidates: [],
            },
        },
    });
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: id,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "success" });
    return { f, message, id };
}

test("a read after the save does not refuse the reply", async () => {
    const { f, message, id } = await saveAmbiguousProgram(true);
    // Replay an adopted reading whose wall clock precedes the write but whose journal sequence follows it.
    const addReading = (
        ordinal: number,
        kind: "acquire_document" | "read_in_context" = "acquire_document",
    ) =>
        f.t.run(async (ctx) => {
            const write = await ctx.db.get(id);
            assert(write?.admissionEventId);
            const cause = await ctx.db.get(write.admissionEventId);
            assert(cause && cause.sequence !== undefined);
            const { _id, _creationTime, effect, admissionEventId, ...row } =
                write;
            const url = "https://example.org/event";
            const archived = savedEvidence.operations.find(
                (op) => op.input.kind === kind,
            );
            assert(archived?.input.reference && archived.outcome.valueJson);
            assert(write.effect?.pin.kind === "framing_revision");
            const read = await ctx.db.insert("agentOperationRequests", {
                ...row,
                logicalKey: `post-save-read-${ordinal}`,
                pin: {
                    kind: "documentary_v1" as const,
                    scope: {
                        kind: "framing" as const,
                        cause: {
                            messageId: message._id,
                            instructionVersion: write.instructionVersion ?? 0,
                        },
                        revisionId: write.effect.pin.revisionId,
                    },
                    target: {
                        kind: "acquisition" as const,
                        canonicalUrl: url,
                        requestInputHash: "f".repeat(64),
                    },
                },
                input: { kind, reference: archived.input.reference },
                completedAt: 1,
            });
            const { _id: eventId, _creationTime: creation, ...event } = cause;
            const readCause = await ctx.db.insert("agentExecutionEvents", {
                ...event,
                requestId: read,
                sequence: cause.sequence + ordinal,
            });
            await ctx.db.patch(read, {
                admissionEventId: readCause,
                adoptedAt: 1,
                outcome: {
                    kind: "success",
                    // The first reading covers its own document, so later ones change the chronology.
                    valueJson:
                        ordinal === 1
                            ? JSON.stringify({
                                  ...JSON.parse(archived.outcome.valueJson),
                                  canonicalUrl: url,
                              })
                            : archived.outcome.valueJson,
                },
            });
        });
    await addReading(1);
    await addReading(2, "acquire_document");
    await addReading(3, "read_in_context");
    const facts = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId),
            run = await ctx.db.get(f.runId);
        assert(mission && run);
        return readResponseFacts(ctx, mission, run);
    });
    assert(facts.kind === "ready");
    expect(JSON.parse(facts.factsJson).chronology.postSaveReads).toBe(3);
    expect(new TextEncoder().encode(facts.factsJson).length).toBeLessThan(
        32 * 1024,
    );
    expect(await complete(f, "reply-after-reading")).toMatchObject({
        kind: "completed",
    });
    const audit = internal.execution.fixtures;
    const scope = { runId: f.runId, fixtureKey: "native-workbench" };
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            reservationKey: "qualification:native-workbench",
        }),
    );
    const published = (
        await f.t.query(audit.qualificationSnapshot, {
            ...scope,
            includePublishedReply: true,
        })
    ).publishedReply;
    assert(published);
    const other = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        const { _id, _creationTime, ...fields } = run;
        return ctx.db.insert("researchRuns", {
            ...fields,
            reservationKey: "qualification:other",
        });
    });
    await expect(
        f.t.query(audit.inspectPublishedReplyFragments, {
            runId: other,
            fixtureKey: "other",
            messageId: published.messageId,
            paginationOpts: { cursor: null, numItems: 1 },
        }),
    ).rejects.toThrow("Published reply unavailable");
    const text = await readVerifiedQualificationText(
        (paginationOpts) =>
            f.t.query(audit.inspectPublishedReplyFragments, {
                ...scope,
                messageId: published.messageId,
                paginationOpts,
            }),
        published.contentHash,
    );
    expect(text).toContain("Framing saved");
    const longReply = "Saved framing. ".repeat(
        Math.ceil(
            (TEXT_FRAGMENT_CHARACTERS *
                PERSISTENCE_PAGE_SIZE.transcriptFragments) /
                15,
        ) + 2,
    );
    const { parts, manifest } = retainedTextParts(longReply);
    await f.t.run(async (ctx) => {
        const delivery = await ctx.db.get(published.messageId);
        assert(delivery?.bodyTextId);
        const previous = await ctx.db.get(delivery.bodyTextId);
        assert(previous);
        await ctx.db.patch(previous._id, {
            key: "previous-qualification-reply",
        });
        for (const [index, content] of parts.entries()) {
            const bodyTextId = await stageRetainedText(ctx, previous.key, {
                ...manifest,
                index,
                content,
            });
            if (index === parts.length - 1)
                await ctx.db.patch(delivery._id, {
                    bodyTextId,
                    contentHash: manifest.contentHash,
                    bodyContentHash: manifest.contentHash,
                });
        }
    });
    await expect(
        f.t.query(audit.inspectPublishedReplyFragments, {
            ...scope,
            messageId: published.messageId,
            paginationOpts: { cursor: null, numItems: 1 },
        }),
    ).rejects.toThrow("Published reply unavailable");
    await f.t.run((ctx) =>
        ctx.db.patch(f.turnId, { publicationHash: manifest.contentHash }),
    );
    let pages = 0;
    const exported = await readVerifiedQualificationText(
        (opts) => {
            pages++;
            return f.t.query(audit.inspectPublishedReplyFragments, {
                ...scope,
                messageId: published.messageId,
                paginationOpts: opts,
            });
        },
        manifest.contentHash,
        manifest.sizeBytes,
    );
    expect(pages).toBeGreaterThan(1);
    expect(exported).toBe(longReply);
    // Exercise the decision near the mission allowance with retained documentary payloads larger than a response review.
    for (let ordinal = 4; ordinal <= 127; ordinal++)
        await addReading(ordinal, "read_in_context");
    const measured = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        const requests = await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect();
        const result = await readFramingChronology(ctx, run, requests, {
            instructionVersion: 1,
            messages: [{ messageId: message._id }],
        });
        return {
            summary: result,
            raw: requests.reduce(
                (sum, r) =>
                    sum +
                    (r.outcome?.kind === "success"
                        ? Buffer.byteLength(r.outcome.valueJson)
                        : 0),
                0,
            ),
        };
    });
    expect(measured.raw).toBeGreaterThan(32 * 1024);
    expect(measured.summary?.postSaveReads).toBe(127);
    expect(Buffer.byteLength(JSON.stringify(measured.summary))).toBeLessThan(
        1024,
    );
});

test.each([
    "editable",
    "preserved",
    "fixed",
])("an authorized documentary read after a steer leaves the reply publishable with %s framing", async (mode) => {
    const { f, id } = await saveAmbiguousProgram(false);
    const steerId = await f.client.mutation(
        api.execution.conversations.submit,
        {
            runId: f.runId,
            delivery: "steer",
            turnId: f.turnId,
            requestKey: "chronology-steer",
            text: "Please also check the latest press release at https://example.org/event.",
        },
    );
    const steer = await f.t.run(async (ctx) => {
        const turn = await ctx.db.get(f.turnId);
        const write = await ctx.db.get(id);
        const run = await ctx.db.get(f.runId);
        assert(
            turn?.instructionVersion === (write?.instructionVersion ?? 0) + 1,
        );
        assert(write?.effect?.pin.kind === "framing_revision");
        expect(run?.currentFramingRevisionId).toEqual(
            write.effect.pin.revisionId,
        );
        return {
            messageId: steerId,
            instructionVersion: turn.instructionVersion,
        };
    });
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(async (target: RequestInfo | URL) => {
            if (String(target).endsWith("/search"))
                return Response.json({
                    results: [
                        {
                            id: "new-event",
                            url: "https://example.org/event",
                            title: "New event",
                            publishedDate: "2026-11-17",
                        },
                    ],
                });
            if (String(target).endsWith("/contents"))
                return Response.json({
                    results: [
                        {
                            id: "new-event",
                            url: "https://example.org/event",
                            title: "New event",
                            publishedDate: "2026-11-17",
                            text: "New CCC release gives insurers control of claims estimate reviews. ".repeat(
                                100,
                            ),
                        },
                    ],
                });
            throw new Error("Unexpected live transport");
        }),
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            publicContextAllowance: { searches: 1, readings: 2 },
        }),
    );
    const searchId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 1,
        cause: "new-search-after-steer",
        input: {
            kind: "search_public_context",
            messageId: steer.messageId,
            query: "latest CCC announcement about insurer reviews",
        },
    });
    const search = await dispatchFixtureOperation(f.t, {
        requestId: searchId,
        expectedGeneration: 1,
    });
    assert(search.kind === "success", JSON.stringify(search));
    const reference = JSON.parse(search.valueJson).searchResults[0].reference;
    const readId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 1,
        cause: "new-document-after-steer",
        input: { kind: "acquire_document", reference },
    });
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: readId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "waiting" });
    const read = await f.t.action(
        internal.sourceCaptureActions.acquireDocument,
        { requestId: readId, expectedGeneration: 1, epoch: 1 },
    );
    assert(read?.kind === "success", JSON.stringify(read));
    const persistedRead = await f.t.run((ctx) => ctx.db.get(readId));
    expect(persistedRead?.adoptedAt).toBeDefined();
    expect(persistedRead?.instructionVersion).toEqual(steer.instructionVersion);
    if (mode === "preserved")
        await f.client.mutation(api.execution.conversations.submit, {
            runId: f.runId,
            turnId: f.turnId,
            requestKey: "preserve-program",
            delivery: "steer",
            text: "Keep the research program unchanged.",
        });
    if (mode === "fixed")
        await f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            assert(run);
            await ctx.db.patch(f.runId, {
                fixedFramingRevisionId: run.currentFramingRevisionId,
            });
        });
    await verifyFramingPublication(f);
}, 30000);

type FramingInput = Extract<
    FunctionArgs<typeof internal.execution.operations.enqueue>["input"],
    { kind: "adjust_framing" }
>;
type SaveOptions = Partial<
    Pick<FramingInput, "content" | "messageId" | "setAsideResults">
>;

type ChronologyFixtureDocument = {
    id: string;
    url: string;
    title: string;
    publishedDate?: string;
    text: string;
};

async function setupChronologyDocuments({
    enableResponseControl = false,
    extraDocuments = [] as ChronologyFixtureDocument[],
    searches = 1,
} = {}) {
    const f = await initialFraming(
        "Check review control after the workflow announcement.",
        false,
        enableResponseControl,
    );
    const message = await f.t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", f.turnId))
            .first(),
    );
    assert(message);
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const documents: ChronologyFixtureDocument[] = [
        {
            id: "older-release",
            url: "https://example.org/release",
            title: "Workflow assistant update",
            publishedDate: "2026-06-18",
            text: "Workflow assistant update adds asset sorting. ".repeat(100),
        },
        {
            id: "newer-commentary",
            url: "https://example.org/commentary",
            title: "Financial monetization thesis",
            publishedDate: "2026-09-03",
            text: "Financial monetization thesis on pricing tiers. ".repeat(
                100,
            ),
        },
        ...extraDocuments,
    ];
    let onOpenRouter: ((body: unknown, url: string) => Response) | undefined;
    vi.stubGlobal(
        "fetch",
        ignoringFirstReply(
            async (target: RequestInfo | URL, init?: RequestInit) => {
                const url = String(target);
                if (url.endsWith("/search"))
                    return Response.json({
                        results: documents.map(
                            ({ id, url: docUrl, title, publishedDate }) => ({
                                id,
                                url: docUrl,
                                title,
                                publishedDate,
                            }),
                        ),
                    });
                if (url.endsWith("/contents")) {
                    const targetUrl = JSON.parse(String(init?.body)).urls[0];
                    const found = documents.find(
                        (doc) => doc.url === targetUrl,
                    );
                    assert(found, `Unexpected URL: ${targetUrl}`);
                    return Response.json({ results: [found] });
                }
                if (onOpenRouter)
                    return onOpenRouter(
                        init?.body ? JSON.parse(String(init.body)) : undefined,
                        url,
                    );
                throw new Error(`Unexpected external boundary: ${url}`);
            },
        ),
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            publicContextAllowance: { searches, readings: 4 },
        }),
    );
    const searchPublicContext = async (
        query = "workflow announcement and commentary",
        messageId = message._id,
    ) => {
        const searchId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 1,
                cause: `search-${query}`,
                input: { kind: "search_public_context", messageId, query },
            },
        );
        const search = await dispatchFixtureOperation(f.t, {
            requestId: searchId,
            expectedGeneration: 1,
        });
        assert(search.kind === "success", JSON.stringify(search));
        return JSON.parse(search.valueJson).searchResults as {
            url: string;
            reference: string;
        }[];
    };
    const searchResults = await searchPublicContext();
    const acquireAndOpen = async (
        url: string,
        label: string,
        results = searchResults,
    ) => {
        const candidate = results.find((c) => c.url === url);
        assert(candidate);
        const acquireId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 1,
                cause: `acquire-${label}`,
                input: {
                    kind: "acquire_document",
                    reference: candidate.reference,
                },
            },
        );
        expect(
            await dispatchFixtureOperation(f.t, {
                requestId: acquireId,
                expectedGeneration: 1,
            }),
        ).toMatchObject({ kind: "waiting" });
        const acquired = await f.t.action(
            internal.sourceCaptureActions.acquireDocument,
            { requestId: acquireId, expectedGeneration: 1, epoch: 1 },
        );
        assert(acquired?.kind === "success");
        const doc = JSON.parse(acquired.valueJson);
        const searchMaterialId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 1,
                cause: `find-passage-${label}`,
                input: {
                    kind: "search_available_material",
                    reference: doc.readingReference,
                    query:
                        url === "https://example.org/release"
                            ? "Workflow assistant"
                            : "Financial monetization",
                },
            },
        );
        const matched = await dispatchFixtureOperation(f.t, {
            requestId: searchMaterialId,
            expectedGeneration: 1,
        });
        assert(matched.kind === "success");
        const passageRef = JSON.parse(matched.valueJson).passages[0].reference;
        const readId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 1,
                cause: `read-${label}`,
                input: { kind: "read_in_context", reference: passageRef },
            },
        );
        const opened = await dispatchFixtureOperation(f.t, {
            requestId: readId,
            expectedGeneration: 1,
        });
        assert(opened.kind === "success");
        return JSON.parse(opened.valueJson).reference as string;
    };
    const enqueueSave = (
        expectedRevision: number,
        options: SaveOptions &
            Pick<FramingInput, "eventBasis"> & { cause?: string },
    ) =>
        f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: options.cause ?? `save-${expectedRevision}`,
            input: {
                kind: "adjust_framing",
                expectedRevision,
                messageId: options.messageId ?? message._id,
                content: options.content ?? content,
                eventBasis: options.eventBasis,
                ...(options.setAsideResults
                    ? { setAsideResults: options.setAsideResults }
                    : {}),
            },
        });
    const save = async (...args: Parameters<typeof enqueueSave>) =>
        dispatchFixtureOperation(f.t, {
            requestId: await enqueueSave(...args),
            expectedGeneration: 1,
        });
    const savePublic = (
        expectedRevision: number,
        reference: string,
        label: string,
        options: SaveOptions & { cause?: string } = {},
    ) =>
        save(expectedRevision, {
            ...options,
            eventBasis: { kind: "public", label, references: [reference] },
        });
    return {
        f,
        message,
        searchResults,
        searchPublicContext,
        acquireAndOpen,
        enqueueSave,
        save,
        savePublic,
        setOpenRouter(handler: (body: unknown, url: string) => Response) {
            onOpenRouter = handler;
        },
    };
}

function referenceOf(
    searchResults: { url: string; reference: string }[],
    name: string,
) {
    const found = searchResults.find(
        (result) => result.url === `https://example.org/${name}`,
    );
    assert(found);
    return found.reference;
}

function setAside(
    searchResults: { url: string; reference: string }[],
    ...names: string[]
) {
    return [
        {
            references: names.map((name) => referenceOf(searchResults, name)),
            reason: "Pricing commentary does not change the workflow event.",
        },
    ];
}

async function currentRevision(f: Awaited<ReturnType<typeof initialFraming>>) {
    return (await f.client.query(api.framing.get, { runId: f.runId }))
        ?.revision;
}

const UNHANDLED = {
    kind: "refused",
    code: "framing_search_results_unhandled",
};

async function setupUnreadCommentary(
    options?: Parameters<typeof setupChronologyDocuments>[0],
) {
    const setup = await setupChronologyDocuments(options);
    const release = await setup.acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    return { ...setup, release };
}

test("a program is refused while a newer search result is neither read nor set aside", async () => {
    const { f, searchResults, release, savePublic } =
        await setupUnreadCommentary();
    const outcome = await savePublic(1, release, "Workflow assistant update");
    expect(outcome).toMatchObject(UNHANDLED);
    assert("issues" in outcome);
    const text = (outcome.issues ?? [])
        .map((issue) => issue.expected)
        .join("\n");
    expect(text).toContain("1 search result");
    expect(text).toContain(
        `${referenceOf(searchResults, "commentary")}: published 2026-09-03, title "Financial monetization thesis"`,
    );
    expect(text).toContain("setAsideResults");
    expect(text).toContain("Read it");
    expect(await currentRevision(f)).toBe(1);
});

test("a set-aside result with a reason lets the program be saved", async () => {
    const { f, searchResults, release, savePublic } =
        await setupUnreadCommentary();
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            publicContextAllowance: { searches: 0, readings: 0 },
        }),
    );
    expect(
        await savePublic(1, release, "Workflow assistant update", {
            setAsideResults: setAside(searchResults, "commentary"),
        }),
    ).toMatchObject({ kind: "success" });
    expect(await currentRevision(f)).toBe(2);
});

test("a blank reason does not set a result aside", async () => {
    const { f, searchResults, release, savePublic } =
        await setupUnreadCommentary();
    expect(
        await savePublic(1, release, "Workflow assistant update", {
            setAsideResults: [
                {
                    references: [referenceOf(searchResults, "commentary")],
                    reason: "  ",
                },
            ],
        }),
    ).toMatchObject(UNHANDLED);
    expect(await currentRevision(f)).toBe(1);
});

test("one reason can set several results aside", async () => {
    const { f, searchResults, save } = await setupChronologyDocuments({
        extraDocuments: [
            {
                id: "undated-note",
                url: "https://example.org/note",
                title: "Undated note",
                text: "Undated note. ".repeat(100),
            },
        ],
    });
    const angle = "Check review control after the workflow announcement.";
    const unresolved = {
        content: { ...content, scope: angle },
        eventBasis: {
            kind: "unresolved_event" as const,
            activityExcerpt: angle,
            eventPhrase: "workflow announcement",
            candidates: [],
        },
    };
    const refused = await save(1, unresolved);
    expect(refused).toMatchObject(UNHANDLED);
    expect(JSON.stringify(refused)).toContain("2 search results");
    expect(JSON.stringify(refused)).not.toContain("Undated note");
    expect(JSON.stringify(refused)).not.toContain(
        referenceOf(searchResults, "note"),
    );
    expect(await currentRevision(f)).toBe(1);
    expect(
        await save(1, {
            ...unresolved,
            cause: "set-aside",
            setAsideResults: setAside(searchResults, "release", "commentary"),
        }),
    ).toMatchObject({ kind: "success" });
    expect(await currentRevision(f)).toBe(2);
});

const undatedDocument = (id: string, title = `Undated ${id}`) => ({
    id,
    url: `https://example.org/${id}`,
    title,
    text: `${title}. `.repeat(100),
});

function savedReceipt(outcome: { kind: string; valueJson?: string }) {
    assert(outcome.kind === "success" && outcome.valueJson);
    return JSON.parse(outcome.valueJson);
}

async function savedSummaries(f: Awaited<ReturnType<typeof initialFraming>>) {
    const work = await f.client.query(api.workbench.turnWork, {
        runId: f.runId,
        turnId: f.turnId,
    });
    return work.operations
        .filter(({ title }) => title === "Adjust the research program")
        .map(({ summary }) => summary);
}

test("unopened undated results never block a save and are listed by the application", async () => {
    const { f, searchResults, release, acquireAndOpen, savePublic } =
        await setupUnreadCommentary({
            extraDocuments: [
                undatedDocument("note", `Undated note ${"x".repeat(200)}`),
                undatedDocument("overview", "Financial monetization overview"),
            ],
        });
    await acquireAndOpen("https://example.org/commentary", "commentary");
    await acquireAndOpen("https://example.org/overview", "overview");
    const title = `Undated note ${"x".repeat(80)}...`;

    const outcome = await savePublic(1, release, "Workflow assistant update");

    expect(outcome).toMatchObject({ kind: "success" });
    expect(savedReceipt(outcome).undatedResultsNotOpened).toEqual({
        total: 1,
        results: [{ reference: referenceOf(searchResults, "note"), title }],
        setAsideReferences: [],
    });
    expect(await savedSummaries(f)).toEqual([
        `Research program updated. Not opened, publication date unknown: "${title}".`,
    ]);
});

test("a newer unread result is still refused without naming the undated one, which is listed once saved", async () => {
    const { f, searchResults, release, savePublic } =
        await setupUnreadCommentary({
            extraDocuments: [undatedDocument("note")],
        });
    const refused = await savePublic(1, release, "Workflow assistant update");
    expect(refused).toMatchObject(UNHANDLED);
    expect(JSON.stringify(refused)).toContain("1 search result");
    expect(JSON.stringify(refused)).not.toContain("Undated note");

    expect(
        await savePublic(1, release, "Workflow assistant update", {
            cause: "set-aside-both",
            setAsideResults: [
                ...setAside(searchResults, "commentary", "note"),
                {
                    references: [referenceOf(searchResults, "note")],
                    reason: "Technical page without a date.",
                },
            ],
        }),
    ).toMatchObject({ kind: "success" });
    expect((await savedSummaries(f)).at(-1)).toBe(
        'Research program updated. Results set aside: Pricing commentary does not change the workflow event. Not opened, publication date unknown: "Undated note".',
    );
});

test("an undated page set aside by another of its references is listed once", async () => {
    const { f, searchResults, searchPublicContext, release, savePublic } =
        await setupUnreadCommentary({
            searches: 2,
            extraDocuments: [undatedDocument("note")],
        });
    await searchPublicContext("the same pages again");

    await savePublic(1, release, "Workflow assistant update", {
        setAsideResults: [
            ...setAside(searchResults, "commentary"),
            {
                references: [referenceOf(searchResults, "note")],
                reason: "Technical page without a date.",
            },
        ],
    });

    expect(await savedSummaries(f)).toEqual([
        'Research program updated. Results set aside: Pricing commentary does not change the workflow event. Not opened, publication date unknown: "Undated note".',
    ]);
});

test("a long undated list is cut and keeps its total", async () => {
    const { f, release, searchResults, savePublic } =
        await setupUnreadCommentary();
    // One search returns few results: the retained row stands for several.
    const added = await f.t.run(async (ctx) => {
        const search = (
            await ctx.db.query("agentOperationRequests").collect()
        ).find((row) => row.input.kind === "search_public_context");
        assert(search?.outcome?.kind === "success");
        const value = JSON.parse(search.outcome.valueJson);
        const { publishedDate, ...shape } = value.searchResults[0];
        const notes = Array.from({ length: 18 }, (_, index) => {
            const name = String(index).padStart(2, "0");
            return {
                ...shape,
                url: `https://example.org/note-${name}`,
                title: `Undated note-${name}`,
                publishedAt: null,
                reference: `note:${name}`,
            };
        });
        value.searchResults.push(...notes);
        await ctx.db.patch(search._id, {
            outcome: { ...search.outcome, valueJson: JSON.stringify(value) },
        });
        return notes;
    });

    const outcome = await savePublic(1, release, "Workflow assistant update", {
        setAsideResults: [
            ...setAside(searchResults, "commentary"),
            {
                references: [added[17].reference],
                reason: "Technical page without a date.",
            },
        ],
    });

    const listed = savedReceipt(outcome).undatedResultsNotOpened;
    expect(listed.total).toBe(18);
    expect(listed.results).toHaveLength(MAX_VALIDATION_FEEDBACK_ISSUES);
    const [summary] = await savedSummaries(f);
    expect(summary).not.toContain("Technical page");
    expect(
        summary?.endsWith(
            '"Undated note-00", "Undated note-01", "Undated note-02" and 15 more.',
        ),
    ).toBe(true);
});

test("either reference of a page found twice sets it aside", async () => {
    const { f, searchResults, searchPublicContext, release, savePublic } =
        await setupUnreadCommentary({ searches: 2 });
    const repeated = await searchPublicContext("the same pages again");
    expect(referenceOf(repeated, "commentary")).not.toBe(
        referenceOf(searchResults, "commentary"),
    );
    expect(
        await savePublic(1, release, "Workflow assistant update", {
            setAsideResults: setAside(searchResults, "commentary"),
        }),
    ).toMatchObject({ kind: "success" });
    expect(await currentRevision(f)).toBe(2);
});

test("a later save keeps the results set aside under the same instruction", async () => {
    const { f, searchResults, release, savePublic } =
        await setupUnreadCommentary();
    expect(
        await savePublic(1, release, "Workflow assistant update", {
            setAsideResults: setAside(searchResults, "commentary"),
        }),
    ).toMatchObject({ kind: "success" });
    expect(await savePublic(2, release, "Reconciled June event")).toMatchObject(
        { kind: "success" },
    );
    expect(await currentRevision(f)).toBe(3);
});

async function steer(
    f: Awaited<ReturnType<typeof initialFraming>>,
    text: string,
) {
    return f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        turnId: f.turnId,
        delivery: "steer",
        requestKey: "new-instruction",
        text,
    });
}

/** A save that cites nothing, so every result its instruction found would be flagged. */
function openEventSave(activity: string) {
    return {
        content: { ...content, scope: activity },
        eventBasis: {
            kind: "unresolved_event" as const,
            activityExcerpt: activity,
            eventPhrase: "workflow announcement",
            candidates: [],
        },
    };
}

test("results found under an earlier instruction do not block a new one", async () => {
    const { f, save } = await setupChronologyDocuments();
    const activity = "Check claim routing after the workflow announcement.";
    const messageId = await steer(f, activity);
    expect(
        await save(1, { ...openEventSave(activity), messageId }),
    ).toMatchObject({ kind: "success" });
    expect(await currentRevision(f)).toBe(2);
});

test("a result set aside under an earlier instruction is not carried to a new one", async () => {
    const { f, searchResults, searchPublicContext, release, savePublic, save } =
        await setupUnreadCommentary({ searches: 2 });
    expect(
        await savePublic(1, release, "Workflow assistant update", {
            setAsideResults: setAside(searchResults, "commentary"),
        }),
    ).toMatchObject({ kind: "success" });
    const activity = "Check claim routing after the workflow announcement.";
    const messageId = await steer(f, activity);
    await searchPublicContext("claim routing", messageId);
    const outcome = await save(2, { ...openEventSave(activity), messageId });
    expect(outcome).toMatchObject(UNHANDLED);
    expect(JSON.stringify(outcome)).toContain("2 search results");
    expect(await currentRevision(f)).toBe(2);
});

test("field repairs and unhandled results arrive in one refusal", async () => {
    const { f, release, savePublic } = await setupUnreadCommentary();
    const outcome = await savePublic(1, release, "Workflow assistant update", {
        content: {
            ...content,
            questions: content.questions.map((question) => ({
                ...question,
                candidateIds: ["alpha"],
            })),
        },
    });
    expect(outcome).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        issues: expect.arrayContaining([
            expect.objectContaining({
                path: "content.questions[0].candidateIds",
            }),
            expect.objectContaining({ path: "setAsideResults" }),
        ]),
    });
    expect(await currentRevision(f)).toBe(1);
});

test("evidence volume never makes a save fail, whatever document budget remains", async () => {
    const { f, release, enqueueSave } = await setupUnreadCommentary();
    const requestId = await enqueueSave(1, {
        eventBasis: {
            kind: "public",
            label: "Workflow assistant update",
            references: [release],
        },
    });
    await f.t.run(async (ctx) => {
        const search = (
            await ctx.db.query("agentOperationRequests").collect()
        ).find((row) => row.input.kind === "search_public_context");
        assert(search);
        const { _id, _creationTime, ...row } = search;
        for (let index = 0; index < EVIDENCE_PADDING_ROWS; index++)
            await ctx.db.insert("agentOperationRequests", {
                ...row,
                logicalKey: `padding-${index}`,
            });
    });
    const args = {
        requestId,
        expectedGeneration: 1,
        piLease: await claimFixturePiLease(f.t, f.missionId, 1),
    };
    const results = new Set<string>();
    const rollback = new Error("rollback");
    const { from, to } = SWEPT_DOCUMENT_LIMITS;
    for (let documentsRead = from; documentsRead <= to; documentsRead++)
        await expect(
            f.t.run(async (ctx) => {
                // The production path: claim, save and settlement share one transaction.
                const outcome = await ctx.runMutation(
                    internal.execution.operations.executeLocal,
                    args,
                    { transactionLimits: { documentsRead } },
                );
                const effect = (
                    await ctx.db
                        .query("agentExecutionEvents")
                        .withIndex("by_mission_and_sequence", (q) =>
                            q.eq("missionId", f.missionId),
                        )
                        .collect()
                ).find(
                    (event) =>
                        event.kind === "operation_effect_applied" &&
                        event.requestId === requestId,
                );
                results.add(
                    outcome.kind === "success"
                        ? `saved:${effect?.protectedDiagnostic?.phase ?? "unreviewed"}`
                        : "code" in outcome
                          ? outcome.code
                          : outcome.kind,
                );
                throw rollback;
            }),
        ).rejects.toBe(rollback);
    expect([...results].sort()).toEqual([
        "framing_search_results_unhandled",
        "saved:effect_callback",
        "saved:unreviewed",
    ]);
}, 60000);

async function requestCount(f: Awaited<ReturnType<typeof initialFraming>>) {
    return (
        await f.t.run((ctx) =>
            ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .collect(),
        )
    ).length;
}

async function saveRequests(f: Awaited<ReturnType<typeof initialFraming>>) {
    return (
        await f.t.run((ctx) =>
            ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission_and_input_kind", (q) =>
                    q
                        .eq("missionId", f.missionId)
                        .eq("input.kind", "adjust_framing"),
                )
                .collect(),
        )
    ).map(({ _id, cause, effect }) => ({ _id, cause, applied: !!effect }));
}

test("the same program is saved once the missing result has been read, and replays keep their outcome", async () => {
    const { f, release, acquireAndOpen, enqueueSave, savePublic } =
        await setupUnreadCommentary();
    const enqueue = (cause: string) =>
        enqueueSave(1, {
            cause,
            eventBasis: {
                kind: "public",
                label: "Workflow update",
                references: [release],
            },
        });
    const dispatch = async (cause: string) => {
        const requestId = await enqueue(cause);
        return {
            requestId,
            outcome: await dispatchFixtureOperation(f.t, {
                requestId,
                expectedGeneration: 1,
            }),
        };
    };
    const first = await dispatch("first");
    expect(first.outcome).toMatchObject(UNHANDLED);
    await acquireAndOpen("https://example.org/commentary", "commentary");

    const rows = await requestCount(f);
    const replayedFirst = await dispatch("first");
    expect(replayedFirst.requestId).toBe(first.requestId);
    expect(replayedFirst.outcome).toMatchObject(UNHANDLED);
    expect(await requestCount(f)).toBe(rows);

    const second = await dispatch("second");
    expect(second.outcome).toMatchObject({ kind: "success" });
    expect(second.requestId).not.toBe(first.requestId);
    expect(await currentRevision(f)).toBe(2);

    // The saved revision has moved on, so admission refuses the replay before any effect.
    expect(
        await savePublic(1, release, "Workflow update", { cause: "second" }),
    ).toMatchObject({ code: "framing_version_conflict" });
    expect(await currentRevision(f)).toBe(2);
    expect((await saveRequests(f)).filter((row) => row.applied)).toEqual([
        { _id: second.requestId, cause: "second", applied: true },
    ]);
});

test("a third call is evaluated after two refusals, and a replayed second call keeps its own row", async () => {
    const { f, release, acquireAndOpen, savePublic } =
        await setupUnreadCommentary();
    const save = (cause: string) =>
        savePublic(1, release, "Workflow update", { cause });
    expect(await save("first")).toMatchObject(UNHANDLED);
    expect(await save("second")).toMatchObject(UNHANDLED);
    const refused = await saveRequests(f);
    expect(refused.map((row) => row.cause)).toEqual(["first", "second"]);
    expect(await save("second")).toMatchObject(UNHANDLED);
    expect(await saveRequests(f)).toEqual(refused);

    await acquireAndOpen("https://example.org/commentary", "commentary");
    expect(await save("third")).toMatchObject({ kind: "success" });
    expect(await currentRevision(f)).toBe(2);
});

test("a repeated provider call id in a later invocation is evaluated again, and the identical refusals still stop", async () => {
    const { f, release, acquireAndOpen } = await setupUnreadCommentary();
    const saveInNewInvocation = async (taskKey: string) => {
        // Only a simulated mission runs the repetition stop.
        await f.t.run((ctx) =>
            ctx.db.patch(f.missionId, { provenance: "simulation" }),
        );
        const begun = await beginFixtureInvocation(f.t, {
            missionId: f.missionId,
            expectedGeneration: 1,
            taskKey,
            provenance: "simulation",
            nativeInput: await workbenchAdmissionInput(f.t, f.missionId),
        });
        assert(begun.kind === "ready");
        const finished = await f.t.mutation(
            internal.execution.invocations.finish,
            {
                invocationId: begun.invocationId,
                expectedGeneration: 1,
                response: {
                    kind: "operations",
                    requests: [
                        {
                            callId: "save",
                            name: "adjust_framing",
                            inputJson: JSON.stringify({
                                content,
                                eventBasis: {
                                    kind: "public",
                                    label: "Workflow update",
                                    references: [release],
                                },
                            }),
                        },
                    ],
                },
            },
        );
        const [requestId] = finished.requestIds;
        assert(requestId, JSON.stringify(finished));
        const outcome = await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        });
        await f.t.mutation(internal.execution.invocationLifecycle.settle, {
            invocationId: begun.invocationId,
            expectedGeneration: 1,
        });
        return { requestId, outcome };
    };
    const repeated = () =>
        f.t.query(internal.execution.piControlReads.simulationRepetition, {
            missionId: f.missionId,
            expectedGeneration: 1,
        });
    const first = await saveInNewInvocation("first");
    expect(first.outcome).toMatchObject(UNHANDLED);
    expect(await repeated()).toBe(false);
    const second = await saveInNewInvocation("second");
    expect(second.outcome).toMatchObject(UNHANDLED);
    expect(second.requestId).not.toBe(first.requestId);
    expect(await repeated()).toBe(true);

    await acquireAndOpen("https://example.org/commentary", "commentary");
    expect((await saveInNewInvocation("third")).outcome).toMatchObject({
        kind: "success",
    });
});

test("a newer document read but not cited is reported with the save", async () => {
    const { f, release, acquireAndOpen, savePublic } =
        await setupUnreadCommentary();
    await acquireAndOpen("https://example.org/commentary", "commentary");
    const first = await savePublic(1, release, "Workflow assistant update");
    expect(first).toMatchObject({
        kind: "success",
        advisories: [{ code: "newer_documents_not_cited" }],
    });
    assert(first.kind === "success" && "advisories" in first);
    expect(JSON.parse(first.advisories?.[0]?.factsJson ?? "")).toMatchObject({
        total: 1,
        documents: [{ url: "https://example.org/commentary" }],
    });
    const later = await savePublic(2, release, "Reconciled June event");
    expect(later).toMatchObject({ kind: "success" });
    expect(later).not.toHaveProperty("advisories");
    expect(await currentRevision(f)).toBe(3);
});

async function chronologySummary(
    f: Awaited<ReturnType<typeof initialFraming>>,
    messageId: Id<"agentMessageDeliveries">,
) {
    return f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        const requests = await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect();
        return readFramingChronology(ctx, run, requests, {
            instructionVersion: 1,
            messages: [{ messageId }],
        });
    });
}

test("the chronology summary counts readings after the save and names newer uncited documents", async () => {
    const { f, message, searchResults, release, acquireAndOpen, savePublic } =
        await setupUnreadCommentary();
    await savePublic(1, release, "Workflow assistant update", {
        setAsideResults: setAside(searchResults, "commentary"),
    });
    expect(await chronologySummary(f, message._id)).toEqual({
        postSaveReads: 0,
        citedDates: ["2026-06-18 (day)"],
        observedDates: ["2026-06-18 (day)"],
        competingSearchResults: 1,
    });
    await acquireAndOpen("https://example.org/commentary", "commentary");
    expect(await chronologySummary(f, message._id)).toEqual({
        postSaveReads: 2,
        citedDates: ["2026-06-18 (day)"],
        observedDates: ["2026-06-18 (day)", "2026-09-03 (day)"],
        competingSearchResults: 0,
        newerObservedDocuments: [
            { date: "2026-09-03", title: "Financial monetization thesis" },
        ],
    });
});

test("pre-save read of a newer uncited document does not refuse publication", async () => {
    const { f, acquireAndOpen, savePublic } = await setupChronologyDocuments();
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await acquireAndOpen("https://example.org/commentary", "commentary");
    expect(
        await savePublic(
            1,
            releaseRef,
            "Workflow assistant update (June 2026)",
        ),
    ).toMatchObject({ kind: "success" });
    await verifyFramingPublication(f);
}, 30000);

test("rereading an already-read document post-save and re-saving adjust_framing does not loop", async () => {
    const { f, acquireAndOpen, savePublic } = await setupChronologyDocuments();
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await acquireAndOpen("https://example.org/commentary", "commentary");
    expect(
        await savePublic(
            1,
            releaseRef,
            "Workflow assistant update (June 2026)",
        ),
    ).toMatchObject({ kind: "success" });
    await acquireAndOpen("https://example.org/commentary", "reread-commentary");
    expect(
        await savePublic(2, releaseRef, "Reconciled June event only"),
    ).toMatchObject({ kind: "success" });
    await verifyFramingPublication(f);
}, 30000);

test("enabled semantic response control receives newerObservedDocuments and guides one corrective pass on a recency contradiction", async () => {
    const { f, acquireAndOpen, savePublic, setOpenRouter } =
        await setupChronologyDocuments({ enableResponseControl: true });
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await acquireAndOpen("https://example.org/commentary", "commentary-pre");
    expect(
        await savePublic(
            1,
            releaseRef,
            "Workflow assistant update (June 2026)",
        ),
    ).toMatchObject({ kind: "success" });
    const chatBodies: Array<Record<string, unknown>> = [];
    const decisionBodies: Array<Record<string, unknown>> = [];
    setOpenRouter((body, url) => {
        if (url.includes("output_modalities=decisions")) {
            return Response.json({
                data: [
                    {
                        id: "typesafe/jev-1.14",
                        context_length: 32768,
                        pricing: { prompt: "0.0000001", completion: "0" },
                        architecture: { output_modalities: ["decisions"] },
                    },
                ],
            });
        }
        if (url.includes("/api/alpha/decisions")) {
            decisionBodies.push(body as Record<string, unknown>);
            const first = decisionBodies.length === 1;
            return Response.json({
                model: "typesafe/jev-1.14",
                usage: {
                    prompt_tokens: 200,
                    completion_tokens: 1,
                    cost: 0.0001,
                },
                answers: {
                    assessment: {
                        type: "choice",
                        choice: first ? "contradicted" : "supported",
                        confidence: first ? 0.96 : 0.97,
                        probabilities: first
                            ? {
                                  supported: 0.02,
                                  contradicted: 0.96,
                                  insufficient_information: 0.02,
                              }
                            : {
                                  supported: 0.97,
                                  contradicted: 0.01,
                                  insufficient_information: 0.02,
                              },
                    },
                },
            });
        }
        chatBodies.push(body as Record<string, unknown>);
        if (chatBodies.length === 1)
            return nativeTextReply(
                "The June 18 update is the newest dated issuer announcement observed.",
            );
        if (chatBodies.length === 2)
            return nativeTextReply(
                "The June 18 update is anchored as the workflow event; the September 3 financial commentary is newer and held as context.",
            );
        throw new Error(`Unexpected chat generation ${chatBodies.length}`);
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(100),
        500,
    );
    expect(decisionBodies).toHaveLength(2);
    const firstDecision = decisionBodies[0] as {
        state: {
            authoritative_facts: {
                chronology?: {
                    citedDates: string[];
                    newerObservedDocuments?: Array<{
                        date: string;
                        title: string;
                    }>;
                };
            };
        };
        questions: { assessment: { instructions: string } };
    };
    expect(
        firstDecision.state.authoritative_facts.chronology
            ?.newerObservedDocuments,
    ).toEqual([
        {
            date: expect.stringContaining("2026-09-03"),
            title: "Financial monetization thesis",
        },
    ]);
    expect(firstDecision.questions.assessment.instructions).toContain(
        "newerObservedDocuments",
    );
    expect(chatBodies).toHaveLength(2);
    const correctiveSystem = JSON.stringify(chatBodies[1]);
    expect(correctiveSystem).toContain("Financial monetization thesis");
    expect(correctiveSystem).toContain("2026-09-03");
    const turn = await f.t.run((ctx) => ctx.db.get(f.turnId));
    expect(turn?.status).toBe("published");
    expect(turn?.responseControl?.summary).toEqual({
        status: "checked",
        support: 0.97,
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("agentTurnNotes").collect()),
    ).toEqual([
        expect.objectContaining({
            turnId: f.turnId,
            text: "The June 18 update is the newest dated issuer announcement observed.",
            replacedFor: "response_contradiction",
        }),
    ]);
}, 30000);

test("configurable campaign policy allows response controller on live workbench campaigns and rejects deterministic mode", async () => {
    const { configurableCampaignManifestSchema } = await import(
        "@convex/qualificationCampaignPolicy"
    );
    const base = {
        version: 2 as const,
        costAccountingPolicy: "known_final_v1" as const,
        key: "workbench-semantic-control-test",
        objective: "Verify workbench semantic control policy.",
        capability: "workbench" as const,
        mode: "live" as const,
        batteryHash: "0".repeat(64),
        expectations: [
            { id: "ccc-balanced", checks: ["recency-claim-supported"] },
        ],
        correctionPaths: ["convex/domain"],
        maximumLots: 2,
        repetitionsPerCandidate: 1,
        expiresAt: Date.now() + 3600_000,
        perLot: { model: 20, search: 0, acquisition: 0, costUsd: 1 },
        total: { model: 40, search: 0, acquisition: 0, costUsd: 2 },
        executionSurface: "backend" as const,
        configurations: [
            {
                id: "semantic-control",
                purpose: "quality" as const,
                models: {
                    workbench: {
                        model: "z-ai/glm-5.3-flash",
                        reasoning: "recommended" as const,
                    },
                },
                controllerModel: "typesafe/jev-1.14",
            },
        ],
        scenarios: [
            {
                id: "ccc-balanced",
                company: {
                    cik: "1818201",
                    name: "CCC Intelligent Solutions Holdings Inc.",
                    ticker: "CCCS",
                    websiteUrl: "https://www.cccis.com",
                },
                framing: {
                    scope: "Reference placeholder.",
                    questions: [
                        {
                            id: "resilience",
                            text: "Which workflow dependencies need documentary examination?",
                            shortLabel: "Resilience",
                            rationale: "Reference placeholder.",
                        },
                    ],
                },
                coveragePreset: "balanced" as const,
                steps: [
                    {
                        id: "framed",
                        action: "wait_for" as const,
                        state: "conversation_settled" as const,
                    },
                ],
            },
        ],
    };
    expect(configurableCampaignManifestSchema.safeParse(base).success).toBe(
        true,
    );
    expect(
        configurableCampaignManifestSchema.safeParse({
            ...base,
            mode: "deterministic",
            perLot: { model: 0, search: 0, acquisition: 0, costUsd: 0 },
            total: { model: 0, search: 0, acquisition: 0, costUsd: 0 },
        }).success,
    ).toBe(false);
});

test("the saved step shows why results were set aside, and a refused save says what is checked", async () => {
    const { f, searchResults, release, savePublic } =
        await setupUnreadCommentary();
    const references = [referenceOf(searchResults, "commentary")];
    const save = (
        revision: number,
        cause: string,
        setAsideResults?: SaveOptions["setAsideResults"],
    ) =>
        savePublic(revision, release, `Event ${cause}`, {
            cause,
            setAsideResults,
        });
    const savedSteps = async () => {
        const work = await f.client.query(api.workbench.turnWork, {
            runId: f.runId,
            turnId: f.turnId,
        });
        return work.operations.filter(
            ({ title }) => title === "Adjust the research program",
        );
    };

    expect(await save(1, "unhandled")).toMatchObject(UNHANDLED);
    await save(1, "set-aside", [
        { references, reason: "  They repeat the June announcement " },
        { references, reason: "They repeat the June announcement" },
        { references, reason: "   " },
        { references: [], reason: "Covers no result" },
        { references: ["unknown:9"], reason: "Pricing pages only" },
    ]);
    await save(2, "nothing-to-show", [
        { references, reason: " " },
        { references: [], reason: "Covers no result" },
    ]);
    await save(3, "punctuated", [{ references, reason: "Already covered." }]);
    await save(4, "oversized", [{ references, reason: "é".repeat(10_000) }]);

    const steps = await savedSteps();
    const [refused, saved, unchanged, punctuated, oversized] = steps.map(
        ({ summary }) => summary,
    );
    expect(refused).toBe(
        "Some search results still need checking. The program is saved once each one is read or set aside.",
    );
    expect(saved).toBe(
        "Research program updated. Results set aside: They repeat the June announcement; Pricing pages only.",
    );
    expect(unchanged).toBe("Research program updated.");
    expect(punctuated).toBe(
        "Research program updated. Results set aside: Already covered.",
    );
    expect(oversized?.endsWith("é…")).toBe(true);
    expect(new TextEncoder().encode(oversized).length).toBeLessThan(9_000);
    expect(JSON.stringify(steps.map(({ summary }) => summary))).not.toMatch(
        /framing_search_results_unhandled|setAsideResults|unknown:9/,
    );
}, 30000);
