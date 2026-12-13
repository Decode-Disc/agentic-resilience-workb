import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { sha256Hex } from "@convex/domain/sourcePassages";
import { campaignManifestSchema } from "@convex/qualificationCampaignPolicy";
import { makeFunctionReference } from "convex/server";
import { assert, expect, vi } from "vitest";
import { secFiling } from "@/__tests__/setup/framing-publisher";
import { installModel } from "@/__tests__/setup/model-configuration";
import { configurableCampaign } from "@/__tests__/setup/qualification-v2";
import { seedWorkbench } from "@/__tests__/setup/workbench";

export const admitCampaignLot = makeFunctionReference<
    "mutation",
    {
        campaignId: Id<"qualificationCampaigns">;
        key: string;
        candidateHash: string;
        changedPaths: string[];
        correction?: string;
        configurationId?: string;
    },
    Id<"qualificationLots">
>("qualificationCampaigns:admit");

export const grantWorkbenchQualification = makeFunctionReference<
    "mutation",
    {
        runId: Id<"researchRuns">;
        fixtureKey: string;
        maximumRequests?: number;
        maximumCostUsd: number;
        reasoningSelection?: { workbench: "low"; sources: "high" };
        sourcesLot: {
            runId: Id<"researchRuns">;
            fixtureKey: string;
            scenarioId: string;
        }[];
    },
    null
>("execution/fixtures:authorizeWorkbenchQualification");

