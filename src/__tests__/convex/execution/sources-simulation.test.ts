import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import {
    campaignManifestSchema,
    emptyCampaignLimits,
} from "@convex/qualificationCampaignPolicy";
import { RESOURCE_POLICY_VERSION } from "@convex/resourcePolicy";
import { sourcesQualificationEnvelope } from "@convex/sourcesSimulation";
import { type FunctionArgs, makeFunctionReference } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { dispatchSourcesOperation } from "@/__tests__/setup/sources-mission";
import { seedWorkbench } from "@/__tests__/setup/workbench";

const enabled = makeFunctionReference<
    "query",
    { runId: Id<"researchRuns"> },
    boolean
>("sourcesSimulation:enabled");
const manifest = (runCik: string) => ({
    version: 2,
    key: "sources-simulation",
    objective: "Qualify real Sources execution with simulated external replies",
    capability: "sources",
    mode: "deterministic",
    researchDurationMs: 15 * 60_000,
    batteryHash: "a".repeat(64),
    expectations: [{ id: "sources", checks: ["prepared"] }],
    configurations: [
        {
            id: "main",
            purpose: "quality",
            models: {
                workbench: { model: "fixture", reasoning: "recommended" },
                sources: { model: "fixture", reasoning: "recommended" },
            },
        },
    ],
    scenarios: [
        {
            id: "sources",
            company: {
                cik: runCik,
                name: "Fixture",
                ticker: "FIX",
                websiteUrl: "https://example.com",
            },
            framing: {
                scope: "Simulation of a documentary workflow",
                questions: [
                    {
                        id: "workflow",
                        text: "How does the documentary workflow operate?",
                        shortLabel: "Workflow",
                        rationale: "Exercise Source preparation.",
                    },
                ],
            },
            steps: [{ id: "save", action: "save_framing" }],
        },
    ],
    correctionPaths: ["convex"],
    maximumLots: 2,
    repetitionsPerCandidate: 2,
    expiresAt: Date.now() + 60000,
    perLot: emptyCampaignLimits(),
    total: emptyCampaignLimits(),
});
/** Stages the scenario binding `bindCampaignScenarios` would write for a framing-lifecycle run. */
async function bindSimulatedScenario(
    t: Awaited<ReturnType<typeof seedWorkbench>>["t"],
    contextId: Id<"browserTestContexts">,
    runId: Id<"researchRuns">,
) {
    await t.run((ctx) =>
        ctx.db.patch(contextId, {
            simulatedScenarios: [{ id: "sources", runId }],
        }),
    );
}
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});
test("a zero-provider Sources campaign enables only its active owned local fixture and revokes without live fallback", async () => {
    const f = await seedWorkbench(true);
    expect(await f.t.query(enabled, { runId: f.runId })).toBe(false);
    const run = await f.t.run((ctx) => ctx.db.get(f.runId));
    if (!run?.browserTestContextId || !run.companySnapshot?.cik)
        throw new Error("Missing browser context");
    const m = campaignManifestSchema.parse(manifest(run.companySnapshot.cik));
    const campaignId = await f.t.mutation(
        internal.qualificationCampaigns.authorize,
        { manifest: m },
    );
    const lotId = await f.t.mutation(internal.qualificationCampaigns.admit, {
        campaignId,
        key: "first",
        candidateHash: "b".repeat(64),
        changedPaths: [],
    });
    await f.t.mutation(internal.qualificationCampaigns.bind, {
        lotId,
        contextId: run.browserTestContextId,
    });
    await bindSimulatedScenario(f.t, run.browserTestContextId, f.runId);
    expect(await f.t.query(enabled, { runId: f.runId })).toBe(true);
    const framing = await f.client.query(api.framing.get, { runId: f.runId });
    if (!framing || !run.ownerVisitorId)
        throw new Error("Missing framing owner");
    const saved = await f.client.mutation(api.framing.save, {
        runId: f.runId,
        expectedRevision: framing.revision,
        requestKey: "simulation-framing",
        content: {
            scope: "Simulation of a documentary workflow",
            questions: [
                {
                    id: "workflow",
                    text: "How does the documentary workflow operate?",
                    shortLabel: "Workflow",
                    rationale: "Exercise Source preparation.",
                },
            ],
        },
    });
    const ownerVisitorId = run.ownerVisitorId;
    await f.t.run((ctx) =>
        ctx.db.patch(ownerVisitorId, { analysesReserved: 3 }),
    );
    await expect(
        f.client.mutation(api.framing.startResearch, {
            runId: f.runId,
            expectedRevision: saved,
            requestKey: "simulation-start",
        }),
    ).resolves.toBe(f.runId);
    expect(
        (await f.t.run((ctx) => ctx.db.get(ownerVisitorId)))?.analysesReserved,
    ).toBe(3);
    vi.stubEnv("SEC_USER_AGENT", "");
    await expect(
        f.t.action(internal.companyResolutionActions.revalidateRun, {
            runId: f.runId,
        }),
    ).resolves.toStrictEqual({
        cik: run.companySnapshot?.cik,
        secFilingCount: 0,
        investorRelationsPresent: true,
        filings: [],
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("secFilingIndexFetches").collect()),
    ).toEqual([]);
    vi.stubEnv("E2E_FIXTURES_ENABLED", "false");
    await expect(f.t.query(enabled, { runId: f.runId })).rejects.toThrow();
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    await f.t.mutation(internal.qualificationCampaigns.close, { campaignId });
    await expect(f.t.query(enabled, { runId: f.runId })).rejects.toThrow(
        "not active",
    );
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
});

