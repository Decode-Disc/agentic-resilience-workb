import { api, internal } from "@convex/_generated/api";
import type { ProducerConfirmation } from "@convex/domain/producerConfirmation";
import { completeSources } from "@convex/domain/sources";
import type { PageDeclaration } from "@convex/domain/sourcesContracts";
import { rateLimiter } from "@convex/rateLimiter";
import { RATE_LIMITS } from "@convex/resourcePolicy";
import { assert, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import { seedAdmittedVisitor } from "@/__tests__/setup/admitted-visitor";
import {
    documentaryControlFixture,
    mockControlReply,
} from "@/__tests__/setup/documentary-control";
import {
    cloneFixtureCapture,
    dispatchSourcesOperation,
} from "@/__tests__/setup/sources-mission";

const PASSAGE = "EXAMPLE CITY (Harbor Ledger) - a workflow tool was described.";
const STORY = "https://aggregator.example/story";
const LEDGER = "https://www.harbor-ledger.example/";

type Fixture = Awaited<ReturnType<typeof documentaryControlFixture>>;
type Site = { item: string; url: string };
const TITLE = "Workflow tool described";
const FOUND = "https://harbor-ledger.example/original";

type Options = {
    title?: string;
    documentUrl?: string;
    officialWebsite?: string | null;
    producer?: "stated" | "not_established" | "absent";
    declarations?: PageDeclaration[];
};

async function cancelPendingJobs(f: Fixture) {
    await f.t.run(async (ctx) => {
        for (const job of await ctx.db.system
            .query("_scheduled_functions")
            .collect())
            if (job.state.kind === "pending")
                await ctx.scheduler.cancel(job._id);
    });
}

/** A qualified document with a stated producer, not yet delivered. */
async function qualified(options: Options = {}) {
    const f = await documentaryControlFixture("context", PASSAGE);
    rateLimiterTest.register(f.t);
    mockControlReply("context_only");
    const producer =
        options.producer === "not_established"
            ? { state: "not_established" as const }
            : {
                  state: "stated" as const,
                  name: "Harbor Ledger",
                  nature: "news_organization" as const,
                  officialWebsite: options.officialWebsite ?? null,
                  evidence: {
                      readRequestId: f.readRequestId,
                      passageOrder: f.passage.order,
                  },
              };
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "qualify",
            input: { ...f.input, producer },
        },
    );
    await dispatchSourcesOperation(f.t, { requestId, expectedGeneration: 4 });
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.sourceId, { title: options.title ?? TITLE });
        await ctx.db.patch(f.captureId, {
            resolvedUrl: options.documentUrl ?? STORY,
            pageDeclarations: {
                pageExamined: true,
                omittedCount: 0,
                items: options.declarations ?? [],
            },
        });
        if (options.producer !== "absent") return;
        const task = await qualificationTask(f, ctx);
        const { producer: _producer, ...legacy } = task.output;
        await ctx.db.patch(task._id, { output: legacy });
    });
    // The mission's own jobs are not under test and would call the model.
    await cancelPendingJobs(f);
    return f;
}

async function qualificationTask(
    f: Fixture,
    ctx: Parameters<Parameters<Fixture["t"]["run"]>[0]>[0],
) {
    const tasks = await ctx.db.query("aiTaskResults").collect();
    for (const task of tasks)
        if (task.output.kind === "documentary_qualification")
            return { ...task, output: task.output };
    throw new Error(`No qualification in ${f.runId}`);
}

/** Adopts the delivery through the real Source preparation material owner. */
async function deliver(f: Fixture) {
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const data = preparation?.sourcesMission;
        assert(data);
        await completeSources(ctx, f.preparationId, {
            kind: "complete",
            needListRevision: data.needListRevision,
            needs: data.needs.map((need) => ({
                needId: need.id,
                gap:
                    need.id === "common-context"
                        ? { kind: "none_identified" }
                        : { kind: "not_examined" },
                workRequestIds: data.work
                    .filter((work) => work.needIds.includes(need.id))
                    .map((work) => work.requestId),
                unperformed: ["Examination remains unfinished."],
            })),
        });
    });
}

const answer = (...sites: Site[]) => sites;

const ledger = () => answer({ item: "Q1", url: LEDGER });

type Result = { url: string; title: string };

function found(...results: Result[]) {
    return () =>
        Response.json({
            results: results.map((result, index) => ({
                ...result,
                id: `result-${index}`,
            })),
            costDollars: { total: 0.007 },
        });
}

const sameTitle = found({ url: FOUND, title: `${TITLE} | Harbor Ledger` });

const WIKIDATA_API = "https://www.wikidata.org/w/api.php?";

/**
 * The Action API: `lookup` answers each lookup's candidate search with the sites
 * of the organizations named "Harbor Ledger", or with a refusal.
 */
function actionApi(lookup: () => Site[] | Response) {
    let sites: Site[] = [];
    return (url: string) => {
        const params = new URL(url).searchParams;
        if (params.get("generator") === "search") {
            const answered = lookup();
            if (answered instanceof Response) return answered;
            sites = answered;
            return Response.json({
                batchcomplete: true,
                query: {
                    pages: sites.map(({ item }) => ({
                        title: item,
                        entityterms: { label: ["Harbor Ledger"] },
                    })),
                },
            });
        }
        if (params.get("list") === "search")
            return Response.json({ query: { search: [] } });
        return Response.json({
            claims: {
                P856: sites
                    .filter(({ item }) => item === params.get("entity"))
                    .map(({ url: value }) => ({
                        mainsnak: { datavalue: { value } },
                    })),
            },
        });
    };
}

