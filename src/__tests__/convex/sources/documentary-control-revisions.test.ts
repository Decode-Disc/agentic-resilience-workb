// biome-ignore assist/source/organizeImports: harness import must stay first to register the DNS mock
import {
    documentaryControlFixture,
    fixtureExaminationReply,
    submitDocumentaryRevision,
    qualifiedContribution,
    attributedControl,
    revisionReader,
    twoRevisionFixture,
    lookup,
} from "@/__tests__/setup/documentary-control";

import { api, internal } from "@convex/_generated/api";
import { SourceReviewReads } from "@convex/domain/sourceReviewReads";
import { resolveSourceRevisionHistory } from "@convex/domain/sourceRevisionHistory";
import {
    controlledSourcesContributions,
    latestSourceQualifications,
} from "@convex/domain/sources";
import { recordContextObservation } from "@convex/execution/journal";
import { assert, expect, test, vi } from "vitest";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import { dispatchSourcesOperation } from "@/__tests__/setup/sources-mission";
test("the reader reports the first decision after a permission change and skips repeated permissions", async () => {
    expect(await lookup("openrouter.ai")).toEqual([
        { address: "93.184.216.34", family: 4 },
    ]);
    const statement =
        "Users can access insurer requirements and workflow rules, which can accelerate estimate reviews.";
    const f = await documentaryControlFixture("attributed_argument", statement);
    const [change] = f.input.changes;
    assert(change);
    const base = { ...change.contribution, statement };
    const extra = {
        ...base,
        statement:
            "The filing reports fiscal-year revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const firstReason =
        "Passage 53 records a claim from CCC and no independent customer measurements of review speed.";

    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: firstReason,
                },
            ]);
        },
    );
    const speed = await qualifiedContribution(f, first.taskId);

    const second = await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: speed.id,
                    expectedVersion: speed.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find((item) => item.id === speed.id);
            const other = contributions.find((item) => item.id !== speed.id);
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "exact_support",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );
    const secondTask = await f.t.run((ctx) => ctx.db.get(second.taskId));
    assert(secondTask?.output.kind === "documentary_qualification");
    const other = secondTask.output.contributions.find(
        (item) => item.id !== speed.id,
    );
    assert(other);

    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: second.taskId,
            changes: [
                {
                    contributionId: speed.id,
                    expectedVersion: speed.version,
                    contribution: base,
                },
                {
                    contributionId: other.id,
                    expectedVersion: other.version,
                    contribution: {
                        ...extra,
                        statement:
                            "The filing reports fiscal-year revenue mix and contract length for the workflow platform.",
                    },
                },
            ],
        },
        (contributions) => {
            const target = contributions.find((item) => item.id === speed.id);
            const companion = contributions.find(
                (item) => item.id === other.id,
            );
            assert(target && companion);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "The passage supports the attributed claim.",
                },
                {
                    contributionId: companion.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The contract length is stated in the passage.",
                },
            ]);
        },
    );

    const reader = await revisionReader(f);
    expect(reader.historyStatus).toBe("available");
    // No targeted check ran, so the reader must not invent a reason gap.
    expect(reader.contributions[0]).not.toHaveProperty("checkReasons");
    expect(
        reader.contributions.find((item) => item.id === speed.id),
    ).toMatchObject({
        version: speed.version,
        statement,
        permittedUse: "attributed_argument_only",
        diagnostic: "The passage supports the attributed claim.",
    });
    expect(
        reader.contributions.find((item) => item.id === speed.id)
            ?.earlierDecision,
    ).toMatchObject({
        id: speed.id,
        version: speed.version,
        statement,
        permittedUse: "context_only",
        useBasis: "effective",
        reason: firstReason,
        comparison: "changed_from",
        evidence: [{ captureId: f.captureId, passageOrder: f.passage.order }],
    });
});

