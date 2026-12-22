import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { recordMissionEvent } from "@convex/execution/authority";
import type { preparedSubmissionValidator } from "@convex/execution/executionProtocol";
import { stageObservedBody } from "@convex/execution/observedReply";
import {
    projectMissionHistoryEvent,
    recordContextObservation,
} from "@convex/execution/journal";
import { readMissionState } from "@convex/execution/missionHistory";
import { MAX_OPERATION_RESULT_BYTES } from "@convex/resourcePolicy";
import type { Infer } from "convex/values";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    attributedControl,
    documentaryControlFixture,
    qualifiedContribution,
    submitDocumentaryRevision,
} from "@/__tests__/setup/documentary-control";
import {
    dispatchHistory,
    seedHistoryMission,
} from "@/__tests__/setup/execution-history";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
    retainFixtureOutput,
} from "@/__tests__/setup/pi-mission";
import { readHistoryEvent } from "@/__tests__/setup/retained-history";
import { seedInspectedEvidence } from "@/__tests__/setup/source-preparation";
import {
    seedWorkbench,
    startWorkbenchTurn,
    workbenchAdmissionInput,
} from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

test("history_text_is_unchanged_when_live_request_and_invocation_change", async () => {
    const f = await seedHistoryMission();
    const begun = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 1,
        taskKey: "history-stability",
        provenance: "simulation",
    });
    assert(begun.kind === "ready");
    const finished = await f.t.mutation(internal.execution.invocations.finish, {
        invocationId: begun.invocationId,
        expectedGeneration: 1,
        response: {
            kind: "operations",
            requests: [
                {
                    callId: "observe",
                    name: "consult_run_state",
                    inputJson: "{}",
                },
            ],
        },
    });
    const request = await firstOperationRequest(f.t, finished);
    assert(request.admissionEventId);
    const eventId = request.admissionEventId;
    const event = await f.t.run((ctx) => ctx.db.get(eventId));
    assert(event?.sequence);
    const read = () =>
        f.t.run(async (ctx) => {
            const retained = await ctx.db.get(event._id);
            assert(retained);
            return projectMissionHistoryEvent(ctx, retained);
        });
    const before = await read();
    await f.t.run(async (ctx) => {
        await ctx.db.patch(request._id, { status: "running" });
        await ctx.db.patch(begun.invocationId, {
            status: "blocked",
            blockCode: "later_incident",
        });
    });
    expect(await read()).toEqual(before);
});

test("old_missing_operation_payload_is_explicit", async () => {
    const f = await seedHistoryMission();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "original",
            input: { kind: "consult_run_state" },
        },
    );
    const event = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        const id = await recordMissionEvent(ctx, mission, {
            kind: "operation_observed",
            cause: "pre-projection-record",
            requestId,
        });
        return ctx.db.get(id);
    });
    assert(event?.sequence);
    const page = await f.t.run((ctx) => projectMissionHistoryEvent(ctx, event));
    expect(page.json).toContain("operation_observation_unavailable");
    expect(page.json).not.toContain('"status":"pending"');
});

test("consultation_only_activity_does_not_advance_history_source", async () => {
    const f = await seedHistoryMission();
    async function frontier() {
        const events = await f.t.run((ctx) =>
            ctx.db
                .query("agentExecutionEvents")
                .withIndex("by_mission_and_sequence", (q) =>
                    q.eq("missionId", f.missionId),
                )
                .take(128),
        );
        return Math.max(
            0,
            ...events.map((event) => {
                const value = Reflect.get(event, "historySourceSequence");
                return typeof value === "number" ? value : 0;
            }),
        );
    }
    const before = await frontier();
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++)
        await dispatchHistory(f, { kind: "consult_mission_state" });
    expect(await frontier()).toBe(before);
    await f.client.mutation(api.execution.conversations.submit, {
        runId: f.runId,
        turnId: f.turnId,
        requestKey: "new-steer",
        delivery: "steer",
        text: "Keep the original question and inspect payment terms.",
    });
    expect(await frontier()).toBeGreaterThan(before);
});

