import "@/__tests__/setup/firecrawl";
import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { createHash } from "node:crypto";
import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { run as runWorker } from "@convex/execution/piWorker";
import { runPiMission } from "@convex/integrations/piMission";
import {
    IO_PROVIDER_LEASE_MS,
    nodeActionGenerationDeadline,
    PROVIDER_RECOVERY_COOLDOWN_MS,
} from "@convex/resourcePolicy";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { acquireDocument } from "@convex/sourceCaptureActions";
import { execute as runSourcesOperation } from "@convex/sourcesMissionActions";
import type { FunctionArgs } from "convex/server";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    enableFirecrawl,
    firecrawlKey,
    firecrawlMock,
} from "@/__tests__/setup/firecrawl";
import { providerReceipts } from "@/__tests__/setup/framing-lookup";
import {
    simulatePublisher,
    simulateSilentPublisher,
} from "@/__tests__/setup/framing-publisher";
import { installModel } from "@/__tests__/setup/model-configuration";
import {
    beginFixtureInvocation,
    dispatchFixtureOperation,
} from "@/__tests__/setup/pi-mission";
import {
    killNextRun,
    registeredHandler,
} from "@/__tests__/setup/process-death";
import {
    dispatchSourcesOperation,
    rejectFixtureSource,
    seedSecFilingAcquisition,
    seedSourcesAcquisition,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const url = "https://example.org/results";
const text = "Revenue increased.";
const contentHash = createHash("sha256").update(text).digest("hex");
const SECOND = 1000;
/** Dated, so reading it needs no publication date request. */
const publishedDate = "2026-11-17";
const page = () =>
    new Response(
        `<meta property="article:published_time" content="${publishedDate}"><p>${text}</p>`,
        {
            headers: { "content-type": "text/html" },
        },
    );

restoreTestGlobalsAfterEach();
afterEach(() => vi.restoreAllMocks());

/** A framed dossier whose analyst can pause and resume the running Sources mission. Each test drives the mission's worker; other scheduled work stays frozen until the test lets time pass. */
async function framedReading(
    seed: () => ReturnType<typeof seedSourcesAcquisition> = () =>
        seedSourcesAcquisition({ canonicalUrl: url }),
) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.spyOn(registeredHandler(runWorker), "_handler").mockResolvedValue(null);
    const f = await seed();
    await f.t.run(async ({ db }) => {
        const fixedFramingRevisionId = await db.insert("framingRevisions", {
            runId: f.runId,
            revision: 1,
            content: { scope: "Fixed workflow", questions: [] },
            requestKey: "fixed",
            contentHash: "fixture",
            origin: "analyst",
            createdAt: 1,
        });
        await db.patch(f.runId, {
            startMode: "framed",
            agentExecutionVersion: 3,
            fixedFramingRevisionId,
        });
    });
    const run = async () => {
        const current = await f.t.run(({ db }) => db.get(f.runId));
        assert(current);
        return current;
    };
    const analyst = f.t.withIdentity({ subject: f.userId });
    /** Lets time pass and the scheduler run everything that becomes due. */
    const elapse = async (delay: number) => {
        await vi.advanceTimersByTimeAsync(delay);
        for (;;) {
            await f.t.finishInProgressScheduledFunctions();
            const due = await f.t.run(({ db }) =>
                db.system
                    .query("_scheduled_functions")
                    .filter((q) =>
                        q.and(
                            q.eq(q.field("state.kind"), "pending"),
                            // Scheduled times carry a rounding below one millisecond.
                            q.lt(q.field("scheduledTime"), Date.now() + 1),
                        ),
                    )
                    .first(),
            );
            if (!due) return;
            await vi.advanceTimersToNextTimerAsync();
        }
    };
    const resume = async (
        delay = PROVIDER_RECOVERY_COOLDOWN_MS,
        whilePausing: () => Promise<unknown> = async () => {},
    ) => {
        await analyst.mutation(api.execution.researchControl.pause, {
            runId: f.runId,
            expectedGeneration: (await run()).executionGeneration,
        });
        await whilePausing();
        await f.t.mutation(internal.execution.researchControl.checkpoint, {
            runId: f.runId,
            preparationId: f.preparationId,
        });
        const paused = await run();
        expect(paused).toMatchObject({
            executionStatus: "paused",
            pauseReason: "analyst",
        });
        await elapse(delay);
        const generation = await analyst.mutation(
            api.execution.researchControl.resume,
            {
                runId: f.runId,
                expectedGeneration: paused.executionGeneration,
            },
        );
        await elapse(0);
        const mission = await f.t.run(({ db }) => db.get(f.missionId));
        expect(mission?.piRebinding, "the mission resumed").toBeUndefined();
        return { missionId: f.missionId, expectedGeneration: generation };
    };
    /** Returns what the mission's worker executes before its agent continues, while a reading waits as long as given. */
    const work = async (wait = 0) => {
        const scope = {
            missionId: f.missionId,
            expectedGeneration: (await run()).executionGeneration,
        };
        const outcomes = [];
        for (;;) {
            const request = await f.t.query(
                internal.execution.piControlReads.nextOperation,
                scope,
            );
            if (!request) return outcomes;
            const worker = {
                requestId: request._id,
                expectedGeneration: scope.expectedGeneration,
            };
            await dispatchFixtureOperation(f.t, worker);
            await vi.advanceTimersByTimeAsync(wait);
            await elapse(0);
            const outcome = await dispatchFixtureOperation(f.t, worker);
            outcomes.push(outcome);
            if (outcome.kind === "waiting") return outcomes;
        }
    };
    /** Whether the mission's agent may take its next turn. */
    const agentTurn = async () => {
        const mission = await f.t.run(({ db }) => db.get(f.missionId));
        return beginFixtureInvocation(f.t, {
            missionId: f.missionId,
            expectedGeneration: (await run()).executionGeneration,
            taskKey: "next-turn",
            provenance: mission?.provenance ?? "simulation",
        });
    };
    const pauseAndResume = async (...args: Parameters<typeof resume>) => {
        await resume(...args);
        return work();
    };
    /** The worker starts the mission's next reading, whose process dies during the given call, or at once. */
    const readUntilProcessDies = async (
        during?: (die: () => never) => unknown,
    ) => {
        const scope = {
            missionId: f.missionId,
            expectedGeneration: (await run()).executionGeneration,
        };
        const request = await f.t.query(
            internal.execution.piControlReads.nextOperation,
            scope,
        );
        assert(request);
        const worker = {
            requestId: request._id,
            expectedGeneration: scope.expectedGeneration,
        };
        expect(await dispatchFixtureOperation(f.t, worker)).toMatchObject({
            kind: "waiting",
        });
        const lost = killNextRun(acquireDocument, during);
        const reported = vi.spyOn(console, "error").mockReturnValue();
        await elapse(0);
        expect(reported).toHaveBeenCalledWith(
            expect.stringContaining("acquireDocument"),
            lost,
        );
        reported.mockRestore();
        /** What the mission's worker observes at its next check. */
        return () => dispatchFixtureOperation(f.t, worker);
    };
    const reading = async () =>
        (
            await analyst.query(api.sourcesWorkspace.listSources, {
                runId: f.runId,
            })
        )?.find(({ sourceId }) => sourceId === f.sourceId)?.reading;
    return {
        ...f,
        analyst,
        resume,
        pauseAndResume,
        work,
        agentTurn,
        elapse,
        readUntilProcessDies,
        reading,
    };
}