/** Wikidata always lists the ledger; Exa answers in turn and the last answer repeats. */
function network(...searches: Array<() => Response>) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    let call = 0;
    const bodies: unknown[] = [];
    const wikidataApi = actionApi(ledger);
    const request = vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        if (url.startsWith(WIKIDATA_API)) return wikidataApi(url);
        if (url !== "https://api.exa.ai/search")
            throw new Error(`Unexpected network request in test: ${url}`);
        bodies.push(JSON.parse(String(init?.body)));
        const respond = searches[Math.min(call++, searches.length - 1)];
        assert(respond);
        return respond();
    });
    vi.stubGlobal("fetch", request);
    return { bodies, request };
}

/** Answers the lookups in turn; the last answer repeats. Counts lookups. */
function wikidata(...responses: Array<() => Site[] | Response>) {
    let call = 0;
    const lookup = vi.fn(() => {
        const respond = responses[Math.min(call++, responses.length - 1)];
        assert(respond);
        return respond();
    });
    const wikidataApi = actionApi(lookup);
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input) => {
            const url = String(input);
            if (!url.startsWith(WIKIDATA_API))
                throw new Error(`Unexpected network request in test: ${url}`);
            return wikidataApi(url);
        }),
    );
    return lookup;
}

/**
 * Runs the scheduled chain in steps shorter than a receipt lease, waiting for
 * each action before time moves on: `finishAllScheduledFunctions` advances
 * timers while an action runs and would fire its recovery step.
 */
async function settle(f: Fixture) {
    const pending = async () =>
        (
            await f.t.run((ctx) =>
                ctx.db.system.query("_scheduled_functions").collect(),
            )
        ).some((job) => job.state.kind === "pending");
    do {
        await vi.advanceTimersByTimeAsync(1000);
        await f.t.finishInProgressScheduledFunctions();
    } while (await pending());
}

async function outcomes(f: Fixture) {
    return f.t.run(async (ctx) =>
        (await ctx.db.query("producerConfirmations").collect()).map(
            ({ outcome }) => outcome,
        ),
    );
}

async function receipts(
    f: Fixture,
    operation = "lookup_producer_official_sites",
) {
    return f.t.run(async (ctx) =>
        (await ctx.db.query("providerCalls").collect()).filter(
            (call) => call.operation === operation,
        ),
    );
}

const searches = (f: Fixture) => receipts(f, "search_producer_title");

/** Delivers again, once execution authority is renewed past the retry waits. */
async function deliverLater(f: Fixture) {
    await f.t.run(async (ctx) => {
        const later = Date.now() + 60_000;
        await ctx.db.patch(f.preparationId, {
            deadlineAt: later,
            leaseExpiresAt: later,
        });
        await ctx.db.patch(f.runId, { executionHarnessDeadlineAt: later });
    });
    await deliver(f);
    await settle(f);
}

test("delivery confirms a document on the producer's official site by address", async () => {
    const documentUrl = "https://harbor-ledger.example/story";
    const f = await qualified({ documentUrl });
    const lookup = wikidata(ledger);
    await deliver(f);
    expect(lookup).not.toHaveBeenCalled();
    expect(await outcomes(f)).toEqual([]);
    await settle(f);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "address", address: LEDGER },
    ]);
    expect(lookup).toHaveBeenCalledTimes(1);
    const [row] = await f.t.run((ctx) =>
        ctx.db.query("producerConfirmations").collect(),
    );
    expect(row).toMatchObject({
        runId: f.runId,
        preparationId: f.preparationId,
        sourceId: f.sourceId,
        checkedAt: expect.any(Number),
    });
    expect(await receipts(f)).toEqual([
        expect.objectContaining({
            service: "wikidata",
            runId: f.runId,
            status: "succeeded",
            attempt: 1,
        }),
    ]);
});

test("delivery confirms a republished page by its declared original", async () => {
    const original = "https://harbor-ledger.example/original";
    const f = await qualified({
        declarations: [
            { kind: "based_on", value: original, origin: "json_ld" },
        ],
    });
    wikidata(ledger);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "declared_original", address: original },
    ]);
});

test("an official host is confirmed without any request", async () => {
    const documentUrl = "https://www.sec.gov/Archives/filing.htm";
    const f = await qualified({ documentUrl, producer: "absent" });
    const lookup = wikidata(ledger);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "official_host", address: documentUrl },
    ]);
    expect(lookup).not.toHaveBeenCalled();
});

test("a qualification made before the statement existed gets no outcome", async () => {
    const f = await qualified({ producer: "absent" });
    const lookup = wikidata(ledger);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
});

test("an unestablished producer is saved without any request", async () => {
    const f = await qualified({ producer: "not_established" });
    const lookup = wikidata(ledger);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([{ state: "not_established" }]);
    expect(lookup).not.toHaveBeenCalled();
});

const harbors = () =>
    answer(
        { item: "Q1", url: LEDGER },
        { item: "Q2", url: "https://harbor-ledger.test/" },
    );