test.each([
    "system",
    "agent",
] as const)("an invalid %s history request retains a refusal and permits a corrected read", async (actor) => {
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "history-refusal",
        expectedGeneration: args.executionGeneration,
    });
    let requestId: Id<"agentOperationRequests"> | undefined;
    if (actor === "system") {
        requestId = await t.mutation(internal.execution.operations.enqueue, {
            missionId,
            expectedGeneration: args.executionGeneration,
            cause: "history-refusal",
            input: { kind: "consult_mission_state", cursor: "bad" },
        });
    } else {
        const invocation = await beginFixtureInvocation(t, {
            missionId,
            expectedGeneration: args.executionGeneration,
            taskKey: "history-refusal",
            provenance: "simulation",
        });
        if (invocation.kind !== "ready") throw new Error("Expected invocation");
        const response = await t.mutation(
            internal.execution.invocations.finish,
            {
                invocationId: invocation.invocationId,
                expectedGeneration: args.executionGeneration,
                response: {
                    kind: "operations",
                    requests: [
                        {
                            callId: "history",
                            name: "consult_mission_state",
                            inputJson: '{"cursor":"bad"}',
                        },
                    ],
                },
            },
        );
        requestId = response.requestIds[0];
    }
    if (!requestId) throw new Error("Expected retained history request");
    expect(
        await dispatchFixtureOperation(t, {
            requestId,
            expectedGeneration: args.executionGeneration,
        }),
    ).toEqual({ kind: "refused", code: "history_cursor_invalid" });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
        actor,
        status: "completed",
        outcome: { kind: "refused", code: "history_cursor_invalid" },
    });
    const correctedId = await t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: args.executionGeneration,
            cause: "corrected-history",
            input: { kind: "consult_mission_state" },
        },
    );
    expect(
        await dispatchFixtureOperation(t, {
            requestId: correctedId,
            expectedGeneration: args.executionGeneration,
        }),
    ).toMatchObject({ kind: "success" });
    expect(
        await beginFixtureInvocation(t, {
            missionId,
            expectedGeneration: args.executionGeneration,
            taskKey: "after-corrected-history",
            provenance: "simulation",
        }),
    ).toMatchObject({ kind: "ready" });
});

test("unexpected history read failures remain visible as errors", async () => {
    const { t, args } = await seedInspectedEvidence();
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId: args.runId,
        corpusRevisionId: args.corpusRevisionId,
        definitionId: "saved_material_inspection_v1",
        requestKey: "history-transport",
        expectedGeneration: args.executionGeneration,
    });
    await expect(
        t.run((ctx) => {
            const runQuery: import("@convex/_generated/server").QueryCtx["runQuery"] =
                async () => {
                    throw new Error("History read channel failed");
                };
            return readMissionState(
                { ...ctx, runQuery },
                {
                    missionId,
                    expectedGeneration: args.executionGeneration,
                },
            );
        }),
    ).rejects.toThrow("History read channel failed");
});