test("an amended statement keeps the earlier wording and scoped objection in the citation history", async () => {
    const original =
        "The workflow filing says CCC makes final claim decisions independently of insurers across the filing.";
    const amended =
        "In the passage read here, CCC does not make final claim decisions independently.";
    const f = await documentaryControlFixture("attributed_argument", original);
    const [change] = f.input.changes;
    assert(change);
    const base = { ...change.contribution, statement: original };
    const objectionReason =
        "The reviewed passages cannot establish absence across the filing.";

    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            const control = scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "Exact passage",
                },
            ]);
            control.objections.push({
                targets: [
                    {
                        contributionId: contribution.id,
                        needId: "common-context",
                    },
                ],
                maximumUse: "blocked",
                diagnostic: objectionReason,
            });
            return control;
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: { ...base, statement: amended },
                },
            ],
        },
        attributedControl("exact_support"),
    );

    const reader = await revisionReader(f);
    expect(reader.contributions[0]?.statement).toBe(amended);
    expect(reader.contributions[0]?.earlierDecision).toMatchObject({
        id: firstContribution.id,
        version: firstContribution.version,
        statement: original,
        comparison: "amended_from",
        permittedUse: "attributed_argument_only",
        objections: [expect.objectContaining({ diagnostic: objectionReason })],
    });
});

test("equivalent decisions and mismatched lineage produce no earlier decision", async () => {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    const base = change.contribution;
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };

    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage describes the product.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    const second = await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The description stays within the passage.",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );
    expect(second.taskId).not.toBe(first.taskId);
    expect(
        (await revisionReader(f)).contributions.find(
            (item) => item.id === firstContribution.id,
        )?.earlierDecision,
    ).toBeUndefined();

    await f.t.run(async (ctx) => {
        const task = await ctx.db.get(first.taskId);
        assert(task?.output.kind === "documentary_qualification");
        await ctx.db.patch(first.taskId, {
            output: { ...task.output, contentHash: "mismatched-capture-hash" },
        });
    });
    const afterMismatch = await revisionReader(f);
    expect(afterMismatch.historyStatus).toBe("available");
    expect(
        afterMismatch.contributions.find(
            (item) => item.id === firstContribution.id,
        )?.earlierDecision,
    ).toBeUndefined();
    expect(
        afterMismatch.contributions.find(
            (item) => item.id === firstContribution.id,
        )?.permittedUse,
    ).toBe("context_only");
});

test("a targeted check reason stays with the checked version and separates from the qualification reason", async () => {
    const statement =
        "The workflow platform supports enterprise teams and their review processes.";
    const amended =
        "In the passage read here, the workflow platform supports enterprise review.";
    const f = await documentaryControlFixture("attributed_argument", statement);
    const [change] = f.input.changes;
    assert(change);
    const otherNeed = "workflow-outcomes";
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        const common = preparation.sourcesMission.needs.find(
            (need) => need.id === "common-context",
        );
        assert(common);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                needs: [
                    ...preparation.sourcesMission.needs,
                    { ...common, id: otherNeed },
                ],
            },
        });
    });
    const base = {
        ...change.contribution,
        statement,
        needIds: ["common-context", otherNeed],
    };
    const qualificationReason = "The publisher describes the product.";
    const checkReason = "No independent measurement is given for this need.";

    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        attributedControl(qualificationReason),
    );
    const contribution = await qualifiedContribution(f, first.taskId);

    const otherReason = "The passage does not establish workflow outcomes.";
    for (const [needId, reason] of [
        ["common-context", checkReason],
        [otherNeed, otherReason],
    ] as const) {
        const checkRequestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: f.missionId,
                expectedGeneration: 4,
                cause: "targeted documentary check",
                input: {
                    kind: "request_documentary_check",
                    needId,
                    sourceId: f.sourceId,
                    proposition: statement,
                    evidence: [
                        {
                            readRequestId: f.readRequestId,
                            passageOrder: f.passage.order,
                        },
                    ],
                    targets: [
                        {
                            qualificationTaskId: first.taskId,
                            contributionId: contribution.id,
                            version: contribution.version,
                            needId,
                        },
                    ],
                },
            },
        );
        vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
            fixtureExaminationReply(init, (contributions) => {
                const [target] = contributions;
                assert(target);
                const control = scopedFixtureControl(contributions, [
                    {
                        contributionId: target.id,
                        conclusion: "supported",
                        permittedUse: "attributed_argument_only",
                        diagnostic: "Exact passage",
                    },
                ]);
                control.objections.push({
                    targets: [
                        {
                            contributionId: target.id,
                            needId,
                        },
                    ],
                    maximumUse: "blocked",
                    diagnostic: reason,
                });
                return control;
            }),
        );
        const check = await dispatchSourcesOperation(f.t, {
            requestId: checkRequestId,
            expectedGeneration: 4,
        });
        assert(check.kind === "success", JSON.stringify(check));
    }
    const checkReasons = [
        { needId: "common-context", reason: checkReason },
        { needId: otherNeed, reason: otherReason },
    ];
    const withCheck = await revisionReader(f);
    expect(
        withCheck.contributions.find((item) => item.id === contribution.id),
    ).toMatchObject({
        permittedUse: "attributed_argument_only",
        needs: { "common-context": "blocked", [otherNeed]: "blocked" },
        restricted: true,
        diagnostic: qualificationReason,
        checkReasons,
    });

    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: contribution.id,
                    expectedVersion: contribution.version,
                    contribution: { ...base, statement: amended },
                },
            ],
        },
        attributedControl("exact_support"),
    );
    const afterAmendment = await revisionReader(f);
    const current = afterAmendment.contributions.find(
        (item) => item.id === contribution.id,
    );
    expect(current).toMatchObject({
        statement: amended,
        permittedUse: "attributed_argument_only",
        restricted: false,
    });
    expect(current).not.toHaveProperty("checkReasons");
    expect(current?.earlierDecision).toMatchObject({
        version: contribution.version,
        statement,
        comparison: "amended_from",
        checkReasons,
        permittedUse: "attributed_argument_only",
        needs: { "common-context": "blocked", [otherNeed]: "blocked" },
    });
});

