import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { createHash } from "node:crypto";
import { api, internal } from "@convex/_generated/api";
import { documentaryReference } from "@convex/domain/savedMaterialOperations";
import { MAX_EXA_TEXT_CHARACTERS } from "@convex/resourcePolicy";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import { requestPinnedPublicSource } from "@convex/sourceActions";
import { afterEach, assert, expect, test, vi } from "vitest";
import {
    dispatchLookup,
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import { simulatePublisher } from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { seedSourcePreparation } from "@/__tests__/setup/source-preparation";
import {
    dispatchSourcesOperation,
    sourcesTestEnvelope,
} from "@/__tests__/setup/sources-mission";

const url = "https://example.org/analyst-report";
const text = "The issuer disclosed the policy.";
const contentHash = createHash("sha256").update(text).digest("hex");
const html = `<html><head><script type="application/ld+json">{"datePublished":"2026-11-17"}</script></head><body><p>${text}</p></body></html>`;

afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

type FramingMode =
    | "read_public_context"
    | "verify_public_context"
    | "acquire_document";

async function framingPage(mode: FramingMode, readings = 2) {
    const f = await enqueueLookup(
        url,
        readings,
        mode === "acquire_document" ? "read_public_context" : mode,
        undefined,
        mode === "acquire_document" ? 16 : undefined,
    );
    if (mode !== "acquire_document")
        return { ...f, execute: () => dispatchLookup(f) };
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-analyst-page",
            input: { kind: "acquire_document", reference: url },
        },
    );
    const args = { requestId, expectedGeneration: 1 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    return {
        ...f,
        requestId,
        execute: () =>
            f.t.action(internal.sourceCaptureActions.acquireDocument, {
                ...args,
                epoch: 1,
            }),
    };
}

async function sourcesPage() {
    const fixture = await seedSourcePreparation();
    const { t, sourceId, runId, corpusRevisionId } = fixture;
    await t.run(async ({ db }) => {
        await db.patch(sourceId, {
            canonicalUrl: url,
            origin: "analyst_url",
            category: "analyst_supplied",
        });
        await db.patch(runId, { sourcesProtocol: "sources_mission_v1" });
    });
    const preparationId = await t.mutation(internal.sourcesMission.claim, {
        runId,
        corpusRevisionId,
        expectedGeneration: 3,
        envelope: sourcesTestEnvelope,
    });
    const missionId = await t.mutation(internal.execution.missions.start, {
        runId,
        definitionId: "sources_v1",
        scope: { kind: "sources_v1", preparationId },
        requestKey: "read-analyst-page",
        expectedGeneration: 3,
    });
    const requestId = await t.mutation(internal.execution.operations.enqueue, {
        missionId,
        expectedGeneration: 3,
        cause: "acquire-analyst-page",
        input: {
            kind: "acquire_document",
            reference: documentaryReference({ issuer: "source", sourceId }),
        },
    });
    return {
        ...fixture,
        requestId,
        execute: () =>
            dispatchSourcesOperation(t, { requestId, expectedGeneration: 3 }),
    };
}

test.each([
    "acquire_document",
    "read_public_context",
    "verify_public_context",
] as const)("framing %s reads and dates the direct publisher representation", async (mode) => {
    simulatePublisher(
        () => new Response(html, { headers: { "content-type": "text/html" } }),
    );
    const f = await framingPage(mode);
    const result = await f.execute();
    assert(result?.kind === "success", JSON.stringify(result));
    const value = JSON.parse(result.valueJson);
    if (mode === "acquire_document") {
        expect(value).toMatchObject({
            canonicalUrl: url,
            contentHash,
            representationCompleteness: "complete",
        });
        const capture = await f.t.run(({ db }) =>
            db.query("sourceCaptures").unique(),
        );
        assert(capture?.storageId);
        const id = capture.storageId;
        expect(
            await f.t.run(async ({ storage }) =>
                (await storage.get(id))?.text(),
            ),
        ).toBe(text);
        expect(capture.observedDestinations).toBeUndefined();
        expect(value.document.publishedAt).toBe(Date.UTC(2026, 10, 17));
    } else {
        const reference =
            mode === "read_public_context"
                ? value.reference
                : value.references[0];
        expect(reference).toMatchObject({
            url,
            excerpt: text,
            publishedAt:
                mode === "read_public_context"
                    ? "2026-11-17T00:00:00.000Z"
                    : Date.UTC(2026, 10, 17),
        });
        if (mode === "read_public_context")
            expect(value.document).toMatchObject({
                contentHash,
                acquisitionCompleteness: "complete",
            });
    }
    expect(
        vi
            .mocked(requestPinnedPublicSource)
            .mock.calls.map(([target]) => target),
    ).toEqual([url]);
    expect(await providerReceipts(f)).toMatchObject([
        {
            service: "url_metadata",
            operation: "framing_context_read",
            status: "succeeded",
            attempt: 1,
            dispatchOutcome: "response_received",
        },
    ]);
});