test("targeted cross-mission context observation traverses 3+ pages with colliding mission sequence", async () => {
    const f = await seedHistoryMission();
    vi.stubGlobal("fetch", () => {
        throw new Error("No provider calls in history test");
    });
    const stored = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        // Create a cross-mission dossier context_observed event (> 130,000 chars so 3+ pages at 64 KiB)
        const contextId = await recordContextObservation(ctx, f.runId, {
            key: "long-targeted-context",
            topic: "research",
            actor: { type: "system" },
            value: {
                kind: "long_context",
                marker: "TARGET_CONTEXT_EVENT",
                body: `Ctx-${"T".repeat(135_000)}-END`,
            },
        });
        const contextEvent = await ctx.db.get(contextId);
        assert(contextEvent?.sequence);

        // Create a colliding mission event with the SAME sequence number as contextEvent
        const collidingId = await ctx.db.insert("agentExecutionEvents", {
            runId: f.runId,
            missionId: f.missionId,
            sequence: contextEvent.sequence,
            historySourceSequence: contextEvent.sequence,
            kind: "retained_evidence",
            cause: "colliding-mission-event",
            occurredAt: Date.now(),
            actor: { type: "system" },
            payload: {
                version: 1,
                state: "complete",
                json: JSON.stringify({
                    marker: "COLLIDING_MISSION_EVENT",
                    body: "M".repeat(140_000),
                }),
                contentHash: sha256Hex("colliding"),
                sizeBytes: 140_100,
            },
        });
        await ctx.db.patch(f.missionId, {
            nextEventSequence: Math.max(
                mission.nextEventSequence,
                contextEvent.sequence + 1,
            ),
            historyMaterialSequence: contextEvent.sequence,
        });
        return {
            contextEvent,
            contextId,
            collidingId,
            sequence: contextEvent.sequence,
        };
    });

    const projected = await readHistoryEvent(f.t, stored.contextEvent);
    const seeded = {
        ...stored,
        expectedJson: projected.json,
        expectedHash: projected.contentHash,
    };

    // 1. Traverse all 3+ pages using fresh resolved continuation pins
    let cursor: string | undefined;
    let restored = "";
    let pageCount = 0;
    const requestIds: import("@convex/_generated/dataModel").Id<"agentOperationRequests">[] =
        [];
    while (pageCount < 10) {
        const res = await dispatchHistory(f, {
            kind: "consult_mission_state",
            ...(cursor ? { cursor } : { reference: seeded.contextId }),
        });
        assert(res.outcome.kind === "success", JSON.stringify(res.outcome));
        requestIds.push(res.requestId);
        const parsed = JSON.parse(res.outcome.valueJson) as {
            history: {
                entries: {
                    sequence: number;
                    offset: number;
                    totalCharacters: number;
                    content: string;
                }[];
                continueCursor: string | null;
            };
        };
        expect(parsed.history.entries).toHaveLength(1);
        const entry = parsed.history.entries[0];
        assert(entry);
        expect(entry.sequence).toBe(seeded.sequence);
        expect(entry.offset).toBe(restored.length);
        expect(entry.content).not.toContain("COLLIDING_MISSION_EVENT");
        restored += entry.content;
        pageCount++;
        cursor = parsed.history.continueCursor ?? undefined;
        if (!cursor) break;
    }
    expect(pageCount).toBeGreaterThanOrEqual(3);
    expect(restored).toBe(seeded.expectedJson);
    expect(sha256Hex(restored)).toBe(seeded.expectedHash);

    // Every continuation pin must retain resolved frontier and target reference
    for (const reqId of requestIds.slice(1)) {
        const req = await f.t.run((ctx) => ctx.db.get(reqId));
        expect(req?.pin).toEqual({
            kind: "history_read",
            source: "mission",
            reference: seeded.contextId,
            frontier: { source: "mission", sequence: seeded.sequence },
        });
    }
});