test.each([
    [null, { state: "not_confirmed", reason: "ambiguous_name" }],
    [
        "https://harbor-ledger.test/about",
        {
            state: "not_confirmed",
            reason: "search_not_run",
            cause: "exa_not_configured",
        },
    ],
] as const)("an ambiguous name is resolved only by the proposed website %s", async (officialWebsite, expected) => {
    const f = await qualified({ officialWebsite });
    wikidata(harbors);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([expected]);
});

/** Adds a second delivered document of the same producer and host before the job reaches it. */
async function addDocument(f: Fixture) {
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const data = preparation?.sourcesMission;
        assert(data?.result);
        const [first] = data.result.documents;
        assert(first);
        const task = await qualificationTask(f, ctx);
        const clone = await cloneFixtureCapture(ctx, f, "second");
        await ctx.db.patch(clone.captureId, { resolvedUrl: `${STORY}-2` });
        const { _id, _creationTime, ...value } = task;
        const taskId = await ctx.db.insert("aiTaskResults", {
            ...value,
            output: { ...task.output, captureId: clone.captureId },
        });
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...data,
                result: {
                    ...data.result,
                    documents: [
                        first,
                        {
                            ...first,
                            ...clone,
                            qualificationTaskId: taskId,
                        },
                    ],
                },
            },
        });
    });
}

test("a second document with the same name and domain is served from the cache", async () => {
    const f = await qualified();
    const lookup = wikidata(ledger);
    await deliver(f);
    await addDocument(f);
    await settle(f);
    expect(await outcomes(f)).toHaveLength(2);
    expect(lookup).toHaveBeenCalledTimes(1);
});

test("a repeated job writes one row", async () => {
    const f = await qualified();
    const lookup = wikidata(ledger);
    await deliver(f);
    await f.t.action(internal.producerCheckActions.step, {
        preparationId: f.preparationId,
        index: 0,
        attempt: 1,
    });
    await settle(f);
    expect(await outcomes(f)).toHaveLength(1);
    expect(lookup).toHaveBeenCalledTimes(1);
});

test.each([
    ["an unreadable answer", () => new Response("", { status: 500 }), 60_000],
    [
        "a rate limit with Retry-After",
        () =>
            new Response("", {
                status: 429,
                headers: { "retry-after": "90" },
            }),
        90_000,
    ],
    [
        "a rate limit without a readable Retry-After",
        () =>
            new Response("", {
                status: 429,
                headers: { "retry-after": "soon" },
            }),
        60_000,
    ],
])("%s is retried once after its delay", async (_case, failure, delay) => {
    const f = await qualified({ documentUrl: `${LEDGER}story` });
    const lookup = wikidata(failure, ledger);
    await deliver(f);
    await settle(f);
    expect(lookup).toHaveBeenCalledTimes(2);
    const [failed] = await receipts(f);
    const retries = await f.t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
            (job) =>
                job.args[0]?.attempt === 2 && job.state.kind !== "canceled",
        ),
    );
    expect(
        retries.map((job) => job.scheduledTime - (failed?.completedAt ?? 0)),
    ).toEqual([delay]);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "address", address: LEDGER },
    ]);
    expect((await receipts(f)).map((call) => call.status)).toEqual([
        "failed",
        "succeeded",
    ]);
});

test("two failures are recorded as unavailable, cached nowhere and retried by a later delivery", async () => {
    const f = await qualified({ documentUrl: `${LEDGER}story` });
    const failure = () => new Response("", { status: 503 });
    const lookup = wikidata(failure, failure, ledger);
    await deliver(f);
    await settle(f);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(await outcomes(f)).toEqual([
        { state: "not_confirmed", reason: "lookup_unavailable" },
    ]);
    expect(
        await f.t.run((ctx) => ctx.db.query("producerSiteCache").collect()),
    ).toEqual([]);
    await deliverLater(f);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "address", address: LEDGER },
    ]);
});

test("a run cancelled during the lookup saves nothing", async () => {
    const f = await qualified();
    const wikidataApi = actionApi(ledger);
    let release: () => void = () => {};
    const lookup = vi.fn<typeof fetch>(async (input) => {
        // The first request is held until the run is cancelled.
        if (lookup.mock.calls.length === 1)
            await new Promise<void>((resolve) => (release = resolve));
        return wikidataApi(String(input));
    });
    vi.stubGlobal("fetch", lookup);
    await deliver(f);
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, { executionStatus: "cancelled" }),
    );
    release();
    await f.t.finishInProgressScheduledFunctions();
    expect((await receipts(f))[0]?.status).toBe("succeeded");
    expect(await outcomes(f)).toEqual([]);
    expect(
        await f.t.run((ctx) => ctx.db.query("producerSiteCache").collect()),
    ).toEqual([]);
});

test("a delivery that no longer pins the version saves nothing", async () => {
    const f = await qualified();
    const lookup = wikidata(ledger);
    await deliver(f);
    await f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const data = preparation?.sourcesMission;
        assert(data?.result);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...data,
                result: { ...data.result, documents: [] },
            },
        });
    });
    await settle(f);
    expect(await outcomes(f)).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
});