test("a budget-limited reader keeps the current evidence and marks the comparison unavailable", async () => {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    const base = change.contribution;
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage describes the product.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "The description stays within the passage.",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );
    const baseline = await revisionReader(f);
    expect(baseline.historyStatus).toBe("available");
    expect(baseline.contributions[0]?.earlierDecision).toBeDefined();

    // Simulate an exhausted reader budget for the optional history step only.
    // Ordinary capacity checks inside the current reader still pass.
    const capacity = vi
        .spyOn(SourceReviewReads.prototype, "hasCapacity")
        .mockImplementation(
            (bytes = 0, ranges = 0) => !(bytes > 0 && ranges > 0),
        );
    try {
        const limited = await revisionReader(f);
        expect(limited.historyStatus).toBe("unavailable");
        expect(limited.contributions[0]?.earlierDecision).toBeUndefined();
        expect(limited.capture?.captureId).toBe(baseline.capture?.captureId);
        expect(limited.excerpts).toBe(baseline.excerpts);
        expect(limited.sections).toEqual(baseline.sections);
        expect(limited.observedLinks).toEqual(baseline.observedLinks);
        expect(
            limited.contributions.map((item) => ({
                id: item.id,
                permittedUse: item.permittedUse,
                needs: item.needs,
                passageOrders: item.passageOrders,
            })),
        ).toEqual(
            baseline.contributions.map((item) => ({
                id: item.id,
                permittedUse: item.permittedUse,
                needs: item.needs,
                passageOrders: item.passageOrders,
            })),
        );
    } finally {
        capacity.mockRestore();
    }
});

test("an unauthorized caller receives no current or historical reader data", async () => {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    const base = { ...change.contribution };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage describes the product.",
                },
            ]);
        },
    );
    expect((await revisionReader(f)).contributions[0]).toBeDefined();
    await expect(
        f.t.query(api.sourcesWorkspace.getSource, {
            runId: f.runId,
            sourceId: f.sourceId,
        }),
    ).rejects.toThrow(/Not authenticated|Unauthorized/);
    await expect(
        f.t
            .withIdentity({ subject: "foreign-visitor" })
            .query(api.sourcesWorkspace.getSource, {
                runId: f.runId,
                sourceId: f.sourceId,
            }),
    ).rejects.toThrow(/Not authenticated|Unauthorized/);
    assert(first.taskId);
});

test("an attempt receipt without adoption contributes no effective earlier use", async () => {
    const statement =
        "The workflow platform supports enterprise teams and review processes.";
    const f = await documentaryControlFixture("attributed_argument", statement);
    const [change] = f.input.changes;
    assert(change);
    const base = { ...change.contribution, statement };
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage reports a claim without measures.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "exact_support",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );
    expect(
        (await revisionReader(f)).contributions.find(
            (item) => item.id === firstContribution.id,
        )?.earlierDecision?.useBasis,
    ).toBe("effective");

    await f.t.run(async (ctx) => {
        for await (const request of ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "completed"),
            )) {
            if (
                request.input.kind === "submit_documentary_qualification" &&
                request.input.expectedTaskId === null
            ) {
                await ctx.db.patch(request._id, {
                    adoptionRefusalCode: "unadopted_attempt",
                });
                return;
            }
        }
        throw new Error("First qualification request not found");
    });

    const reader = await revisionReader(f);
    expect(reader.historyStatus).toBe("available");
    const earlier = reader.contributions.find(
        (item) => item.id === firstContribution.id,
    )?.earlierDecision;
    expect(earlier).toMatchObject({
        permittedUse: "context_only",
        useBasis: "reported",
        reportedUse: "context_only",
        reason: "The passage reports a claim without measures.",
    });
    expect(earlier).not.toHaveProperty("comparison");
    expect(
        reader.contributions.find((item) => item.id === firstContribution.id)
            ?.permittedUse,
    ).toBe("attributed_argument_only");
});