test("mission history sizing fits exact 64 KiB envelope, handles 1-char overflow, non-BMP emoji and JSON control escaping without splitting surrogate pairs", async () => {
    // Byte-exact sizing depends on timestamp serialization; convex-test otherwise
    // emits fractional _creationTime values on some runs, shifting the target by 4 bytes.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const f = await seedHistoryMission();
    vi.stubGlobal("fetch", () => {
        throw new Error("No provider calls in history boundary test");
    });

    // Probe empty-content envelope size independently to derive exact-fit length
    const probeId = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        return recordMissionEvent(ctx, mission, {
            kind: "retained_evidence",
            cause: "probe-size",
            historySource: "material",
            observation: { text: "p" },
        });
    });
    const probeRes = await dispatchHistory(f, {
        kind: "consult_mission_state",
        reference: probeId,
    });
    assert(probeRes.outcome.kind === "success");
    const probeParsed = JSON.parse(probeRes.outcome.valueJson);
    // Build an event whose projected JSON (when JSON-escaped inside entry.content) hits MAX_OPERATION_RESULT_BYTES
    const testExactAndOverflow = async (delta: 0 | 1) => {
        const eventId = await f.t.run(async (ctx) => {
            const mission = await ctx.db.get(f.missionId);
            assert(mission);
            const cause = `exact-target-${delta}`;
            const firstId = await recordMissionEvent(ctx, mission, {
                kind: "retained_evidence",
                cause,
                historySource: "material",
                observation: { text: "a".repeat(60_000) },
            });
            const ev = await ctx.db.get(firstId);
            assert(ev?.sequence);
            const actualProj = await projectMissionHistoryEvent(ctx, ev);
            const nextSeq = ev.sequence + 1;
            const currentBytes = Buffer.byteLength(
                JSON.stringify({
                    kind: "consult_mission_state",
                    state: probeParsed.state,
                    history: {
                        entries: [
                            {
                                sequence: nextSeq,
                                offset: 0,
                                totalCharacters: actualProj.json.length,
                                content: actualProj.json,
                            },
                        ],
                        continueCursor: null,
                    },
                }),
            );
            const seqDigitDelta =
                String(nextSeq).length - String(ev.sequence).length;
            const diff =
                MAX_OPERATION_RESULT_BYTES +
                delta -
                currentBytes -
                seqDigitDelta;
            return recordMissionEvent(ctx, mission, {
                kind: "retained_evidence",
                cause,
                historySource: "material",
                observation: { text: "a".repeat(60_000 + diff) },
            });
        });
        const first = await dispatchHistory(f, {
            kind: "consult_mission_state",
            reference: eventId,
        });
        assert(first.outcome.kind === "success", JSON.stringify(first.outcome));
        const parsed = JSON.parse(first.outcome.valueJson);
        const bytes = Buffer.byteLength(first.outcome.valueJson);
        expect(bytes).toBeLessThanOrEqual(MAX_OPERATION_RESULT_BYTES);
        if (delta === 0) {
            expect(bytes).toBe(MAX_OPERATION_RESULT_BYTES);
            expect(parsed.history.continueCursor).toBeNull();
        } else {
            expect(parsed.history.continueCursor).toMatch(/^history:mission:/);
            const second = await dispatchHistory(f, {
                kind: "consult_mission_state",
                cursor: parsed.history.continueCursor,
            });
            assert(second.outcome.kind === "success");
            const secondParsed = JSON.parse(second.outcome.valueJson);
            expect(secondParsed.history.continueCursor).toBeNull();
            const ev = await f.t.run((ctx) => ctx.db.get(eventId));
            assert(ev);
            const expected = await readHistoryEvent(f.t, ev);
            expect(
                parsed.history.entries[0].content +
                    secondParsed.history.entries[0].content,
            ).toBe(expected.json);
        }
    };
    await testExactAndOverflow(0);
    await testExactAndOverflow(1);

    // Non-BMP emoji + JSON-escaped control chars (\u0000, quotes, newlines) across 64 KiB boundary
    const unicodeId = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        return recordMissionEvent(ctx, mission, {
            kind: "retained_evidence",
            cause: "unicode-escaping-boundary",
            historySource: "material",
            observation: {
                text: `${"🧭".repeat(12_000)}${'\u0000"\n\\'.repeat(3_500)}`,
            },
        });
    });
    const unicodeEvent = await f.t.run((ctx) => ctx.db.get(unicodeId));
    assert(unicodeEvent);
    const expectedUnicode = await readHistoryEvent(f.t, unicodeEvent);
    let uCursor: string | undefined;
    let uRestored = "";
    let uPages = 0;
    while (uPages < 10) {
        const res = await dispatchHistory(f, {
            kind: "consult_mission_state",
            ...(uCursor ? { cursor: uCursor } : { reference: unicodeId }),
        });
        assert(res.outcome.kind === "success", JSON.stringify(res.outcome));
        expect(Buffer.byteLength(res.outcome.valueJson)).toBeLessThanOrEqual(
            MAX_OPERATION_RESULT_BYTES,
        );
        const parsed = JSON.parse(res.outcome.valueJson);
        const entry = parsed.history.entries[0];
        expect(entry.offset).toBe(uRestored.length);
        // Never leave a dangling high surrogate at the end or low surrogate at the start
        expect(/[\uD800-\uDBFF]$/.test(entry.content)).toBe(false);
        expect(/^[\uDC00-\uDFFF]/.test(entry.content)).toBe(false);
        uRestored += entry.content;
        uPages++;
        uCursor = parsed.history.continueCursor ?? undefined;
        if (!uCursor) break;
    }
    expect(uRestored).toBe(expectedUnicode.json);
    expect(sha256Hex(uRestored)).toBe(expectedUnicode.contentHash);
    expect(uPages).toBeLessThanOrEqual(3);

    // No-character capacity failure when even one complete character cannot fit in the 64 KiB envelope
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.missionId, {
            executionRuntime: undefined,
            workingNotes: "n".repeat(MAX_OPERATION_RESULT_BYTES),
        });
    });
    const capRes = await dispatchHistory(f, {
        kind: "consult_mission_state",
        reference: probeId,
    });
    expect(capRes.outcome).toEqual({
        kind: "unavailable",
        code: "history_result_capacity",
    });
});