/** Exa refuses the given number of reads, then returns the page. */
function exaAfter(failures: number, failure: () => Promise<Response>) {
    const exa = vi.fn(async (_url?: string, _init?: RequestInit) =>
        Response.json({ results: [{ id: "page", url, text, publishedDate }] }),
    );
    if (failures === Number.POSITIVE_INFINITY) exa.mockImplementation(failure);
    else for (let i = 0; i < failures; i++) exa.mockImplementationOnce(failure);
    vi.stubGlobal("fetch", exa);
    return exa;
}
const serviceUnavailable = async () => new Response(null, { status: 503 });

test.each([
    ["stays silent", "unknown", "publisher_unresponsive"],
    ["refuses", "response_received", "publisher_refused"],
] as const)("resuming research retries a failed Exa read when the publisher %s, without reading the publisher again", async (publisher, dispatchOutcome, errorCode) => {
    const f = await framedReading();
    const exa = exaAfter(2, serviceUnavailable);
    if (publisher === "stays silent") simulateSilentPublisher();
    else simulatePublisher(() => new Response(null, { status: 403 }));
    expect(await f.execute()).toEqual({
        kind: "unavailable",
        code: "capture_unavailable",
    });

    expect(await f.reading()).toBe("unavailable");

    const [result, ...others] = await f.pauseAndResume();

    expect(others).toEqual([]);
    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: url,
        contentHash,
    });
    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(exa).toHaveBeenCalledTimes(3);
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", dispatchOutcome, errorCode },
        { stepKey: "reading_exa_fallback", attempt: 1, httpStatus: 503 },
        { stepKey: "reading_exa_fallback", attempt: 2, httpStatus: 503 },
        {
            stepKey: "reading_exa_fallback",
            attempt: 3,
            status: "succeeded",
        },
    ]);
    const state = await f.t.run(async ({ db }) => ({
        captures: await db.query("sourceCaptures").collect(),
        preparation: await db.get(f.preparationId),
    }));
    expect(state.captures).toMatchObject([
        { status: "unavailable", failureCode: "http_503" },
        { status: "committed", contentHash },
    ]);
    expect(state.preparation?.sourcesMission).toMatchObject({
        acquisitions: 2,
        captureIds: [state.captures[1]?._id],
    });
    expect(await f.reading()).toBe("unknown");
});

test("a document read after one resume is reused after the next one", async () => {
    const f = await framedReading();
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();
    const [retried] = await f.pauseAndResume();
    assert(retried?.kind === "success", JSON.stringify(retried));

    expect(await f.pauseAndResume()).toEqual([]);

    expect(await f.read("agent-asks-again")).toEqual(retried);
    expect(exa).toHaveBeenCalledTimes(3);
    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(2);
});

