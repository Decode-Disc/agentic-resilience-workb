import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
import { documentaryMaterialContext } from "@convex/domain/documentaryAccess";
import { documentDates } from "@convex/domain/documentDates";
import { readingStepIdentity } from "@convex/domain/documentReadingPlan";
import { retainedDocumentRoot } from "@convex/domain/savedMaterial";
import { operationObservationManifest } from "@convex/execution/retainedText";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import { assert, expect, test, vi } from "vitest";
import {
    adoptLookup,
    dispatchLookup,
    enqueueLookup,
    providerReceipts,
} from "@/__tests__/setup/framing-lookup";
import {
    simulatePublisher,
    simulateSilentPublisher,
} from "@/__tests__/setup/framing-publisher";
import { dispatchFixtureOperation } from "@/__tests__/setup/pi-mission";
import { restoreTestGlobalsAfterEach } from "@/__tests__/setup/test-globals";

const url = "https://example.org/commentary";
const quoted =
    "Date of Report (Date of earliest event reported): April 9, 2025";
const forgedDates = documentDates([
    {
        kind: "event",
        value: "2025-04-09",
        precision: "day",
        origin: {
            kind: "sec_field",
            label: "Date of Report (Date of earliest event reported)",
            raw: quoted,
        },
    },
]);

restoreTestGlobalsAfterEach();

test.each([
    "read_public_context",
    "verify_public_context",
] as const)("framing refuses a forged SEC date in an adopted %s result", async (kind) => {
    simulatePublisher(
        () =>
            new Response(`<html><body>${quoted}</body></html>`, {
                headers: { "content-type": "text/html" },
            }),
    );
    const f = await enqueueLookup(url, 1, kind);
    const outcome = await dispatchLookup(f);
    assert(outcome.kind === "success", JSON.stringify(outcome));
    const value = JSON.parse(outcome.valueJson);
    const reference =
        kind === "read_public_context" ? value.reference : value.references[0];
    expect(reference.excerpt).toContain(quoted);
    expect(reference.eventAt).toBeUndefined();
    reference.dates = forgedDates;
    reference.eventAt =
        kind === "read_public_context"
            ? "2025-04-09T00:00:00.000Z"
            : Date.UTC(2025, 3, 9);

    await f.t.run(async (ctx) => {
        const request = await ctx.db.get(f.requestId);
        assert(request?.adoptedAt !== undefined);
        await ctx.db.patch(f.requestId, {
            outcome: { ...outcome, valueJson: JSON.stringify(value) },
        });
        if (kind === "read_public_context") {
            const manifest = await operationObservationManifest(
                ctx,
                f.requestId,
            );
            assert(manifest);
            await ctx.db.patch(manifest._id, { documentDates: forgedDates });
        }
    });

    if (kind === "read_public_context") {
        const saved = await f.t.run(async (ctx) => {
            const mission = await ctx.db.get(f.missionId);
            assert(mission);
            const view = await documentaryMaterialContext(ctx, mission);
            return retainedDocumentRoot(
                ctx,
                view,
                await ctx.db.get(f.requestId),
            );
        });
        expect(saved?.document.dates.event).toEqual({
            status: "unknown",
            evidence: [],
        });
    }

    const before = await f.client.query(api.framing.get, { runId: f.runId });
    assert(before);
    const write =
        kind === "verify_public_context"
            ? await adoptLookup(f)
            : await dispatchFixtureOperation(f.t, {
                  requestId: await f.t.mutation(
                      internal.execution.operations.enqueue,
                      {
                          missionId: f.missionId,
                          expectedGeneration: 1,
                          cause: "cite-stored-reading",
                          input: {
                              kind: "adjust_framing",
                              expectedRevision: before.revision,
                              messageId: f.messageId,
                              content: {
                                  scope: "Review the reported event",
                                  questions: [],
                              },
                              eventBasis: {
                                  kind: "public",
                                  label: "Reported event",
                                  readIds: [f.requestId],
                              },
                          },
                      },
                  ),
                  expectedGeneration: 1,
              });
    expect(write).toMatchObject({
        kind: "refused",
        code: "framing_public_reference_undated",
    });
    expect(await f.client.query(api.framing.get, { runId: f.runId })).toEqual(
        before,
    );
});