test("a delivered run keeps being checked after its execution generation moved on", async () => {
    const f = await qualified({ documentUrl: `${LEDGER}story` });
    wikidata(ledger);
    await deliver(f);
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            executionGeneration: 9,
            executionStatus: "paused",
        }),
    );
    await settle(f);
    expect(await outcomes(f)).toHaveLength(1);
});

test("a test run makes no request and saves no unconfirmed outcome", async () => {
    const f = await qualified();
    const lookup = wikidata(ledger);
    await deliver(f);
    await f.t.run((ctx) => ctx.db.patch(f.runId, { purpose: "browser_test" }));
    await settle(f);
    expect(lookup).not.toHaveBeenCalled();
    expect(await outcomes(f)).toEqual([]);
});

test("dossier deletion removes the outcomes and keeps the public cache", async () => {
    const f = await qualified();
    wikidata(ledger);
    await deliver(f);
    await settle(f);
    await f.t.mutation(internal.dossierPurge.purgeStep, {
        runId: f.runId,
        step: "producerConfirmations",
    });
    expect(await outcomes(f)).toEqual([]);
    expect(
        await f.t.run((ctx) => ctx.db.query("producerSiteCache").collect()),
    ).toHaveLength(1);
});

test("a title found on the producer's site confirms it and records the cost", async () => {
    const f = await qualified();
    const { bodies } = network(sameTitle);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "title_search", address: FOUND },
    ]);
    expect(bodies).toEqual([
        {
            query: TITLE,
            type: "auto",
            numResults: 10,
            includeDomains: ["harbor-ledger.example"],
        },
    ]);
    expect(await searches(f)).toEqual([
        expect.objectContaining({
            service: "exa",
            runId: f.runId,
            status: "succeeded",
            reportedCost: 0.007,
            attempt: 1,
        }),
    ]);
    const jobs = await f.t.run((ctx) =>
        ctx.db.system.query("_scheduled_functions").collect(),
    );
    // Each request scheduled a recovery step, cancelled by its completion.
    expect(
        jobs.filter(
            (job) =>
                job.name.startsWith("producerCheck") &&
                job.state.kind === "canceled",
        ),
    ).toHaveLength(2);
});

const missing = {
    state: "not_confirmed",
    reason: "not_found_on_official_site",
};
function notRun(cause: string) {
    return { state: "not_confirmed", reason: "search_not_run", cause };
}

test("a search without the same title is definitive", async () => {
    const f = await qualified();
    const { bodies } = network(found({ url: FOUND, title: "Another story" }));
    await deliver(f);
    await settle(f);
    await deliverLater(f);
    expect(await outcomes(f)).toEqual([missing]);
    expect(bodies).toHaveLength(1);
});

test("disabled paid work sends nothing and a later delivery searches", async () => {
    const f = await qualified();
    const { bodies } = network(sameTitle);
    const control = await f.t.run((ctx) =>
        ctx.db.insert("paidWorkControls", {
            key: "global",
            enabled: false,
            updatedAt: 0,
        }),
    );
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([notRun("paid_work_disabled")]);
    expect(bodies).toHaveLength(0);
    await f.t.run((ctx) => ctx.db.delete(control));
    await deliverLater(f);
    expect(bodies).toHaveLength(1);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "title_search", address: FOUND },
    ]);
});

test("a missing Exa key is reported as not configured", async () => {
    const f = await qualified();
    const { bodies } = network(sameTitle);
    vi.stubEnv("EXA_API_KEY", "");
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([notRun("exa_not_configured")]);
    expect(bodies).toHaveLength(0);
    expect(await searches(f)).toEqual([]);
});

/** Gives the dossier an owner, whose per-user allowance a lookup could consume. */
async function admitOwner(f: Fixture) {
    return f.t.run(async (ctx) => {
        const authUserId = await ctx.db.insert("users", { isAnonymous: true });
        const invitationId = await ctx.db.insert("invitations", {
            slotKey: "analyst-1",
            role: "analyst",
            codeDigest: "producer-test-digest",
            status: "available",
            createdAt: 1,
        });
        const ownerVisitorId = await seedAdmittedVisitor(ctx, {
            authUserId,
            invitationId,
            role: "analyst",
            analysesReserved: 0,
            admittedAt: 1,
        });
        await ctx.db.patch(f.runId, { ownerVisitorId });
        return authUserId;
    });
}

test.each([
    "unused",
    "exhausted",
] as const)("the title search leaves an %s website allowance as it was", async (allowance) => {
    const f = await qualified();
    const { bodies } = network(sameTitle);
    const key = `auth:${await admitOwner(f)}`;
    const { exaWebsiteGlobal, exaWebsitePerUser } = RATE_LIMITS;
    if (allowance === "exhausted")
        await f.t.run(async (ctx) => {
            await rateLimiter.limit(ctx, "exaWebsiteGlobal", {
                count: exaWebsiteGlobal.rate,
            });
            await rateLimiter.limit(ctx, "exaWebsitePerUser", {
                key,
                count: exaWebsitePerUser.rate,
            });
        });
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "title_search", address: FOUND },
    ]);
    expect(bodies).toHaveLength(1);
    const remaining = await f.t.run(async (ctx) => [
        (await rateLimiter.getValue(ctx, "exaWebsiteGlobal")).value,
        (await rateLimiter.getValue(ctx, "exaWebsitePerUser", { key })).value,
    ]);
    expect(remaining).toEqual(
        allowance === "exhausted"
            ? [0, 0]
            : [exaWebsiteGlobal.rate, exaWebsitePerUser.rate],
    );
});

