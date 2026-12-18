import { internal } from "@convex/_generated/api";
import { sha256Hex } from "@convex/domain/hashing";
import { readAdmittedInput } from "@convex/execution/journal";
import { CONVEX_MAX_DOCUMENT_BYTES } from "@convex/resourcePolicy";
import { afterEach, assert, expect, test, vi } from "vitest";
import { installModel } from "@/__tests__/setup/model-configuration";
import { scopedFixtureControl } from "@/__tests__/setup/model-stream";
import {
    dispatchSourcesOperation,
    seedLargeDocumentarySubmission,
} from "@/__tests__/setup/sources-mission";

/** The removed byte cutoff that once refused documentary examinations as model input capacity. */
const FORMER_EXAMINATION_BYTE_CUTOFF = 128 * 1024;

const examiner = vi.hoisted(() => vi.fn());
vi.mock("@convex/integrations/documentaryControl", () => ({
    examineDocumentaryContributions: examiner,
}));
afterEach(() => {
    vi.unstubAllEnvs();
    examiner.mockReset();
});

/**
 * Six contributions over 48 passages sit between the former 128 KiB cutoff and one Convex document;
 * the domain maximum of 15 contributions citing 8 distinct 3,900-character passages each exceeds one document.
 */
test.each([
    { contributions: 6, blockCharacters: 3400, aboveOneDocument: false },
    { contributions: 15, blockCharacters: 3900, aboveOneDocument: true },
])("a documentary examination of $contributions contributions is controlled and its exact input retained", async ({
    contributions: contributionCount,
    blockCharacters,
    aboveOneDocument,
}) => {
    vi.stubEnv("OPENROUTER_API_KEY", "fixture-only");
    const f = await seedLargeDocumentarySubmission(
        contributionCount,
        blockCharacters,
    );
    await installModel(
        f.t,
        { model: "z-ai/glm-5.3-flash", reasoningEffort: "low" },
        "sources",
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
            input: f.input,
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
    expect(examinationBytes).toBeGreaterThan(FORMER_EXAMINATION_BYTE_CUTOFF);
    expect(examinationBytes > CONVEX_MAX_DOCUMENT_BYTES).toBe(aboveOneDocument);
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
    const retained = await f.t.run((ctx) => readAdmittedInput(ctx, invocation));
    expect(sha256Hex(retained)).toBe(invocation.inputContentHash);
    expect(JSON.parse(retained)).toMatchObject({
        contributions: examined.contributions,
        evidence: examined.evidence,
        needs: examined.needs,
    });
});