import { sourcesDefinition } from "@convex/domain/sourcesAgent";

test("the registered Sources simulator requests actual discovery instead of manufacturing retained material", () => {
    expect(sourcesDefinition.simulate).toBeTypeOf("function");
    const result = sourcesDefinition.simulate?.({
        activeWork: {
            needs: [{ id: "need", version: 1 }],
            searchResults: [],
            work: [],
        },
        triggeringRequestsAndResults: [],
    });
    expect(result).toMatchObject({
        kind: "operations",
        requests: [{ name: "discover_sources_for_need" }],
    });
});

test("simulation context is invalid when the candidate has no acquisition reference", () => {
    expect(sourcesDefinition.simulate).toBeTypeOf("function");
    const result = sourcesDefinition.simulate?.({
        activeWork: {
            needs: [{ id: "need", version: 1 }],
            searchResults: [{ sourceId: "source-1" }],
            work: [],
        },
        triggeringRequestsAndResults: [
            {
                requestId: "request-1",
                input: { kind: "discover_sources_for_need" },
                outcome: { kind: "success" },
            },
        ],
    });
    expect(result).toEqual({
        kind: "blocked",
        code: "simulation_context_invalid",
    });
});

const simulationSnapshot = (
    latest: {
        requestId: string;
        input: { kind: string };
        outcome: { kind: string; captureId?: string } | null;
    },
    readingReferences: {
        readRequestId: string;
        passageOrders: number[];
    }[] = [],
    captures: {
        captureId?: string;
        sourceId?: string;
        readingReferences: { reference: string }[];
    }[] = [
        {
            captureId: "capture-1",
            sourceId: "source-1",
            readingReferences: [{ reference: "reading-ref" }],
        },
    ],
    title?: string,
) => ({
    activeWork: {
        needs: [{ id: "need-1" }],
        searchResults: [
            {
                sourceId: "source-1",
                acquisitionReference: "acquisition-ref",
                ...(title ? { title } : {}),
            },
        ],
        captures,
        readingReferences,
    },
    triggeringRequestsAndResults: [latest],
});

test("zero-passage search continues into a contextual read of the captured document", () => {
    const result = sourcesDefinition.simulate?.(
        simulationSnapshot({
            requestId: "search-1",
            input: { kind: "search_available_material" },
            outcome: { kind: "success" },
        }),
    );
    expect(result).toMatchObject({
        kind: "operations",
        requests: [{ name: "read_in_context" }],
    });
    if (result?.kind !== "operations") throw new Error("Expected operations");
    expect(JSON.parse(result.requests[0]?.inputJson ?? "{}")).toEqual({
        reference: "reading-ref",
    });
});