test("an untitled document is not searched", async () => {
    const f = await qualified({ title: STORY });
    const { bodies } = network(sameTitle);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([notRun("no_usable_title")]);
    expect(bodies).toHaveLength(0);
});

test("a refused request is sent once more", async () => {
    const f = await qualified();
    const { bodies } = network(
        () => new Response("", { status: 503 }),
        sameTitle,
    );
    await deliver(f);
    await settle(f);
    expect(bodies).toHaveLength(2);
    expect((await searches(f)).map((call) => call.status)).toEqual([
        "failed",
        "succeeded",
    ]);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "title_search", address: FOUND },
    ]);
});

test.each([
    [429, "rate_limited"],
    [500, "provider_unavailable"],
])("two answers with status %i end the delivery, not later ones", async (status, cause) => {
    const f = await qualified();
    const refusal = () => new Response("", { status });
    const { bodies } = network(refusal, refusal, sameTitle);
    await deliver(f);
    await settle(f);
    expect(bodies).toHaveLength(2);
    expect(await outcomes(f)).toEqual([notRun(cause)]);
    await deliverLater(f);
    expect(bodies).toHaveLength(3);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "title_search", address: FOUND },
    ]);
});

test.each([
    [
        "a lost connection",
        () => {
            throw new TypeError("socket closed");
        },
    ],
    ["an unreadable success", () => new Response("not json")],
])("%s is never paid twice", async (_case, failure) => {
    const f = await qualified();
    const { bodies } = network(failure, sameTitle);
    await deliver(f);
    await settle(f);
    await deliverLater(f);
    expect(bodies).toHaveLength(1);
    expect(await outcomes(f)).toEqual([notRun("provider_unavailable")]);
});

test("a repeated job pays for one search", async () => {
    const f = await qualified();
    const { bodies } = network(sameTitle);
    await deliver(f);
    await f.t.action(internal.producerCheckActions.step, {
        preparationId: f.preparationId,
        index: 0,
        attempt: 1,
    });
    await settle(f);
    await deliverLater(f);
    expect(bodies).toHaveLength(1);
    expect(await outcomes(f)).toHaveLength(1);
});

test.each([
    ["an official host", { documentUrl: "https://www.sec.gov/a.htm" }],
    ["the producer's site", { documentUrl: `${LEDGER}story` }],
    ["no established producer", { producer: "not_established" as const }],
])("%s triggers no search", async (_case, options) => {
    const f = await qualified(options);
    const { bodies } = network(sameTitle);
    await deliver(f);
    await settle(f);
    expect(bodies).toHaveLength(0);
});

test("a test run with cached sites searches nothing", async () => {
    const f = await qualified();
    const { bodies } = network(sameTitle);
    await f.t.run((ctx) =>
        ctx.db.insert("producerSiteCache", {
            name: "harbor ledger",
            domain: "aggregator.example",
            sites: [{ itemId: "Q1", url: LEDGER }],
            storedAt: Date.now(),
        }),
    );
    await deliver(f);
    await f.t.run((ctx) => ctx.db.patch(f.runId, { purpose: "browser_test" }));
    await settle(f);
    expect(bodies).toHaveLength(0);
    expect(await outcomes(f)).toEqual([]);
});

/** Stands for an action that died after opening its step: the request is reserved and nothing closes it. */
async function interrupt(f: Fixture) {
    await cancelPendingJobs(f);
    await f.t.mutation(internal.producerCheck.open, {
        preparationId: f.preparationId,
        index: 0,
        attempt: 1,
    });
}

test("an interrupted site lookup is taken up again", async () => {
    const f = await qualified();
    network(sameTitle);
    await deliver(f);
    await addDocument(f);
    await interrupt(f);
    await settle(f);
    expect((await receipts(f)).map((call) => call.status)).toEqual([
        "failed",
        "succeeded",
    ]);
    expect(await outcomes(f)).toHaveLength(2);
});

test("an interrupted search is not sent again and the next document is checked", async () => {
    const f = await qualified();
    const { bodies } = network(sameTitle);
    await deliver(f);
    await addDocument(f);
    await f.t.run((ctx) =>
        ctx.db.insert("producerSiteCache", {
            name: "harbor ledger",
            domain: "aggregator.example",
            sites: [{ itemId: "Q1", url: LEDGER }],
            storedAt: Date.now(),
        }),
    );
    await interrupt(f);
    await settle(f);
    expect(bodies).toHaveLength(1);
    expect(await outcomes(f)).toEqual([
        notRun("provider_unavailable"),
        { state: "confirmed", check: "title_search", address: FOUND },
    ]);
});

test("a run cancelled during the search saves nothing", async () => {
    const f = await qualified();
    let release: (response: Response) => void = () => {};
    const { bodies, request } = network(sameTitle);
    const wikidataApi = actionApi(ledger);
    request.mockImplementation(async (input) => {
        if (String(input).startsWith(WIKIDATA_API))
            return wikidataApi(String(input));
        // A retry left by an earlier test may share this stub.
        if (String(input) !== "https://api.exa.ai/search")
            throw new Error("Unexpected network request in test");
        bodies.push(input);
        return new Promise<Response>((resolve) => (release = resolve));
    });
    await deliver(f);
    await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(0);
        expect(bodies).toHaveLength(1);
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, { executionStatus: "cancelled" }),
    );
    release(sameTitle());
    await f.t.finishInProgressScheduledFunctions();
    expect((await searches(f))[0]?.status).toBe("succeeded");
    expect(await outcomes(f)).toEqual([]);
});

