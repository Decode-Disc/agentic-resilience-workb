import { api, internal } from "@convex/_generated/api";
import { resolveSourcesAcquisition } from "@convex/domain/documentaryAccess";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { completeSources } from "@convex/domain/sources";
import { readWorkbenchFacts } from "@convex/domain/workbenchContext";
import { readWorkbenchInstructions } from "@convex/domain/workbenchInstructions";
import { withContextListTotals } from "@convex/execution/contextListTotals";
import { sourceDossierCandidateLimit } from "@convex/resourceLimits";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import {
    gapDeclaration,
    rejectFixtureSource,
    seedCapturedSources,
    seedInstruction,
    unexaminedGapDeclaration,
} from "@/__tests__/setup/sources-mission";

const guide = "https://example.org/guide";

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
});

type Fixture = Awaited<ReturnType<typeof seedCapturedSources>>;

const addSource = (f: Fixture, canonicalUrl: string) =>
    f.t.run((ctx) =>
        ctx.db.insert("sources", {
            dateEvidence: [],
            runId: f.runId,
            canonicalUrl,
            title: "Found by search",
            origin: "exa",
            category: "official_product",
            createdAt: 2,
        }),
    );

const dossier = (f: Fixture) =>
    f.t.run((ctx) =>
        ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) => q.eq("runId", f.runId))
            .collect(),
    );

/** Sends one analyst request and delivers it to the Source researcher. */
async function deliver(
    source: Fixture,
    options: Parameters<typeof seedInstruction>[1] = {},
) {
    const f = await seedInstruction(source, {
        text: `Check ${guide}`,
        ...options,
    });
    const process = () =>
        f.t.mutation(internal.workbench.processInstructions, {
            runId: f.runId,
        });
    await process();
    const request = await f.t.run((ctx) => ctx.db.get(f.instructionId));
    assert(request);
    return { ...f, process, request };
}

/** Hands the preparation off with every need declared unexamined. */
const handOff = (f: Fixture) =>
    f.t.run(async (ctx) => {
        const data = (await ctx.db.get(f.preparationId))?.sourcesMission;
        assert(data);
        return completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: data.needListRevision,
            needs: data.needs.map((need) => ({
                needId: need.id,
                gap: unexaminedGapDeclaration(),
                workRequestIds: [],
                unperformed: ["Documentary work remains."],
            })),
        });
    });

test.each([
    ["a new need", undefined],
    [
        "a need already in preparation",
        { kind: "existing_need" as const, needId: "common-context" },
    ],
])("a document linked for %s becomes acquirable by the Source researcher", async (_, target) => {
    const f = await deliver(await seedCapturedSources(), { target });
    expect(f.request.status).toBe("transmitted");
    const added = (await dossier(f)).find((row) => row.canonicalUrl === guide);
    assert(added);
    expect(added.category).toBe("analyst_supplied");
    expect(f.request.links).toEqual([{ url: guide, sourceId: added._id }]);
    const acquisition = await f.t.run(async (ctx) => {
        const mission = await ctx.db.get(f.missionId);
        assert(mission);
        return resolveSourcesAcquisition(
            ctx,
            mission,
            documentaryReference({ issuer: "source", sourceId: added._id }),
        );
    });
    expect(acquisition.pin.target).toMatchObject({ canonicalUrl: guide });

    await f.process();
    expect(
        (await dossier(f)).filter((row) => row.canonicalUrl === guide),
    ).toHaveLength(1);
});

test("a link to a document a search already found adds nothing", async () => {
    const source = await seedCapturedSources();
    const sourceId = await addSource(source, guide);
    const before = await dossier(source);
    const f = await deliver(source);
    expect(f.request.links).toEqual([{ url: guide, sourceId }]);
    expect(await dossier(f)).toEqual(before);
});

test("a link to a copy of a filing already in the dossier names that filing", async () => {
    const source = await seedCapturedSources();
    const sourceId = await addSource(
        source,
        "https://www.sec.gov/Archives/edgar/data/1528396/000152839626000046/gwre-20260731.htm",
    );
    const copy =
        "https://investors.example.com/filings/1528396/000152839626000046/gwre-20260731.htm";
    const f = await deliver(source, { text: `Check ${copy}` });
    expect(f.request.links).toEqual([{ url: copy, sourceId }]);
});

test("a document the analyst excluded stays excluded when linked", async () => {
    const source = await seedCapturedSources();
    const sourceId = await addSource(source, guide);
    await rejectFixtureSource({ ...source, sourceId }, "exclude-linked");
    const f = await deliver(source);
    expect(f.request.links).toEqual([{ url: guide, notAdded: "excluded" }]);
    const decisions = await f.t.run((ctx) =>
        ctx.db.query("sourceDecisions").collect(),
    );
    expect(
        decisions
            .filter((row) => row.sourceId === sourceId)
            .map((row) => row.decision),
    ).toEqual(["rejected"]);
});

