import { readFramingChronology } from "@convex/domain/framingChronology";
import { verifyFramingPublication } from "@/__tests__/setup/framing-chronology";
import {
    nativePiFixtureRoute,
    nativeTextReply,
    nativeToolReply,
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
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import {
    retainedTextParts,
    stageRetainedText,
} from "@convex/execution/retainedText";
import {
    PERSISTENCE_PAGE_SIZE,
    TEXT_FRAGMENT_CHARACTERS,
} from "@convex/resourcePolicy";
import { readResponseFacts } from "@convex/responseControlCore";
import { readVerifiedQualificationText } from "@evaluations/workbench-browser/sources";
import { assert, expect, test, vi } from "vitest";
import savedEvidence from "@/__tests__/setup/fixtures/nvidia-citation-review.json";
import {
    beginFixtureInvocation,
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

async function initialFraming(
    pinnedVersion?: 4 | 5 | 6 | 7,
    angle = "Can insurers bypass CCC during estimate review after the latest announcement?",
    simulation = true,
    enableResponseControl = false,
) {
    const version = pinnedVersion ?? getAgentDefinition("workbench_v1").version;
    const f = await seedWorkbench(
        simulation,
        simulation ? undefined : nativePiFixtureRoute,
        undefined,
        angle,
        undefined,
        pinnedVersion ?? null,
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

test.each([
    4, 5,
] as const)("retained v%s permits the original prose-only completion", async (version) => {
    const f = await initialFraming(version);
    expect(await complete(f)).toMatchObject({ kind: "completed" });
});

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

test("explicit initial preservation does not force a write on an empty draft", async () => {
    const f = await initialFraming(6, "Keep the research program unchanged.");
    expect(await complete(f)).toMatchObject({ kind: "completed" });
    expect(
        await f.client.query(api.framing.get, { runId: f.runId }),
    ).toMatchObject({ revision: 1, content: { scope: "", questions: [] } });
});

test("a later explanatory turn does not require an initial program", async () => {
    const f = await initialFraming(6, "Keep the research program unchanged.");
    expect(await complete(f)).toMatchObject({ kind: "completed" });
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        requestKey: "explanation",
        text: "Explain how research questions work.",
        delivery: "queue",
    });
    const next = await f.t.mutation(
        internal.execution.conversations.startTurn,
        {
            runId: f.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: true,
        },
    );
    assert(next);
    expect(await complete({ ...f, ...next }, "later")).toMatchObject({
        kind: "completed",
    });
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
        activateSourcesMission();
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
    const f = await initialFraming(undefined, angle, simulation);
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

test("a documentary read after an unresolved save requires one private chronology correction before publication", async () => {
    const { f, message, id } = await saveAmbiguousProgram(true);
    // Replay an adopted reading whose wall clock precedes the write but whose journal sequence follows it.
    const addReading = (
        ordinal: number,
        kind:
            | "read_public_context"
            | "acquire_document"
            | "read_in_context" = "read_public_context",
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
            assert(write.effect?.pin.kind === "framing_revision");
            const read = await ctx.db.insert("agentOperationRequests", {
                ...row,
                logicalKey: `post-save-read-${ordinal}`,
                ...(kind === "read_public_context"
                    ? {}
                    : {
                          pin: {
                              kind: "documentary_v1" as const,
                              scope: {
                                  kind: "framing" as const,
                                  cause: {
                                      messageId: message._id,
                                      instructionVersion:
                                          write.instructionVersion ?? 0,
                                  },
                                  revisionId: write.effect.pin.revisionId,
                              },
                              target: {
                                  kind: "acquisition" as const,
                                  canonicalUrl: url,
                                  requestInputHash: "f".repeat(64),
                              },
                          },
                      }),
                input:
                    kind === "acquire_document"
                        ? {
                              kind,
                              reference:
                                  archived?.input.reference ?? "reference",
                          }
                        : kind === "read_in_context"
                          ? {
                                kind,
                                reference:
                                    archived?.input.reference ?? "reference",
                            }
                          : {
                                kind: "read_public_context",
                                messageId: message._id,
                                target: { kind: "supplied", url },
                            },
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
                    valueJson:
                        archived?.outcome.valueJson ??
                        JSON.stringify({
                            readId: read,
                            status: "observed",
                            reference: {
                                url,
                                publisher: "Issuer",
                                excerpt: "Release",
                            },
                        }),
                },
            });
        });
    await addReading(1);
    const result = await complete(f, "first-chronology-review");
    expect(result).toMatchObject({
        kind: "blocked",
        correction: { code: "framing_chronology_review_required" },
    });
    expect(result.correction).not.toHaveProperty("fingerprint");
    const prior = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    );
    expect(
        prior.find(
            (i) => i.correction?.code === "framing_chronology_review_required",
        )?.correction,
    ).toHaveProperty("fingerprint");
    const refusals = await f.t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_mission_and_sequence", (q) =>
                q.eq("missionId", f.missionId),
            )
            .collect(),
    );
    expect(
        refusals.filter((event) => event.kind === "invocation_refused").length,
    ).toBeGreaterThan(0);
    expect(
        JSON.stringify(
            refusals.filter((event) => event.kind === "invocation_refused"),
        ),
    ).not.toContain("fingerprint");
    const nextInput = await f.t.query(internal.execution.context.build, {
        missionId: f.missionId,
        expectedGeneration: 1,
    });
    expect(JSON.stringify(nextInput)).not.toContain("fingerprint");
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

    expect(await complete(f, "changed-chronology")).toMatchObject({
        kind: "blocked",
        correction: { code: "framing_chronology_review_required" },
    });
    expect(await complete(f, "second-chronology-review")).toMatchObject({
        kind: "completed",
    });
    const audit = internal.execution.fixtures;
    const scope = { runId: f.runId, fixtureKey: "native-workbench" };
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            reservationKey: "qualification:native-workbench",
        }),
    );
    const diagnostic = prior.find(
        (row) => row.correction?.code === "framing_chronology_review_required",
    );
    assert(diagnostic);
    const exportPage = await f.t.query(audit.inspectSourcesInvocations, {
        ...scope,
        invocationId: diagnostic._id,
        paginationOpts: { cursor: null, numItems: 1 },
    });
    expect(JSON.stringify(exportPage)).toContain(
        "framing_chronology_review_required",
    );
    expect(JSON.stringify(exportPage)).not.toContain("fingerprint");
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
            summary: result?.summary,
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
])("an authorized documentary read after a steer respects %s framing authority", async (mode) => {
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
    vi.stubGlobal("fetch", async (target: RequestInfo | URL) => {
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
    });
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
    const reference = JSON.parse(search.valueJson).candidates[0].reference;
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
    await verifyFramingPublication(f, mode === "editable" ? 1 : null);
}, 30000);