const COMPANY_SITE = "https://www.acme-widgets.example/";

function asOwner(f: Fixture) {
    return f.t.withIdentity({ subject: f.userId });
}

async function producerRow(f: Fixture) {
    const rows = await asOwner(f).query(api.sourcesWorkspace.listSources, {
        runId: f.runId,
    });
    const row = rows?.find((entry) => entry.sourceId === f.sourceId);
    assert(row);
    return row;
}

function reader(f: Fixture) {
    return asOwner(f).query(api.sourcesWorkspace.getSource, {
        runId: f.runId,
        sourceId: f.sourceId,
    });
}

/** Records one outcome for the current qualification, as the check job does. */
async function saveOutcome(f: Fixture, outcome: ProducerConfirmation) {
    await f.t.run(async (ctx) => {
        const task = await qualificationTask(f, ctx);
        await ctx.db.insert("producerConfirmations", {
            runId: f.runId,
            preparationId: f.preparationId,
            sourceId: f.sourceId,
            qualificationTaskId: task._id,
            outcome,
            checkedAt: Date.now(),
        });
    });
}

async function useDocumentUrl(f: Fixture, canonicalUrl: string) {
    const sites = {
        websiteUrl: COMPANY_SITE,
        additionalWebsiteHosts: ["acme-widgets.test"],
    };
    await f.t.run(async (ctx) => {
        const run = await ctx.db.get(f.runId);
        assert(run?.companySnapshot || run?.companyId);
        if (run.companySnapshot)
            await ctx.db.patch(f.runId, {
                companySnapshot: { ...run.companySnapshot, ...sites },
            });
        if (run.companyId) await ctx.db.patch(run.companyId, sites);
        await ctx.db.patch(f.sourceId, { canonicalUrl });
    });
}

/** A qualified document whose source is not on an official host. */
async function reported(options: Options = {}) {
    const f = await qualified(options);
    await f.t.run((ctx) =>
        ctx.db.patch(f.sourceId, {
            canonicalUrl: options.documentUrl ?? STORY,
        }),
    );
    return f;
}

test.each([
    ["https://www.sec.gov/Archives/filing.htm", "regulator"],
    ["https://news.acme-widgets.example/release", "company"],
    ["https://acme-widgets.test/release", "company"],
] as const)("the workspace names the official owner of an unread document: %s", async (url, owner) => {
    const f = await documentaryControlFixture("context", PASSAGE);
    await useDocumentUrl(f, url);
    expect((await producerRow(f)).producer).toEqual({
        state: "official",
        owner,
    });
});

test("another national domain is not the company's", async () => {
    const f = await documentaryControlFixture("context", PASSAGE);
    await useDocumentUrl(f, "https://www.acme-widgets.invalid/release");
    expect((await producerRow(f)).producer).toEqual({ state: "not_examined" });
});

test("an official host stays official after a qualification without a statement", async () => {
    const f = await qualified({ producer: "absent" });
    await useDocumentUrl(f, "https://www.sec.gov/Archives/filing.htm");
    expect((await producerRow(f)).producer).toEqual({
        state: "official",
        owner: "regulator",
    });
});

test.each([
    ["absent", "not_stated"],
    ["not_established", "not_established"],
] as const)("the workspace tells a %s producer apart", async (producer, state) => {
    const f = await reported({ producer });
    expect((await producerRow(f)).producer).toEqual({ state });
    expect((await reader(f))?.producerPassage).toBeUndefined();
});

test("a stated producer is pending until its check is saved, and quotes its passage", async () => {
    const f = await reported();
    expect((await producerRow(f)).producer).toEqual({
        state: "stated",
        name: "Harbor Ledger",
        nature: "news_organization",
        check: { state: "pending" },
    });
    expect((await reader(f))?.producerPassage).toBe(PASSAGE);
});

test("a confirmed check keeps its address and no organization item", async () => {
    const f = await reported({
        documentUrl: "https://harbor-ledger.example/story",
    });
    wikidata(ledger);
    await deliver(f);
    await settle(f);
    const { producer } = await producerRow(f);
    expect(producer).toMatchObject({
        check: { state: "confirmed", check: "address", address: LEDGER },
    });
    expect(JSON.stringify(producer)).not.toMatch(/Q1|officialWebsite/);
});

test.each([
    [
        { state: "not_confirmed", reason: "ambiguous_name" },
        { state: "not_confirmed", reason: "ambiguous_name" },
    ],
    [
        {
            state: "not_confirmed",
            reason: "search_not_run",
            cause: "paid_work_disabled",
        },
        { state: "not_confirmed", reason: "search_not_run" },
    ],
    [
        {
            state: "not_confirmed",
            reason: "search_not_run",
            cause: "rate_limited",
        },
        {
            state: "not_confirmed",
            reason: "search_not_run",
            limit: "search_unavailable",
        },
    ],
    [
        {
            state: "not_confirmed",
            reason: "search_not_run",
            cause: "no_usable_title",
        },
        {
            state: "not_confirmed",
            reason: "search_not_run",
            limit: "no_searchable_title",
        },
    ],
] as const)("the workspace states %o without provider codes", async (saved, shown) => {
    const f = await reported();
    await saveOutcome(f, saved);
    expect((await producerRow(f)).producer).toMatchObject({ check: shown });
});