test("an address that is not public HTTPS is named and never added", async () => {
    const source = await seedCapturedSources();
    const before = await dossier(source);
    const f = await deliver(source, { text: "Check http://example.org/guide" });
    expect(f.request.links).toEqual([
        { url: "http://example.org/guide", notAdded: "address_not_supported" },
    ]);
    expect(await dossier(f)).toEqual(before);
});

test("a full dossier names the links it could not add", async () => {
    const source = await seedCapturedSources();
    const free =
        sourceDossierCandidateLimit(source.preparationId) -
        (await dossier(source)).length;
    for (let i = 0; i < free - 1; i++)
        await addSource(source, `https://example.com/filler-${i}`);
    const f = await deliver(source, {
        text: `Check ${guide} and https://example.org/second`,
    });
    expect(f.request.links).toEqual([
        { url: guide, sourceId: expect.any(String) },
        { url: "https://example.org/second", notAdded: "dossier_full" },
    ]);
});

test("a request received after the handoff adds no document", async () => {
    const source = await seedCapturedSources();
    await handOff(source);
    const before = await dossier(source);
    const f = await deliver(source, {
        target: { kind: "existing_need", needId: "common-context" },
    });
    expect(f.request.links).toEqual([
        { url: guide, notAdded: "preparation_ended" },
    ]);
    expect(await dossier(f)).toEqual(before);
});

const inPreparation = {
    target: { kind: "existing_need" as const, needId: "common-context" },
};

/** Hands off with examined work only, so the agent declares nothing unperformed. */
async function completeWithoutUnperformedWork(f: Fixture) {
    await f.t.run((ctx) =>
        completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: 1,
            needs: [
                {
                    needId: "common-context",
                    gap: gapDeclaration(
                        "The examined search left no usable passage.",
                    ),
                    unperformed: [],
                    workRequestIds: [f.readRequestId],
                },
            ],
        }),
    );
    // Adoption by the mission is out of scope here; only its recorded status is needed.
    return f.t.run(async (ctx) => {
        await ctx.db.patch(f.preparationId, { status: "complete" });
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission?.result);
        return {
            result: preparation.sourcesMission.result,
            requests: await readWorkbenchInstructions(ctx, f.runId),
        };
    });
}

async function capture(
    f: Fixture,
    canonicalUrl: string,
    status: "committed" | "unavailable",
) {
    const source = (await dossier(f)).find(
        (row) => row.canonicalUrl === canonicalUrl,
    );
    assert(source);
    await f.t.run(async (ctx) => {
        const fixture = await ctx.db.get(f.captureId);
        assert(fixture);
        const { _id, _creationTime, ...value } = fixture;
        await ctx.db.insert("sourceCaptures", {
            ...value,
            sourceId: source._id,
            captureKey: `supplied:${status}`,
            requestedUrl: canonicalUrl,
            status,
        });
    });
    return source._id;
}

test("an unopened link limits its request even when the agent declares no unperformed work", async () => {
    const f = await deliver(await seedCapturedSources(), inPreparation);
    const { result, requests } = await completeWithoutUnperformedWork(f);
    expect(requests).toMatchObject([
        {
            status: "limited",
            outcome: expect.stringContaining(`Not opened: ${guide}.`),
        },
    ]);
    // Counts as unperformed work, so the preparation never reads as fully prepared.
    expect(result.outcome).toBe(
        result.documents.length ? "partial" : "blocked",
    );
    expect(result.unopenedSuppliedDocuments).toEqual([
        { sourceId: expect.any(String), reason: "not_opened" },
    ]);
});

test("a link whose reading failed limits its request and says so", async () => {
    const f = await deliver(await seedCapturedSources(), inPreparation);
    const sourceId = await capture(f, guide, "unavailable");
    const { result, requests } = await completeWithoutUnperformedWork(f);
    expect(requests).toMatchObject([
        {
            status: "limited",
            outcome: expect.stringContaining(`Could not be read: ${guide}.`),
        },
    ]);
    expect(result.unopenedSuppliedDocuments).toEqual([
        { sourceId, reason: "unreadable" },
    ]);
});

test("a request whose links were opened completes", async () => {
    const f = await deliver(await seedCapturedSources(), inPreparation);
    await capture(f, guide, "committed");
    const { result, requests } = await completeWithoutUnperformedWork(f);
    expect(requests).toMatchObject([{ status: "completed" }]);
    expect(result.outcome).toBe("complete");
    expect(result).not.toHaveProperty("unopenedSuppliedDocuments");
});

test("a link that was never added limits its request and names the reason", async () => {
    const f = await deliver(await seedCapturedSources(), {
        ...inPreparation,
        text: "Check http://example.org/guide",
    });
    const { result, requests } = await completeWithoutUnperformedWork(f);
    expect(requests).toMatchObject([
        {
            status: "limited",
            outcome: expect.stringContaining(
                "Not added because only public HTTPS addresses can be read: http://example.org/guide.",
            ),
        },
    ]);
    expect(result.outcome).toBe("complete");
});

