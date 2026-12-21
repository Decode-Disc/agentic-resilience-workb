import { internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import { readMissionState } from "@convex/execution/missionHistory";
import { readResponseFacts } from "@convex/responseControlCore";
import { afterEach, assert, expect, test, vi } from "vitest";
import { seedResearchStateScenario } from "@/__tests__/setup/research-state";
import { retainFixtureDelivery } from "@/__tests__/setup/retained-messages";
import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

afterEach(() => {
    vi.useRealTimers();
});

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Independent walker: every list reachable from an object (never a list row)
 * must state a numeric total equal to its length, or a total with an explicit
 * completeness marker when a producer shortened it.
 */
function listFindings(root: Record<string, unknown>, label: string): string[] {
    const findings: string[] = [];
    const visit = (record: Record<string, unknown>, path: string) => {
        for (const [name, value] of Object.entries(record)) {
            if (Array.isArray(value)) {
                const total = record[`${name}Total`];
                if (total === undefined)
                    findings.push(`${label}:${path}.${name} has no total`);
                else if (total === null) {
                    // An explicit null states that the true total is unknown.
                } else if (typeof total !== "number")
                    findings.push(
                        `${label}:${path}.${name} total is not a number`,
                    );
                else if (
                    total !== value.length &&
                    record[`${name}Complete`] !== false &&
                    record[`${name}Truncated`] !== true
                )
                    findings.push(
                        `${label}:${path}.${name} total ${total} differs from ${value.length}`,
                    );
                else if (total < value.length)
                    findings.push(
                        `${label}:${path}.${name} total ${total} is smaller than its rows`,
                    );
                const expected = expectedCountByNeed(value);
                const stated = record[`${name}CountByNeed`];
                if (expected && total === value.length) {
                    if (JSON.stringify(stated) !== JSON.stringify(expected))
                        findings.push(
                            `${label}:${path}.${name} count by need ${JSON.stringify(stated)} differs from ${JSON.stringify(expected)}`,
                        );
                } else if (expected === undefined && stated !== undefined)
                    findings.push(
                        `${label}:${path}.${name} states a count by need without need rows`,
                    );
                continue;
            }
            if (isRecord(value)) visit(value, `${path}.${name}`);
        }
    };
    visit(root, "");
    return findings;
}

function expectedCountByNeed(
    rows: readonly unknown[],
): Record<string, number> | undefined {
    let carriesNeeds = false;
    const counts: Record<string, number> = {};
    let noNeed = 0;
    for (const row of rows) {
        if (!isRecord(row)) continue;
        const needs = new Set<string>();
        for (const field of ["foundForNeedIds", "needIds"]) {
            const value = row[field];
            if (!Array.isArray(value)) continue;
            carriesNeeds = true;
            for (const need of value)
                if (typeof need === "string") needs.add(need);
        }
        if (!needs.size) noNeed++;
        for (const need of needs) counts[need] = (counts[need] ?? 0) + 1;
    }
    if (!carriesNeeds) return undefined;
    counts.noNeed = noNeed;
    return counts;
}

/** Records two search origins with known need relations in a prepared dossier. */
async function seedNeedOrigins(
    f: Awaited<ReturnType<typeof seedResearchStateScenario>>,
) {
    return f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        const read = await ctx.db.get(f.readRequestId);
        assert(read);
        const { _id, _creationTime, ...fields } = read;
        const twoNeeds = await ctx.db.insert("agentOperationRequests", {
            ...fields,
            logicalKey: "second-search-origin",
        });
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                work: [
                    ...preparation.sourcesMission.work,
                    {
                        requestId: f.readRequestId,
                        kind: "discover_sources_for_need",
                        needIds: ["question:control"],
                    },
                    {
                        requestId: twoNeeds,
                        kind: "discover_sources_for_need",
                        needIds: ["question:control", "question:pricing"],
                    },
                ],
            },
        });
        return { control: f.readRequestId, twoNeeds };
    });
}

async function readContext(
    f: { t: Awaited<ReturnType<typeof seedCapturedSources>>["t"] },
    missionId: Id<"agentMissions">,
) {
    const mission = await f.t.run((ctx) => ctx.db.get(missionId));
    assert(mission);
    const context = await f.t.query(internal.execution.context.build, {
        missionId,
        expectedGeneration: mission.generation,
    });
    assert(context.kind === "ready");
    return {
        generation: mission.generation,
        input: JSON.parse(context.inputJson) as Record<string, unknown>,
    };
}