async function observedCandidate(version: 7 | 16 = 16) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const candidate = { id: "commentary", url, title: "Market commentary" };
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({ results: [candidate] }),
    );
    vi.stubGlobal("fetch", fetch);
    const f = await enqueueLookup(
        "Market commentary",
        2,
        "search_public_context",
        undefined,
        version,
    );
    const search = await dispatchLookup(f);
    assert(search.kind === "success");
    return {
        ...f,
        candidate,
        fetch,
        reference: JSON.parse(search.valueJson).candidates[0].reference,
    };
}

async function scheduleAcquisition(
    f: Awaited<ReturnType<typeof enqueueLookup>>,
    reference: string,
) {
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "acquire-commentary",
            input: { kind: "acquire_document", reference },
        },
    );
    const args = { requestId, expectedGeneration: 1 };
    expect(await dispatchFixtureOperation(f.t, args)).toMatchObject({
        kind: "waiting",
    });
    return args;
}

test("framing cannot admit a direct publisher read of an Exa candidate", async () => {
    const f = await observedCandidate();
    const args = await scheduleAcquisition(f, f.reference);
    const { requestId } = args;
    await f.t.mutation(internal.execution.operations.beginScheduledExecution, {
        ...args,
        epoch: 1,
    });
    const authority = await f.t.query(
        internal.workbenchPublicContext.forExecution,
        args,
    );
    const before = await providerReceipts(f);
    await expect(
        f.t.mutation(internal.providerCalls.recordAttempt, {
            runId: f.runId,
            missionId: f.missionId,
            corpusRevisionId: authority.corpusRevisionId,
            workflowVersion: authority.workflowVersion,
            executionGeneration: 1,
            operationRequestId: requestId,
            ...readingStepIdentity({ requestId }, "reading_direct", url),
            inputHash: framingProviderInputHash(
                url,
                authority.acquisitionInputHash,
            ),
            status: "started",
            attempt: 1,
        }),
    ).rejects.toThrow("attempt_identity_conflict");
    expect(await providerReceipts(f)).toEqual(before);
});

test.each([
    ["no result", "no_contents_returned"],
    ["foreign URL", "url_mismatch"],
] as const)("framing returns unavailable when Exa Contents returns %s", async (mode, code) => {
    const f = await observedCandidate(7);
    f.fetch.mockResolvedValueOnce(
        Response.json({
            results:
                mode === "no result"
                    ? []
                    : [
                          {
                              ...f.candidate,
                              url: "https://example.org/another-document",
                              text: "A different document with a dated event.",
                          },
                      ],
        }),
    );
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "read-commentary",
            input: {
                kind: "read_public_context",
                messageId: f.messageId,
                target: { kind: "candidate", searchId: f.requestId, index: 0 },
            },
        },
    );
    expect(await dispatchLookup({ ...f, requestId })).toMatchObject({
        kind: "unavailable",
        code,
    });
    expect(
        await f.t.run((ctx) => operationObservationManifest(ctx, requestId)),
    ).toBeNull();
    expect(
        (await providerReceipts(f)).filter(
            ({ operationRequestId }) => operationRequestId === requestId,
        ),
    ).toMatchObject([
        {
            status: "failed",
            dispatchOutcome: "response_received",
            errorCode: code,
        },
    ]);
});

test.each([
    ["refuses", "response_received", "publisher_refused"],
    ["stays silent", "unknown", "execution_deadline"],
] as const)("framing does not admit Exa fallback when the publisher %s until the reading deadline", async (behavior, dispatchOutcome, errorCode) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(() => {
        throw new Error("Expired work must not reach Exa");
    });
    vi.stubGlobal("fetch", exa);
    const f = await enqueueLookup(url, 2, "read_public_context", undefined, 16);
    const actionDeadline = nodeActionGenerationDeadline(Date.now());
    await f.t.run(({ db }) =>
        db.patch(f.missionId, { deadlineAt: actionDeadline + 60_000 }),
    );
    const args = await scheduleAcquisition(f, url);
    const reachDeadline = () => vi.setSystemTime(actionDeadline);
    if (behavior === "stays silent")
        simulateSilentPublisher({ onTimeout: reachDeadline });
    else
        simulatePublisher(() => {
            reachDeadline();
            return new Response(null, { status: 403 });
        });
    expect(
        await f.t.action(internal.sourceCaptureActions.acquireDocument, {
            ...args,
            epoch: 1,
        }),
    ).toMatchObject({
        kind: "unavailable",
        code: "execution_deadline",
    });
    expect(await providerReceipts(f)).toMatchObject([
        {
            stepKey: "reading_direct",
            status: "failed",
            dispatchOutcome,
            errorCode,
        },
    ]);
    expect(exa).not.toHaveBeenCalled();
});