test("continuation rejects a predecessor pin whose frontier disagrees with its receipt", async () => {
    const f = await seedHistoryMission();
    await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        for (let i = 0; i < 2; i++)
            await recordMissionEvent(ctx, mission, {
                kind: "retained_evidence",
                cause: `frontier:${i}`,
                historySource: "material",
                observation: { text: "x".repeat(44000) },
            });
    });
    const first = await dispatchHistory(f, { kind: "consult_mission_state" });
    assert(first.outcome.kind === "success");
    const cursor = JSON.parse(first.outcome.valueJson).history.continueCursor;
    assert(cursor);
    for (const token of [cursor, cursor.replace("mission:", "conversation:")]) {
        expect(
            (
                await dispatchHistory(f, {
                    kind: "consult_conversation",
                    cursor: token,
                })
            ).outcome,
        ).toMatchObject({ kind: "refused", code: "history_cursor_invalid" });
    }
    await f.t.run(async (ctx) => {
        const request = await ctx.db.get(first.requestId);
        assert(
            request?.pin?.kind === "history_read" &&
                request.historyRead?.frontier.source === "mission",
        );
        await ctx.db.patch(request._id, {
            pin: {
                ...request.pin,
                frontier: {
                    source: "mission",
                    sequence: request.historyRead.frontier.sequence + 1,
                },
            },
        });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "frontier-test",
            input: { kind: "consult_mission_state", cursor },
        },
    );
    await f.t.run((ctx) => ctx.db.patch(requestId, { status: "running" }));
    await expect(
        f.t.query(internal.execution.history.read, {
            requestId,
            expectedGeneration: 1,
        }),
    ).rejects.toThrow("history_receipt_invalid");
});

type HistoryTest = Awaited<ReturnType<typeof seedHistoryMission>>["t"];
type HistoryEntry = {
    sequence: number;
    offset: number;
    totalCharacters: number;
    content: string;
};
type HistoryPage = {
    history: { entries: HistoryEntry[]; continueCursor: string | null };
};
type Observation = {
    input: Record<string, unknown>;
    pin?: unknown;
    outcome?: unknown;
    effect?: { pin?: unknown; outcome?: unknown };
};

/** Reads one immutable history event through the real consult_mission_state operation. */
async function consultEvent(
    f: { t: HistoryTest; missionId: Id<"agentMissions"> },
    generation: number,
    reference: Id<"agentExecutionEvents">,
    cursor?: string,
) {
    const { outcome } = await dispatchHistory(
        f,
        {
            kind: "consult_mission_state",
            ...(cursor ? { cursor } : { reference }),
        },
        generation,
    );
    assert(outcome.kind === "success", JSON.stringify(outcome));
    return JSON.parse(outcome.valueJson) as HistoryPage;
}

/** Reassembles every page of one event, refusing a page that does not continue the document. */
async function consultWholeEvent(
    f: { t: HistoryTest; missionId: Id<"agentMissions"> },
    generation: number,
    reference: Id<"agentExecutionEvents">,
) {
    let cursor: string | undefined;
    let content = "";
    for (let pages = 0; pages < 16; pages++) {
        const page = await consultEvent(f, generation, reference, cursor);
        const entry = page.history.entries[0];
        assert(entry);
        expect(entry.offset).toBe(content.length);
        content += entry.content;
        cursor = page.history.continueCursor ?? undefined;
        if (!cursor) return content;
    }
    throw new Error("history did not finish within its page bound");
}

/** The stored journal payload, verified against its own hash before it is parsed. */
async function storedObservation(
    t: HistoryTest,
    eventId: Id<"agentExecutionEvents">,
): Promise<Observation> {
    const event = await t.run((ctx) => ctx.db.get(eventId));
    assert(event?.payload?.state === "complete" && event.payload.json);
    expect(event.payload.contentHash).toBe(sha256Hex(event.payload.json));
    return JSON.parse(event.payload.json) as Observation;
}

function projectedObservation(content: string): Observation {
    const document = JSON.parse(content) as {
        observation?: { state: string; value?: unknown };
    };
    assert(document.observation?.state === "complete");
    return document.observation.value as Observation;
}

/** The single active analyst message of a Workbench turn. */
async function activeUserMessage(
    t: HistoryTest,
    turnId: Id<"agentConversationTurns">,
) {
    const message = await t.run(async (ctx) =>
        (
            await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_turn", (q) => q.eq("turnId", turnId))
                .take(64)
        ).find((row) => row.role === "user"),
    );
    assert(message);
    return message;
}

/** The first request a prepared submission admitted. */
async function firstOperationRequest(
    t: HistoryTest,
    finished: { requestIds: Id<"agentOperationRequests">[] },
) {
    const requestId = finished.requestIds[0];
    assert(requestId);
    const request = await t.run((ctx) => ctx.db.get(requestId));
    assert(request);
    return request;
}