test("an exhausted reader budget degrades history without failing getSource", async () => {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    const base = change.contribution;
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage describes the product.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    const second = await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "exact_support",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );

    const degraded = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        const preparation = await ctx.db.get(f.preparationId);
        assert(run && preparation?.sourcesMission);
        const controlled = await controlledSourcesContributions(
            ctx,
            preparation,
        );
        const qualification = latestSourceQualifications(controlled).get(
            f.sourceId,
        );
        assert(qualification);
        const result = await resolveSourceRevisionHistory(ctx, {
            run,
            preparation,
            current: {
                taskId: qualification.taskId,
                sourceId: f.sourceId,
                captureId: qualification.captureId,
                contentHash: qualification.contentHash,
                contributions: qualification.contributions,
            },
            reads: new SourceReviewReads(ctx.db, f.runId, {
                bytes: 0,
                ranges: 0,
            }),
        });
        return { status: result.status, decisions: result.decisions.size };
    });
    expect(degraded).toEqual({ status: "unavailable", decisions: 0 });
    expect(second.taskId).not.toBe(first.taskId);
});

test("a receipt pointing at another observation is not an adopted earlier use", async () => {
    const statement =
        "The workflow platform supports enterprise teams and review processes.";
    const f = await documentaryControlFixture("attributed_argument", statement);
    const [change] = f.input.changes;
    assert(change);
    const base = { ...change.contribution, statement };
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage reports a claim without measures.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    const second = await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "exact_support",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );
    expect(
        (await revisionReader(f)).contributions.find(
            (item) => item.id === firstContribution.id,
        )?.earlierDecision?.useBasis,
    ).toBe("effective");

    await f.t.run(async (ctx) => {
        for await (const request of ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "completed"),
            )) {
            if (
                request.input.kind === "submit_documentary_qualification" &&
                request.input.expectedTaskId === null &&
                request.outcome?.kind === "success"
            ) {
                const value = JSON.parse(request.outcome.valueJson);
                value.reference = second.reference;
                await ctx.db.patch(request._id, {
                    outcome: {
                        ...request.outcome,
                        valueJson: JSON.stringify(value),
                    },
                });
                return;
            }
        }
        throw new Error("First qualification receipt not found");
    });

    const reader = await revisionReader(f);
    const earlier = reader.contributions.find(
        (item) => item.id === firstContribution.id,
    )?.earlierDecision;
    expect(earlier).toMatchObject({
        useBasis: "reported",
        reportedUse: "context_only",
        permittedUse: "context_only",
    });
    expect(earlier).not.toHaveProperty("comparison");
    expect(
        reader.contributions.find((item) => item.id === firstContribution.id)
            ?.permittedUse,
    ).toBe("attributed_argument_only");
});

test("an unestablished earlier state reports unavailable without a comparison", async () => {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    const base = change.contribution;
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage describes the product.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "exact_support",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );
    await f.t.run(async (ctx) => {
        const task = await ctx.db.get(first.taskId);
        assert(task?.output.kind === "documentary_qualification");
        const controlId = task.output.controlTaskId;
        const control = await ctx.db.get(controlId);
        assert(control?.output.kind === "documentary_control");
        await ctx.db.patch(controlId, {
            output: {
                kind: "documentary_control",
                preparationId: f.preparationId,
                evidence: [],
                inputHash: control.output.inputHash,
                examination: {
                    state: "not_examined",
                    originalReference: first.reference,
                    recordedUses: [],
                },
            },
        });
        for await (const request of ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "completed"),
            )) {
            if (
                request.input.kind === "submit_documentary_qualification" &&
                request.input.expectedTaskId === null
            ) {
                await ctx.db.patch(request._id, { status: "waiting" });
                return;
            }
        }
        throw new Error("First qualification receipt not found");
    });

    const earlier = (await revisionReader(f)).contributions.find(
        (item) => item.id === firstContribution.id,
    )?.earlierDecision;
    expect(earlier).toMatchObject({
        useBasis: "unavailable",
        reason: null,
        permittedUse: "blocked",
    });
    expect(earlier).not.toHaveProperty("reportedUse");
    expect(earlier).not.toHaveProperty("comparison");
});

