import { operationResultValidator } from "@convex/execution/operationResults";
import { v } from "convex/values";
import { modelSourceDocumentMetadataValidator } from "./sourceRetrievalPolicy";
import { documentarySubmissionValue } from "./sourcesContracts";
export const discoveryResult = operationResultValidator(
    v.object({
        needId: v.string(),
        query: v.string(),
        inserted: v.number(),
        total: v.number(),
        /** Provider results that fit no further dossier capacity and have no source id. */
        notAdded: v.number(),
        documents: v.array(
            v.object({
                sourceId: v.id("sources"),
                status: v.union(v.literal("new"), v.literal("already_known")),
                url: v.string(),
                ...modelSourceDocumentMetadataValidator.fields,
                searchExcerpt: v.optional(v.string()),
                acquisitionReference: v.string(),
            }),
        ),
    }),
);
export const documentarySubmissionResult = operationResultValidator(
    documentarySubmissionValue,
);