test("Sources retains the Exa representation for a supplied PDF", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const fetch = vi.fn(async () =>
        Response.json({
            results: [{ id: "pdf", url, text: `  ${text}  \r\n` }],
        }),
    );
    vi.stubGlobal("fetch", fetch);
    simulatePublisher(
        () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
    );
    const f = await sourcesPage();
    const result = await f.execute();
    assert(result.kind === "success", JSON.stringify(result));
    expect(JSON.parse(result.valueJson)).toMatchObject({
        canonicalUrl: url,
        contentHash,
        representationCompleteness: "unknown",
    });
    const capture = await f.t.run(({ db }) =>
        db.query("sourceCaptures").unique(),
    );
    assert(capture?.storageId);
    const id = capture.storageId;
    expect(
        await f.t.run(async ({ storage }) => (await storage.get(id))?.text()),
    ).toBe(text);
    expect(capture.observedDestinations).toEqual([]);
    expect(
        vi
            .mocked(requestPinnedPublicSource)
            .mock.calls.map(([target]) => target),
    ).toEqual([url]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
        await f.t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            service: "url_metadata",
            stepKey: "reading_direct",
            status: "failed",
            errorCode: "unsupported_representation",
            dispatchOutcome: "response_received",
        },
        {
            service: "exa",
            stepKey: "reading_exa_fallback",
            operation: "get_contents",
            status: "succeeded",
            attempt: 1,
            dispatchOutcome: "response_received",
        },
    ]);
});

test("a Sources acquisition reads a supplied page directly and retains its publication tag and raw links", async () => {
    vi.stubEnv("EXA_API_KEY", "");
    const fetch = vi.fn(async () => {
        throw new Error("Exa is outside this read");
    });
    vi.stubGlobal("fetch", fetch);
    const f = await sourcesPage();
    simulatePublisher(
        () =>
            new Response(html.replace(text, `<a href="/policy">${text}</a>`), {
                headers: { "content-type": "text/html" },
            }),
    );
    const outcome = await f.execute();
    assert(outcome.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject({
        contentHash,
        representationCompleteness: "complete",
        document: {
            dates: {
                publication: {
                    status: "known",
                    evidence: [
                        {
                            value: "2026-11-17",
                            origin: { label: "JSON-LD datePublished" },
                        },
                    ],
                },
            },
        },
    });
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).toMatchObject({
        observedDestinations: [{ url: "https://example.org/policy" }],
    });
    expect(
        await f.t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            service: "url_metadata",
            stepKey: "reading_direct",
            status: "succeeded",
        },
    ]);
    expect(fetch).not.toHaveBeenCalled();
});

test.each([
    "acquire_document",
    "read_public_context",
    "verify_public_context",
] as const)("framing %s uses Exa only after the publisher returns an unsupported PDF", async (mode) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () =>
        Response.json({
            results: [{ id: "pdf", url, text, publishedDate: "2026-11-17" }],
        }),
    );
    vi.stubGlobal("fetch", exa);
    simulatePublisher(
        () =>
            new Response("PDF", {
                headers: { "content-type": "application/pdf" },
            }),
    );
    const f = await framingPage(mode);
    const outcome = await f.execute();
    assert(outcome?.kind === "success", JSON.stringify(outcome));
    expect(JSON.parse(outcome.valueJson)).toMatchObject(
        mode === "acquire_document"
            ? { contentHash, representationCompleteness: "unknown" }
            : mode === "read_public_context"
              ? { reference: { url, excerpt: text }, document: { contentHash } }
              : { references: [{ url, excerpt: text }] },
    );
    expect(exa).toHaveBeenCalledTimes(1);
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome: "response_received",
            errorCode: "unsupported_representation",
        },
        {
            stepKey: "reading_exa_fallback",
            status: "succeeded",
            dispatchOutcome: "response_received",
        },
    ]);
});

test.each([
    ["missing Exa", "missing_configuration"],
    ["exhausted grant", "public_context_allowance_exhausted"],
    ["publication hold", "provider_publication_held"],
] as const)("framing reports %s when Exa fallback is blocked", async (cause, code) => {
    vi.stubEnv("EXA_API_KEY", cause === "missing Exa" ? "" : "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await framingPage(
        "read_public_context",
        cause === "exhausted grant" ? 1 : 2,
    );
    simulatePublisher(async () => {
        if (cause === "publication hold")
            await f.t.run(({ db }) =>
                db.insert("piPublication", { key: "workers", held: true }),
            );
        return new Response("Forbidden", { status: 403 });
    });
    expect(await f.execute()).toMatchObject({ kind: "unavailable", code });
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

test.each([
    "private redirect",
    "unexpected redirect status",
    "unknown dispatch",
    "cancelled",
] as const)("%s never dispatches Exa", async (cause) => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await framingPage("acquire_document");
    simulatePublisher(async () => {
        if (cause === "private redirect")
            return new Response(null, {
                status: 302,
                headers: { location: "https://127.0.0.1/private" },
            });
        if (cause === "unknown dispatch") throw new Error("Connection reset");
        if (cause === "unexpected redirect status")
            return new Response(null, { status: 304 });
        const mission = await f.t.run(({ db }) => db.get(f.missionId));
        assert(mission?.conversationTurnId);
        await f.client.mutation(api.execution.conversations.stopResponse, {
            runId: f.runId,
            turnId: mission.conversationTurnId,
        });
        return new Response("Forbidden", { status: 403 });
    });
    await f.execute();
    expect(exa).not.toHaveBeenCalled();
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).not.toMatchObject({ status: "committed" });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome:
                cause === "unknown dispatch" ? "unknown" : "response_received",
            errorCode:
                cause === "private redirect"
                    ? "source_url_not_public"
                    : cause === "unexpected redirect status"
                      ? "source_read_unavailable"
                      : cause === "cancelled"
                        ? "publisher_refused"
                        : "framing_provider_failed",
        },
    ]);
});

