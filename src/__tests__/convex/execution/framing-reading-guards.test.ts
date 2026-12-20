import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { internal } from "@convex/_generated/api";
import { readingStepIdentity } from "@convex/domain/documentReadingPlan";
import { nodeActionGenerationDeadline } from "@convex/resourcePolicy";
import { framingProviderInputHash } from "@convex/workbenchPublicContext";
import { assert, expect, test, vi } from "vitest";
import {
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

restoreTestGlobalsAfterEach();

async function observedCandidate() {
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
    );
    const search = await dispatchLookup(f);
    assert(search.kind === "success");
    return {
        ...f,
        candidate,
        fetch,
        reference: JSON.parse(search.valueJson).searchResults[0].reference,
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
    ["refuses", "response_received", "publisher_refused"],
    ["stays silent", "unknown", "execution_deadline"],
] as const)("framing does not admit Exa fallback when the publisher %s until the reading deadline", async (behavior, dispatchOutcome, errorCode) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const exa = vi.fn(() => {
        throw new Error("Expired work must not reach Exa");
    });
    vi.stubGlobal("fetch", exa);
    const f = await enqueueLookup(url, 2, "search_public_context");
    await f.t.run(({ db }) => db.patch(f.requestId, { status: "completed" }));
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
