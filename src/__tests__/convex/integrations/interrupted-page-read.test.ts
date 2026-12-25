import "@/__tests__/setup/firecrawl";
import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { recordResult } from "@convex/execution/operations";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { acquireDocument } from "@convex/sourceCaptureActions";
import {
    acquiredDocumentaryCapture,
    attachStorage,
} from "@convex/sourceCaptures";
import { retainCapture } from "@convex/sourcesMission";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    enableFirecrawl,
    firecrawlKey,
    firecrawlMock,
} from "@/__tests__/setup/firecrawl";
import { enqueueLookup } from "@/__tests__/setup/framing-lookup";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import {
    killNextRun,
    registeredHandler,
} from "@/__tests__/setup/process-death";
import { elapse, freezeScheduledWork } from "@/__tests__/setup/scheduled-work";
import { seedSourcesAcquisition } from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const url = "https://example.org/issuer-page";
const page = () =>
    new Response(
        '<meta property="article:published_time" content="2026-11-17"><p>The issuer disclosed the policy.</p>',
        { headers: { "content-type": "text/html" } },
    );

restoreTestGlobalsAfterEach();
afterEach(() => vi.restoreAllMocks());

const steps = ["publisher", "firecrawl", "exa"] as const;
type Step = (typeof steps)[number];
const lost = { kind: "unavailable", code: "operation_outcome_unknown" };
const cutPage = () =>
    new Response(
        `<meta property="article:published_time" content="2026-11-17"><article><p>${"The issuer said demand remained steady. ".repeat(12)}</p><p>Management repeated its earlier guidance and declined to comment</p></article>`,
        { headers: { "content-type": "text/html" } },
    );

/** A framing read of one page. The publisher refuses it unless it is the reader under test. */
async function framingRead(
    step: Step,
    published: () => Response = step === "publisher"
        ? page
        : () => new Response(null, { status: 403 }),
) {
    freezeScheduledWork();
    vi.spyOn(console, "error").mockReturnValue();
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                {
                    id: url,
                    url,
                    text: "The issuer disclosed the policy.",
                    publishedDate: "2026-11-17",
                },
            ],
        }),
    );
    vi.stubGlobal("fetch", exa);
    const f = await enqueueLookup(url, 3);
    if (step === "firecrawl") {
        vi.stubEnv("FIRECRAWL_API_KEY", firecrawlKey);
        await enableFirecrawl(f);
    }
    let die: (() => never) | undefined;
    const publisher = vi.fn(published);
    simulatePublisher(publisher);
    const ask = async (
        missionId: Id<"agentMissions">,
        expectedGeneration: number,
    ) => {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId,
                expectedGeneration,
                cause: "read",
                input: { kind: "acquire_document", reference: url },
            },
        );
        const args = { requestId, expectedGeneration };
        return () => dispatchFixtureOperation(f.t, args);
    };
    const check = await ask(f.missionId, 1);
    await check();
    const calls = () => ({
        publisher: publisher.mock.calls.length,
        firecrawl: firecrawlMock.scrape.mock.calls.length,
        exa: exa.mock.calls.length,
    });
    /** Runs the scheduled reading, whose process dies during the given reader. */
    const loseDuring = async (reader: Step) => {
        killNextRun(acquireDocument, (kill) => {
            die = kill;
            if (reader === "publisher")
                publisher.mockImplementationOnce(() => die?.() as never);
            if (reader === "firecrawl")
                firecrawlMock.scrape.mockImplementationOnce(kill);
            if (reader === "exa") exa.mockImplementationOnce(kill);
        });
        await elapse(f.t, 0);
    };
    const loseAt = async (target: unknown) => {
        killNextRun(acquireDocument, (kill) => {
            vi.spyOn(
                registeredHandler(target),
                "_handler",
            ).mockImplementationOnce(async () => kill());
        });
        await elapse(f.t, 0);
    };
    /** The mission's worker observes the lost run, then the result of whatever follows it. */
    const settle = async () => {
        await check();
        await elapse(f.t, 0);
        return check();
    };
    /** The analyst stops this answer and asks for the page in a new message. */
    const askInNewMessage = async () => {
        const old = await f.t.run(({ db }) => db.get(f.missionId));
        assert(old?.conversationTurnId);
        await f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: old.conversationTurnId,
        });
        await f.client.mutation(api.execution.conversations.submit, {
            runId: f.runId,
            requestKey: "retry",
            text: `Read ${url} again`,
            delivery: "queue",
        });
        const active = await f.t.mutation(
            internal.execution.conversations.startTurn,
            {
                runId: f.runId,
                definitionId: "workbench_v1",
                scope: { kind: "workbench_v1" },
                simulation: false,
            },
        );
        assert(active);
        const mission = await f.t.run(({ db }) => db.get(active.missionId));
        assert(mission);
        const again = await ask(mission._id, mission.generation);
        await again();
        await elapse(f.t, 0);
        return again();
    };
    return { ...f, calls, loseDuring, loseAt, settle, askInNewMessage };
}

