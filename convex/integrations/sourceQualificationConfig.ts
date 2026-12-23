import type { Doc } from "@convex/_generated/dataModel";
import type { ModelRoute } from "./modelRouting";
export type SourceQualificationRoute = ModelRoute & {
    executionPlanVersion?: Doc<"sourceSelectionProposalRebuilds">["executionPlanVersion"];
};
