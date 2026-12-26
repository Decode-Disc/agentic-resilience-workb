import type { Doc } from "@convex/_generated/dataModel";
import { type Infer, v } from "convex/values";
import { validate } from "convex-helpers/validators";
import { acquireDocumentResult } from "./savedMaterialOperationResults";
import { parseDocumentaryReference } from "./savedMaterialOperations";
import { storedPublicSearchResultValidator } from "./workbenchContracts";

/** What a step contributed to the research program: a search, a page read, or the save itself. */
export const framingStepValidator = v.union(
    v.object({ kind: v.literal("search"), query: v.string() }),
    v.object({
        kind: v.literal("page"),
        url: v.string(),
        title: v.optional(v.string()),
    }),
    v.object({ kind: v.literal("program") }),
);

type Request = Doc<"agentOperationRequests">;

function successfulResult(request: Request | undefined): unknown {
    return request?.outcome?.kind === "success"
        ? JSON.parse(request.outcome.valueJson)
        : undefined;
}

/** The title an earlier search of the same reply gave this page, known while the page is still being read. */
function searchedTitle(reference: string, requests: readonly Request[]) {
    const parsed = parseDocumentaryReference(reference);
    if (parsed?.issuer !== "operation" || parsed.item !== "searchResult")
        return undefined;
    const result = successfulResult(
        requests.find(
            ({ _id, input }) =>
                _id === parsed.operationId &&
                input.kind === "search_public_context",
        ),
    );
    return validate(storedPublicSearchResultValidator, result)
        ? result.searchResults[parsed.index]?.title
        : undefined;
}

/**
 * Describes one step of the framing conversation from its own records. A page is named only once its address was
 * authorized, so a refused reference never reaches the analyst.
 */
export function framingStep(
    request: Request,
    requests: readonly Request[],
): Infer<typeof framingStepValidator> | undefined {
    const { input, pin } = request;
    if (input.kind === "adjust_framing") return { kind: "program" };
    if (input.kind === "search_public_context")
        return { kind: "search", query: input.query };
    if (
        input.kind !== "acquire_document" ||
        pin?.kind !== "documentary_v1" ||
        pin.scope.kind !== "framing" ||
        pin.target.kind !== "acquisition"
    )
        return undefined;
    const read = acquireDocumentResult.safeParse(successfulResult(request));
    const title = (
        read.success
            ? read.data.document.title
            : searchedTitle(input.reference, requests)
    )?.trim();
    return {
        kind: "page",
        url: pin.target.canonicalUrl,
        ...(title ? { title } : {}),
    };
}