test("search with passages still submits qualification directly from the search", () => {
    const result = sourcesDefinition.simulate?.(
        simulationSnapshot(
            {
                requestId: "search-1",
                input: { kind: "search_available_material" },
                outcome: { kind: "success", captureId: "capture-1" },
            },
            [{ readRequestId: "search-1", passageOrders: [7] }],
        ),
    );
    expect(result).toMatchObject({
        kind: "operations",
        requests: [{ name: "submit_documentary_qualification" }],
    });
    if (result?.kind !== "operations") throw new Error("Expected operations");
    expect(JSON.parse(result.requests[0]?.inputJson ?? "{}")).toMatchObject({
        sourceId: "source-1",
        captureId: "capture-1",
        changes: [
            {
                contribution: {
                    evidence: [{ readRequestId: "search-1", passageOrder: 7 }],
                },
            },
        ],
    });
});

test("contextual read after an empty search issues one derived search from the candidate title", () => {
    const result = sourcesDefinition.simulate?.(
        simulationSnapshot(
            {
                requestId: "read-1",
                input: { kind: "read_in_context" },
                outcome: { kind: "success", captureId: "capture-1" },
            },
            [{ readRequestId: "read-1", passageOrders: [] }],
            undefined,
            "Zephyr archival products",
        ),
    );
    expect(result).toMatchObject({
        kind: "operations",
        requests: [{ name: "search_available_material" }],
    });
    if (result?.kind !== "operations") throw new Error("Expected operations");
    expect(JSON.parse(result.requests[0]?.inputJson ?? "{}")).toEqual({
        reference: "reading-ref",
        query: "zephyr archival products",
    });
});

test("contextual read without a usable candidate title stays typed-blocked", () => {
    const result = sourcesDefinition.simulate?.(
        simulationSnapshot(
            {
                requestId: "read-1",
                input: { kind: "read_in_context" },
                outcome: { kind: "success", captureId: "capture-1" },
            },
            [{ readRequestId: "read-1", passageOrders: [] }],
        ),
    );
    expect(result).toEqual({
        kind: "blocked",
        code: "simulation_material_unavailable",
    });
});

test("derived search returning no passages does not read again", () => {
    const snapshot = simulationSnapshot(
        {
            requestId: "search-2",
            input: { kind: "search_available_material" },
            outcome: { kind: "success" },
        },
        [],
        undefined,
        "Zephyr archival products",
    );
    snapshot.triggeringRequestsAndResults = [
        {
            requestId: "search-1",
            input: { kind: "search_available_material" },
            outcome: { kind: "success" },
        },
        {
            requestId: "read-1",
            input: { kind: "read_in_context" },
            outcome: { kind: "success", captureId: "capture-1" },
        },
        {
            requestId: "search-2",
            input: { kind: "search_available_material" },
            outcome: { kind: "success" },
        },
    ];
    const result = sourcesDefinition.simulate?.(snapshot);
    expect(result).toEqual({
        kind: "blocked",
        code: "simulation_material_unavailable",
    });
});

test("zero-passage search without a captured reading reference stays typed-blocked", () => {
    const result = sourcesDefinition.simulate?.(
        simulationSnapshot(
            {
                requestId: "search-1",
                input: { kind: "search_available_material" },
                outcome: { kind: "success" },
            },
            [],
            [],
        ),
    );
    expect(result).toEqual({
        kind: "blocked",
        code: "simulation_material_unavailable",
    });
});