test("a retry needs a remaining acquisition in the mission envelope", async () => {
    const f = await framedReading();
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();
    await f.t.run(async ({ db }) => {
        const preparation = await db.get(f.preparationId);
        assert(preparation?.sourcesMission);
        await db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                envelope: {
                    ...preparation.sourcesMission.envelope,
                    acquisitions: 1,
                },
            },
        });
    });

    expect(await f.pauseAndResume()).toEqual([]);
    expect(exa).toHaveBeenCalledTimes(2);
});

test("a SEC filing that must wait after the resume is read once its retry delay ends, before the agent continues", async () => {
    const f = await framedReading(seedSecFilingAcquisition);
    const retryAfterSeconds = 600;
    simulatePublisher(
        () =>
            new Response(null, {
                status: 503,
                headers: { "retry-after": String(retryAfterSeconds) },
            }),
    );
    const failedAt = Date.now();
    expect(await f.execute()).toEqual({
        kind: "unavailable",
        code: "source_read_unavailable",
    });
    simulatePublisher(page);
    await f.resume();
    const [result, ...others] = await f.work(
        failedAt + retryAfterSeconds * SECOND - Date.now(),
    );

    expect(others).toEqual([]);
    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        contentHash,
        document: { dateKind: "filing" },
    });
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "source_preparation", attempt: 1, httpStatus: 503 },
        { stepKey: "source_preparation", attempt: 2, status: "succeeded" },
    ]);
});

test.each([
    ["its mission has left", 900, 840],
    ["one reading may last", 600, 0],
])("a document that must wait longer than %s is not asked for again", async (_limit, retryAfterSeconds, pausedSeconds) => {
    const f = await framedReading(seedSecFilingAcquisition);
    simulatePublisher(
        () =>
            new Response(null, {
                status: 503,
                headers: { "retry-after": String(retryAfterSeconds) },
            }),
    );
    await f.execute();
    simulatePublisher(page);

    expect(await f.pauseAndResume(pausedSeconds * SECOND)).toEqual([]);

    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(1);
});

test("a failed reading stays failed until the analyst resumes research", async () => {
    const f = await framedReading();
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    const failure = { kind: "unavailable", code: "capture_unavailable" };
    expect(await f.execute()).toEqual(failure);

    expect(await f.read("same-mission")).toEqual(failure);

    expect(exa).toHaveBeenCalledTimes(2);
    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(1);
});

test("a failed reading is not retried without a resume, even once its retry delay has passed", async () => {
    const f = await framedReading(seedSecFilingAcquisition);
    simulatePublisher(
        () =>
            new Response(null, {
                status: 503,
                headers: { "retry-after": "600" },
            }),
    );
    const failure = await f.execute();
    expect(failure).toMatchObject({ kind: "unavailable" });
    simulatePublisher(page);
    const mission = await f.t.run(({ db }) => db.get(f.missionId));
    assert(mission);
    vi.setSystemTime(Date.now() + 600_000);
    expect(Date.now()).toBeLessThan(mission.deadlineAt);

    expect(await f.read("same-mission")).toEqual(failure);

    expect(await providerReceipts(f)).toHaveLength(1);
    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(1);
});

test("a reading requested but not started before the pause stays the agent's own request", async () => {
    const f = await framedReading();
    simulatePublisher(page);

    expect(await f.pauseAndResume()).toMatchObject([{ kind: "success" }]);

    const requests = await f.t.run(({ db }) =>
        db.query("agentOperationRequests").collect(),
    );
    expect(requests).toMatchObject([
        { _id: f.requestId, cause: "acquire-document" },
    ]);
});

test("a document still cooling down at the resume is read before the agent continues", async () => {
    const f = await framedReading();
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();

    await f.resume(PROVIDER_RECOVERY_COOLDOWN_MS - SECOND);

    expect(await f.agentTurn()).toEqual({
        kind: "blocked",
        code: "pending_operations",
    });
    expect(await f.work(SECOND)).toMatchObject([{ kind: "success" }]);
    expect(exa).toHaveBeenCalledTimes(3);
    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(2);
});

