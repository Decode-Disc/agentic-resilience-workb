import { operationResultValidator } from "@convex/execution/operationResults";
import { sourcedPublicSearchResultValidator } from "./workbenchContracts";

const sourcedPublicSearchResult = operationResultValidator(
    sourcedPublicSearchResultValidator,
);

/** The active Workbench contract always exposes dated public search evidence. */
export function publicSearchWireResult(_version?: number) {
    return sourcedPublicSearchResult;
}