const severalDocuments = (
    kind: string,
    remainingAcquisitions = 3,
    outcome: (index: number) => { kind: string; captureId?: string } = (
        index,
    ) => ({ kind: "success", captureId: `capture-${index}` }),
) => ({
    activeWork: {
        needs: [{ id: "need-1" }],
        allowance: {
            acquisitions: { used: 2, limit: 2 + remainingAcquisitions },
        },
        searchResults: [1, 2, 3, 4].map((index) => ({
            sourceId: `source-${index}`,
            acquisitionReference: `acquisition-${index}`,
        })),
        captures: [1, 2, 3].map((index) => ({
            captureId: `capture-${index}`,
            sourceId: `source-${index}`,
            readingReferences: [{ reference: `reading-${index}` }],
        })),
        readingReferences: [1, 2, 3].map((index) => ({
            readRequestId: `request-${index}`,
            passageOrders: [index],
        })),
    },
    triggeringRequestsAndResults: (kind === "discover_sources_for_need"
        ? [1]
        : [1, 2, 3]
    ).map((index) => ({
        requestId: `request-${index}`,
        input: { kind },
        outcome: outcome(index),
    })),
});
const simulatedRequests = (snapshot: Record<string, unknown>) => {
    const result = sourcesDefinition.simulate?.(snapshot);
    if (result?.kind !== "operations") throw new Error(JSON.stringify(result));
    expect(new Set(result.requests.map((r) => r.callId)).size).toBe(
        result.requests.length,
    );
    return result.requests.map((r) => ({
        name: r.name,
        input: JSON.parse(r.inputJson),
    }));
};

test("the simulator submits three independent controls in one turn, each citing its own document", () => {
    expect(
        simulatedRequests(severalDocuments("discover_sources_for_need")),
    ).toEqual(
        [1, 2, 3].map((index) => ({
            name: "acquire_document",
            input: { reference: `acquisition-${index}` },
        })),
    );
    expect(simulatedRequests(severalDocuments("acquire_document"))).toEqual(
        [1, 2, 3].map((index) => ({
            name: "search_available_material",
            input: { reference: `reading-${index}`, query: "workflow" },
        })),
    );
    expect(
        simulatedRequests(severalDocuments("search_available_material")),
    ).toMatchObject(
        [1, 2, 3].map((index) => ({
            name: "submit_documentary_qualification",
            input: {
                sourceId: `source-${index}`,
                captureId: `capture-${index}`,
                changes: [
                    {
                        contribution: {
                            evidence: [
                                {
                                    readRequestId: `request-${index}`,
                                    passageOrder: index,
                                },
                            ],
                        },
                    },
                ],
            },
        })),
    );
});

test("the simulator acquires no more documents than the recorded allowance", () => {
    expect(
        simulatedRequests(severalDocuments("discover_sources_for_need", 2)),
    ).toHaveLength(2);
});

test("one failed control of a simulated turn blocks the rehearsal even when the last one succeeded", () => {
    expect(
        sourcesDefinition.simulate?.(
            severalDocuments(
                "submit_documentary_qualification",
                3,
                (index) => ({
                    kind: index === 1 ? "unavailable" : "success",
                }),
            ),
        ),
    ).toEqual({ kind: "blocked", code: "simulation_operation_failed" });
});

import { seedCapturedSources } from "@/__tests__/setup/sources-mission";