test("resuming research retries every document that failed", async () => {
    const f = await framedReading();
    const exa = exaAfter(4, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();
    const otherUrl = "https://example.org/annual-report";
    const other = await f.t.run(async ({ db }) => {
        const source = await db.get(f.sourceId);
        assert(source);
        const { _id, _creationTime, ...fields } = source;
        return db.insert("sources", { ...fields, canonicalUrl: otherUrl });
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 3,
            cause: "acquire-other",
            input: {
                kind: "acquire_document",
                reference: documentaryReference({
                    issuer: "source",
                    sourceId: other,
                }),
            },
        },
    );
    await dispatchSourcesOperation(f.t, { requestId, expectedGeneration: 3 });
    exa.mockImplementation(async (_url?: string, init?: RequestInit) => {
        const [read] = JSON.parse(String(init?.body)).urls;
        return Response.json({
            results: [{ id: read, url: read, text, publishedDate }],
        });
    });

    const outcomes = await f.pauseAndResume();

    expect(
        outcomes.map((outcome) =>
            outcome.kind === "success"
                ? JSON.parse(outcome.valueJson).canonicalUrl
                : outcome,
        ),
    ).toEqual([url, otherUrl]);
});

test("a retry left waiting by one resume is carried to the next one", async () => {
    const f = await framedReading();
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();
    await f.resume(0);

    expect(await f.pauseAndResume()).toMatchObject([{ kind: "success" }]);

    expect(exa).toHaveBeenCalledTimes(3);
    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(2);
});

test("a retry left waiting when the analyst cancels research is never read", async () => {
    const f = await framedReading();
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();
    await f.resume();

    await f.analyst.mutation(api.workflowControls.cancel, { runId: f.runId });
    await f.elapse(60 * SECOND);

    expect(exa).toHaveBeenCalledTimes(2);
    expect(
        await f.t.run(({ db }) =>
            db
                .query("agentOperationRequests")
                .filter((q) => q.eq(q.field("status"), "pending"))
                .collect(),
        ),
    ).toEqual([]);
});

const connectionLost = async () => {
    throw new TypeError("Connection lost");
};

test.each([
    ["refuses the service", serviceUnavailable],
    ["loses the connection", connectionLost],
])("a document is never read more than three times when Exa %s", async (_case, failure) => {
    const f = await framedReading();
    const exa = exaAfter(Number.POSITIVE_INFINITY, failure);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();
    for (let resume = 0; resume < 3; resume++) await f.pauseAndResume();

    expect(exa).toHaveBeenCalledTimes(3);
    expect(await f.pauseAndResume()).toEqual([]);
    expect(await f.read("agent-asks-again")).toMatchObject({
        kind: "unavailable",
    });
});

test.each([
    {
        reader: "the publisher",
        seed: undefined,
        receipts: [
            { stepKey: "reading_direct", attempt: 1, status: "failed" },
            { stepKey: "reading_direct", attempt: 2, status: "succeeded" },
        ],
    },
    {
        reader: "the SEC",
        seed: seedSecFilingAcquisition,
        receipts: [
            { stepKey: "source_preparation", attempt: 1, status: "failed" },
            { stepKey: "source_preparation", attempt: 2, status: "succeeded" },
        ],
    },
])("resuming research retries a read cut while $reader was answering", async ({
    seed,
    receipts,
}) => {
    const f = await framedReading(seed);
    simulatePublisher(connectionLost);
    expect(await f.execute()).toMatchObject({ kind: "unavailable" });
    expect(await providerReceipts(f)).toMatchObject([
        { status: "failed", dispatchOutcome: "unknown" },
    ]);
    simulatePublisher(page);

    expect(await f.pauseAndResume()).toMatchObject([{ kind: "success" }]);

    expect(await providerReceipts(f)).toMatchObject(receipts);
});

/** Publisher refuses; the reading process dies while Exa answers its first call. */
async function loseReadingDuringExa(
    f: Awaited<ReturnType<typeof framedReading>>,
) {
    const exa = exaAfter(0, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    const check = await f.readUntilProcessDies((die) =>
        exa.mockImplementationOnce(die),
    );
    return { ...f, exa, check };
}
const readingLostDuringExa = async () =>
    loseReadingDuringExa(await framedReading());
const lostReading = {
    kind: "unavailable",
    code: "operation_outcome_unknown",
};

test("a reading whose process dies is read again before the agent continues, once its call has ended", async () => {
    const f = await readingLostDuringExa();

    expect(await f.check()).toEqual(lostReading);
    expect(await f.agentTurn()).toEqual({
        kind: "blocked",
        code: "pending_operations",
    });
    expect(await f.work(IO_PROVIDER_LEASE_MS.exaContents)).toMatchObject([
        { kind: "success" },
    ]);

    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    const receipts = await providerReceipts(f);
    expect(receipts).toMatchObject([
        { stepKey: "reading_direct", attempt: 1 },
        { stepKey: "reading_exa_fallback", attempt: 1, status: "started" },
        { stepKey: "reading_exa_fallback", attempt: 2, status: "succeeded" },
    ]);
    expect(receipts[2]?.createdAt).toBeGreaterThanOrEqual(
        receipts[1]?.leaseExpiresAt ?? Number.POSITIVE_INFINITY,
    );
    const captures = await f.t.run(({ db }) =>
        db.query("sourceCaptures").collect(),
    );
    expect(captures).toMatchObject([
        { status: "unavailable", failureCode: "attempt_outcome_unknown" },
        { status: "committed" },
    ]);
    expect(await f.read("agent-asks-again")).toMatchObject({
        kind: "success",
    });
});

test("a reading whose process dies before any call is read again at once", async () => {
    const f = await framedReading();
    simulatePublisher(page);
    const check = await f.readUntilProcessDies();

    expect(await check()).toEqual(lostReading);
    expect(await f.work()).toMatchObject([{ kind: "success" }]);
});

test("a reading lost twice waits for the analyst to resume research", async () => {
    const f = await readingLostDuringExa();
    await f.check();
    await f.elapse(IO_PROVIDER_LEASE_MS.exaContents);
    const check = await f.readUntilProcessDies((die) =>
        f.exa.mockImplementationOnce(die),
    );
    expect(await check()).toEqual(lostReading);

    await f.elapse(IO_PROVIDER_LEASE_MS.exaContents);
    expect(await f.work()).toEqual([]);

    expect(await f.pauseAndResume()).toMatchObject([{ kind: "success" }]);
    expect(f.exa).toHaveBeenCalledTimes(3);
});

test("the analyst can pause research although the process reading a document died", async () => {
    const f = await readingLostDuringExa();

    expect(
        await f.pauseAndResume(IO_PROVIDER_LEASE_MS.exaContents, f.check),
    ).toMatchObject([{ kind: "success" }]);
    expect(f.exa).toHaveBeenCalledTimes(2);
});

test("a resume before a lost call has ended still reads the document afterwards", async () => {
    const f = await readingLostDuringExa();
    await f.resume(0, f.check);

    expect(await f.work(IO_PROVIDER_LEASE_MS.exaContents)).toMatchObject([
        { kind: "success" },
    ]);
    expect(f.exa).toHaveBeenCalledTimes(2);
});

test("a search whose process dies stops holding the mission and is not repeated", async () => {
    const f = await framedReading();
    simulatePublisher(page);
    await f.work();
    const scope = { expectedGeneration: 3 };
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            ...scope,
            cause: "search",
            input: {
                kind: "discover_sources_for_need",
                needId: "common-context",
                query: "Workflow evidence",
            },
        },
    );
    await dispatchFixtureOperation(f.t, { requestId, ...scope });
    vi.spyOn(
        registeredHandler(runSourcesOperation),
        "_handler",
    ).mockRejectedValueOnce(new Error("Process died"));
    const reported = vi.spyOn(console, "error").mockReturnValue();
    await f.elapse(0);
    expect(reported).toHaveBeenCalledTimes(1);

    expect(
        await dispatchFixtureOperation(f.t, { requestId, ...scope }),
    ).toEqual({ kind: "unavailable", code: "operation_outcome_unknown" });

    expect(await f.work()).toEqual([]);
    expect(await f.pauseAndResume()).toEqual([]);
});

