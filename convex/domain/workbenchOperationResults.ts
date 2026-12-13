import { operationResultValidator } from "@convex/execution/operationResults";
import { sourcedPublicSearchResultValidator } from "./workbenchContracts";

/** The active Workbench contract always exposes dated public search evidence. */
export const publicSearchWireResult = operationResultValidator(
    sourcedPublicSearchResultValidator,
);