test("a targeted check without a readable reason stays absent on both states", async () => {
    const statement =
        "The workflow platform supports enterprise teams and review processes.";
    const f = await documentaryControlFixture("attributed_argument", statement);
    const [change] = f.input.changes;
    assert(change);
    const base = { ...change.contribution, statement };
    const qualificationReason = "The publisher describes the product.";
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        attributedControl(qualificationReason),
    );
    const contribution = await qualifiedContribution(f, first.taskId);

    const checkRequestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "targeted check without readable reason",
            input: {
                kind: "request_documentary_check",
                needId: "common-context",
                sourceId: f.sourceId,
                proposition: statement,
                evidence: [
                    {
                        readRequestId: f.readRequestId,
                        passageOrder: f.passage.order,
                    },
                ],
                targets: [
                    {
                        qualificationTaskId: first.taskId,
                        contributionId: contribution.id,
                        version: contribution.version,
                        needId: "common-context",
                    },
                ],
            },
        },
    );
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
        fixtureExaminationReply(init, (contributions) => {
            const [target] = contributions;
            assert(target);
            const control = scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "Exact passage",
                },
            ]);
            control.objections.push({
                targets: [
                    { contributionId: target.id, needId: "common-context" },
                ],
                maximumUse: "blocked",
                diagnostic: null,
            });
            return control;
        }),
    );
    const check = await dispatchSourcesOperation(f.t, {
        requestId: checkRequestId,
        expectedGeneration: 4,
    });
    assert(check.kind === "success", JSON.stringify(check));
    const current = (await revisionReader(f)).contributions.find(
        (item) => item.id === contribution.id,
    );
    expect(current).toMatchObject({
        restricted: true,
        needs: { "common-context": "blocked" },
        checkReasons: [{ reason: null, needId: "common-context" }],
        diagnostic: qualificationReason,
    });

    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: contribution.id,
                    expectedVersion: contribution.version,
                    contribution: {
                        ...base,
                        statement:
                            "In the passage read here, the workflow platform supports enterprise review.",
                    },
                },
            ],
        },
        attributedControl("exact_support"),
    );
    expect(
        (await revisionReader(f)).contributions.find(
            (item) => item.id === contribution.id,
        )?.earlierDecision,
    ).toMatchObject({
        checkReasons: [{ reason: null, needId: "common-context" }],
        useBasis: "effective",
    });
});

test("a source exclusion after the transition does not rewrite the earlier use", async () => {
    const f = await documentaryControlFixture("context");
    const [change] = f.input.changes;
    assert(change);
    const base = change.contribution;
    const extra = {
        ...base,
        statement: "The filing reports revenue mix for the workflow platform.",
        needIds: ["common-context"],
        kind: "context" as const,
    };
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage describes the product.",
                },
            ]);
        },
    );
    const firstContribution = await qualifiedContribution(f, first.taskId);
    await submitDocumentaryRevision(
        f,
        {
            expectedTaskId: first.taskId,
            changes: [
                {
                    contributionId: firstContribution.id,
                    expectedVersion: firstContribution.version,
                    contribution: base,
                },
                { contribution: extra },
            ],
        },
        (contributions) => {
            const target = contributions.find(
                (item) => item.id === firstContribution.id,
            );
            const other = contributions.find(
                (item) => item.id !== firstContribution.id,
            );
            assert(target && other);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "attributed_argument_only",
                    diagnostic: "exact_support",
                },
                {
                    contributionId: other.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The revenue mix is described in the passage.",
                },
            ]);
        },
    );

    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run);
        const source = await ctx.db.get(f.sourceId);
        assert(source);
        const occurredAt = Date.now();
        const decisionId = await ctx.db.insert("sourceDecisions", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            decisionKey: `e2e-exclusion:${f.runId}`,
            decision: "rejected",
            occurredAt,
        });
        const reviewItem = await ctx.db
            .query("sourceReviewItems")
            .withIndex("by_revision_and_source", (q) =>
                q
                    .eq("corpusRevisionId", f.corpusRevisionId)
                    .eq("sourceId", f.sourceId),
            )
            .first();
        assert(reviewItem);
        await ctx.db.patch(reviewItem._id, {
            decision: "rejected",
            latestDecisionId: decisionId,
            decisionOccurredAt: occurredAt,
        });
        await recordContextObservation(ctx, f.runId, {
            key: `source-decision:${decisionId}`,
            topic: "documentary",
            actor: { type: "system" },
            value: {
                event: "source_decided",
                decisionId,
                sourceId: f.sourceId,
            },
        });
    });

    const reader = await revisionReader(f);
    const current = reader.contributions.find(
        (item) => item.id === firstContribution.id,
    );
    expect(current?.permittedUse).toBe("blocked");
    // The exclusion is the latest transition: the use in force just before it
    // was the second qualification's attributed argument, not the first one.
    expect(current?.earlierDecision).toMatchObject({
        useBasis: "effective",
        permittedUse: "attributed_argument_only",
        needs: { "common-context": "attributed_argument_only" },
        comparison: "changed_from",
    });
});