test("a reading still under way keeps the mission waiting", async () => {
    const f = await framedReading();
    let answer = (_response: Response) => {};
    simulatePublisher(
        () =>
            new Promise((resolve) => {
                answer = resolve;
            }),
    );
    const worker = { requestId: f.requestId, expectedGeneration: 3 };
    await dispatchFixtureOperation(f.t, worker);
    await vi.advanceTimersByTimeAsync(0);

    expect(await dispatchFixtureOperation(f.t, worker)).toMatchObject({
        kind: "waiting",
    });

    await vi.waitFor(() =>
        expect(requestPinnedPublicSource).toHaveBeenCalled(),
    );
    expect(
        await f.t.mutation(internal.sourceCaptures.reserveUpload, {
            preparationId: f.preparationId,
            sourceId: f.sourceId,
            operationRequestId: f.requestId,
        }),
    ).toMatchObject({
        capture: { status: "reserved" },
        shouldExecute: false,
    });
    answer(page());
    await f.t.finishInProgressScheduledFunctions();
    expect(await dispatchFixtureOperation(f.t, worker)).toMatchObject({
        kind: "success",
    });
});

test("a source the analyst rejected during the pause is not read again", async () => {
    const f = await framedReading();
    exaAfter(2, serviceUnavailable);
    simulatePublisher(() => new Response(null, { status: 403 }));
    await f.execute();

    expect(
        await f.pauseAndResume(undefined, () =>
            rejectFixtureSource(f, "reject-while-paused"),
        ),
    ).toEqual([]);
});

/** A dossier whose agent read a page and may follow the link it shows. */
async function pageShowingLink(linked = "https://example.org/annex") {
    const f = await framedReading();
    simulatePublisher(
        () =>
            new Response(`<p>${text}</p><a href="${linked}">Annex</a>`, {
                headers: { "content-type": "text/html" },
            }),
    );
    const [first] = await f.work();
    assert(first?.kind === "success", JSON.stringify(first));
    const request = async (
        cause: string,
        input: FunctionArgs<
            typeof internal.execution.operations.enqueue
        >["input"],
    ) => {
        const scope = { expectedGeneration: 3 };
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            { missionId: f.missionId, ...scope, cause, input },
        );
        return { requestId, ...scope };
    };
    const context = await dispatchSourcesOperation(
        f.t,
        await request("read-page", {
            kind: "read_in_context",
            reference: JSON.parse(first.valueJson).readingReference,
        }),
    );
    assert(context.kind === "success", JSON.stringify(context));
    const [link] = JSON.parse(context.valueJson).observedDestinations;
    const requestLink = (cause: string) =>
        request(cause, {
            kind: "acquire_document",
            reference: link.acquisitionReference,
        });
    return { ...f, linked, requestLink };
}

test("resuming research reads a failed link again after the reading that showed it expires", async () => {
    const f = await pageShowingLink();
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher((target) =>
        target === f.linked ? new Response(null, { status: 403 }) : page(),
    );
    expect(
        await dispatchSourcesOperation(f.t, await f.requestLink("read-link")),
    ).toMatchObject({ kind: "unavailable" });
    exa.mockImplementation(async () =>
        Response.json({
            results: [{ id: "annex", url: f.linked, text, publishedDate }],
        }),
    );

    const [result, ...others] = await f.pauseAndResume();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: f.linked,
    });
    expect(others).toEqual([]);
});

