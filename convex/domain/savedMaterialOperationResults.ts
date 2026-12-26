import {
    ACQUIRE_DOCUMENT,
    READ_IN_CONTEXT,
    SEARCH_AVAILABLE_MATERIAL,
} from "@convex/execution/operationNames";
import { operationResultValidator } from "@convex/execution/operationResults";
import { guideToolParameters } from "@convex/execution/toolParameterGuidance";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import {
    captureRepresentationCompleteness,
    documentaryRange,
    referencedReadInput,
    referencedSearchInput,
} from "./savedMaterialOperations";
import {
    modelSourceDocumentMetadataValidator,
    sourceMaterialReferenceValidator,
} from "./sourceRetrievalPolicy";
import {
    captureExaminationValidator,
    retainedCaptureExaminationValidator,
} from "./sourcesContracts";
export const acquireDocumentResult = operationResultValidator(
    v.object({
        kind: v.literal(ACQUIRE_DOCUMENT),
        ...sourceMaterialReferenceValidator.fields,
        canonicalUrl: v.string(),
        document: modelSourceDocumentMetadataValidator,
        representationCompleteness: captureRepresentationCompleteness,
        retrievedAt: v.number(),
        indexStatus: v.union(v.literal("not_indexed"), v.literal("indexed")),
        readingReference: v.string(),
    }),
);

const displayedMaterial = {
    ...sourceMaterialReferenceValidator.fields,
    document: modelSourceDocumentMetadataValidator,
    canonicalUrl: v.string(),
    representationCompleteness: captureRepresentationCompleteness,
    retrievedAt: v.union(v.number(), v.null()),
};

export const referencedSearchResult = v.object({
    ...displayedMaterial,
    kind: v.literal(SEARCH_AVAILABLE_MATERIAL),
    passages: v.array(
        v.object({
            reference: v.string(),
            passageOrder: v.number(),
            exactQuote: v.string(),
            range: documentaryRange,
            headingPath: v.array(v.string()),
        }),
    ),
    continuation: v.optional(v.string()),
    limitReached: v.boolean(),
});

const retainedReferencedContextResult = v.object({
    ...displayedMaterial,
    kind: v.literal(READ_IN_CONTEXT),
    reference: v.string(),
    nextReference: v.optional(v.string()),
    readKind: v.union(v.literal("beginning"), v.literal("context")),
    range: documentaryRange,
    text: v.string(),
    captureCharacters: v.number(),
    observedDestinations: v.optional(
        v.array(
            v.object({
                urlPreview: v.string(),
                acquisitionReference: v.string(),
            }),
        ),
    ),
    indexedPassage: v.optional(
        v.object({
            passageOrder: v.number(),
            exactQuote: v.string(),
        }),
    ),
    indexedPassages: v.optional(
        v.array(
            v.object({
                passageOrder: v.number(),
                exactQuote: v.string(),
                range: documentaryRange,
                headingPath: v.array(v.string()),
            }),
        ),
    ),
});

export const referencedContextResult = v.object({
    ...retainedReferencedContextResult.fields,
    examination: v.optional(captureExaminationValidator),
});
/** One reference read shared by both context wires, so its guidance is stated once. */
const referencedRead = {
    inputValidator: referencedReadInput,
    inputZodSchema: guideToolParameters(convexToZod(referencedReadInput), {
        reference:
            "An issued document, search-match or nextReference value to open.",
    }),
};
const scopedContextWire = {
    description:
        "Open saved document text at an issued reference. Returns exact text, capture provenance, citable indexedPassages (or focal indexedPassage) with passageOrder values when indexed, and a scoped documentary examination when performed for that capture. Use needOrder for need positions and useOrder for permission indexes in usesByNeed. A null use means the contribution did not address that need, and a null restriction index applies to the whole contribution. Use its passage reference or returned passageOrder to cite the text, or nextReference to read further.",
    ...referencedRead,
    resultValidator: operationResultValidator(referencedContextResult),
};
export const searchAvailableMaterialResult = operationResultValidator(
    referencedSearchResult,
);
export const readInContextResult = operationResultValidator(
    referencedContextResult.extend({
        examination: v.optional(retainedCaptureExaminationValidator),
    }),
);

const searchWire = {
    description: `Search one saved document. Returns exact displayed quotations, their references and indexed passage orders. Use a quotation's reference with ${READ_IN_CONTEXT} to open the match. Empty results establish no documentary absence.`,
    inputValidator: referencedSearchInput,
    inputZodSchema: guideToolParameters(convexToZod(referencedSearchInput), {
        reference: "Issued reference of the saved document to search.",
        query: "Nonblank search terms.",
        continuation:
            "Omit for the first page. To see more matches, copy the previous result's continuation unchanged with the same reference and query.",
    }),
    resultValidator: operationResultValidator(referencedSearchResult),
};
const contextWire = {
    description:
        "Open saved document text at an issued reference. Returns the exact displayed text, character range, capture identity, recorded dates, representation completeness, and any citable indexedPassages (or focal indexedPassage) with passageOrder values when indexed. Use the returned passage reference or passageOrder when citing displayed text, or nextReference to read further.",
    ...referencedRead,
    resultValidator: operationResultValidator(retainedReferencedContextResult),
};

export function savedMaterialWireContract(
    name: string,
    scopedExamination = false,
) {
    if (name === READ_IN_CONTEXT && scopedExamination) return scopedContextWire;
    return name === SEARCH_AVAILABLE_MATERIAL
        ? searchWire
        : name === READ_IN_CONTEXT
          ? contextWire
          : undefined;
}
