import { operationResultValidator } from "@convex/execution/operationResults";
import { WORKBENCH_FRAMING_UNCERTAINTY_VERSION } from "./framingContracts";
import { savedMaterialBinding } from "./savedMaterialOperations";
import {
    datedPublicSearchResultValidator,
    publicSearchResultValidator,
    referencedPublicSearchResultValidator,
    sourcedPublicSearchResultValidator,
    supportsFramingUncertainty,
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

const sourcedPublicSearchResult = operationResultValidator(
    sourcedPublicSearchResultValidator,
);

export function exposesSearchDateEvidence(version: number) {
    return (
        supportsFramingUncertainty(version) &&
        version !== WORKBENCH_FRAMING_UNCERTAINTY_VERSION
    );
}

export function publicSearchWireResult(version: number) {
    if (exposesSearchDateEvidence(version)) return sourcedPublicSearchResult;
    if (supportsFramingUncertainty(version)) return datedPublicSearchResult;
    return savedMaterialBinding("workbench_v1", version) === "referenced"
        ? referencedPublicSearchResult
        : legacyPublicSearchResult;
}