/** A prepared Research-partner dossier with eight unread results: five for one need, three for none. */
async function seedUnreadDossier() {
    const f = await seedResearchStateScenario({
        outcome: "partial",
        retainedDocumentCount: 1,
        capturedDocumentCount: 1,
        uncapturedDocumentCount: 8,
    });
    const origins = await seedNeedOrigins(f);
    await f.t.run(async (ctx) => {
        for (const sourceId of f.uncapturedSourceIds.slice(0, 5))
            await ctx.db.patch(sourceId, {
                foundByRequestId: origins.control,
            });
    });
    return { f, origins };
}

test("the Research partner states the unread document total and counts per need", async () => {
    const { f, origins } = await seedUnreadDossier();
    const preparationOf = (input: Record<string, unknown>) =>
        (input.domain as Record<string, unknown>)
            .documentaryPreparation as Record<string, unknown>;
    expect(
        preparationOf((await readContext(f, f.workbenchMissionId)).input)
            .unreadSearchResults,
    ).toHaveLength(8);
    expect(
        preparationOf((await readContext(f, f.workbenchMissionId)).input)
            .unreadSearchResultsTotal,
    ).toBe(8);
    expect(
        preparationOf((await readContext(f, f.workbenchMissionId)).input)
            .unreadSearchResultsCountByNeed,
    ).toEqual({ "question:control": 5, noNeed: 3 });

    await f.t.run(async (ctx) => {
        const [first] = f.uncapturedSourceIds;
        assert(first);
        const source = await ctx.db.get(first);
        assert(source);
        const { _id, _creationTime, ...fields } = source;
        await ctx.db.insert("sources", {
            ...fields,
            canonicalUrl: "https://example.com/two-needs",
            foundByRequestId: origins.twoNeeds,
        });
    });
    const withTwoNeeds = preparationOf(
        (await readContext(f, f.workbenchMissionId)).input,
    );
    expect(withTwoNeeds.unreadSearchResultsTotal).toBe(9);
    // One row related to two needs counts once for each, so the counts exceed the rows they cover.
    expect(withTwoNeeds.unreadSearchResultsCountByNeed).toEqual({
        "question:control": 6,
        "question:pricing": 1,
        noNeed: 3,
    });
});

test("generation, consultation and advisory review state the same list totals", async () => {
    const { f } = await seedUnreadDossier();
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.currentFramingRevisionId);
        const revision = await ctx.db.get(run.currentFramingRevisionId);
        assert(revision);
        await ctx.db.patch(revision._id, {
            content: {
                ...revision.content,
                questions: [
                    {
                        id: "control",
                        shortLabel: "Control",
                        text: "Who controls validation?",
                        rationale: "Inspect the documented workflow.",
                    },
                ],
            },
        });
    });
    const generated = await readContext(f, f.workbenchMissionId);
    const domain = generated.input.domain as Record<string, unknown>;
    const generationPreparation = domain.documentaryPreparation as Record<
        string,
        unknown
    >;
    const materialTotal = domain.availableMaterialsTotal;
    const requestTotal = domain.analystRequestsTotal;
    expect(generationPreparation.unreadSearchResultsTotal).toBe(8);
    assert(typeof materialTotal === "number");
    assert(typeof requestTotal === "number");

    const consultation = await f.t.run((ctx) =>
        readMissionState(ctx, {
            missionId: f.workbenchMissionId,
            expectedGeneration: generated.generation,
        }),
    );
    assert(consultation.kind === "ready");
    const state = consultation.state;
    expect(
        (state.documentaryPreparation as Record<string, unknown>)
            .unreadSearchResultsTotal,
    ).toBe(8);
    // The Research partner projection keeps only selected top-level keys; the
    // totals are recomputed after it rather than dropped with their list.
    expect(state.availableMaterialsTotal).toBe(materialTotal);
    expect(state.analystRequestsTotal).toBe(requestTotal);

    const advisory = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.workbenchMissionId);
        assert(mission);
        const run = await ctx.db.get(f.runId);
        assert(run);
        return readResponseFacts(ctx, mission, run);
    });
    assert(advisory.kind === "ready");
    const facts = JSON.parse(advisory.factsJson) as Record<string, unknown>;
    expect(
        (facts.documentaryPreparation as Record<string, unknown>)
            .unreadSearchResultsTotal,
    ).toBe(8);
    expect(facts.availableMaterialsTotal).toBe(materialTotal);
    expect(facts.analystRequestsTotal).toBe(requestTotal);
    expect(advisory.factsRevisionHash).toBe(domain.factsRevisionHash);

    const framingTotals = (value: unknown) => {
        const framing = value as Record<string, unknown>;
        const citations = framing.publicCitations as Record<string, unknown>;
        return {
            questions: framing.questionsTotal,
            conditions: citations.conditionsTotal,
            event: citations.eventTotal,
        };
    };
    expect(framingTotals(domain.framing)).toEqual({
        questions: 1,
        conditions: 0,
        event: 0,
    });
    expect(framingTotals(state.framing)).toEqual(framingTotals(domain.framing));
    // Review replaces framing with its compacted references; totals are applied after that replacement.
    expect(framingTotals(facts.framing)).toEqual(framingTotals(domain.framing));
});