/** A documentary fixture whose first change is the model-shaped qualification change. */
async function documentaryContextFixture() {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    return { ...f, change };
}

/** One real Workbench invocation, ready for a prepared submission. */
async function beginWorkbenchInvocation(
    f: Awaited<ReturnType<typeof seedWorkbench>>,
    missionId: Id<"agentMissions">,
    taskKey: string,
) {
    const mission = await f.t.run((ctx) => ctx.db.get(missionId));
    assert(mission);
    const invocation = await beginFixtureInvocation(f.t, {
        missionId,
        expectedGeneration: 1,
        taskKey,
        provenance: mission.provenance ?? "simulation",
        nativeInput: await workbenchAdmissionInput(f.t, missionId),
    });
    assert(invocation.kind === "ready", JSON.stringify(invocation));
    return invocation.invocationId;
}

/** Retains the received model response, then adopts the matching prepared submission. */
async function finishPrepared(
    t: HistoryTest,
    invocationId: Id<"agentInvocations">,
    generation: number,
    response: Infer<typeof preparedSubmissionValidator>["response"],
) {
    const responseJson = stableStringify(response);
    const args = { invocationId, expectedGeneration: generation };
    const responseTextId = await t.action((ctx) =>
        stageObservedBody(ctx, args, "response", responseJson),
    );
    const observableReplyJson = stableStringify({
        version: 1,
        provenance: "simulation",
        response,
    });
    const observableReplyTextId = await t.action((ctx) =>
        stageObservedBody(ctx, args, "reply", observableReplyJson),
    );
    await retainFixtureOutput(t, {
        ...args,
        ...(responseTextId ? { responseTextId } : { responseJson }),
        ...(observableReplyTextId
            ? { observableReplyTextId }
            : { observableReplyJson }),
    });
    return t.mutation(internal.execution.invocations.finish, {
        ...args,
        preparedSubmission: {
            responseHash: sha256Hex(responseJson),
            response,
        },
    });
}

test("a refused call's history observation omits the executor input reference but keeps its diagnostic", async () => {
    const f = await seedWorkbench(true);
    const active = await startWorkbenchTurn(f, true);
    const invocationId = await beginWorkbenchInvocation(
        f,
        active.missionId,
        "refused-call-history",
    );
    const finished = await finishPrepared(f.t, invocationId, 1, {
        kind: "operations",
        requests: [
            {
                callId: "malformed",
                name: "adjust_framing",
                inputJson: "{",
            },
        ],
    });
    const request = await firstOperationRequest(f.t, finished);
    assert(request.admissionEventId);
    const events = await f.t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_request_and_kind", (q) =>
                q.eq("requestId", request._id),
            )
            .collect(),
    );
    const event = events.find(
        (candidate) => candidate._id === request.admissionEventId,
    );
    assert(event);
    const stored = await storedObservation(f.t, event._id);
    expect(stored.input).toMatchObject({
        kind: "invalid",
        name: "adjust_framing",
    });
    expect(stored.input.inputReference).toBeDefined();
    expect(stored.input.issues).toBeDefined();

    const history = { t: f.t, missionId: active.missionId };
    const projected = projectedObservation(
        await consultWholeEvent(history, 1, event._id),
    );
    expect(projected.input).not.toHaveProperty("inputReference");
    expect(projected.input.name).toBe("adjust_framing");
    expect(projected.input.issues).toEqual(stored.input.issues);
});

