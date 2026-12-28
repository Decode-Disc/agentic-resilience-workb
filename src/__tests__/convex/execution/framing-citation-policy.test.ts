import { api, internal } from "@convex/_generated/api";
import { afterEach, assert, expect, test, vi } from "vitest";
import { respaced } from "@/__tests__/setup/documentary-references";
import {
    anotherPublicationDate,
    seedFramingDateCapture,
    shownPublicationDate,
} from "@/__tests__/setup/framing-date-capture";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { nativePiFixtureRoute } from "@/__tests__/setup/pi-native";
import { seedWorkbench } from "@/__tests__/setup/workbench";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test("claims the default citation policy without exposing configuration to the analyst", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate insurer estimate review.",
    );
    const turnId = await t.mutation(
        internal.execution.conversations.claimTurn,
        {
            runId,
        },
    );
    assert(turnId);
    expect(await t.run((ctx) => ctx.db.get(turnId))).toMatchObject({
        framingCitationPolicy: { revision: 0, requireContextRead: false },
    });
    const current = await client.query(api.execution.conversations.get, {
        runId,
    });
    expect(current.activeTurn?._id).toBe(turnId);
    expect(current.activeTurn).not.toHaveProperty("framingCitationPolicy");
});

test("restricts policy writes and applies a new revision to the next turn", async () => {
    const { t, client, runId } = await seedWorkbench(
        false,
        nativePiFixtureRoute,
        60000,
        "Investigate insurer estimate review.",
    );
    const adminUserId = await t.run(async (ctx) => {
        const adminInvitation = await ctx.db
            .query("invitations")
            .withIndex("by_slot_key", (q) => q.eq("slotKey", "admin"))
            .unique();
        const visitor = adminInvitation?.claimedByVisitorId
            ? await ctx.db.get(adminInvitation.claimedByVisitorId)
            : null;
        assert(visitor?.authUserId);
        return visitor.authUserId;
    });
    const admin = t.withIdentity({ subject: adminUserId });
    await expect(
        client.query(api.framingCitationPolicy.get, {}),
    ).rejects.toThrow("Unauthorized");
    await expect(
        client.mutation(api.framingCitationPolicy.set, {
            expectedRevision: 0,
            requireContextRead: true,
        }),
    ).rejects.toThrow("Unauthorized");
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
    await expect(
        admin.mutation(api.framingCitationPolicy.set, {
            expectedRevision: 0,
            requireContextRead: true,
        }),
    ).resolves.toEqual({ revision: 1, requireContextRead: true });
    await expect(
        admin.mutation(api.framingCitationPolicy.set, {
            expectedRevision: 0,
            requireContextRead: false,
        }),
    ).rejects.toThrow("version_conflict");
    await client.mutation(api.execution.conversations.submit, {
        runId,
        turnId: active.turnId,
        requestKey: "steer-before-policy-applies",
        text: "Focus on the carrier's rules.",
        delivery: "steer",
    });
    expect(await t.run((ctx) => ctx.db.get(active.turnId))).toMatchObject({
        framingCitationPolicy: { revision: 0, requireContextRead: false },
    });
    await client.mutation(api.execution.conversations.stopResponse, {
        runId,
        turnId: active.turnId,
    });
    await client.mutation(api.execution.conversations.submit, {
        runId,
        requestKey: "ask-under-new-policy",
        text: "Check the insurer's rules.",
        delivery: "queue",
    });
    const nextTurn = await t.mutation(
        internal.execution.conversations.claimTurn,
        { runId },
    );
    assert(nextTurn && nextTurn !== active.turnId);
    expect(await t.run((ctx) => ctx.db.get(nextTurn))).toMatchObject({
        framingCitationPolicy: { revision: 1, requireContextRead: true },
    });
    await t.run((ctx) =>
        ctx.db.patch(nextTurn, { framingCitationPolicy: undefined }),
    );
    await expect(
        t.mutation(internal.execution.conversations.startTurn, {
            runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        }),
    ).rejects.toThrow("framing_citation_policy_unavailable");
});

