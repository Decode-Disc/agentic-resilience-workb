import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { RESOURCE_POLICY_VERSION } from "@convex/resourcePolicy";
import { assert, expect, test, vi } from "vitest";
import { providerReceipts } from "@/__tests__/setup/framing-lookup";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { installModel } from "@/__tests__/setup/model-configuration";
import { pinnedLookup } from "@/__tests__/setup/public-dns";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import {
    dispatchSourcesOperation,
    sourcesTestEnvelope,
} from "@/__tests__/setup/sources-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const url = "https://example.org/issuer-publication";

restoreTestGlobalsAfterEach();

async function sourceReading(entry: "exa" | "analyst_url") {
    const f = await seedSourcePreparation();
    await f.t.run(async ({ db }) => {
        await db.patch(f.sourceId, {
            canonicalUrl: url,
            origin: entry,
            ...(entry === "analyst_url"
                ? { category: "analyst_supplied" }
                : {}),
        });
        await db.patch(f.runId, { sourcesProtocol: "sources_mission_v1" });
    });
    const preparationId = await f.t.mutation(internal.sourcesMission.claim, {
        runId: f.runId,
        corpusRevisionId: f.corpusRevisionId,
        expectedGeneration: 3,
        envelope: sourcesTestEnvelope,
    });
    const missionId = await f.t.mutation(internal.execution.missions.start, {
        runId: f.runId,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: "read-issuer",
        expectedGeneration: 3,
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId,
            expectedGeneration: 3,
            cause: "acquire-issuer",
            input: {
                kind: "acquire_document",
                reference: documentaryReference({
                    issuer: "source",
                    sourceId: f.sourceId,
                }),
            },
        },
    );
    return {
        ...f,
        execute: () =>
            dispatchSourcesOperation(f.t, { requestId, expectedGeneration: 3 }),
        capture: () => f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    };
}

test("Sources rejects a private destination before dispatching Exa", async () => {
    const f = await sourceReading("exa");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    pinnedLookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                { id: "report", url, text: "The issuer adopted the policy." },
            ],
        }),
    );
    vi.stubGlobal("fetch", exa);

    expect(await f.execute()).toMatchObject({
        kind: "unavailable",
        code: "source_url_not_public",
    });
    expect(await f.capture()).toMatchObject({
        status: "unavailable",
        failureCode: "source_url_not_public",
    });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: "not_dispatched",
            errorCode: "source_url_not_public",
        },
    ]);
    expect(exa).not.toHaveBeenCalled();
});

test("Sources does not dispatch Exa fallback when paid work is disabled after the publisher refusal", async () => {
    const f = await sourceReading("analyst_url");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                { id: "report", url, text: "The issuer adopted the policy." },
            ],
        }),
    );
    vi.stubGlobal("fetch", exa);
    simulatePublisher(async () => {
        await f.t.run(({ db }) =>
            db.insert("paidWorkControls", {
                key: "global",
                enabled: false,
                updatedAt: Date.now(),
            }),
        );
        return new Response(null, { status: 403 });
    });

    expect(await f.execute()).toMatchObject({
        kind: "unavailable",
        code: "paid_work_disabled",
    });
    expect(await f.capture()).toMatchObject({
        status: "unavailable",
        failureCode: "paid_work_disabled",
    });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: "response_received",
            errorCode: "publisher_refused",
        },
    ]);
    expect(exa).not.toHaveBeenCalled();
});

/** Places the reading's dossier in an authorized Sources qualification lot. */
async function qualifySourcesLot(
    f: Awaited<ReturnType<typeof sourceReading>>,
    contextKey: string,
) {
    const { catalogId } = await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    await f.t.run(({ db }) =>
        db.patch(f.invitationId, { slotKey: "analyst-4" }),
    );
    const contextId = await f.t.mutation(
        internal.runWorkspace.openBrowserTestContext,
        {
            slotKey: "analyst-4",
            contextKey,
            durationMs: 60_000,
        },
    );
    await f.t.run(async ({ db }) => {
        const run = await db.get(f.runId);
        const model = await db.get(catalogId);
        assert(run && model?.currentRevisionId);
        const { _id, _creationTime, ...fields } = run;
        const qualified = {
            purpose: "browser_test" as const,
            browserTestContextId: contextId,
        };
        const secondId = await db.insert("researchRuns", {
            ...fields,
            ...qualified,
            executionStatus: "idle",
            sourcePreparationId: undefined,
        });
        await db.patch(f.runId, qualified);
        await db.patch(contextId, {
            paidQualification: {
                resourcePolicy: RESOURCE_POLICY_VERSION,
                costAccountingPolicy: "known_final_v1",
                runId: f.runId,
                modelRevisionId: model.currentRevisionId,
                maximumRequests: 40,
                maximumCostUsd: 2,
                authorizedAt: Date.now(),
                sourcesLot: [f.runId, secondId],
            },
        });
    });
}