test("the instruction window states its own completeness for both agents", async () => {
    const workbench = await seedResearchStateScenario({
        outcome: "partial",
        retainedDocumentCount: 1,
        capturedDocumentCount: 1,
        uncapturedDocumentCount: 0,
    });
    const sources = await seedCapturedSources();
    const setInstructionCount = async (
        f: Awaited<ReturnType<typeof seedCapturedSources>>,
        count: number,
    ) => {
        const delivery = await f.t.run(async (ctx) => {
            const existing = await ctx.db
                .query("agentMessageDeliveries")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .first();
            if (existing) return { messageId: existing._id, created: false };
            const conversation =
                (await ctx.db
                    .query("agentConversations")
                    .withIndex("by_run", (q) => q.eq("runId", f.runId))
                    .first()) ??
                (await ctx.db.get(
                    await ctx.db.insert("agentConversations", {
                        runId: f.runId,
                        queuedCount: 0,
                        createdAt: 0,
                    }),
                ));
            assert(conversation);
            const messageId = await ctx.db.insert("agentMessageDeliveries", {
                runId: f.runId,
                conversationId: conversation._id,
                requestKey: "instruction-window",
                contentHash: "instruction-window",
                role: "user",
                delivery: "queue",
                status: "queued",
                createdAt: 0,
            });
            return { messageId, created: true };
        });
        if (delivery.created)
            await retainFixtureDelivery(
                f.t,
                delivery.messageId,
                "Instruction window fixture",
            );
        await f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            const message = await ctx.db.get(delivery.messageId);
            assert(message);
            const framingRevisionId =
                run?.currentFramingRevisionId ??
                (await ctx.db.insert("framingRevisions", {
                    runId: f.runId,
                    revision: 1,
                    content: { scope: "Instruction window", questions: [] },
                    requestKey: "instruction-window",
                    contentHash: "instruction-window",
                    origin: "initial",
                    createdAt: 0,
                }));
            const rows = await ctx.db
                .query("workbenchInstructions")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .order("asc")
                .collect();
            const existing = rows[0];
            if (rows.length > count) {
                for (const row of rows.slice(count))
                    await ctx.db.delete(row._id);
            } else if (existing) {
                const { _id, _creationTime, ...fields } = existing;
                for (let index = rows.length; index < count; index++)
                    await ctx.db.insert("workbenchInstructions", {
                        ...fields,
                        createdAt: index,
                    });
            } else {
                const fields = {
                    runId: f.runId,
                    requestId: f.readRequestId,
                    messageId: message._id,
                    interpretedNeed: "window fixture",
                    framingRevisionId,
                    status: "waiting" as const,
                    outcome: "",
                };
                for (let index = 0; index < count; index++)
                    await ctx.db.insert("workbenchInstructions", {
                        ...fields,
                        createdAt: index,
                    });
            }
            const [oldest] = await ctx.db
                .query("workbenchInstructions")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .order("asc")
                .take(1);
            assert(oldest);
            await ctx.db.patch(oldest._id, {
                preparationId: f.preparationId,
            });
        });
    };
    const readSources = async () =>
        (await readContext(sources, sources.missionId)).input.domain as Record<
            string,
            unknown
        >;
    const readWorkbench = async () =>
        (await readContext(workbench, workbench.workbenchMissionId)).input
            .domain as Record<string, unknown>;
    const consult = async () => {
        const mission = await workbench.t.run((ctx) =>
            ctx.db.get(workbench.workbenchMissionId),
        );
        assert(mission);
        const state = await workbench.t.run((ctx) =>
            readMissionState(ctx, {
                missionId: workbench.workbenchMissionId,
                expectedGeneration: mission.generation,
            }),
        );
        assert(state.kind === "ready");
        return state.state;
    };

    await setInstructionCount(workbench, 20);
    await setInstructionCount(sources, 20);
    const workbenchAt20 = await readWorkbench();
    expect(workbenchAt20.analystRequests).toHaveLength(20);
    expect(workbenchAt20.analystRequestsTotal).toBe(20);
    const sourcesAt20 = await readSources();
    expect(
        (sourcesAt20.documentaryRequests as unknown[]).length,
    ).toBeGreaterThan(0);
    expect(sourcesAt20.documentaryRequestsTotal).toBe(
        (sourcesAt20.documentaryRequests as unknown[]).length,
    );
    expect((await consult()).analystRequestsTotal).toBe(20);

    await setInstructionCount(workbench, 21);
    await setInstructionCount(sources, 21);
    const workbenchAt21 = await readWorkbench();
    expect(workbenchAt21.analystRequests).toHaveLength(20);
    // One row is hidden by the owner's window, so no true total is stated.
    expect(workbenchAt21.analystRequestsTotal).toBeNull();
    expect((await readSources()).documentaryRequestsTotal).toBeNull();
    expect((await consult()).analystRequestsTotal).toBeNull();
});