test("simulated discovery, acquisition, reads and control use real operations without paid receipts", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources();
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    const runCik = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        if (!run?.ownerVisitorId || !run.companyId)
            throw new Error("Missing owner");
        const visitor = await ctx.db.get(run.ownerVisitorId);
        if (!visitor) throw new Error("Missing visitor");
        await ctx.db.patch(visitor.invitationId, { slotKey: "analyst-4" });
        const company = await ctx.db.get(run.companyId);
        if (!company) throw new Error("Missing company");
        return company.cik;
    });
    const contextId = await f.t.mutation(
        internal.runWorkspace.openBrowserTestContext,
        {
            slotKey: "analyst-4",
            contextKey: "sources-simulation",
            durationMs: 60000,
        },
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            purpose: "browser_test",
            browserTestContextId: contextId,
        }),
    );
    const campaignId = await f.t.mutation(
        internal.qualificationCampaigns.authorize,
        { manifest: campaignManifestSchema.parse(manifest(runCik)) },
    );
    const lotId = await f.t.mutation(internal.qualificationCampaigns.admit, {
        campaignId,
        key: "first",
        candidateHash: "b".repeat(64),
        changedPaths: [],
    });
    await f.t.mutation(internal.qualificationCampaigns.bind, {
        lotId,
        contextId,
    });
    await bindSimulatedScenario(f.t, contextId, f.runId);
    const prep = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    const need = prep?.sourcesMission?.needs[0];
    if (!need) throw new Error("Missing need");
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "simulation-discovery",
            input: {
                kind: "discover_sources_for_need",
                needId: need.id,
                query: "simulation documentary workflow",
            },
        },
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject({ kind: "success" });
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q
                        .eq("runId", f.runId)
                        .eq(
                            "canonicalUrl",
                            `https://example.com/simulation/${f.runId}`,
                        ),
                )
                .unique(),
        ),
    ).toMatchObject({ title: "Simulation only: documentary workflow" });
    const source = await f.t.run((ctx) =>
        ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) =>
                q
                    .eq("runId", f.runId)
                    .eq(
                        "canonicalUrl",
                        `https://example.com/simulation/${f.runId}`,
                    ),
            )
            .unique(),
    );
    if (!source) throw new Error("Discovery did not retain its candidate");
    const rehearsed = (
        await f.t.run((ctx) =>
            ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) => q.eq("runId", f.runId))
                .collect(),
        )
    ).filter((entry) =>
        entry.canonicalUrl.startsWith("https://example.com/simulation/"),
    );
    expect(rehearsed.map((entry) => entry.canonicalUrl)).toEqual([
        `https://example.com/simulation/${f.runId}`,
        `https://example.com/simulation/${f.runId}/2`,
        `https://example.com/simulation/${f.runId}/3`,
    ]);
    const definition = getAgentDefinition("sources_v1");
    const observed = await f.t.run(async (ctx) => {
        await ctx.db.patch(f.missionId, {
            definitionVersion: definition.version,
        });
        const mission = await ctx.db.get(f.missionId);
        const run = await ctx.db.get(f.runId);
        if (!mission || !run) throw new Error("Missing simulation authority");
        return definition.context(ctx, mission, run);
    });
    if (observed.kind !== "ready") throw new Error(JSON.stringify(observed));
    const candidates = (
        observed.context.activeWork as {
            searchResults: { sourceId: string; acquisitionReference: string }[];
        }
    ).searchResults;
    const referenceOf = (sourceId: Id<"sources">) => {
        const entry = candidates.find((c) => c.sourceId === sourceId);
        if (!entry) throw new Error("Discovery candidate not exposed");
        return entry.acquisitionReference;
    };
    const built = await f.t.query(internal.execution.context.build, {
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    if (built.kind !== "ready") throw new Error(built.code);
    const rehearsal = sourcesDefinition.simulate?.(JSON.parse(built.inputJson));
    if (rehearsal?.kind !== "operations")
        throw new Error(JSON.stringify(rehearsal));
    expect(rehearsal.requests.map((r) => r.name)).toEqual([
        "acquire_document",
        "acquire_document",
        "acquire_document",
    ]);
    const requested = rehearsal.requests.map(
        (r) => (JSON.parse(r.inputJson) as { reference: string }).reference,
    );
    expect([...requested].sort()).toEqual(
        rehearsed.map((entry) => referenceOf(entry._id)).sort(),
    );
    const execute = async (
        input: FunctionArgs<
            typeof internal.execution.operations.enqueue
        >["input"],
    ) => {
        const id = await f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: `simulation-${input.kind}`,
            input,
        });
        const outcome = await dispatchSourcesOperation(f.t, {
            requestId: id,
            expectedGeneration: 4,
        });
        if (outcome.kind !== "success")
            throw new Error(JSON.stringify(outcome));
        return { id, outcome };
    };
    const acquisitions = new Map<string, Awaited<ReturnType<typeof execute>>>();
    for (const reference of requested)
        acquisitions.set(
            reference,
            await execute({ kind: "acquire_document", reference }),
        );
    const acquisition = acquisitions.get(referenceOf(source._id));
    if (!acquisition) throw new Error("Simulated acquisition not requested");
    expect(
        (
            await f.t.run((ctx) =>
                Promise.all(
                    rehearsed.map((entry) =>
                        ctx.db
                            .query("sourceCaptures")
                            .withIndex("by_preparation_and_source", (q) =>
                                q
                                    .eq("preparationId", f.preparationId)
                                    .eq("sourceId", entry._id),
                            )
                            .unique(),
                    ),
                ),
            )
        ).map((capture) => capture?.status),
    ).toEqual(["committed", "committed", "committed"]);
    const capture = await f.t.run((ctx) =>
        ctx.db
            .query("sourceCaptures")
            .withIndex("by_preparation_and_source", (q) =>
                q
                    .eq("preparationId", f.preparationId)
                    .eq("sourceId", source._id),
            )
            .unique(),
    );
    if (capture?.status !== "committed")
        throw new Error("Acquisition did not retain its capture");
    const captureId = capture._id;
    expect(JSON.parse(acquisition.outcome.valueJson)).toMatchObject({
        captureId,
    });
    const search = await execute({
        kind: "search_available_material",
        reference: JSON.parse(acquisition.outcome.valueJson).readingReference,
        query: "workflow",
    });
    const reading = await execute({
        kind: "read_in_context",
        reference: JSON.parse(search.outcome.valueJson).passages[0].reference,
    });
    await execute({
        kind: "submit_documentary_qualification",
        sourceId: source._id,
        captureId,
        expectedTaskId: null,
        producer: { state: "not_established" },
        changes: [
            {
                contribution: {
                    needIds: [need.id],
                    statement:
                        "This simulated document describes a documentary workflow.",
                    period: "Simulation fixture",
                    modality: "Illustrative description",
                    attribution: "Simulation fixture; not live",
                    kind: "context",
                    evidence: [
                        {
                            readRequestId: reading.id,
                            passageOrder: JSON.parse(reading.outcome.valueJson)
                                .indexedPassage.passageOrder,
                        },
                    ],
                },
            },
        ],
    });
    expect(await f.t.run((ctx) => ctx.db.get(captureId))).toMatchObject({
        status: "committed",
    });
    const tasks = await f.t.run((ctx) =>
        ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
    );
    expect(tasks).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                taskType: "documentary_control",
                executionMode: "showcase",
                fixtureId: "sources-simulation",
            }),
            expect.objectContaining({
                taskType: "documentary_qualification",
                executionMode: "showcase",
                fixtureId: "sources-simulation",
            }),
        ]),
    );
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect(),
        ),
    ).toEqual([]);

    // The envelope this campaign records at Start. It declares no acquisition: a simulated one costs nothing, a paid one stays as declared.
    const recordedAcquisitions = () =>
        f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            if (!run) throw new Error("Missing run");
            return (await sourcesQualificationEnvelope(ctx, run))?.acquisitions;
        });
    expect(await recordedAcquisitions()).toBe(3);
    const { catalogId } = await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    await f.t.run(async (ctx) => {
        const campaign = await ctx.db.get(campaignId);
        const modelRevisionId = (await ctx.db.get(catalogId))
            ?.currentRevisionId;
        if (!campaign || !modelRevisionId)
            throw new Error("Missing live campaign prerequisites");
        await ctx.db.patch(campaignId, {
            manifest: {
                ...campaign.manifest,
                mode: "live",
                // Declared below the three documents a rehearsal reaches.
                perLot: { ...campaign.manifest.perLot, acquisition: 2 },
            },
        });
        await ctx.db.patch(contextId, {
            paidQualification: {
                resourcePolicy: RESOURCE_POLICY_VERSION,
                runId: f.runId,
                modelRevisionId,
                maximumCostUsd: 1,
                authorizedAt: Date.now(),
                sourcesLot: [f.runId],
                scenarios: [{ id: "sources", runId: f.runId }],
            },
        });
    });
    expect(await recordedAcquisitions()).toBe(2);
});