test("a launch reference left unopened limits the handoff", async () => {
    const f = await seedCapturedSources();
    const sourceId = await addSource(f, guide);
    await f.t.run((ctx) =>
        ctx.db.patch(sourceId, {
            origin: "analyst_url",
            category: "analyst_supplied",
        }),
    );
    const { result } = await completeWithoutUnperformedWork(f);
    expect(result.unopenedSuppliedDocuments).toEqual([
        { sourceId, reason: "not_opened" },
    ]);
});

test("a search result is reported unopened only when the analyst linked it", async () => {
    const source = await seedCapturedSources();
    const sourceId = await addSource(source, guide);
    await addSource(source, "https://example.org/nobody-asked");
    const f = await deliver(source, inPreparation);
    const { result } = await completeWithoutUnperformedWork(f);
    expect(result.unopenedSuppliedDocuments).toEqual([
        { sourceId, reason: "not_opened" },
    ]);
});

test("an unopened search result nobody supplied changes nothing", async () => {
    const f = await seedCapturedSources();
    await addSource(f, guide);
    const { result } = await completeWithoutUnperformedWork(f);
    expect(result.outcome).toBe("complete");
    expect(result).not.toHaveProperty("unopenedSuppliedDocuments");
});

test("a document the analyst excluded after asking for it is not reported as unopened", async () => {
    const f = await deliver(await seedCapturedSources(), inPreparation);
    const added = (await dossier(f)).find((row) => row.canonicalUrl === guide);
    assert(added);
    await rejectFixtureSource({ ...f, sourceId: added._id }, "exclude-later");
    const { result } = await completeWithoutUnperformedWork(f);
    expect(result).not.toHaveProperty("unopenedSuppliedDocuments");
});

test("a preparation the analyst ends early reports the links left unopened", async () => {
    const f = await deliver(await seedCapturedSources(), inPreparation);
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.missionId, {
            status: "blocked",
            blockCode: "resource_limit",
        });
        await ctx.db.patch(f.preparationId, {
            settlementRequestedAt: Date.now(),
        });
    });
    await f.t.mutation(internal.sourcesMission.finish, {
        preparationId: f.preparationId,
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    const preparation = await f.t.run((ctx) => ctx.db.get(f.preparationId));
    expect(
        preparation?.sourcesMission?.result?.unopenedSuppliedDocuments,
    ).toEqual([{ sourceId: expect.any(String), reason: "not_opened" }]);
});

test("both readers list supplied documents left unopened apart from unread search results", async () => {
    const source = await seedCapturedSources();
    const linkedId = await addSource(source, guide);
    const foundId = await addSource(source, "https://example.org/found");
    const f = await deliver(source, inPreparation);
    const readFacts = () =>
        f.t.run(async (ctx) => {
            const run = await ctx.db.get(f.runId);
            assert(run);
            const facts = await readWorkbenchFacts(ctx, run);
            assert(facts.kind === "ready");
            return withContextListTotals(facts.context).documentaryPreparation;
        });
    const readOverview = async () => {
        const overview = await f.t
            .withIdentity({ subject: f.userId })
            .query(api.sourcesWorkspace.overview, { runId: f.runId });
        assert(overview);
        return overview;
    };
    expect((await readOverview()).unopenedSuppliedDocuments).toEqual([]);

    await completeWithoutUnperformedWork(f);
    const unopenedSuppliedDocuments = [
        {
            sourceId: linkedId,
            title: "Found by search",
            url: guide,
            reason: "not_opened",
        },
    ];
    const unreadSearchResults = [{ sourceId: foundId }];
    expect(await readFacts()).toMatchObject({
        unopenedSuppliedDocuments,
        unopenedSuppliedDocumentsTotal: 1,
        unreadSearchResults,
    });
    expect(await readOverview()).toMatchObject({
        unopenedSuppliedDocuments,
        unreadSearchResults,
    });

    await rejectFixtureSource({ ...f, sourceId: linkedId }, "exclude-after");
    expect(await readFacts()).toMatchObject({ unopenedSuppliedDocuments: [] });
    expect((await readOverview()).unopenedSuppliedDocuments).toEqual([]);
});

test("the Source researcher reads which document each forwarded link names", async () => {
    const f = await deliver(await seedCapturedSources());
    const context = await f.t.query(internal.execution.context.build, {
        missionId: f.missionId,
        expectedGeneration: 4,
    });
    assert(context.kind === "ready");
    expect(
        JSON.parse(context.inputJson).domain.documentaryRequests[0],
    ).toMatchObject({
        links: [{ url: guide, sourceId: expect.any(String) }],
        linksTotal: 1,
    });
});