test("the outcome of the latest qualification is the one shown", async () => {
    const f = await reported();
    await saveOutcome(f, {
        state: "confirmed",
        check: "address",
        address: LEDGER,
    });
    await f.t.run(async (ctx) => {
        const {
            _id: _taskId,
            _creationTime: _created,
            output,
            ...task
        } = await qualificationTask(f, ctx);
        const latest = await ctx.db.insert("aiTaskResults", {
            ...task,
            output: { ...output, version: output.version + 1 },
        });
        const preparation = await ctx.db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                qualifications: [
                    ...preparation.sourcesMission.qualifications,
                    latest,
                ],
            },
        });
    });
    expect((await producerRow(f)).producer).toMatchObject({
        check: { state: "pending" },
    });
});

test.each([
    "not_established",
    "stated",
] as const)("a company page reached through another address is the company's, with a %s producer", async (producer) => {
    const documentUrl = "https://news.acme-widgets.example/release";
    const f = await qualified({ producer, documentUrl });
    await useDocumentUrl(f, STORY);
    await deliver(f);
    await settle(f);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "official_host", address: documentUrl },
    ]);
    expect((await producerRow(f)).producer).toEqual({
        state: "official",
        owner: "company",
    });
    expect((await reader(f))?.producerPassage).toBeUndefined();
});

test.each([
    [
        "site lookup",
        false,
        { state: "not_confirmed", reason: "lookup_unavailable" },
    ],
    ["title search", true, notRun("provider_unavailable")],
])("held publication sends no %s and a later delivery completes it", async (_request, sitesKnown, refused) => {
    const f = await qualified();
    const { bodies, request } = network(sameTitle);
    if (sitesKnown)
        await f.t.run((ctx) =>
            ctx.db.insert("producerSiteCache", {
                name: "harbor ledger",
                domain: "aggregator.example",
                sites: [{ itemId: "Q1", url: LEDGER }],
                storedAt: Date.now(),
            }),
        );
    const hold = (held: boolean) =>
        f.t.mutation(internal.execution.piControl.holdPublication, { held });
    await deliver(f);
    await hold(true);
    await settle(f);
    expect(request).not.toHaveBeenCalled();
    expect(await outcomes(f)).toEqual([refused]);
    await hold(false);
    await deliverLater(f);
    expect(bodies).toHaveLength(1);
    expect(await outcomes(f)).toEqual([
        { state: "confirmed", check: "title_search", address: FOUND },
    ]);
});

const siteDeclared = (value: string): PageDeclaration => ({
    kind: "publisher",
    value,
    origin: "og:site_name",
});

test.each([
    [
        "the name the page declares for its site",
        { declarations: [siteDeclared("Story  Aggregator")] },
        "Story Aggregator",
    ],
    [
        "a declared name holding a colon",
        { declarations: [siteDeclared("Aggregator: Stories")] },
        "Aggregator: Stories",
    ],
    [
        "the declared name before the one signing the title",
        {
            title: "Workflow tool described | AGGREGATOR",
            declarations: [siteDeclared("Story Aggregator")],
        },
        "Story Aggregator",
    ],
    [
        "the name signing the title when it is the host's own",
        { title: "Workflow tool described | AGGREGATOR" },
        "AGGREGATOR",
    ],
    [
        "no name for a title ending on anything else",
        { title: "Workflow tool described | Harbor Ledger" },
        undefined,
    ],
    [
        "no name for the publisher of the article itself",
        {
            declarations: [
                {
                    kind: "publisher",
                    value: "Harbor Ledger",
                    origin: "JSON-LD publisher",
                },
            ],
        },
        undefined,
    ],
    [
        "no name that only repeats the address",
        { declarations: [siteDeclared("www.Aggregator.example")] },
        undefined,
    ],
] satisfies [
    string,
    Options,
    string | undefined,
][])("the workspace gives %s", async (_, options, expected) => {
    const f = await reported({ ...options, producer: "not_established" });
    const row = await producerRow(f);
    expect(row.siteName).toBe(expected);
    expect(row.host).toBe("aggregator.example");
    // The site never stands in for a producer.
    expect(row.producer).toEqual({ state: "not_established" });
    expect((await reader(f))?.source.siteName).toBe(expected);
});

test("a page read at another site's address does not name the listed one", async () => {
    const f = await reported({
        declarations: [siteDeclared("Harbor Ledger")],
    });
    await f.t.run((ctx) =>
        ctx.db.patch(f.captureId, {
            resolvedUrl: "https://www.harbor-ledger.example/story",
        }),
    );
    expect((await producerRow(f)).siteName).toBeUndefined();
});

const byline = (value: string): PageDeclaration => ({
    kind: "author",
    value,
    origin: "byline",
});
const organizationAuthor = (value: string): PageDeclaration => ({
    kind: "author",
    value,
    origin: "JSON-LD organization author",
});
const declaredPublisher = (value: string): PageDeclaration => ({
    kind: "publisher",
    value,
    origin: "JSON-LD publisher",
});
const signedArticle = [
    siteDeclared("Story Aggregator"),
    byline("By Ada Example"),
];