test.each([
    "prior projection",
    "unrecorded date",
    "forged status",
    "forged alias",
] as const)("a fresh framing citation verifies %s against the source row", async (variant) => {
    const known = shownPublicationDate();
    const f = await seedFramingDateCapture();
    expect(await f.settle(known)).toMatchObject({ kind: "success" });
    const readId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.active.missionId,
        expectedGeneration: 1,
        cause: "read-before-framing-citation",
        input: {
            kind: "read_in_context",
            reference: f.acquisition.readingReference,
        },
    });
    const read = await dispatchFixtureOperation(f.t, {
        requestId: readId,
        expectedGeneration: 1,
    });
    assert(read.kind === "success", JSON.stringify(read));
    const value = JSON.parse(read.valueJson);
    const document =
        variant === "unrecorded date"
            ? shownPublicationDate(anotherPublicationDate)
            : variant === "forged status"
              ? {
                    ...known,
                    dates: {
                        ...known.dates,
                        publication: {
                            ...known.dates.publication,
                            status: "conflict" as const,
                        },
                    },
                }
              : variant === "forged alias"
                ? { ...known, publishedAt: Date.UTC(2026, 4, 6) }
                : known;
    await f.t.run(async (ctx) => {
        const source = await ctx.db.get(f.source._id);
        assert(source?.dateEvidence);
        if (variant === "prior projection") {
            await ctx.db.patch(source._id, {
                dateEvidence: [...source.dateEvidence, anotherPublicationDate],
            });
        } else {
            await ctx.db.patch(readId, {
                outcome: {
                    ...read,
                    valueJson: JSON.stringify({ ...value, document }),
                },
            });
        }
    });
    const proposalId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.active.missionId,
            expectedGeneration: 1,
            cause: "cite-date-evidence",
            input: {
                kind: "adjust_framing",
                messageId: f.message._id,
                expectedRevision: 1,
                eventBasis: {
                    kind: "public",
                    label: "Review rights",
                    references: [value.reference],
                },
                content: {
                    scope: "Investigate insurer estimate review",
                    questions: [
                        {
                            id: "question",
                            shortLabel: "Control",
                            text: "Who controls insurer estimate review?",
                            rationale: "Locate the decision authority.",
                        },
                    ],
                },
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: proposalId,
            expectedGeneration: 1,
        }),
    ).toMatchObject(
        variant === "prior projection"
            ? { kind: "success" }
            : { kind: "refused", code: "framing_public_lookup_invalid" },
    );
});

test.each([
    {
        citation: "an empty reference list for the event",
        code: "framing_event_basis_invalid",
        basis: "public",
        cited: () => [],
        steer: false,
    },
    {
        citation: "an empty reference list for a candidate",
        code: "framing_event_basis_invalid",
        basis: "candidate",
        cited: () => [],
        steer: false,
    },
    {
        citation: "a repeated reference",
        code: "framing_event_basis_invalid",
        basis: "public",
        cited: (reference: string) => [reference, reference],
        steer: false,
    },
    {
        citation: "a reference repeated with other spacing",
        code: "framing_event_basis_invalid",
        basis: "public",
        cited: (reference: string) => [reference, respaced(reference)],
        steer: false,
    },
    {
        citation: "a passage read before the analyst steered",
        code: "framing_observation_stale",
        basis: "public",
        cited: (reference: string) => [reference],
        steer: true,
    },
] as const)("a public basis refuses $citation", async ({
    code,
    basis,
    cited,
    steer,
}) => {
    const f = await seedFramingDateCapture();
    expect(await f.settle(shownPublicationDate())).toMatchObject({
        kind: "success",
    });
    const readId = await f.t.mutation(internal.execution.operations.enqueue, {
        missionId: f.active.missionId,
        expectedGeneration: 1,
        cause: "read-before-refused-citation",
        input: {
            kind: "read_in_context",
            reference: f.acquisition.readingReference,
        },
    });
    const read = await dispatchFixtureOperation(f.t, {
        requestId: readId,
        expectedGeneration: 1,
    });
    assert(read.kind === "success", JSON.stringify(read));
    const references = [...cited(JSON.parse(read.valueJson).reference)];
    const messageId = steer
        ? await f.client.mutation(api.execution.conversations.submit, {
              runId: f.runId,
              turnId: f.active.turnId,
              requestKey: "steer-after-reading",
              delivery: "steer",
              text: "Focus on who approves the estimate.",
          })
        : f.message._id;
    const before = await f.client.query(api.framing.get, { runId: f.runId });
    assert(before);
    const proposalId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.active.missionId,
            expectedGeneration: 1,
            cause: "refused-citation",
            input: {
                kind: "adjust_framing",
                messageId,
                expectedRevision: before.revision,
                eventBasis:
                    basis === "public"
                        ? {
                              kind: "public",
                              label: "Review rights",
                              references,
                          }
                        : {
                              kind: "unresolved_event",
                              activityExcerpt: "insurer estimate review",
                              eventPhrase: "review using",
                              candidates: [
                                  {
                                      id: "rule",
                                      label: "Carrier rule change",
                                      basis: { kind: "public", references },
                                  },
                              ],
                          },
                content: {
                    scope: "Investigate insurer estimate review",
                    questions: [
                        {
                            id: "question",
                            shortLabel: "Control",
                            text: "Who controls estimate approval?",
                            rationale: "Locate the decision authority.",
                        },
                    ],
                },
            },
        },
    );
    expect(
        await dispatchFixtureOperation(f.t, {
            requestId: proposalId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ kind: "refused", code });
    expect(await f.client.query(api.framing.get, { runId: f.runId })).toEqual(
        before,
    );
});

