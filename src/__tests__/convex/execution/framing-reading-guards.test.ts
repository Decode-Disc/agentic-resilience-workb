import "@/__tests__/setup/public-dns";
import "@/__tests__/setup/mock-framing-publisher";
import { api, internal } from "@convex/_generated/api";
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

async function observedCandidate(highlights?: string[]) {
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    const candidate = {
        id: "commentary",
        url,
        title: "Market commentary",
        highlights,
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({ results: [candidate] }),
    );
    vi.stubGlobal("fetch", fetch);
    const f = await enqueueLookup("Market commentary", 2);
    const search = await dispatchLookup(f);
    assert(search.kind === "success");
    const [searchResult] = JSON.parse(search.valueJson).searchResults;
    return {
        ...f,
        candidate,
        fetch,
        searchResult,
        reference: searchResult.reference,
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

test.each([
    { answer: "without an excerpt", highlights: undefined, shown: undefined },
    {
        answer: "with an excerpt",
        highlights: ["Markets expect consolidation."],
        shown: "Markets expect consolidation.",
    },
])("framing admits a direct publisher read of an Exa candidate from an answer $answer", async ({
    highlights,
    shown,
}) => {
    const f = await observedCandidate(highlights);
    expect(f.searchResult.searchExcerpt).toBe(shown);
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
    ).resolves.toMatchObject({ shouldExecute: true });
});

test("a program citing a search result is refused", async () => {
    const f = await observedCandidate(["Markets expect consolidation."]);
    const savedProgram = () =>
        f.client.query(api.framing.get, { runId: f.runId });
    const before = await savedProgram();
    assert(before);
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 1,
            cause: "cite-search-result",
            input: {
                kind: "adjust_framing",
                expectedRevision: before.revision,
                messageId: f.messageId,
                content: {
                    scope: "Investigate the expected consolidation.",
                    questions: [
                        {
                            id: "consolidation",
                            shortLabel: "Consolidation",
                            text: "What would consolidation change?",
                            rationale: "Identify the event to investigate.",
                        },
                    ],
                },
                eventBasis: {
                    kind: "public",
                    label: "Expected consolidation",
                    references: [f.reference],
                },
            },
        },
    );

    expect(
        await dispatchFixtureOperation(f.t, {
            requestId,
            expectedGeneration: 1,
        }),
    ).toMatchObject({ code: "framing_public_lookup_invalid" });
    expect(await savedProgram()).toEqual(before);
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
    const f = await enqueueLookup(url, 2);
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
