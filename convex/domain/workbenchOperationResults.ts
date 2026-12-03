import { operationResultValidator } from "@convex/execution/operationResults";
import { savedMaterialBinding } from "./savedMaterialOperations";
import {
    datedPublicSearchResultValidator,
    supportsFramingUncertainty,
    publicSearchResultValidator,
    referencedPublicSearchResultValidator,
} from "./workbenchContracts";

const legacyPublicSearchResult = operationResultValidator(
    publicSearchResultValidator,
);
const referencedPublicSearchResult = operationResultValidator(
    referencedPublicSearchResultValidator,
);

const datedPublicSearchResult = operationResultValidator(
    datedPublicSearchResultValidator,
);

export function publicSearchWireResult(version: number) {
    if (supportsFramingUncertainty(version)) return datedPublicSearchResult;
    return savedMaterialBinding("workbench_v1", version) === "referenced"
        ? referencedPublicSearchResult
        : legacyPublicSearchResult;
}