test("resuming research retries the known filing document that a copy link was read as", async () => {
    const filing = "/1373715/000137371526000001/annex.htm";
    const known = `https://investors.example.com${filing}`;
    const f = await pageShowingLink(`https://mirror.example.com${filing}`);
    await f.t.run(({ db }) =>
        db.insert("sources", {
            dateEvidence: [],
            runId: f.runId,
            canonicalUrl: known,
            title: "Annex",
            origin: "exa",
            category: "search_result",
            createdAt: 2,
        }),
    );
    const exa = exaAfter(2, serviceUnavailable);
    simulatePublisher((target) =>
        target === known ? new Response(null, { status: 403 }) : page(),
    );
    expect(
        await dispatchSourcesOperation(f.t, await f.requestLink("read-link")),
    ).toMatchObject({ kind: "unavailable" });
    exa.mockImplementation(async () =>
        Response.json({
            results: [{ id: "annex", url: known, text, publishedDate }],
        }),
    );

    const [result, ...others] = await f.pauseAndResume();

    assert(result?.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: known,
    });
    expect(others).toEqual([]);
});

test("a link lost before its page was reached does not keep its mission from resuming", async () => {
    const f = await pageShowingLink();
    await f.requestLink("read-link");
    const check = await f.readUntilProcessDies();
    expect(await check()).toEqual(lostReading);

    expect(await f.pauseAndResume()).toEqual([]);
});

test("an agent asking again for a link whose reading was lost gets the document the system read", async () => {
    const f = await pageShowingLink();
    const exa = exaAfter(0, serviceUnavailable);
    exa.mockImplementation(async () =>
        Response.json({
            results: [{ id: "annex", url: f.linked, text, publishedDate }],
        }),
    );
    simulatePublisher((target) =>
        target === f.linked ? new Response(null, { status: 403 }) : page(),
    );
    await f.requestLink("read-link");
    const check = await f.readUntilProcessDies((die) =>
        exa.mockImplementationOnce(die),
    );
    await check();
    const [read] = await f.work(IO_PROVIDER_LEASE_MS.exaContents);
    assert(read?.kind === "success", JSON.stringify(read));

    expect(
        await dispatchSourcesOperation(
            f.t,
            await f.requestLink("agent-asks-again"),
        ),
    ).toEqual(read);
    expect(exa).toHaveBeenCalledTimes(2);
});

test.each([
    {
        given: "a resume inside its cooldown",
        arrange: async (f: Awaited<ReturnType<typeof framedReading>>) => {
            const exa = exaAfter(2, serviceUnavailable);
            simulatePublisher(() => new Response(null, { status: 403 }));
            await f.execute();
            await f.resume(0);
            return exa;
        },
        wait: PROVIDER_RECOVERY_COOLDOWN_MS,
        reads: 3,
    },
    {
        given: "its reading process died",
        arrange: async (f: Awaited<ReturnType<typeof framedReading>>) => {
            await f.resume(0);
            return (await loseReadingDuringExa(f)).exa;
        },
        wait: IO_PROVIDER_LEASE_MS.exaContents,
        reads: 2,
    },
])("the agent only continues with its last document read once $given", async ({
    arrange,
    wait,
    reads,
}) => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await framedReading();
    await installModel(f.t, { model: "z-ai/glm-5.3-flash" }, "sources");
    const exa = await arrange(f);
    const prompts: string[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        const target = input instanceof Request ? input.url : String(input);
        if (!target.startsWith("https://openrouter.ai/")) return exa();
        prompts.push(String(init?.body));
        return Promise.resolve(new Response(null, { status: 401 }));
    });
    const scope = { missionId: f.missionId, expectedGeneration: 5 };
    /** Runs the mission's worker once; the reading it schedules, which frozen timers withhold, is delivered to it. */
    const runWorkerSlice = async (writer: string) => {
        await f.t.mutation(internal.execution.piStore.claim, {
            ...scope,
            writer,
        });
        await f.t.run(({ db }) =>
            db.patch(f.missionId, { piActiveWriter: writer }),
        );
        await f.t
            .action((ctx) =>
                runPiMission(
                    {
                        ...ctx,
                        runAction: async (reference, ...args) => {
                            const outcome = await ctx.runAction(
                                reference,
                                ...args,
                            );
                            const request = await f.t.query(
                                internal.execution.piControlReads.nextOperation,
                                scope,
                            );
                            if (
                                request?.scheduledExecution?.phase === "queued"
                            ) {
                                const reading = f.t.action(
                                    internal.sourceCaptureActions
                                        .acquireDocument,
                                    {
                                        requestId: request._id,
                                        expectedGeneration:
                                            scope.expectedGeneration,
                                        epoch: request.scheduledExecution.epoch,
                                    },
                                );
                                await vi.advanceTimersByTimeAsync(wait);
                                await reading;
                            }
                            return outcome;
                        },
                    },
                    scope,
                    writer,
                    nodeActionGenerationDeadline(Date.now()),
                ),
            )
            .catch(() => undefined);
    };
    // A reading that waits longer than a slice leaves the agent to the next one.
    for (let slice = 0; slice < 2 && !prompts.length; slice++)
        await runWorkerSlice(`mission-worker-${slice}`);

    expect(exa).toHaveBeenCalledTimes(reads);
    expect(prompts).toHaveLength(1);
    const capture = await f.t.run(({ db }) =>
        db
            .query("sourceCaptures")
            .filter((q) => q.eq(q.field("status"), "committed"))
            .unique(),
    );
    assert(capture);
    expect(prompts[0]).toContain("capture_available");
    expect(prompts[0]).toContain(capture._id);
});

