import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { recoverPiInvocationBody } from "@convex/integrations/piInvocation";
import schema from "@convex/schema";
import { convexTest, type TestConvex } from "convex-test";
import { vi } from "vitest";
import { seedSourcePreparation } from "./source-preparation";

/** Identity for rendering a stored outcome in isolation; tests that dispatch a real request use its own identity. */
export const renderedRequestId =
    "renderedrequest" as Id<"agentOperationRequests">;

/** Follows a refused call's immutable receipt instead of relying on duplicated argument storage. */
export async function originalOperationArguments(
    t: TestConvex<typeof schema>,
    request: Doc<"agentOperationRequests">,
) {
    if (
        request.input.kind !== "invalid" ||
        !("inputReference" in request.input)
    )
        throw new Error("Expected retained invalid-call reference");
    const reference = request.input.inputReference;
    const invocation = await t.run((ctx) => ctx.db.get(reference.invocationId));
    if (!invocation) throw new Error("Missing original invocation");
    const json = await t.action((ctx) =>
        recoverPiInvocationBody(ctx, invocation, "received", {
            expectedGeneration:
                invocation.adoptionGeneration ?? invocation.generation,
        }),
    );
    if (!json) throw new Error("Missing original response");
    const response = JSON.parse(json);
    return response.requests.find(
        (call: { callId: string }) => call.callId === reference.callId,
    )?.inputJson;
}

export async function seedConversation(
    local = false,
    transactionLimits: NonNullable<
        Parameters<typeof convexTest>[0]["transactionLimits"]
    > = false,
) {
    const f = await seedSourcePreparation(
        {},
        transactionLimits
            ? convexTest({
                  schema,
                  modules: import.meta.glob("/convex/**/*.ts"),
                  transactionLimits,
              })
            : undefined,
    );
    const client = f.t.withIdentity({ subject: f.userId });
    await f.t.run((ctx) =>
        ctx.db.patch(f.runId, {
            executionStatus: "idle",
            lifecycleState: "draft",
            reservationStatus: undefined,
        }),
    );
    if (local) {
        vi.stubEnv("E2E_FIXTURES_ENABLED", "true");
        vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
        await f.t.run((ctx) =>
            ctx.db.patch(f.invitationId, { slotKey: "analyst-4" }),
        );
        const contextId = await f.t.mutation(
            internal.runWorkspace.openBrowserTestContext,
            {
                slotKey: "analyst-4",
                contextKey: "conversation",
                durationMs: 60_000,
            },
        );
        await f.t.run((ctx) =>
            ctx.db.patch(f.runId, {
                purpose: "browser_test",
                browserTestContextId: contextId,
            }),
        );
    }
    return { ...f, client };
}