test.each([
    ["publisher", { publisher: 1, firecrawl: 0, exa: 1 }],
    ["firecrawl", { publisher: 1, firecrawl: 1, exa: 1 }],
] as const)("framing: a read lost during %s continues with the next reader", async (step, expected) => {
    const f = await framingRead(step);
    await f.loseDuring(step);

    expect(await f.settle()).toMatchObject({ kind: "success" });
    expect(f.calls()).toEqual(expected);
});

test("framing: a read lost after a cut publisher text continues with the next reader", async () => {
    const f = await framingRead("firecrawl", cutPage);
    await f.loseDuring("firecrawl");

    expect(await f.settle()).toMatchObject({ kind: "success" });
    expect(f.calls()).toEqual({ publisher: 1, firecrawl: 1, exa: 1 });
});

test("framing: a read lost during the last reader ends unavailable without repeating a call", async () => {
    const f = await framingRead("exa");
    await f.loseDuring("exa");

    expect(await f.settle()).toMatchObject({ kind: "unavailable" });
    expect(f.calls()).toEqual({ publisher: 1, firecrawl: 0, exa: 1 });
});

test("framing: a second lost run ends the request", async () => {
    const f = await framingRead("firecrawl");
    await f.loseDuring("firecrawl");
    // The successor run is queued by the first check and dies in turn.
    killNextRun(acquireDocument);
    await f.settle();

    expect(await f.settle()).toEqual(lost);
    expect(f.calls().exa).toBe(0);
});

test("framing: a document saved by a lost run is returned", async () => {
    const f = await framingRead("publisher");
    await f.loseAt(recordResult);

    expect(await f.settle()).toMatchObject({ kind: "success" });
    expect(f.calls()).toEqual({ publisher: 1, firecrawl: 0, exa: 0 });
});

test("framing: a text obtained but not saved by a lost run is reported, and a new message reads it", async () => {
    const f = await framingRead("publisher");
    await f.loseAt(attachStorage);

    expect(await f.settle()).toEqual(lost);
    expect(f.calls().publisher).toBe(1);
    expect(await f.askInNewMessage()).toMatchObject({ kind: "success" });
});

test.each(
    steps,
)("framing: a new analyst message can read a page whose read was lost during %s", async (step) => {
    const f = await framingRead(step);
    await f.loseDuring(step);

    expect(await f.askInNewMessage()).toMatchObject({ kind: "success" });
});

test("framing: a page whose lost read nobody checked can be read once the mission deadline has passed", async () => {
    const f = await framingRead("publisher");
    await f.loseDuring("publisher");
    await elapse(f.t, 16 * 60_000);

    expect(await f.askInNewMessage()).toMatchObject({ kind: "success" });
});

test.each([
    "before attaching",
    "after attaching",
] as const)("Sources: a process lost %s the saved document still yields it", async (moment) => {
    freezeScheduledWork();
    vi.spyOn(console, "error").mockReturnValue();
    const f = await seedSourcesAcquisition({ canonicalUrl: url });
    simulatePublisher(page);
    const worker = { requestId: f.requestId, expectedGeneration: 3 };
    await dispatchFixtureOperation(f.t, worker);
    const target =
        moment === "before attaching"
            ? retainCapture
            : acquiredDocumentaryCapture;
    killNextRun(acquireDocument, (kill) => {
        vi.spyOn(registeredHandler(target), "_handler").mockImplementationOnce(
            async () => kill(),
        );
    });
    await elapse(f.t, 0);
    await dispatchFixtureOperation(f.t, worker);
    await elapse(f.t, 0);
    const outcome = await dispatchFixtureOperation(f.t, worker);

    const preparation = await f.t.run(({ db }) => db.get(f.preparationId));
    expect.soft(preparation?.sourcesMission?.captureIds).toHaveLength(1);
    expect.soft(preparation?.sourcesMission?.acquisitions).toBe(1);
    expect.soft(outcome).toMatchObject({ kind: "success" });
    expect.soft(requestPinnedPublicSource).toHaveBeenCalledTimes(1);
});
