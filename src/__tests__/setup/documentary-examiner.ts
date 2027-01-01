import type { DocumentaryUse } from "@convex/domain/sourcesContracts";
import type { examineDocumentaryContributions } from "@convex/integrations/documentaryControl";
import { assert } from "vitest";
import { scopedFixtureControl } from "./model-stream";

/**
 * An examiner whose settled reply supports every contribution it receives. `beforeReply` runs once the call is
 * dispatched, so a test can hold, count or interrupt it while the provider is still answering.
 */
export function supportingExaminer({
    permittedUse = "context_only",
    beforeReply,
}: {
    permittedUse?: DocumentaryUse;
    beforeReply?: () => unknown;
} = {}): typeof examineDocumentaryContributions {
    return async ({ contributions }, route, dependencies) => {
        assert(route.descriptor && dependencies.beforeDispatch);
        await dependencies.beforeDispatch(
            JSON.stringify({ model: route.model, fixture: true }),
            { effectiveMaxOutputTokens: route.descriptor.maxTokens },
        );
        await beforeReply?.();
        return {
            status: "succeeded",
            model: route.model,
            latencyMs: 1,
            dispatchOutcome: "response_received",
            output: scopedFixtureControl(
                contributions,
                contributions.map(({ id }) => ({
                    contributionId: id,
                    conclusion: "supported",
                    permittedUse,
                    diagnostic: "Supported by the cited passage.",
                })),
            ),
        };
    };
}
