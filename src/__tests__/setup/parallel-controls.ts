import type { Id } from "@convex/_generated/dataModel";
import { schedulePiMission } from "@convex/execution/piControl";
import { assert, vi } from "vitest";
import {
    documentaryControlFixture,
    type longDocumentFixture,
} from "@/__tests__/setup/documentary-control";
import { documentaryReply } from "@/__tests__/setup/model-stream";
import { sseToolCalls } from "@/__tests__/setup/pi-native-transport";
import {
    recordDocumentaryRead,
    type seedCapturedSources,
} from "@/__tests__/setup/sources-mission";

type CapturedSources = Pick<
    Awaited<ReturnType<typeof seedCapturedSources>>,
    "t" | "runId" | "missionId" | "preparationId" | "captureId"
>;
export type IndependentDocument = {
    sourceId: Id<"sources">;
    captureId: Id<"sourceCaptures">;
    readRequestId: Id<"agentOperationRequests">;
};

/** Another source of the same dossier: the fixture's capture and all its passages, retained and read separately. */
export async function addIndependentCapture(
    f: CapturedSources,
    suffix: string,
): Promise<IndependentDocument> {
    return f.t.run(async (ctx) => {
        const preparation = await ctx.db.get(f.preparationId);
        const original = await ctx.db.get(f.captureId);
        assert(preparation?.sourcesMission && original);
        const passages = (
            await ctx.db.query("sourceSearchPassages").collect()
        ).filter((passage) => passage.captureId === f.captureId);
        const { _id, _creationTime, ...capture } = original;
        const sourceId = await ctx.db.insert("sources", {
            dateEvidence: [],
            runId: f.runId,
            canonicalUrl: `https://example.com/independent-${suffix}`,
            title: `Independent Document ${suffix}`,
            origin: "exa",
            category: "search_result",
            createdAt: 1,
        });
        const captureId = await ctx.db.insert("sourceCaptures", {
            ...capture,
            sourceId,
            captureKey: `independent-${suffix}`,
        });
        for (const {
            _id: _passageId,
            _creationTime: _passageTime,
            ...passage
        } of passages)
            await ctx.db.insert("sourceSearchPassages", {
                ...passage,
                sourceId,
                captureId,
            });
        await ctx.db.patch(f.preparationId, {
            sourcesMission: {
                ...preparation.sourcesMission,
                captureIds: [
                    ...preparation.sourcesMission.captureIds,
                    captureId,
                ],
            },
        });
        const readRequestId = await recordDocumentaryRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            captureId,
            evidence: passages.map(({ order, quotation }) => ({
                passageOrder: order,
                quotation,
            })),
        });
        return { sourceId, captureId, readRequestId };
    });
}

/** Leaves the simulated clock an hour before any deadline of the fixture. */
export async function extendDeadlines(
    f: Pick<
        Awaited<ReturnType<typeof longDocumentFixture>>,
        "t" | "runId" | "missionId" | "preparationId"
    >,
) {
    const deadlineAt = Date.now() + 3_600_000;
    await f.t.run(async (ctx) => {
        await ctx.db.patch(f.missionId, { deadlineAt });
        await ctx.db.patch(f.runId, { executionHarnessDeadlineAt: deadlineAt });
        await ctx.db.patch(f.preparationId, {
            deadlineAt,
            leaseExpiresAt: deadlineAt,
        });
    });
}

export async function parallelControlsFixture(documentCount: number) {
    const f = await documentaryControlFixture("context");
    const documents: IndependentDocument[] = [
        {
            sourceId: f.sourceId,
            captureId: f.captureId,
            readRequestId: f.readRequestId,
        },
    ];
    for (let index = 1; index < documentCount; index++)
        documents.push(await addIndependentCapture(f, `document-${index}`));
    await extendDeadlines(f);
    const qualify = (document: IndependentDocument, order: number) => ({
        callId: `call-${order}`,
        name: "submit_documentary_qualification",
        rawArgs: JSON.stringify({
            sourceId: document.sourceId,
            captureId: document.captureId,
            producer: { state: "not_established" },
            changes: [
                {
                    contribution: {
                        needIds: ["common-context"],
                        statement: `Statement ${order}: the source describes workflow software.`,
                        period: "undated",
                        modality: "description",
                        attribution: "Publisher",
                        kind: "context",
                        evidence: [
                            {
                                readRequestId: document.readRequestId,
                                passageOrder: f.passage.order,
                            },
                        ],
                    },
                },
            ],
        }),
    });
    return { ...f, documents, qualify };
}