test("a receipt with a divergent effective use is not established", async () => {
    const f = await twoRevisionFixture();
    await f.t.run(async (ctx) => {
        for await (const request of ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "completed"),
            )) {
            if (
                request.input.kind === "submit_documentary_qualification" &&
                request.input.expectedTaskId === null &&
                request.outcome?.kind === "success"
            ) {
                const value = JSON.parse(request.outcome.valueJson);
                value.effectiveContributions[0].permittedUse =
                    "attributed_argument_only";
                await ctx.db.patch(request._id, {
                    outcome: {
                        ...request.outcome,
                        valueJson: JSON.stringify(value),
                    },
                });
                return;
            }
        }
        throw new Error("First qualification receipt not found");
    });
    const earlier = (await revisionReader(f)).contributions.find(
        (item) => item.id === f.firstContribution.id,
    )?.earlierDecision;
    expect(earlier).toMatchObject({
        useBasis: "reported",
        reportedUse: "context_only",
        permittedUse: "context_only",
    });
    expect(earlier).not.toHaveProperty("comparison");
});

test("an undated source decision makes the earlier state unavailable", async () => {
    const f = await twoRevisionFixture();
    await f.t.run(async (ctx) => {
        await ctx.db.insert("sourceDecisions", {
            runId: f.runId,
            corpusRevisionId: f.corpusRevisionId,
            sourceId: f.sourceId,
            decisionKey: `undated-exclusion:${f.runId}`,
            decision: "rejected",
            occurredAt: Date.now(),
        });
        for await (const request of ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "completed"),
            )) {
            if (
                request.input.kind === "submit_documentary_qualification" &&
                request.input.expectedTaskId === null
            ) {
                await ctx.db.patch(request._id, { status: "waiting" });
                return;
            }
        }
        throw new Error("First qualification receipt not found");
    });
    const earlier = (await revisionReader(f)).contributions.find(
        (item) => item.id === f.firstContribution.id,
    )?.earlierDecision;
    expect(earlier).toMatchObject({
        useBasis: "unavailable",
        reason: "The passage describes the product.",
    });
    expect(earlier).not.toHaveProperty("reportedUse");
    expect(earlier).not.toHaveProperty("comparison");
});

test("recorded uses provide a reported earlier use without an adopted receipt", async () => {
    const f = await twoRevisionFixture();
    await f.t.run(async (ctx) => {
        const task = await ctx.db.get(f.first.taskId);
        assert(task?.output.kind === "documentary_qualification");
        const controlId = task.output.controlTaskId;
        const control = await ctx.db.get(controlId);
        assert(control?.output.kind === "documentary_control");
        await ctx.db.patch(controlId, {
            output: {
                kind: "documentary_control",
                preparationId: f.preparationId,
                evidence: [],
                inputHash: control.output.inputHash,
                examination: {
                    state: "not_examined",
                    originalReference: f.first.reference,
                    recordedUses: [
                        {
                            contributionId: f.firstContribution.id,
                            version: f.firstContribution.version,
                            permittedUse: "attributed_argument_only",
                        },
                    ],
                },
            },
        });
        for await (const request of ctx.db
            .query("agentOperationRequests")
            .withIndex("by_run_and_status", (q) =>
                q.eq("runId", f.runId).eq("status", "completed"),
            )) {
            if (
                request.input.kind === "submit_documentary_qualification" &&
                request.input.expectedTaskId === null
            ) {
                await ctx.db.patch(request._id, { status: "waiting" });
                return;
            }
        }
        throw new Error("First qualification receipt not found");
    });
    const earlier = (await revisionReader(f)).contributions.find(
        (item) => item.id === f.firstContribution.id,
    )?.earlierDecision;
    expect(earlier).toMatchObject({
        useBasis: "reported",
        reportedUse: "attributed_argument_only",
        permittedUse: "attributed_argument_only",
    });
});