test("framing history equals the model's submitted arguments", async () => {
    const f = await seedWorkbench(true);
    const active = await startWorkbenchTurn(f, true);
    const message = await activeUserMessage(f.t, active.turnId);
    const submitted = {
        content: {
            scope: "",
            questions: [
                {
                    id: "control",
                    shortLabel: "Control",
                    text: "Who controls validation?",
                    rationale: "Inspect the documented workflow.",
                },
            ],
        },
        eventBasis: { kind: "none" as const },
    };
    const invocationId = await beginWorkbenchInvocation(
        f,
        active.missionId,
        "framing-history-adoption",
    );
    const finished = await finishPrepared(f.t, invocationId, 1, {
        kind: "operations",
        requests: [
            {
                callId: "framing",
                name: "adjust_framing",
                inputJson: JSON.stringify(submitted),
            },
        ],
    });
    const request = await firstOperationRequest(f.t, finished);
    expect(request.input).toMatchObject({
        expectedRevision: 1,
        eventBasisRequired: true,
        messageId: message._id,
    });
    const outcome = await dispatchFixtureOperation(f.t, {
        requestId: request._id,
        expectedGeneration: 1,
    });
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const applied = await f.t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_request_and_kind", (q) =>
                q
                    .eq("requestId", request._id)
                    .eq("kind", "operation_effect_applied"),
            )
            .first(),
    );
    assert(applied);
    const stored = await storedObservation(f.t, applied._id);
    assert(stored.effect);
    expect(stored.effect.pin).toBeDefined();
    expect(stored.effect.outcome).toBeDefined();
    expect(stored.input).toMatchObject({
        expectedRevision: 1,
        eventBasisRequired: true,
    });

    const history = { t: f.t, missionId: active.missionId };
    const projected = projectedObservation(
        await consultWholeEvent(history, 1, applied._id),
    );
    expect(projected.input).toEqual({
        ...submitted,
        kind: "adjust_framing",
        messageId: message._id,
    });
    expect(projected.effect?.outcome).toEqual(stored.effect.outcome);
    expect(projected.effect).not.toHaveProperty("pin");
});

test("qualification history equals the model's submitted arguments", async () => {
    const f = await documentaryContextFixture();
    const first = await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: null,
            changes: [{ contribution: f.change.contribution }],
        },
        attributedControl("The passage supports the reported statement."),
    );
    const contribution = await qualifiedContribution(f, first.taskId);
    const invocation = await beginFixtureInvocation(f.t, {
        missionId: f.missionId,
        expectedGeneration: 4,
        taskKey: "qualification-history-adoption",
        provenance: "simulation",
    });
    assert(invocation.kind === "ready", JSON.stringify(invocation));
    const submitted = {
        sourceId: f.sourceId,
        captureId: f.captureId,
        changes: [
            {
                contributionId: contribution.id,
                contribution: f.change.contribution,
            },
            {
                contribution: {
                    ...f.change.contribution,
                    statement: "A newly contributed statement.",
                },
            },
        ],
    };
    const finished = await finishPrepared(f.t, invocation.invocationId, 4, {
        kind: "operations",
        requests: [
            {
                callId: "qualification",
                name: "submit_documentary_qualification",
                inputJson: JSON.stringify(submitted),
            },
        ],
    });
    const request = await firstOperationRequest(f.t, finished);
    assert(request.input.kind === "submit_documentary_qualification");
    expect(request.input.expectedTaskId).toBe(first.taskId);
    const storedChanges = request.input.changes;
    assert(storedChanges[0]?.expectedVersion !== undefined);
    const event = await f.t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_request_and_kind", (q) =>
                q
                    .eq("requestId", request._id)
                    .eq("kind", "operation_requested"),
            )
            .first(),
    );
    assert(event);
    const history = { t: f.t, missionId: f.missionId };
    const projected = projectedObservation(
        await consultWholeEvent(history, 4, event._id),
    );
    expect(projected.input).toEqual({
        ...submitted,
        kind: "submit_documentary_qualification",
    });
});

test("a multi-page operation history reassembles to one document with one stable hash and no pin", async () => {
    const f = await documentaryContextFixture();
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "large-history-record",
            input: {
                ...f.input,
                changes: [
                    {
                        ...f.change,
                        contribution: {
                            ...f.change.contribution,
                            statement: "Large retained statement. ".repeat(
                                4_000,
                            ),
                        },
                    },
                ],
            },
        },
    );
    const event = await f.t.run((ctx) =>
        ctx.db
            .query("agentExecutionEvents")
            .withIndex("by_request_and_kind", (q) =>
                q.eq("requestId", requestId).eq("kind", "operation_requested"),
            )
            .first(),
    );
    assert(event);
    const stored = await storedObservation(f.t, event._id);
    expect(stored.pin).toBeDefined();

    const history = { t: f.t, missionId: f.missionId };
    const whole = await consultWholeEvent(history, 4, event._id);
    expect(whole.length).toBeGreaterThan(MAX_OPERATION_RESULT_BYTES);
    const projected = projectedObservation(whole);
    expect(projected).not.toHaveProperty("pin");

    // The reader surfaces the projection's content hash; the operation pages must reproduce it.
    const retained = await readHistoryEvent(f.t, event);
    expect(retained.json).toBe(whole);
    expect(sha256Hex(whole)).toBe(retained.contentHash);
});