test("a retried publisher that refuses still leaves the page readable through Exa", async () => {
    const f = await framedReading();
    const exa = exaAfter(0, serviceUnavailable);
    simulatePublisher(connectionLost);
    await f.execute();
    simulatePublisher(() => new Response(null, { status: 403 }));

    expect(await f.pauseAndResume()).toMatchObject([{ kind: "success" }]);

    expect(exa).toHaveBeenCalledTimes(1);
});

test("resuming research never repeats a refused paid read", async () => {
    const f = await framedReading();
    const exa = exaAfter(1, async () => new Response(null, { status: 401 }));
    simulatePublisher(() => new Response(null, { status: 403 }));
    const first = await f.execute();
    expect(first).toMatchObject({ kind: "unavailable" });

    expect(await f.pauseAndResume()).toEqual([]);

    expect(await f.read("agent-asks-again")).toEqual(first);
    expect(exa).toHaveBeenCalledTimes(1);
    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect(preparation?.sourcesMission?.acquisitions).toBe(1);
});

test.each([
    ["Exa", ["reading_direct"], ["reading_direct", "reading_exa_fallback"]],
    ["the publisher", [], ["reading_direct"]],
] as const)("resuming research reads a document that stopped before %s was called", async (stopped, before, after) => {
    const f = await framedReading();
    const exa = exaAfter(0, serviceUnavailable);
    const hold = () =>
        f.t.run(({ db }) =>
            db.insert("piPublication", { key: "workers", held: true }),
        );
    if (stopped === "the publisher") {
        simulatePublisher(page);
        // The mission reserves the reading, then the operator holds publication.
        await hold();
    } else
        simulatePublisher(async () => {
            await hold();
            return new Response(null, { status: 403 });
        });
    expect(await f.execute()).toEqual({
        kind: "unavailable",
        code: "provider_publication_held",
    });
    const steps = async () =>
        (await providerReceipts(f)).map(({ stepKey }) => stepKey);
    expect(await steps()).toEqual(before);
    await f.t.run(async ({ db }) => {
        const held = await db.query("piPublication").unique();
        if (held) await db.delete(held._id);
    });

    expect(await f.pauseAndResume()).toMatchObject([{ kind: "success" }]);

    expect(await steps()).toEqual(after);
    expect(exa).toHaveBeenCalledTimes(stopped === "Exa" ? 1 : 0);
});

test("resuming research continues with Exa after a cut publisher read without reading the publisher again", async () => {
    const f = await framedReading();
    const exa = exaAfter(0, serviceUnavailable);
    const cutText = `The issuer said demand remained steady across its main markets and that its order book was healthy at the end of the quarter`;
    const hold = () =>
        f.t.run(({ db }) =>
            db.insert("piPublication", { key: "workers", held: true }),
        );
    simulatePublisher(async () => {
        await hold();
        return new Response(`<p>${cutText}</p>`, {
            headers: { "content-type": "text/html" },
        });
    });
    expect(await f.execute()).toEqual({
        kind: "unavailable",
        code: "provider_publication_held",
    });
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "succeeded", textCut: true },
    ]);
    await f.t.run(async ({ db }) => {
        const held = await db.query("piPublication").unique();
        if (held) await db.delete(held._id);
    });

    const [result, ...others] = await f.pauseAndResume();

    expect(others).toEqual([]);
    assert(result?.kind === "success", JSON.stringify(result));
    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(exa).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "succeeded" },
        { stepKey: "reading_exa_fallback", status: "succeeded" },
    ]);
});

test("a process that dies while asking for the date leaves the document saved and never asks again", async () => {
    const f = await framedReading();
    const exa = exaAfter(0, serviceUnavailable);
    simulatePublisher(
        () =>
            new Response(`<p>${text}</p>`, {
                headers: { "content-type": "text/html" },
            }),
    );
    const check = await f.readUntilProcessDies((die) =>
        exa.mockImplementationOnce(die),
    );
    await check();

    await f.work(IO_PROVIDER_LEASE_MS.exaContents);
    await f.pauseAndResume(IO_PROVIDER_LEASE_MS.exaContents);

    expect(await f.reading()).toBe("full");
    const saved = await f.t.run(async ({ db }) => ({
        captures: await db.query("sourceCaptures").collect(),
        preparation: await db.get(f.preparationId),
    }));
    expect(saved.captures).toMatchObject([
        { status: "committed", contentHash },
    ]);
    expect(saved.preparation?.sourcesMission).toMatchObject({
        acquisitions: 1,
        captureIds: [saved.captures[0]?._id],
    });
    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(exa).toHaveBeenCalledTimes(1);
    expect(
        (await providerReceipts(f)).map(({ stepKey }) => stepKey),
    ).toStrictEqual(["reading_direct", "reading_publication_date"]);
});