test.each([
    "response_received",
    "not_dispatched",
] as const)("admission checks the direct receipt before Exa fallback (%s)", async (dispatchOutcome) => {
    const f = await framingPage("acquire_document");
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        requestId: f.requestId,
        expectedGeneration: 1,
        epoch: 1,
    });
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        {
            requestId: f.requestId,
            expectedGeneration: 1,
        },
    );
    const base = {
        runId: f.runId,
        missionId: authority.missionId,
        corpusRevisionId: authority.corpusRevisionId,
        workflowVersion: authority.workflowVersion,
        executionGeneration: 1,
        operationRequestId: f.requestId,
        operation: "framing_context_read",
        attempt: 1,
    };
    const direct = {
        ...base,
        service: "url_metadata" as const,
        stepKey: "reading_direct",
        operationKey: `workbench:${f.requestId}:reading_direct`,
        inputHash: framingProviderInputHash(
            url,
            authority.acquisitionInputHash,
        ),
    };
    const fallback = {
        ...base,
        service: "exa" as const,
        stepKey: "reading_exa_fallback",
        operationKey: `workbench:${f.requestId}:reading_exa_fallback`,
        inputHash: framingProviderInputHash(
            {
                urls: [url],
                options: { text: { maxCharacters: MAX_EXA_TEXT_CHARACTERS } },
            },
            authority.acquisitionInputHash,
        ),
        status: "started" as const,
    };
    const record = internal.providerCalls.recordAttempt;
    await expect(f.t.mutation(record, fallback)).rejects.toThrow(
        "attempt_identity_conflict",
    );
    await expect(
        f.t.mutation(record, { ...direct, status: "started" }),
    ).resolves.toMatchObject({
        shouldExecute: true,
    });
    await f.t.mutation(record, {
        ...direct,
        status: "failed",
        dispatchOutcome,
        errorCode: "publisher_refused",
    });
    const result = f.t.mutation(record, fallback);
    if (dispatchOutcome === "response_received")
        await expect(result).resolves.toMatchObject({ shouldExecute: true });
    else await expect(result).rejects.toThrow("attempt_identity_conflict");
});

test("legacy Sources preparation can retain a directly read analyst page", async () => {
    const { t, runId, corpusRevisionId, sourceId } =
        await seedSourcePreparation();
    await t.run(({ db }) =>
        db.patch(sourceId, { canonicalUrl: url, origin: "analyst_url" }),
    );
    const preparationId = await t.mutation(
        internal.sourcePreparation.claimForDiscovery,
        {
            runId,
            corpusRevisionId,
            expectedExecutionGeneration: 3,
        },
    );
    simulatePublisher(
        () => new Response(html, { headers: { "content-type": "text/html" } }),
    );
    const result = await t.action(
        internal.sourcePreparationActions.inspectSource,
        { preparationId, sourceId },
    );
    expect(result).toMatchObject({ status: "complete", contentHash });
    expect(await t.run(({ db }) => db.get(sourceId))).toMatchObject({
        dateEvidence: [
            { value: "2026-11-17", captureId: result.sourceCaptureId },
        ],
    });
});

test("a stale Sources generation cannot fall back after a publisher refusal", async () => {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(async () => {
        throw new Error("Fallback must not dispatch");
    });
    vi.stubGlobal("fetch", exa);
    const f = await sourcesPage();
    simulatePublisher(async () => {
        await f.t.run(({ db }) =>
            db.patch(f.runId, { executionGeneration: 4 }),
        );
        return new Response("Forbidden", { status: 403 });
    });
    await f.execute();
    expect(exa).not.toHaveBeenCalled();
    expect(
        await f.t.run(({ db }) => db.query("sourceCaptures").unique()),
    ).not.toMatchObject({ status: "committed" });
    expect(
        await f.t.run(({ db }) => db.query("providerCalls").collect()),
    ).toMatchObject([
        {
            stepKey: "reading_direct",
            errorCode: "publisher_refused",
            dispatchOutcome: "response_received",
            status: "failed",
        },
    ]);
});