const REVIEW_SCOPE = "Investigate insurer estimate review";
const commonQuestion = {
    id: "common",
    shortLabel: "Control",
    text: "Who controls estimate approval?",
    rationale: "Locate the decision authority.",
};
const eventQuestion = (id: string, candidateIds?: string[]) => ({
    id,
    shortLabel: id,
    text: `What does ${id} let repair shops change?`,
    rationale: "Distinguish access from decision authority.",
    ...(candidateIds ? { candidateIds } : {}),
});

/** An open event with cited readings, and the Research partner saves that name them. */
async function setupCompetingEvents() {
    const f = await seedFramingDateCapture();
    expect(await f.settle(shownPublicationDate())).toMatchObject({
        kind: "success",
    });
    const run = async (
        cause: string,
        input: Parameters<
            typeof f.t.mutation<typeof internal.execution.operations.enqueue>
        >[1]["input"],
    ) =>
        dispatchFixtureOperation(f.t, {
            requestId: await f.t.mutation(
                internal.execution.operations.enqueue,
                {
                    missionId: f.active.missionId,
                    expectedGeneration: 1,
                    cause,
                    input,
                },
            ),
            expectedGeneration: 1,
        });
    const read = await run("read-competing-events", {
        kind: "read_in_context",
        reference: f.acquisition.readingReference,
    });
    assert(read.kind === "success", JSON.stringify(read));
    const { reference } = JSON.parse(read.valueJson);
    let saves = 0;
    const program = () => f.client.query(api.framing.get, { runId: f.runId });
    const save = async (
        questions: (typeof commonQuestion & { candidateIds?: string[] })[],
        candidateIds = ["rule", "portal"],
    ) => {
        const before = await program();
        assert(before);
        return run(`save-${++saves}`, {
            kind: "adjust_framing",
            messageId: f.message._id,
            expectedRevision: before.revision,
            eventBasis: candidateIds.length
                ? {
                      kind: "unresolved_event",
                      activityExcerpt: "insurer estimate review",
                      eventPhrase: "review using",
                      candidates: candidateIds.map((id) => ({
                          id,
                          label: `Carrier ${id} change`,
                          basis: { kind: "public", references: [reference] },
                      })),
                  }
                : { kind: "none" },
            content: { scope: REVIEW_SCOPE, questions },
        });
    };
    return { ...f, program, reference, run, save };
}