test("an analyst who cancels research while the date is asked for keeps the saved document, undated", async () => {
    const f = await framedReading();
    const exa = exaAfter(0, serviceUnavailable);
    exa.mockImplementationOnce(async () => {
        await f.analyst.mutation(api.workflowControls.cancel, {
            runId: f.runId,
        });
        return Response.json({
            results: [{ id: "page", url, text, publishedDate }],
        });
    });
    simulatePublisher(
        () =>
            new Response(`<p>${text}</p>`, {
                headers: { "content-type": "text/html" },
            }),
    );

    await f.execute();

    expect(exa).toHaveBeenCalledTimes(1);
    const saved = await f.t.run(async ({ db }) => ({
        captures: await db.query("sourceCaptures").collect(),
        source: await db.get(f.sourceId),
    }));
    expect(saved.captures).toMatchObject([
        { status: "committed", contentHash },
    ]);
    expect(saved.source?.dateEvidence).toEqual([]);
});

test("a SEC filing without a publication date asks Exa for none", async () => {
    const f = await framedReading(seedSecFilingAcquisition);
    const exa = exaAfter(0, serviceUnavailable);
    simulatePublisher(
        () =>
            new Response(`<p>${text}</p>`, {
                headers: { "content-type": "text/html" },
            }),
    );

    expect(await f.execute()).toMatchObject({ kind: "success" });

    expect(exa).not.toHaveBeenCalled();
    expect(
        (await providerReceipts(f)).map(({ stepKey }) => stepKey),
    ).not.toContain("reading_publication_date");
});

/** The publisher refuses and Firecrawl is the next reader before Exa. */
async function firecrawlReading(
    publisher = () => new Response(null, { status: 403 }),
) {
    const f = await framedReading();
    vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
    await enableFirecrawl(f);
    simulatePublisher(publisher);
    const exa = exaAfter(0, serviceUnavailable);
    return { ...f, exa };
}

const firecrawlArticle = "Firecrawl read the whole article.";
const firecrawlSucceeds = () =>
    firecrawlMock.scrape.mockResolvedValue({
        rawHtml: `<meta property="article:published_time" content="${publishedDate}"><p>${firecrawlArticle}</p>`,
        metadata: { statusCode: 200, contentType: "text/html", url },
    });

/** The publisher's text, cut off before the article ends. */
const cutPublisherPage = () =>
    new Response(
        `<meta property="article:published_time" content="${publishedDate}"><article><p>${"The issuer said demand remained steady. ".repeat(12)}</p><p>Management repeated its earlier guidance and declined to comment</p></article>`,
        { headers: { "content-type": "text/html" } },
    );

async function savedDocument(f: Awaited<ReturnType<typeof framedReading>>) {
    return f.t.run(async ({ db, storage }) => {
        const captures = await db
            .query("sourceCaptures")
            .filter((q) => q.eq(q.field("status"), "committed"))
            .collect();
        assert(captures.length === 1 && captures[0]?.storageId);
        return (await storage.get(captures[0].storageId))?.text();
    });
}

test.each([
    ["a refused publisher", undefined],
    ["a cut publisher text", cutPublisherPage],
] as const)("a process that dies during Firecrawl after %s is followed by Exa, not Firecrawl", async (_label, publisher) => {
    const f = await firecrawlReading(publisher);
    const check = await f.readUntilProcessDies((die) =>
        firecrawlMock.scrape.mockImplementationOnce(die),
    );
    expect(await check()).toEqual(lostReading);

    expect(await f.work(IO_PROVIDER_LEASE_MS.exaContents)).toMatchObject([
        { kind: "success" },
    ]);

    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(f.exa).toHaveBeenCalledTimes(1);
    expect(await savedDocument(f)).toBe(text);
});

test("resuming research after Firecrawl and Exa failed repeats Exa alone", async () => {
    const f = await firecrawlReading();
    f.exa
        .mockImplementationOnce(serviceUnavailable)
        .mockImplementationOnce(serviceUnavailable);
    firecrawlMock.scrape.mockRejectedValue(
        new firecrawlMock.SdkError("unavailable", 500),
    );
    expect(await f.execute()).toMatchObject({ kind: "unavailable" });

    expect(await f.pauseAndResume()).toMatchObject([{ kind: "success" }]);

    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(f.exa).toHaveBeenCalledTimes(3);
    expect(await savedDocument(f)).toBe(text);
});

test("an uncut Firecrawl read is never repeated after a resume", async () => {
    const f = await firecrawlReading();
    firecrawlSucceeds();
    const first = await f.execute();
    assert(first?.kind === "success", JSON.stringify(first));

    expect(await f.pauseAndResume()).toEqual([]);
    expect(await f.read("agent-asks-again")).toEqual(first);

    expect(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
    expect(firecrawlMock.scrape).toHaveBeenCalledTimes(1);
    expect(f.exa).not.toHaveBeenCalled();
    expect(await savedDocument(f)).toBe(firecrawlArticle);
});