async function setupChronologyDocuments(enableResponseControl = false) {
    const f = await initialFraming(
        undefined,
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
    const documents = [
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
    ];
    let onOpenRouter: ((body: unknown, url: string) => Response) | undefined;
    vi.stubGlobal(
        "fetch",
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
                const found = documents.find((doc) => doc.url === targetUrl);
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
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            publicContextAllowance: { searches: 1, readings: 4 },
        }),
    );
    const searchId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.missionId,
        expectedGeneration: 1,
        cause: "chronology-search",
        input: {
            kind: "search_public_context",
            messageId: message._id,
            query: "workflow announcement and commentary",
        },
    });
    const search = await dispatchFixtureOperation(f.t, {
        requestId: searchId,
        expectedGeneration: 1,
    });
    assert(search.kind === "success");
    const candidates: { url: string; reference: string }[] = JSON.parse(
        search.valueJson,
    ).candidates;
    const acquireAndOpen = async (url: string, label: string) => {
        const candidate = candidates.find((c) => c.url === url);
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
    const savePublic = async (
        expectedRevision: number,
        reference: string,
        label: string,
    ) => {
        const id = await f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: `save-public-${expectedRevision}`,
            input: {
                kind: "adjust_framing",
                expectedRevision,
                messageId: message._id,
                content,
                eventBasis: {
                    kind: "public",
                    label,
                    references: [reference],
                },
            },
        });
        expect(
            await dispatchFixtureOperation(f.t, {
                requestId: id,
                expectedGeneration: 1,
            }),
        ).toMatchObject({ kind: "success" });
    };
    return {
        f,
        candidates,
        acquireAndOpen,
        savePublic,
        setOpenRouter(handler: (body: unknown, url: string) => Response) {
            onOpenRouter = handler;
        },
    };
}

test("pre-save read of a newer uncited document does not refuse publication", async () => {
    const { f, acquireAndOpen, savePublic } = await setupChronologyDocuments();
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await acquireAndOpen("https://example.org/commentary", "commentary");
    await savePublic(1, releaseRef, "Workflow assistant update (June 2026)");
    await verifyFramingPublication(f, null);
}, 30000);

test("rereading an already-read document post-save and re-saving adjust_framing does not loop", async () => {
    const { f, acquireAndOpen, savePublic } = await setupChronologyDocuments();
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await acquireAndOpen("https://example.org/commentary", "commentary");
    await savePublic(1, releaseRef, "Workflow assistant update (June 2026)");
    await acquireAndOpen("https://example.org/commentary", "reread-commentary");
    await savePublic(2, releaseRef, "Reconciled June event only");
    await verifyFramingPublication(f, null);
}, 30000);