test("a first qualification followed by a targeted check discloses the state before the restriction", async () => {
    const statement =
        "The workflow platform supports enterprise teams and their review processes.";
    const f = await documentaryControlFixture("context", statement);
    const [change] = f.input.changes;
    assert(change);
    const base = { ...change.contribution, statement };
    const checkReason = "No independent measurement is given for this need.";
    const first = await submitDocumentaryRevision(
        f,
        { expectedTaskId: null, changes: [{ contribution: base }] },
        (contributions) => {
            const [contribution] = contributions;
            assert(contribution);
            return scopedFixtureControl(contributions, [
                {
                    contributionId: contribution.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "The passage describes the product.",
                },
            ]);
        },
    );
    const contribution = await qualifiedContribution(f, first.taskId);
    const checkRequestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "targeted check after the first qualification",
            input: {
                kind: "request_documentary_check",
                needId: "common-context",
                sourceId: f.sourceId,
                proposition: statement,
                evidence: [
                    {
                        readRequestId: f.readRequestId,
                        passageOrder: f.passage.order,
                    },
                ],
                targets: [
                    {
                        qualificationTaskId: first.taskId,
                        contributionId: contribution.id,
                        version: contribution.version,
                        needId: "common-context",
                    },
                ],
            },
        },
    );
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) =>
        fixtureExaminationReply(init, (contributions) => {
            const [target] = contributions;
            assert(target);
            const control = scopedFixtureControl(contributions, [
                {
                    contributionId: target.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Exact passage",
                },
            ]);
            control.objections.push({
                targets: [
                    {
                        contributionId: target.id,
                        needId: "common-context",
                    },
                ],
                maximumUse: "blocked",
                diagnostic: checkReason,
            });
            return control;
        }),
    );
    const check = await dispatchSourcesOperation(f.t, {
        requestId: checkRequestId,
        expectedGeneration: 4,
    });
    assert(check.kind === "success", JSON.stringify(check));
    const current = (await revisionReader(f)).contributions.find(
        (item) => item.id === contribution.id,
    );
    expect(current).toMatchObject({
        restricted: true,
        needs: { "common-context": "blocked" },
        checkReasons: [{ reason: checkReason, needId: "common-context" }],
    });
    expect(current?.earlierDecision).toMatchObject({
        useBasis: "effective",
        permittedUse: "context_only",
        needs: { "common-context": "context_only" },
        comparison: "changed_from",
    });
    // The restriction itself is the transition, so no earlier check applies.
    expect(current?.earlierDecision).not.toHaveProperty("checkReasons");
});

test("a decision search stopped at its limit leaves the earlier use unestablished", async () => {
    const f = await twoRevisionFixture();
    await f.t.run(async (ctx) => {
        for (let index = 0; index < 8; index++) {
            const decisionId = await ctx.db.insert("sourceDecisions", {
                runId: f.runId,
                corpusRevisionId: f.corpusRevisionId,
                sourceId: f.sourceId,
                decisionKey: `e2e-many-decisions:${f.runId}:${index}`,
                decision: "accepted",
                occurredAt: Date.now() + index,
            });
            await recordContextObservation(ctx, f.runId, {
                key: `source-decision:${decisionId}`,
                topic: "documentary",
                actor: { type: "system" },
                value: {
                    event: "source_decided",
                    decisionId,
                    sourceId: f.sourceId,
                },
            });
        }
    });
    const earlier = (await revisionReader(f)).contributions.find(
        (item) => item.id === f.firstContribution.id,
    )?.earlierDecision;
    expect(earlier?.useBasis).toBe("unavailable");
    expect(earlier?.comparison).toBeUndefined();
});