test("a Sources qualification lot admits and retains a direct publisher reading", async () => {
    vi.useFakeTimers();
    const f = await sourceReading("analyst_url");
    await qualifySourcesLot(f, "sources-direct-reading");
    const content = "The issuer adopted the policy.";
    simulatePublisher(
        () =>
            new Response(`<html><body>${content}</body></html>`, {
                headers: { "content-type": "text/html" },
            }),
    );

    const result = await f.execute();
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: url,
        sourceId: f.sourceId,
        representationCompleteness: "complete",
    });
    const capture = await f.capture();
    assert(capture?.storageId);
    const storageId = capture.storageId;
    expect(capture.status).toBe("committed");
    expect(
        await f.t.run(async ({ storage }) =>
            (await storage.get(storageId))?.text(),
        ),
    ).toBe(content);
    expect(await providerReceipts(f)).toMatchObject([
        {
            service: "url_metadata",
            operation: "retrieve_public_document",
            stepKey: "reading_direct",
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
    ]);
});

test("a Sources qualification lot asks for the date of an undated page like an ordinary run", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const f = await sourceReading("analyst_url");
    await qualifySourcesLot(f, "sources-date-request");
    simulatePublisher(
        () =>
            new Response(
                "<html><body>The issuer adopted the policy.</body></html>",
                { headers: { "content-type": "text/html" } },
            ),
    );
    vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
            Response.json({
                results: [
                    {
                        id: url,
                        url,
                        text: "A newer copy.",
                        publishedDate: "2026-11-23T00:00:00.000Z",
                    },
                ],
                statuses: [{ id: url, status: "success", source: "crawled" }],
                costDollars: { total: 0.001 },
            }),
        ),
    );

    const result = await f.execute();

    assert(result.kind === "success", JSON.stringify(result));
    expect(
        JSON.parse(result.valueJson).document.dates.publication,
    ).toMatchObject({ status: "known", evidence: [{ value: "2026-11-23" }] });
    expect(await providerReceipts(f)).toMatchObject([
        { stepKey: "reading_direct", status: "succeeded" },
        {
            stepKey: "reading_publication_date",
            status: "succeeded",
            qualificationReservationUsd: 0.001,
            reportedCost: 0.001,
        },
    ]);
    // The request is charged to the dollar ceiling, not to the document allowance.
    const usage = await f.t.run(({ db }) =>
        db.query("qualificationUsage").collect(),
    );
    for (const row of usage.filter(({ runId }) => !runId || runId === f.runId))
        expect(row.usage).toMatchObject({ acquisition: 1, costUsd: 0.001 });
});

test("Sources keeps a cut publisher text when paid work is disabled before the Exa fallback", async () => {
    const f = await sourceReading("analyst_url");
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () =>
        Response.json({
            results: [
                { id: "report", url, text: "The issuer adopted the policy." },
            ],
        }),
    );
    vi.stubGlobal("fetch", exa);
    const cutLine =
        "The issuer said demand remained steady across its main markets and that its order book was healthy at the end of the quarter";
    simulatePublisher(async () => {
        await f.t.run(({ db }) =>
            db.insert("paidWorkControls", {
                key: "global",
                enabled: false,
                updatedAt: Date.now(),
            }),
        );
        return new Response(
            `<html><body><article><p>A first complete paragraph of the issuer publication.</p><p>${cutLine}</p></article></body></html>`,
            { headers: { "content-type": "text/html" } },
        );
    });

    const outcome = await f.execute();

    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson).representationCompleteness).toBe(
        "partial",
    );
    expect(exa).not.toHaveBeenCalled();
});