test("simulator completes through real operations when the fixed query misses the document", async () => {
    vi.useFakeTimers();
    const f = await seedCapturedSources({
        text: "Zephyr archival products\n\nZephyr Analytics sells archival consultation products to insurers and archives records.",
    });
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    const runCik = await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        if (!run?.ownerVisitorId || !run.companyId)
            throw new Error("Missing owner");
        const visitor = await ctx.db.get(run.ownerVisitorId);
        if (!visitor) throw new Error("Missing visitor");
        await ctx.db.patch(visitor.invitationId, { slotKey: "analyst-4" });
        const company = await ctx.db.get(run.companyId);
        if (!company) throw new Error("Missing company");
        return company.cik;
    });
    const contextId = await f.t.mutation(
        internal.runWorkspace.openBrowserTestContext,
        {
            slotKey: "analyst-4",
            contextKey: "sources-simulation-loop",
            durationMs: 60000,
        },
    );
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            purpose: "browser_test",
            browserTestContextId: contextId,
        }),
    );
    const campaignId = await f.t.mutation(
        internal.qualificationCampaigns.authorize,
        { manifest: campaignManifestSchema.parse(manifest(runCik)) },
    );
    const lotId = await f.t.mutation(internal.qualificationCampaigns.admit, {
        campaignId,
        key: "first",
        candidateHash: "b".repeat(64),
        changedPaths: [],
    });
    await f.t.mutation(internal.qualificationCampaigns.bind, {
        lotId,
        contextId,
    });
    await bindSimulatedScenario(f.t, contextId, f.runId);
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, { title: "Zephyr archival products" }),
    );
    const definition = getAgentDefinition("sources_v1");
    const execute = async (
        input: FunctionArgs<
            typeof internal.execution.operations.enqueue
        >["input"],
    ) => {
        const id = await f.t.mutation(internal.execution.operations.enqueue, {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: `simulated-loop-${input.kind}-${Date.now()}`,
            input,
        });
        const outcome = await dispatchSourcesOperation(f.t, {
            requestId: id,
            expectedGeneration: 4,
        });
        if (outcome.kind !== "success")
            throw new Error(JSON.stringify(outcome));
        return { id, outcome };
    };
    const driven: string[] = [];
    for (let turn = 0; turn < 6; turn++) {
        const built = await f.t.query(internal.execution.context.build, {
            missionId: f.missionId,
            expectedGeneration: 4,
        });
        if (built.kind !== "ready")
            throw new Error(`Context unavailable: ${built.code}`);
        const result = sourcesDefinition.simulate?.(
            JSON.parse(built.inputJson),
        );
        if (!result) throw new Error("Missing simulator");
        if (result.kind === "complete") {
            expect(driven).toEqual([
                "read_in_context",
                "search_available_material",
                "submit_documentary_qualification",
            ]);
            break;
        }
        if (result.kind !== "operations")
            throw new Error(
                `Simulator blocked at turn ${turn}: ${JSON.stringify(result)}`,
            );
        const request = result.requests[0];
        if (!request) throw new Error("Missing simulated request");
        driven.push(request.name);
        const parsed = JSON.parse(request.inputJson) as Record<string, unknown>;
        if (request.name === "submit_documentary_qualification") {
            await execute({
                kind: "submit_documentary_qualification",
                sourceId: parsed.sourceId as Id<"sources">,
                captureId: parsed.captureId as Id<"sourceCaptures">,
                expectedTaskId: null,
                producer: parsed.producer as never,
                changes: parsed.changes as never,
            });
        } else if (request.name === "search_available_material") {
            expect(parsed.query).toBe("zephyr archival products");
            await execute({
                kind: "search_available_material",
                reference: parsed.reference as string,
                query: parsed.query as string,
            });
        } else if (request.name === "read_in_context") {
            await execute({
                kind: "read_in_context",
                reference: parsed.reference as string,
            });
        } else {
            throw new Error(`Unexpected simulated operation ${request.name}`);
        }
    }
    expect(definition.id).toBe("sources_v1");
    const tasks = await f.t.run((ctx) =>
        ctx.db
            .query("aiTaskResults")
            .withIndex("by_run", (q) => q.eq("runId", f.runId))
            .collect(),
    );
    expect(tasks).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                taskType: "documentary_qualification",
            }),
        ]),
    );
    expect(
        await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect(),
        ),
    ).toEqual([]);
});
