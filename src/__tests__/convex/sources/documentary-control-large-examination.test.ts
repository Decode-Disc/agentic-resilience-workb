import { internal } from "@convex/_generated/api";
import { sha256Hex } from "@convex/domain/hashing";
import {
    CONVEX_MAX_DOCUMENT_BYTES,
    MAX_CONTEXT_BYTES,
} from "@convex/resourcePolicy";
import { afterEach, assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import {
    dispatchSourcesOperation,
    largeDocumentaryBlocks,
    recordDocumentaryRead,
    seedCapturedSources,
} from "@/__tests__/setup/sources-mission";

const examiner = vi.hoisted(() => vi.fn());
vi.mock("@convex/integrations/documentaryControl", () => ({
    examineDocumentaryContributions: examiner,
}));
afterEach(() => {
    vi.unstubAllEnvs();
    examiner.mockReset();
});

test("a documentary examination above the former 128 KiB proxy is controlled and persisted", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const { text, quotations } = largeDocumentaryBlocks(48);
    const f = await seedCapturedSources({ text });
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
    );
    const readRequestId = await f.t.run((ctx) =>
        recordDocumentaryRead(ctx, {
            runId: f.runId,
            missionId: f.missionId,
            captureId: f.captureId,
            evidence: quotations.map((quotation, passageOrder) => ({
                passageOrder,
                quotation,
            })),
        }),
    );
    examiner.mockImplementation(async (input, route, dependencies) => {
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: scopedFixtureControl(
                input.contributions,
                input.contributions.map((c: { id: string }) => ({
                    contributionId: c.id,
                    conclusion: "supported",
                    permittedUse: "context_only",
                    diagnostic: "Supported excerpt.",
                })),
            ),
        };
    });
    const requestId = await f.t.mutation(
        internal.execution.operations.enqueue,
        {
            missionId: f.missionId,
            expectedGeneration: 4,
            cause: "large-examination",
            input: {
                kind: "submit_documentary_qualification",
                sourceId: f.sourceId,
                captureId: f.captureId,
                expectedTaskId: null,
                changes: Array.from({ length: 6 }, (_, contribution) => ({
                    contribution: {
                        needIds: ["common-context"],
                        statement: `Segment group ${contribution} is described.`,
                        period: "undated",
                        modality: "publisher statement",
                        attribution: "ServiceNow",
                        kind: "context" as const,
                        evidence: Array.from({ length: 8 }, (_, offset) => ({
                            readRequestId,
                            passageOrder: contribution * 8 + offset,
                        })),
                    },
                })),
            },
        },
    );
    const result = await dispatchSourcesOperation(f.t, {
        requestId,
        expectedGeneration: 4,
    });
    expect(result).toMatchObject({ kind: "success" });
    expect(examiner).toHaveBeenCalledTimes(1);
    const [examined] = examiner.mock.calls[0] as [
        {
            contributions: unknown[];
            evidence: unknown[];
            needs: unknown[];
        },
    ];
    const examinationBytes = new TextEncoder().encode(
        JSON.stringify({
            contributions: examined.contributions,
            evidence: examined.evidence,
            needs: examined.needs,
        }),
    ).length;
    expect(examinationBytes).toBeGreaterThan(MAX_CONTEXT_BYTES);
    expect(examinationBytes).toBeLessThan(CONVEX_MAX_DOCUMENT_BYTES);
    const state = await f.t.run(async (ctx) => ({
        preparation: await ctx.db.get(f.preparationId),
        invocations: await ctx.db.query("agentInvocations").collect(),
        calls: (await ctx.db.query("providerCalls").collect()).filter(
            (call) => call.operation === "source_documentary_control",
        ),
    }));
    expect(state.preparation?.sourcesMission?.controls).toBe(1);
    expect(state.preparation?.sourcesMission?.qualifications).toHaveLength(1);
    expect(state.calls).toHaveLength(1);
    const invocation = state.invocations.find(
        (row) => row._id === state.calls[0]?.invocationId,
    );
    assert(invocation);
    expect(
        new TextEncoder().encode(invocation.inputJson).length,
    ).toBeGreaterThan(MAX_CONTEXT_BYTES);
    expect(sha256Hex(invocation.inputJson)).toBe(invocation.inputContentHash);
});