test("an unread newer lead refuses once on framing, and reading it post-save publishes without citing it", async () => {
    const { f, candidates, acquireAndOpen, savePublic, setOpenRouter } =
        await setupChronologyDocuments();
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await savePublic(1, releaseRef, "Workflow assistant update (June 2026)");
    const commentaryCandidate = candidates.find(
        (c) => c.url === "https://example.org/commentary",
    );
    assert(commentaryCandidate);
    let generation = 0;
    setOpenRouter((body) => {
        generation++;
        if (generation === 1)
            return nativeTextReply("Saved June workflow program.");
        if (generation === 2) {
            expect(JSON.stringify(body)).not.toContain("fingerprint");
            return nativeToolReply("acquire_document", {
                reference: commentaryCandidate.reference,
            });
        }
        if (generation === 3)
            return nativeTextReply(
                "Confirmed commentary is financial context; June event still applies.",
            );
        throw new Error("Unexpected fourth generation");
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(100),
        500,
    );
    const turn = await f.t.run((ctx) => ctx.db.get(f.turnId));
    expect(turn?.status).toBe("published");
    expect(generation).toBe(3);
    const invocations = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    );
    const corrections = invocations.flatMap((i) =>
        i.correction ? [i.correction] : [],
    );
    expect(corrections).toHaveLength(1);
    expect(corrections[0]).toMatchObject({
        code: "framing_chronology_review_required",
        issues: [{ path: "framing" }],
    });
}, 30000);

test("framing chronology correction surfaces newer observed documents by default without invoking semantic control", async () => {
    const { f, acquireAndOpen, savePublic, setOpenRouter } =
        await setupChronologyDocuments();
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await savePublic(1, releaseRef, "Workflow assistant update (June 2026)");
    await acquireAndOpen("https://example.org/commentary", "commentary-post");
    let generation = 0;
    const decisionsCalls: unknown[] = [];
    setOpenRouter((body, url) => {
        if (url.includes("/decisions")) {
            decisionsCalls.push(body);
            throw new Error(
                "Semantic controller must not run while disabled by default",
            );
        }
        generation++;
        if (generation === 1)
            return nativeTextReply(
                "The June 18 update is the newest dated announcement.",
            );
        if (generation === 2)
            return nativeTextReply(
                "Reconciled the September 3 financial commentary as context; June 18 update remains the workflow anchor.",
            );
        throw new Error(`Unexpected generation ${generation}`);
    });
    await f.t.finishAllScheduledFunctions(
        () => vi.advanceTimersByTime(100),
        500,
    );
    expect(decisionsCalls).toHaveLength(0);
    expect(generation).toBe(2);
    const turn = await f.t.run((ctx) => ctx.db.get(f.turnId));
    expect(turn?.status).toBe("published");
    expect(turn?.responseControl?.summary).toEqual({ status: "not_checked" });
    const invocations = await f.t.run((ctx) =>
        ctx.db
            .query("agentInvocations")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect(),
    );
    const correction = invocations.find(
        (i) => i.correction?.code === "framing_chronology_review_required",
    )?.correction;
    assert(correction);
    expect(correction.issues[0]?.expected).toContain("2026-09-03");
    expect(correction.issues[0]?.expected).toContain(
        "Financial monetization thesis",
    );
    expect(correction.issues[0]?.expected).toContain("2026-06-18");
    const summary = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        const message = await ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", f.turnId))
            .first();
        assert(run && message);
        const requests = await ctx.db
            .query("agentOperationRequests")
            .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
            .collect();
        return (
            await readFramingChronology(ctx, run, requests, {
                instructionVersion: 1,
                messages: [{ messageId: message._id }],
            })
        )?.summary;
    });
    expect(summary).toMatchObject({
        newerObservedDocuments: [
            {
                date: expect.stringContaining("2026-09-03"),
                title: "Financial monetization thesis",
            },
        ],
    });
}, 30000);

test("enabled semantic response control receives newerObservedDocuments and guides one corrective pass on a recency contradiction", async () => {
    const { f, acquireAndOpen, savePublic, setOpenRouter } =
        await setupChronologyDocuments(true);
    const releaseRef = await acquireAndOpen(
        "https://example.org/release",
        "release",
    );
    await acquireAndOpen("https://example.org/commentary", "commentary-pre");
    await savePublic(1, releaseRef, "Workflow assistant update (June 2026)");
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
