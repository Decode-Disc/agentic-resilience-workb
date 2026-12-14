import { operationResultValidator } from "@convex/execution/operationResults";
import { v } from "convex/values";
import { documentarySubmissionValue } from "./sourcesContracts";
export const discoveryResult = operationResultValidator(
    v.object({
        needId: v.string(),
        query: v.string(),
        inserted: v.number(),
        total: v.number(),
    }),
);
export const documentarySubmissionResult = operationResultValidator(
    documentarySubmissionValue,
);