test("a signed article whose producer is not established is attributed to the site that declares it", async () => {
    const f = await reported({
        producer: "not_established",
        declarations: [
            siteDeclared("Story  Aggregator"),
            byline("By Ada Example"),
        ],
    });
    const row = await producerRow(f);
    expect(row.siteName).toBe("Story Aggregator");
    expect(row.producer).toEqual({
        state: "declared_by_site",
        name: "Story Aggregator",
    });
    expect((await reader(f))?.producerPassage).toBeUndefined();
});

test("a stated producer is never replaced by the site's name", async () => {
    const f = await reported({ declarations: signedArticle });
    expect((await producerRow(f)).producer).toMatchObject({
        state: "stated",
        name: "Harbor Ledger",
        check: { state: "pending" },
    });
});

test.each([
    ["no author declaration", [siteDeclared("Story Aggregator")]],
    [
        "a single-word desk",
        [siteDeclared("Story Aggregator"), byline("By Staff")],
    ],
    ["an admin name", [siteDeclared("Story Aggregator"), byline("admin")]],
    [
        "a host name",
        [siteDeclared("Story Aggregator"), byline("www.aggregator.example")],
    ],
    [
        "an address",
        [
            siteDeclared("Story Aggregator"),
            byline("https://aggregator.example/story"),
        ],
    ],
    [
        "the site's own name",
        [siteDeclared("Story Aggregator"), byline("By Story Aggregator")],
    ],
    [
        "the page's declared publisher",
        [
            siteDeclared("Story Aggregator"),
            byline("Harbor Ledger"),
            declaredPublisher("Harbor Ledger"),
        ],
    ],
    [
        "an organization author",
        [siteDeclared("Story Aggregator"), organizationAuthor("Ada Example")],
    ],
] as const)("an article with %s stays not established", async (_, declarations) => {
    const f = await reported({
        producer: "not_established",
        declarations: [...declarations],
    });
    const row = await producerRow(f);
    expect(row.siteName).toBe("Story Aggregator");
    expect(row.producer).toEqual({ state: "not_established" });
});

test("a two-word author matching the host brand is not a personal byline", async () => {
    const f = await reported({
        producer: "not_established",
        documentUrl: "https://story-aggregator.example/story",
        declarations: [
            siteDeclared("Some Other Name"),
            byline("By Story Aggregator"),
        ],
    });
    expect((await producerRow(f)).producer).toEqual({
        state: "not_established",
    });
});

test("a signed article with no site name has no site-declared producer", async () => {
    const f = await reported({
        producer: "not_established",
        declarations: [byline("By Ada Example")],
    });
    expect((await producerRow(f)).siteName).toBeUndefined();
    expect((await producerRow(f)).producer).toEqual({
        state: "not_established",
    });
});

test.each([
    ["a PDF format on the capture", STORY, "pdf" as const],
    ["a legacy PDF address", "https://aggregator.example/story.pdf", undefined],
])("a PDF hosted by the newspaper stays not established: %s", async (_, documentUrl, documentFormat) => {
    const f = await reported({
        producer: "not_established",
        documentUrl,
        declarations: signedArticle,
    });
    if (documentFormat)
        await f.t.run((ctx) => ctx.db.patch(f.captureId, { documentFormat }));
    const row = await producerRow(f);
    expect(row.siteName).toBe("Story Aggregator");
    expect(row.producer).toEqual({ state: "not_established" });
});

test("an SEC filing hosted by the newspaper stays not established", async () => {
    const f = await reported({
        producer: "not_established",
        declarations: signedArticle,
    });
    await f.t.run((ctx) => ctx.db.patch(f.sourceId, { secForm: "10-K" }));
    const row = await producerRow(f);
    expect(row.siteName).toBe("Story Aggregator");
    expect(row.producer).toEqual({ state: "not_established" });
});

test("a signed article on the company's official host stays the company's", async () => {
    const documentUrl = "https://news.acme-widgets.example/release";
    const f = await reported({
        producer: "not_established",
        documentUrl,
        declarations: signedArticle,
    });
    await useDocumentUrl(f, documentUrl);
    expect((await producerRow(f)).producer).toEqual({
        state: "official",
        owner: "company",
    });
});

test("a document evaluated before producers existed stays not stated", async () => {
    const f = await reported({
        producer: "absent",
        declarations: signedArticle,
    });
    expect((await producerRow(f)).producer).toEqual({ state: "not_stated" });
});

test("a document that was not evaluated has no site-declared producer", async () => {
    const f = await documentaryControlFixture("context", PASSAGE);
    await f.t.run((ctx) => ctx.db.patch(f.sourceId, { canonicalUrl: STORY }));
    await f.t.run((ctx) =>
        ctx.db.patch(f.captureId, {
            resolvedUrl: STORY,
            pageDeclarations: {
                pageExamined: true,
                omittedCount: 0,
                items: signedArticle,
            },
        }),
    );
    const row = await producerRow(f);
    expect(row.siteName).toBe("Story Aggregator");
    expect(row.producer).toEqual({ state: "not_examined" });
});
