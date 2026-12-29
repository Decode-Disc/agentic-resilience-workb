import {
    ACQUIRE_DOCUMENT,
    READ_IN_CONTEXT,
    SEARCH_AVAILABLE_MATERIAL,
} from "@convex/execution/operationNames";
import { operationResultValidator } from "@convex/execution/operationResults";
import { guideToolParameters } from "@convex/execution/toolParameterGuidance";
import { MAX_OPERATION_RESULT_BYTES } from "@convex/resourcePolicy";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import { z } from "zod";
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
                /** Untrusted words the page shows for the link; never evidence. */
                label: v.optional(v.string()),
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

const indexedPageText = z.object({
    text: z.string(),
    range: z.object({ startOffset: z.number() }),
    indexedPassages: z
        .array(
            z.object({
                exactQuote: z.string(),
                range: z.object({
                    startOffset: z.number(),
                    endOffset: z.number(),
                }),
            }),
        )
        .min(1),
});

/**
 * The model's view of a documentary page, which sends each covered character once: the indexed passages keep their
 * exact quotations and passage orders, and only the page text none of them covers accompanies them, in place of `text`.
 * The retained result keeps `text`, which citations and displayed excerpts read.
 */
export function documentaryPageModelValue(value: unknown): unknown {
    const page = indexedPageText.safeParse(value);
    if (!page.success) return value;
    const { text, indexedPassages } = page.data;
    const pageStart = page.data.range.startOffset;
    const pageEnd = pageStart + text.length;
    // Only a quotation equal to the page text at its range covers it, so no character is dropped on trust.
    const covered = indexedPassages
        .filter(
            ({ exactQuote, range }) =>
                range.startOffset >= pageStart &&
                text.slice(
                    range.startOffset - pageStart,
                    range.endOffset - pageStart,
                ) === exactQuote,
        )
        .map(({ range }) => range)
        .sort((a, b) => a.startOffset - b.startOffset);
    const textOutsidePassages = [];
    let coveredEnd = pageStart;
    // The empty range at the end of the page closes the last uncovered part.
    for (const next of [
        ...covered,
        { startOffset: pageEnd, endOffset: pageEnd },
    ]) {
        const part = text.slice(
            coveredEnd - pageStart,
            next.startOffset - pageStart,
        );
        if (part.trim())
            textOutsidePassages.push({
                range: {
                    startOffset: coveredEnd,
                    endOffset: next.startOffset,
                },
                text: part,
            });
        // Tables overlap and nest: a passage ending earlier must not reopen covered text.
        coveredEnd = Math.max(coveredEnd, next.endOffset);
    }
    const { text: _text, ...rest } = value as Record<string, unknown>;
    const sent = textOutsidePassages.length
        ? { ...rest, textOutsidePassages }
        : rest;
    // Ranges around very many tiny parts can outweigh the repeated text: a page that would no longer fit one result
    // is sent as retained.
    return new TextEncoder().encode(JSON.stringify(sent)).length <=
        MAX_OPERATION_RESULT_BYTES
        ? sent
        : value;
}

/** One reference read shared by both context wires, so its guidance is stated once. */
const referencedRead = {
    inputValidator: referencedReadInput,
    inputZodSchema: guideToolParameters(convexToZod(referencedReadInput), {
        reference:
            "An issued document, search-match or nextReference value to open.",
    }),
};
/** Where a returned page's text is, stated once for both context wires. */
const pageTextGuidance =
    "A page with indexedPassages gives its text there: each exactQuote can be cited by its passageOrder, passages may overlap, and textOutsidePassages holds only what no passage covers, such as headings, which no passageOrder cites. Without any such passage the page is in text, and a focal read also names its matched indexedPassage.";
const scopedContextWire = {
    description: `Open saved document text at an issued reference. Returns exact page text, capture provenance and a scoped documentary examination when performed for that capture. ${pageTextGuidance} Use needOrder for need positions and useOrder for permission indexes in usesByNeed. A null use means the contribution did not address that need, and a null restriction index applies to the whole contribution. Use reference or a passageOrder to cite the text, or nextReference to read further.`,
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
    description: `Open saved document text at an issued reference. Returns exact page text, character range, capture identity, recorded dates and representation completeness. ${pageTextGuidance} Use reference or a passageOrder to cite the text, or nextReference to read further.`,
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