export const discoverSources = (order: number) => ({
    callId: `call-${order}`,
    name: "discover_sources_for_need",
    rawArgs: JSON.stringify({
        needId: "common-context",
        query: `Additional evidence ${order}`,
    }),
});

/** Captured before any test installs fake timers: lets real promises settle between two simulated steps. */
const wallTimeout = globalThis.setTimeout.bind(globalThis);
const SIMULATED_STEP_MS = 250;
const SETTLE_MS = 10;

/**
 * Runs one agent turn through the scheduled mission worker on a simulated clock, until the agent is asked for its next turn.
 * Only the model and search providers are replaced; each documentary control answers after `controlMs`.
 */
export async function driveControlTurn(
    f: Pick<CapturedSources, "t" | "missionId">,
    calls: { callId: string; name: string; rawArgs: string }[],
    controlMs: number,
) {
    const origin = Date.now();
    const controls: { startedAt: number; endedAt?: number }[] = [];
    const agentRequests: {
        messages: { role: string; content: unknown }[];
        tools: { function: { name: string; description: string } }[];
    }[] = [];
    vi.stubEnv("EXA_API_KEY", "offline-only");
    vi.stubGlobal(
        "fetch",
        async (url: string | URL | Request, init?: RequestInit) => {
            const address = url instanceof Request ? url.url : String(url);
            if (!address.includes("openrouter"))
                return Response.json({
                    results: [],
                    searchTime: 1,
                    costDollars: { total: 0.01 },
                });
            const wire = JSON.parse(String(init?.body));
            if (!wire.tools?.length) {
                const control: (typeof controls)[number] = {
                    startedAt: Date.now() - origin,
                };
                controls.push(control);
                await new Promise((resolve) => setTimeout(resolve, controlMs));
                control.endedAt = Date.now() - origin;
                return documentaryReply(init);
            }
            agentRequests.push(wire);
            return agentRequests.length === 1
                ? sseToolCalls("turn-1", calls)
                : new Promise<Response>(() => {});
        },
    );
    await f.t.run((ctx) => schedulePiMission(ctx, f.missionId, 4));
    const workers = new Set<string>();
    const limit = origin + controlMs * (calls.length + 1) + 60_000;
    while (agentRequests.length < 2 && Date.now() < limit) {
        await vi.advanceTimersByTimeAsync(SIMULATED_STEP_MS);
        await new Promise<void>((resolve) => {
            wallTimeout(() => resolve(), SETTLE_MS);
        });
        const jobs = await f.t.run((ctx) =>
            ctx.db.system.query("_scheduled_functions").collect(),
        );
        for (const job of jobs)
            if (
                job.name.includes("piWorker") &&
                !["pending", "canceled"].includes(job.state.kind)
            )
                workers.add(job._id);
    }
    return {
        controls,
        /** Most controls in flight at the same simulated instant. */
        overlap: Math.max(
            0,
            ...controls.map(
                ({ startedAt }) =>
                    controls.filter(
                        (other) =>
                            other.startedAt <= startedAt &&
                            (other.endedAt ?? Infinity) > startedAt,
                    ).length,
            ),
        ),
        workerCount: workers.size,
        requests: await f.t.run((ctx) =>
            ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission", (q) => q.eq("missionId", f.missionId))
                .collect(),
        ),
        /** What the agent is told before it chooses its calls. */
        firstRequest: agentRequests[0],
        /** What the agent reads back, in the order it is delivered. */
        returned: (agentRequests[1]?.messages ?? [])
            .filter((message) => message.role === "tool")
            .map((message) => JSON.stringify(message)),
    };
}