test("a document opened and cited with respaced references is saved", async () => {
    const f = await setupCompetingEvents();
    const read = await f.run("read-respaced-document", {
        kind: "read_in_context",
        reference: respaced(f.acquisition.readingReference),
    });
    assert(read.kind === "success", JSON.stringify(read));
    const before = await f.program();
    assert(before);
    expect(
        await f.run("cite-respaced-passage", {
            kind: "adjust_framing",
            messageId: f.message._id,
            expectedRevision: before.revision,
            eventBasis: {
                kind: "public",
                label: "Review rights",
                references: [respaced(JSON.parse(read.valueJson).reference)],
            },
            content: { scope: REVIEW_SCOPE, questions: [commonQuestion] },
        }),
    ).toMatchObject({ kind: "success" });
    expect((await f.program())?.revision).toBe(before.revision + 1);
});

test("a question that contains a respaced reference is refused", async () => {
    const f = await setupCompetingEvents();
    expect(
        await f.save(
            [
                {
                    ...commonQuestion,
                    rationale: `Rests on ${respaced(f.reference)}.`,
                },
            ],
            [],
        ),
    ).toMatchObject({
        kind: "refused",
        issues: [{ path: "content.questions[0].rationale" }],
    });
});

test("a save names each competing event that no question investigates", async () => {
    const { program, save } = await setupCompetingEvents();
    const before = await program();

    const refused = await save([
        commonQuestion,
        eventQuestion("rule", ["rule"]),
        eventQuestion("portal"),
    ]);

    assert(refused.kind === "refused", JSON.stringify(refused));
    expect(refused).toMatchObject({
        code: "framing_event_basis_invalid",
        issues: [{ path: "content.questions" }],
    });
    const [issue] = refused.issues ?? [];
    expect(issue?.expected).toContain('"portal"');
    expect(issue?.expected).not.toContain('"rule"');
    expect(await program()).toEqual(before);

    expect(
        await save([
            commonQuestion,
            eventQuestion("rule", ["rule"]),
            eventQuestion("portal", ["portal"]),
        ]),
    ).toMatchObject({ kind: "success" });
});

test("a single possible event needs no question of its own", async () => {
    const { save } = await setupCompetingEvents();
    expect(await save([commonQuestion], ["rule"])).toMatchObject({
        kind: "success",
    });
});

test("removing an event's question is refused to the Research partner and respected from the analyst", async () => {
    const { client, runId, program, save } = await setupCompetingEvents();
    const linked = [
        commonQuestion,
        eventQuestion("rule", ["rule"]),
        eventQuestion("portal", ["portal"]),
    ];
    expect(await save(linked)).toMatchObject({ kind: "success" });
    expect(await save(linked.slice(0, 2))).toMatchObject({
        kind: "refused",
        issues: [{ path: "content.questions" }],
    });

    const saved = await program();
    assert(saved);
    await client.mutation(api.framing.save, {
        runId,
        expectedRevision: saved.revision,
        requestKey: "analyst-removes-portal",
        content: { scope: REVIEW_SCOPE, questions: linked.slice(0, 2) },
    });
    expect(
        await save([
            { ...commonQuestion, rationale: "Locate who approves." },
            ...linked.slice(1, 2),
        ]),
    ).toMatchObject({ kind: "success" });
});

test("an empty candidate list means the question names no event", async () => {
    const { program, save } = await setupCompetingEvents();
    const unlinked = { ...commonQuestion, candidateIds: [] };

    expect(
        await save([{ ...commonQuestion, candidateIds: ["rule"] }], []),
    ).toMatchObject({
        kind: "refused",
        code: "framing_event_basis_invalid",
        issues: [{ path: "content.questions[0].candidateIds" }],
    });
    expect(await save([unlinked], [])).toMatchObject({ kind: "success" });
    expect((await program())?.content.questions).toEqual([commonQuestion]);

    expect(
        await save([
            unlinked,
            eventQuestion("rule", ["rule"]),
            eventQuestion("portal", []),
        ]),
    ).toMatchObject({
        kind: "refused",
        issues: [
            {
                path: "content.questions",
                expected: expect.stringContaining('"portal"'),
            },
        ],
    });
    expect(
        await save([
            unlinked,
            eventQuestion("rule", ["rule"]),
            eventQuestion("portal", ["portal"]),
        ]),
    ).toMatchObject({ kind: "success" });
});
