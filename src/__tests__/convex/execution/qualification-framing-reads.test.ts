import "@/__tests__/setup/public-dns";
import { internal } from "@convex/_generated/api";
import { readQualificationUsage } from "@convex/qualificationUsage";
import { assert, expect, test, vi } from "vitest";
import rateLimiterTest from "@/__tests__/convex/integrations/rate-limiter-test-register.js";
import {
    secFiling,
    simulatePublisher,
    simulateSec,
    simulateSilentPublisher,
} from "@/__tests__/setup/framing-publisher";
import {
    dispatchFixtureOperation,
    recordFixtureAttempt,
} from "@/__tests__/setup/pi-mission";
import { liveQualificationFixture } from "@/__tests__/setup/qualification-live-fixture";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

vi.mock("@convex/sourceActions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@convex/sourceActions")>()),
    requestPinnedPublicSource: vi.fn(),
}));
restoreTestGlobalsAfterEach();

/** Admits one paid lot whose first dossier may acquire the document named in the analyst's message. */
async function readingLot(url: string, acquisitions: 1 | 2 = 1) {
    const f = await liveQualificationFixture(
        23,
        false,
        "known_final_v1",
        undefined,
        3,
        acquisitions,
        url,
    );
    rateLimiterTest.register(f.t);
    const mission = f.missions.get(f.runId);
    const turnId = mission?.conversationTurnId;
    assert(mission && turnId);
    const [message] = await f.t.run((ctx) =>
        ctx.db
            .query("agentMessageDeliveries")
            .withIndex("by_turn", (q) => q.eq("turnId", turnId))
            .collect(),
    );
    assert(message);
    const read = async () => {
        const requestId = await f.t.mutation(
            internal.execution.operations.enqueue,
            {
                missionId: mission._id,
                expectedGeneration: 1,
                cause: "read the supplied document",
                input: {
                    kind: "read_public_context",
                    messageId: message._id,
                    target: { kind: "supplied", url },
                },
            },
        );
        const outcome = await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        });
        const receipts = await f.t.run((ctx) =>
            ctx.db
                .query("providerCalls")
                .withIndex("by_run", (q) => q.eq("runId", f.runId))
                .collect(),
        );
        return { requestId, outcome, receipts };
    };
    const usage = () =>
        Promise.all(
            [f.runId, undefined].map((runId) =>
                f.t.run((ctx) =>
                    readQualificationUsage(ctx, f.contextId, runId),
                ),
            ),
        );
    return { ...f, read, usage };
}

test("an interrupted free publisher read keeps qualification accounting resolved", async () => {
    const f = await readingLot("https://news.example.com/quarterly-results");
    simulatePublisher(() => {
        throw new Error("Connection reset");
    });
    const { outcome, receipts } = await f.read();
    expect(outcome).toEqual({
        kind: "unavailable",
        code: "framing_provider_failed",
    });
    expect(receipts).toMatchObject([
        {
            service: "url_metadata",
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: "unknown",
            qualificationReservationUsd: 0,
        },
    ]);
    for (const row of await f.usage())
        expect(row).toMatchObject({
            usage: { acquisition: 1, costUsd: 0 },
            pending: 0,
            unknown: 0,
        });
    const next = await f.attempt(0);
    expect((await recordFixtureAttempt(f.t, next)).shouldExecute).toBe(true);
    await recordFixtureAttempt(f.t, {
        ...next,
        status: "succeeded",
        reportedCost: 0,
        dispatchOutcome: "response_received",
    });
    await f.t.mutation(internal.qualificationCampaigns.beginCleanup, {
        lotId: f.lotId,
    });
    await f.t.mutation(internal.runWorkspace.closeBrowserTestContext, {
        slotKey: "analyst-4",
        contextKey: "native-workbench",
    });
    expect(
        await f.t.mutation(internal.qualificationCampaigns.reconcile, {
            lotId: f.lotId,
            cleanupCompleted: true,
        }),
    ).toMatchObject({
        reconciled: true,
        usage: { model: 1, acquisition: 1, costUsd: 0 },
    });
});

test("a publisher timeout followed by Exa charges only the Exa read", async () => {
    const url = "https://news.example.com/quarterly-results";
    const f = await readingLot(url, 2);
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.stubGlobal("fetch", async () =>
        Response.json({
            results: [{ id: "results", url, text: "Revenue increased." }],
            costDollars: { total: 0.001 },
        }),
    );
    simulateSilentPublisher();
    const { outcome, receipts } = await f.read();
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: "success" });
    expect(receipts).toMatchObject([
        {
            stepKey: "reading_direct",
            dispatchOutcome: "unknown",
            errorCode: "publisher_unresponsive",
            qualificationReservationUsd: 0,
        },
        {
            stepKey: "reading_exa_fallback",
            status: "succeeded",
            reportedCost: 0.001,
        },
    ]);
    for (const row of await f.usage())
        expect(row).toMatchObject({
            usage: { acquisition: 2, costUsd: 0.001 },
            pending: 0,
            unknown: 0,
        });
});

test("the admitted qualification charges a filing body to its one acquisition and accounts for the index as technical", async () => {
    const f = await readingLot(secFiling);
    simulateSec();
    const { requestId, outcome, receipts } = await f.read();
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: "success" });
    expect(receipts.map((row) => row.stepKey)).toEqual([
        "filing_index_framing_miss",
        "sec_filing",
    ]);
    for (const row of receipts) {
        expect(row).toMatchObject({
            service: "sec",
            operationRequestId: requestId,
            qualificationContextId: f.contextId,
            status: "succeeded",
        });
        expect(row.reportedCost ?? 0).toBe(0);
    }
    for (const row of await f.usage())
        expect(row).toMatchObject({
            usage: { acquisition: 1, costUsd: 0 },
            technical: 1,
        });
});