test("every list in the real assembled state of both definitions carries a code-computed total", async () => {
    const workbench = await seedResearchStateScenario({
        outcome: "partial",
        retainedDocumentCount: 1,
        capturedDocumentCount: 1,
        uncapturedDocumentCount: 2,
    });
    const sources = await seedCapturedSources();
    for (const [label, missionId, f] of [
        ["workbench_v1", workbench.workbenchMissionId, workbench],
        ["sources_v1", sources.missionId, sources],
    ] as const) {
        const { input } = await readContext(f, missionId);
        const findings = [
            ...(isRecord(input.domain)
                ? listFindings(input.domain, `${label}.domain`)
                : []),
            ...(isRecord(input.activeWork)
                ? listFindings(input.activeWork, `${label}.activeWork`)
                : []),
        ];
        expect(findings).toEqual([]);
    }
});

test("a shortened need preview states its true total instead of its eight rows", async () => {
    const f = await seedResearchStateScenario({
        outcome: "partial",
        retainedDocumentCount: 1,
        capturedDocumentCount: 1,
        uncapturedDocumentCount: 0,
    });
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        const prototype = preparation.sourcesMission.needs[0];
        assert(prototype);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                needs: Array.from({ length: 12 }, (_, index) => ({
                    ...prototype,
                    id: `need-${index}`,
                })),
            },
        });
    });
    const { input } = await readContext(f, f.workbenchMissionId);
    const preparation = (input.domain as Record<string, unknown>)
        .documentaryPreparation as Record<string, unknown>;
    expect(preparation.needs).toHaveLength(8);
    expect(preparation.needsTotal).toBe(12);
    expect(preparation.needCount).toBe(12);
});

test("a full reading page states an unknown total and a complete window states its count", async () => {
    const f = await seedCapturedSources();
    const read = async () =>
        (await readContext(f, f.missionId)).input.activeWork as Record<
            string,
            unknown
        >;
    expect((await read()).readingReferencesTotal).toBe(1);
    await f.t.run(async (ctx) => {
        const request = await ctx.db.get(f.readRequestId);
        assert(request);
        const { _id, _creationTime, ...fields } = request;
        for (let index = 0; index < 40; index++)
            await ctx.db.insert("agentOperationRequests", {
                ...fields,
                logicalKey: `reading-window-${index}`,
            });
    });
    const full = await read();
    expect(full.readingReferences).toHaveLength(32);
    expect(full.readingReferencesComplete).toBe(false);
    // A full page may hide older requests, so no number is stated.
    expect(full.readingReferencesTotal).toBeNull();
});

test("consultation truncation keeps the true list total and marks the list truncated", async () => {
    const f = await seedCapturedSources();
    const { input } = await readContext(f, f.missionId);
    const generationWork = input.activeWork as Record<string, unknown>;
    const definition = getAgentDefinition("sources_v1");
    const projected = definition.consultationContext?.(
        { ...input, activeWork: generationWork },
        1,
    ) as { activeWork: Record<string, unknown> };
    for (const name of ["contributionObservations", "workOutcomes"]) {
        const rows = generationWork[name];
        assert(Array.isArray(rows));
        expect(projected.activeWork[name]).toEqual([]);
        expect(projected.activeWork[`${name}Total`]).toBe(rows.length);
        expect(projected.activeWork[`${name}Truncated`]).toBe(rows.length > 0);
    }
});