/** A live configurable campaign with one admitted lot, bound scenarios, a paid grant and one admitted Workbench mission per dossier. */
export async function liveQualificationFixture(
    cap = 23,
    shared = false,
    costAccountingPolicy?: "known_final_v1" | "conservative_v1",
    researchDurationMs?: number,
    grantCostUsd = 3,
    acquisition?: 1 | 2,
    suppliedUrl = secFiling,
) {
    const f = await seedWorkbench(
        true,
        undefined,
        researchDurationMs === undefined ? 60000 : 50 * 60_000,
        acquisition ? `Inspect ${suppliedUrl}` : undefined,
    );
    const raw = configurableCampaign();
    raw.configurations = raw.configurations.slice(0, 1);
    const profile = raw.configurations[0];
    if (!profile) throw new Error("Missing profile");
    if (shared) {
        profile.purpose = "harness_stress";
        profile.models.workbench = {
            model: profile.models.sources.model,
            reasoning: "low",
        };
        profile.models.sources.reasoning = "high";
        const installed = await installModel(
            f.t,
            { model: profile.models.sources.model, reasoningEffort: "high" },
            "sources",
            { reasoningEfforts: ["low", "high"], reasoningDefault: "high" },
        );
        const configured = await installed.admin.query(
            api.modelConfiguration.list,
            {},
        );
        const assignment = configured.assignments.find(
            (a) => a.agent === "workbench",
        );
        await installed.admin.mutation(api.modelConfiguration.assign, {
            agent: "workbench",
            catalogId: installed.catalogId,
            expectedRevision: assignment?.revision ?? 0,
            requestKey: "shared-workbench",
        });
    } else {
        await installModel(
            f.t,
            { model: profile.models.workbench.model },
            "workbench",
        );
        await installModel(
            f.t,
            { model: profile.models.sources.model },
            "sources",
        );
    }
    const m = campaignManifestSchema.parse({
        ...raw,
        costAccountingPolicy: costAccountingPolicy ?? "known_final_v1",
        ...(researchDurationMs === undefined
            ? {}
            : { researchDurationMs, contextDurationMs: 50 * 60_000 }),
        scenarios: raw.scenarios.map((s, index) =>
            index === 0
                ? {
                      ...s,
                      ...(acquisition && {
                          framingPublicContext: true,
                          company: { ...s.company, cik: "1818201" },
                      }),
                      limits: {
                          model: cap,
                          ...(acquisition && { acquisition }),
                      },
                  }
                : s,
        ),
        batteryHash: "a".repeat(64),
    });
    assert(m.version !== 1);
    const campaignId = await f.t.mutation(
        internal.qualificationCampaigns.authorize,
        { manifest: m },
    );
    const lotId = await f.t.mutation(admitCampaignLot, {
        campaignId,
        key: "first",
        candidateHash: "b".repeat(64),
        changedPaths: [],
    });
    const original = await f.t.run((ctx) => ctx.db.get(f.runId));
    if (!original?.companySnapshot || !original.browserTestContextId)
        throw new Error("Missing context");
    const contextId = original.browserTestContextId;
    await f.t.mutation(internal.qualificationCampaigns.bind, {
        lotId,
        contextId,
    });
    const companySnapshot = original.companySnapshot;
    const bindings = await f.t.run(async (ctx) => {
        const entries = [];
        const { _id, _creationTime, ...fields } = original;
        const company = original.companyId
            ? await ctx.db.get(original.companyId)
            : null;
        assert(company);
        const originalCorpus = original.activeCorpusRevisionId
            ? await ctx.db.get(original.activeCorpusRevisionId)
            : null;
        const originalFraming = original.currentFramingRevisionId
            ? await ctx.db.get(original.currentFramingRevisionId)
            : null;
        const {
            _id: _companyId,
            _creationTime: _companyTime,
            ...companyFields
        } = company;
        for (const [index, scenario] of m.scenarios.entries()) {
            const fixtureKey = `qualification-${scenario.id}`;
            const companyId = await ctx.db.insert("companies", {
                ...companyFields,
                cik: scenario.company.cik,
                legalName: scenario.company.name,
                ticker: scenario.company.ticker,
                websiteUrl: scenario.company.websiteUrl,
            });
            const values = {
                ...fields,
                companyId,
                reservationKey: `browser:${fixtureKey}`,
                companySnapshot: {
                    ...companySnapshot,
                    cik: scenario.company.cik,
                    legalName: scenario.company.name,
                    ticker: scenario.company.ticker,
                    websiteUrl: scenario.company.websiteUrl,
                },
            };
            const runId =
                index === 0
                    ? f.runId
                    : await ctx.db.insert("researchRuns", values);
            if (index === 0) await ctx.db.patch(runId, values);
            else {
                assert(originalCorpus && originalFraming);
                const {
                    _id: _corpusId,
                    _creationTime: _corpusTime,
                    ...corpus
                } = originalCorpus;
                const {
                    _id: _framingId,
                    _creationTime: _framingTime,
                    ...framing
                } = originalFraming;
                await ctx.db.patch(runId, {
                    activeCorpusRevisionId: await ctx.db.insert(
                        "corpusRevisions",
                        { ...corpus, runId },
                    ),
                    currentFramingRevisionId: await ctx.db.insert(
                        "framingRevisions",
                        { ...framing, runId },
                    ),
                });
            }
            entries.push({ runId, fixtureKey, scenarioId: scenario.id });
        }
        return entries;
    });
    const first = bindings[0];
    if (!first) throw new Error("Missing scenario");
    await f.t.mutation(grantWorkbenchQualification, {
        runId: first.runId,
        fixtureKey: first.fixtureKey,
        maximumRequests: 60,
        maximumCostUsd: grantCostUsd,
        sourcesLot: bindings,
        ...(shared
            ? {
                  reasoningSelection: {
                      workbench: "low" as const,
                      sources: "high" as const,
                  },
              }
            : {}),
    });
    const context = await f.t.run((ctx) => ctx.db.get(contextId));
    expect(context?.paidQualification).toMatchObject({
        maximumRequests: 60,
        maximumCostUsd: 3,
        sourcesLot: bindings.map((b) => b.runId),
    });
    expect(
        await f.t.run((ctx) => ctx.db.query("providerCalls").collect()),
    ).toEqual([]);
    vi.stubEnv("WORKBENCH_AGENT_ENABLED", "true");
    const missions = new Map<
        Id<"researchRuns">,
        import("@convex/_generated/dataModel").Doc<"agentMissions">
    >();
    for (const binding of bindings) {
        await f.client.mutation(api.execution.conversations.submit, {
            runId: binding.runId,
            requestKey: "counter-mission",
            text: acquisition
                ? `Inspect ${suppliedUrl}`
                : "Inspect the declared documentary workflow",
            delivery: "queue",
        });
        await f.t.mutation(internal.execution.conversations.startTurn, {
            runId: binding.runId,
            definitionId: "workbench_v1",
            scope: { kind: "workbench_v1" },
            simulation: false,
        });
        const mission = await f.t.run((ctx) =>
            ctx.db
                .query("agentMissions")
                .withIndex("by_run_and_request_key", (q) =>
                    q.eq("runId", binding.runId),
                )
                .first(),
        );
        if (!mission) throw new Error("No real mission");
        missions.set(binding.runId, mission);
    }
    const attempt = async (index: number, runId = f.runId) => {
        const mission = missions.get(runId);
        if (!mission) throw new Error("No admitted mission");
        const inputJson = JSON.stringify({ fixture: index });
        const invocationId = await f.t.run((ctx) =>
            ctx.db.insert("agentInvocations", {
                missionId: mission._id,
                runId,
                generation: mission.generation,
                definitionVersion: mission.definitionVersion,
                taskKey: `counter-${index}`,
                provenance: "live",
                status: "started",
                inputJson,
                createdAt: Date.now(),
            }),
        );
        return {
            runId,
            missionId: mission._id,
            invocationId,
            executionGeneration: mission.generation,
            workflowVersion: mission.definitionVersion,
            stepKey: "agent_reasoning",
            service: "model" as const,
            operation: "agent_reasoning",
            operationKey: `mission:${mission._id}:invocation:${invocationId}:attempt:1`,
            attempt: 1,
            inputHash: sha256Hex(inputJson),
            status: "started" as const,
        };
    };
    return { ...f, contextId, lotId, campaignId, bindings, attempt, missions };
}
