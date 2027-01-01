import {
    SOURCES_PROTOCOL,
    sourcesScopeValidator,
    sourcesStateValidator,
} from "./sourcesScope";
import { unopenedSuppliedDocumentValidator } from "./suppliedLinks";

export { SOURCES_PROTOCOL } from "./sourcesScope";

import { commonOperationSuccessValidator } from "@convex/execution/operationContracts";
import {
    CONVEX_MAX_ARRAY_VALUES,
    MAX_CAPTURE_OBSERVED_METADATA_BYTES,
} from "@convex/resourcePolicy";
import { sourcesEnvelopeValidator } from "@convex/sourcesStartSettings";
import { getConvexSize, getDocumentSize, type Infer, v } from "convex/values";
import {
    documentTitleSelectionValidator,
    documentTitleValidator,
} from "./documentTitle";
import { sourceMaterialReferenceValidator } from "./sourceRetrievalPolicy";
import {
    coveragePresetValidator,
    documentaryEffectiveUsesValidator,
    preparedMaterialOutcomeValidator,
    type sourcesPreparationProgressValidator,
} from "./validators";

/** What the dossier gives with every document, whatever its layout. The agent is told exactly this list, and a screen test proves each item. */
export const documentFactsGivenToAnalyst = [
    "title",
    "source",
    "date when known",
] as const;

export { sourcesEnvelopeValidator };

export const observedDestinationValidator = v.object({
    url: v.string(),
    /** Untrusted words the page shows for the link; never evidence. */
    label: v.optional(v.string()),
    originText: v.string(),
    startOffset: v.number(),
    representationHash: v.string(),
});

const pageDeclarationValidator = v.object({
    kind: v.union(
        v.literal("canonical_url"),
        v.literal("based_on"),
        v.literal("publisher"),
        v.literal("author"),
        v.literal("copyright"),
    ),
    value: v.string(),
    origin: v.string(),
});
export type PageDeclaration = Infer<typeof pageDeclarationValidator>;

export const pageDeclarationsValidator = v.object({
    pageExamined: v.boolean(),
    items: v.array(pageDeclarationValidator),
    omittedCount: v.number(),
});
export type PageDeclarations = Infer<typeof pageDeclarationsValidator>;

type ObservedDestination = Infer<typeof observedDestinationValidator>;

/** Bytes the capture's observed links and page declarations occupy together. */
export function observedMetadataSize(
    observedDestinations: ReadonlyArray<ObservedDestination>,
    pageDeclarations?: PageDeclarations,
): number {
    return getDocumentSize({
        observedDestinations: [...observedDestinations],
        ...(pageDeclarations ? { pageDeclarations } : {}),
    });
}

/**
 * Keeps whole declarations in their order while they and the observed links fit
 * the capture metadata bound. A declaration that does not fit is counted as
 * omitted, never truncated, and never fails the read.
 *
 * Convex sizes are additive: an array or object adds its own constant overhead
 * plus each member, and a number always occupies the same size. Measuring each
 * declaration once is therefore exact for the final kept list and omitted count.
 */
export function boundedPageDeclarations(
    pageExamined: boolean,
    declarations: ReadonlyArray<PageDeclaration>,
    observedDestinations: ReadonlyArray<ObservedDestination>,
): PageDeclarations {
    const items: PageDeclaration[] = [];
    let size = observedMetadataSize(observedDestinations, {
        pageExamined,
        items,
        omittedCount: 0,
    });
    for (const declaration of declarations) {
        if (items.length >= CONVEX_MAX_ARRAY_VALUES) break;
        const declarationSize = getConvexSize(declaration);
        if (size + declarationSize > MAX_CAPTURE_OBSERVED_METADATA_BYTES)
            continue;
        items.push(declaration);
        size += declarationSize;
    }
    return {
        pageExamined,
        items,
        omittedCount: declarations.length - items.length,
    };
}

export const SOURCES_COVERAGE_VERSION = "sources_coverage_v1";
export const sourcesCoverageVersion = v.literal(SOURCES_COVERAGE_VERSION);
const sourcesCoveragePolicy = v.object({
    version: sourcesCoverageVersion,
    preset: coveragePresetValidator,
});
export const discoveryFocus = v.union(
    v.literal("mixed"),
    v.literal("official"),
    v.literal("independent"),
);
export const authorizedDiscovery = v.object({
    query: v.string(),
    focus: v.optional(discoveryFocus),
});

export const documentaryNeedValidator = v.object({
    id: v.string(),
    version: v.number(),
    information: v.string(),
    questionIds: v.array(v.string()),
    commonContext: v.boolean(),
});
export const documentaryQuoteValidator = v.object({
    captureId: sourceMaterialReferenceValidator.fields.captureId,
    passageOrder: v.number(),
    quotation: v.string(),
});
export const documentaryEvidenceSelectionValidator = v.object({
    readRequestId: v.id("agentOperationRequests"),
    passageOrder: v.number(),
});
export const documentaryContributionValidator = v.object({
    id: v.string(),
    version: v.number(),
    needIds: v.array(v.string()),
    statement: v.string(),
    period: v.string(),
    modality: v.string(),
    attribution: v.string(),
    kind: v.union(
        v.literal("asserted_fact"),
        v.literal("attributed_argument"),
        v.literal("forecast"),
        v.literal("context"),
    ),
    evidence: v.array(documentaryQuoteValidator),
});
export const documentaryFindingValidator = v.object({
    contributionId: v.string(),
    conclusion: v.union(
        v.literal("supported"),
        v.literal("documentary_conflict"),
        v.literal("not_established"),
    ),
    permittedUse: v.union(
        v.literal("documentary"),
        v.literal("attributed_argument_only"),
        v.literal("context_only"),
        v.literal("blocked"),
    ),
    diagnostic: v.string(),
});
const documentaryDispositionLabels = new Set<string>([
    ...documentaryFindingValidator.fields.conclusion.members.map(
        (item) => item.value,
    ),
    ...documentaryFindingValidator.fields.permittedUse.members.map(
        (item) => item.value,
    ),
    "restriction",
]);

/** Interpret whole-field placeholders for readers while preserving the recorded examination for audit. */
export function documentaryExplanation(diagnostic: string | null | undefined) {
    const text = diagnostic?.trim();
    if (!text || documentaryDispositionLabels.has(text.toLowerCase()))
        return null;
    const absent = /^(?:null|n\/a)$/i.test(text);
    const identifier =
        /^:[a-z0-9]*[0-9][a-z0-9]*:$/i.test(text) ||
        /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(text);
    return absent || identifier ? null : text;
}

export const documentaryRestrictionValidator = v.union(
    v.literal("attributed_argument_only"),
    v.literal("context_only"),
    v.literal("blocked"),
);
const documentaryScopedFindingValidator = v.object({
    conclusion: documentaryFindingValidator.fields.conclusion,
    permittedUse: documentaryFindingValidator.fields.permittedUse,
    diagnostic: v.union(v.string(), v.null()),
    needs: v.record(
        v.string(),
        documentaryFindingValidator.fields.permittedUse,
    ),
});
export const documentaryControlV3Validator = v.object({
    findings: v.record(v.string(), documentaryScopedFindingValidator),
    restrictions: v.array(
        v.object({
            targets: v.array(
                v.object({
                    contributionId: v.string(),
                    needId: v.union(v.string(), v.null()),
                }),
            ),
            maximumUse: documentaryRestrictionValidator,
            diagnostic: v.union(v.string(), v.null()),
        }),
    ),
});
export type DocumentaryControlV3 = Infer<typeof documentaryControlV3Validator>;
export type DocumentaryUse = Infer<
    typeof documentaryFindingValidator.fields.permittedUse
>;
export const documentaryExaminationValidator = v.union(
    v.object({
        state: v.literal("examined"),
        contractVersion: v.literal(3),
        control: documentaryControlV3Validator,
    }),
    v.object({
        state: v.literal("not_examined"),
        originalReference: v.id("agentExecutionEvents"),
        recordedUses: v.array(
            v.object({
                contributionId: v.string(),
                version: v.number(),
                permittedUse: documentaryFindingValidator.fields.permittedUse,
            }),
        ),
    }),
);
export type DocumentaryExaminationState = Infer<
    typeof documentaryExaminationValidator
>;
const documentaryUseStatusValidator = v.union(
    v.literal("support_with_restrictions"),
    v.literal("inspection_only"),
);
export const producerNature = v.union(
    v.literal("company"),
    v.literal("public_body"),
    v.literal("news_organization"),
    v.literal("research_or_analysis_firm"),
    v.literal("other_organization"),
    v.literal("individual"),
    v.literal("not_established"),
);
const producerStatementFields = {
    state: v.literal("stated"),
    name: v.string(),
    nature: producerNature,
    // A proposal from the model: nothing has verified that this site belongs to the named producer.
    officialWebsite: v.union(v.string(), v.null()),
};
const unestablishedProducerValidator = v.object({
    state: v.literal("not_established"),
});
export const documentProducerSelectionValidator = v.union(
    v.object({
        ...producerStatementFields,
        evidence: documentaryEvidenceSelectionValidator,
    }),
    unestablishedProducerValidator,
);
/** Who produced a document, as read from it; the passage is the quotation that names them. */
const documentProducerValidator = v.union(
    v.object({
        ...producerStatementFields,
        evidence: documentaryQuoteValidator,
    }),
    unestablishedProducerValidator,
);
export type DocumentProducer = Infer<typeof documentProducerValidator>;
/** Why a submitted producer statement was left out while its contributions were kept. */
const producerIssueValidator = v.object({
    path: v.string(),
    expected: v.string(),
});
export type ProducerIssue = Infer<typeof producerIssueValidator>;
export const documentaryQualificationOutput = v.object({
    kind: v.literal("documentary_qualification"),
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    captureId: sourceMaterialReferenceValidator.fields.captureId,
    contentHash: v.string(),
    version: v.number(),
    previousTaskId: v.optional(v.id("aiTaskResults")),
    contributions: v.array(documentaryContributionValidator),
    controlTaskId: v.id("aiTaskResults"),
    // Absent on documents qualified before the producer was stated; absence is not "not_established".
    producer: v.optional(documentProducerValidator),
    // The PDF's own title, accepted from the opening of its indexed passages.
    documentTitle: v.optional(documentTitleValidator),
});
const documentaryControlIdentity = {
    kind: v.literal("documentary_control"),
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    evidence: v.array(documentaryQuoteValidator),
    inputHash: v.string(),
};
export const documentaryControlOutput = v.object({
    ...documentaryControlIdentity,
    examination: documentaryExaminationValidator,
});
export function retainedDocumentaryControl(
    output: Infer<typeof documentaryControlOutput>,
) {
    return output.examination.state === "examined"
        ? output.examination.control
        : null;
}
/**
 * A need's documentary gap declaration: the points the examined material leaves missing, an
 * explicit finding that none is identifiable after examination, or an explicit statement that no
 * search or reading examined the need. It describes the need, never a technical failure or an
 * unread lead.
 */
export const statedGapValidator = v.object({
    kind: v.literal("stated"),
    points: v.array(
        v.object({
            missing: v.string(),
            detail: v.union(v.string(), v.null()),
        }),
    ),
});
/** A gap recorded before points existed: one paragraph, still read but never submitted again. */
export const earlierStatedGapValidator = v.object({
    kind: v.literal("stated"),
    statement: v.string(),
});
const unstatedGapValidators = [
    v.object({ kind: v.literal("none_identified") }),
    v.object({ kind: v.literal("not_examined") }),
] as const;
const documentaryGapDeclarationValidator = v.union(
    statedGapValidator,
    ...unstatedGapValidators,
);
export const recordedGapDeclarationValidator = v.union(
    statedGapValidator,
    earlierStatedGapValidator,
    ...unstatedGapValidators,
);
const needOutcomeValidator = v.object({
    needId: v.string(),
    gap: v.optional(recordedGapDeclarationValidator),
    unperformed: v.array(v.string()),
    workRequestIds: v.array(v.id("agentOperationRequests")),
});
export const preparedDocumentValidator = v.object({
    sourceId: sourceMaterialReferenceValidator.fields.sourceId,
    captureId: sourceMaterialReferenceValidator.fields.captureId,
    contentHash: v.string(),
    qualificationTaskId: v.id("aiTaskResults"),
    qualificationVersion: v.number(),
    contributions: v.array(v.object({ id: v.string(), version: v.number() })),
});
export const preparedContributionReferenceValidator = v.object({
    qualificationTaskId: v.id("aiTaskResults"),
    contributionId: v.string(),
    version: v.number(),
    sourceId: v.optional(sourceMaterialReferenceValidator.fields.sourceId),
    captureId: v.optional(sourceMaterialReferenceValidator.fields.captureId),
    contentHash: v.optional(v.string()),
});
const coverageReading = v.object({
    sourceId: sourceMaterialReferenceValidator.fields.sourceId,
    captureId: sourceMaterialReferenceValidator.fields.captureId,
    passageOrder: v.number(),
});
const preparedNeedOutcomeValidator = v.object({
    ...needOutcomeValidator.fields,
    contributions: v.array(preparedContributionReferenceValidator),
    coverageReadings: v.optional(v.array(coverageReading)),
});
export const documentaryAssessmentAuthorValidator = v.union(
    v.object({
        type: v.literal("agent"),
        missionId: v.id("agentMissions"),
        invocationId: v.id("agentInvocations"),
    }),
    v.object({ type: v.literal("system") }),
    v.object({ type: v.literal("unrecorded") }),
);
const documentaryAssessmentValidator = v.object({
    author: documentaryAssessmentAuthorValidator,
    verification: v.literal("not_semantically_reviewed"),
});
const coverageSearchOutcome = v.object({
    requestId: v.id("agentOperationRequests"),
    outcome: v.union(v.literal("performed"), v.literal("unperformed")),
    reasonCode: v.optional(v.string()),
});
export const sourcesCoverage = v.object({
    assessments: v.array(
        v.object({
            needId: v.string(),
            statement: v.string(),
            author: documentaryAssessmentAuthorValidator,
            readings: v.array(coverageReading),
        }),
    ),
    policy: sourcesCoveragePolicy,
    searches: v.array(
        coverageSearchOutcome.extend({
            ...authorizedDiscovery.fields,
            needIds: v.array(v.string()),
        }),
    ),
});
export const preparedMaterialValidator = v.object({
    version: v.literal(1),
    needListRevision: v.number(),
    outcome: preparedMaterialOutcomeValidator,
    documents: v.array(preparedDocumentValidator),
    needs: v.array(preparedNeedOutcomeValidator),
    /** Computed by code at the handoff; absent when every supplied document was opened. */
    unopenedSuppliedDocuments: v.optional(
        v.array(unopenedSuppliedDocumentValidator),
    ),
    documentaryAssessment: v.optional(documentaryAssessmentValidator),
    coveragePolicy: v.optional(sourcesCoveragePolicy),
    coverageSearches: v.optional(v.array(coverageSearchOutcome)),
    retentionAuthority: v.literal("system_mandate"),
    policyVersion: v.literal(SOURCES_PROTOCOL),
});
export const restrictedContributionValidator = v.object({
    qualificationTaskId: v.id("aiTaskResults"),
    contributionId: v.string(),
    version: v.number(),
    controlTaskId: v.id("aiTaskResults"),
    needId: v.optional(v.string()),
    permittedUse: v.optional(documentaryFindingValidator.fields.permittedUse),
});
export const preparedMaterialInspectionValidator = v.object({
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    needs: v.array(documentaryNeedValidator),
    material: v.union(preparedMaterialValidator, v.null()),
    documentaryAssessment: v.optional(
        v.union(documentaryAssessmentValidator, v.null()),
    ),
    restrictions: v.array(restrictedContributionValidator),
    nextCapability: v.literal("investigation_unavailable"),
});
export const documentaryRestrictionPreviewValidator = v.object({
    needIds: v.array(v.union(v.string(), v.null())),
    maximumUse: documentaryRestrictionValidator,
    diagnosticPreview: v.union(v.string(), v.null()),
    diagnosticComplete: v.boolean(),
});
const controlledSourcesProjectionValidator = v.object({
    sourceId: v.optional(v.id("sources")),
    sourceDecision: v.optional(
        v.union(
            v.literal("pending"),
            v.literal("accepted"),
            v.literal("rejected"),
        ),
    ),
    taskId: v.id("aiTaskResults"),
    captureId: v.id("sourceCaptures"),
    contentHash: v.string(),
    version: v.number(),
    controlTaskId: v.id("aiTaskResults"),
    limitations: v.array(v.string()),
    examination: v.optional(documentaryExaminationValidator.members[1]),
    contributionsTotal: v.number(),
    contributions: v.array(
        v.object({
            ...documentaryContributionValidator.fields,
            evidence: v.array(
                v.object({
                    captureId: v.id("sourceCaptures"),
                    passageOrder: v.number(),
                }),
            ),
            permittedUse: documentaryFindingValidator.fields.permittedUse,
            needs: v.optional(
                v.record(
                    v.string(),
                    documentaryFindingValidator.fields.permittedUse,
                ),
            ),
            useForThisNeed: documentaryFindingValidator.fields.permittedUse,
            useStatusForThisNeed: documentaryUseStatusValidator,
            finding: v.union(
                documentaryFindingValidator,
                v.object({
                    contributionId: v.string(),
                    conclusion: documentaryFindingValidator.fields.conclusion,
                    diagnostic: v.union(v.string(), v.null()),
                    reportedUse:
                        documentaryFindingValidator.fields.permittedUse,
                }),
                v.null(),
            ),
            restrictions: v.optional(
                v.array(documentaryRestrictionPreviewValidator),
            ),
            checkRestrictions: v.array(restrictedContributionValidator),
        }),
    ),
});
const unexaminedCapture = v.object({
    state: v.literal("not_examined"),
    originalReference: v.optional(v.id("agentExecutionEvents")),
});
const captureQualificationIdentity = {
    taskId: v.id("aiTaskResults"),
    version: v.number(),
    captureId: v.id("sourceCaptures"),
    controlTaskId: v.id("aiTaskResults"),
};
const captureContributionIdentity = {
    id: v.string(),
    version: v.number(),
    permittedUse: documentaryFindingValidator.fields.permittedUse,
};
export const documentaryUseOrder = [
    "documentary",
    "attributed_argument_only",
    "context_only",
    "blocked",
] as const;
export const captureExaminationValidator = v.union(
    unexaminedCapture,
    v.object({
        state: v.literal("examined"),
        qualification: v.object({
            ...captureQualificationIdentity,
            restrictionCount: v.number(),
            needOrder: v.array(v.string()),
            useOrder: v.array(documentaryFindingValidator.fields.permittedUse),
            reference: v.optional(v.id("agentExecutionEvents")),
            contributions: v.array(
                v.object({
                    ...captureContributionIdentity,
                    usesByNeed: v.array(v.union(v.number(), v.null())),
                    restrictions: v.array(
                        documentaryRestrictionPreviewValidator
                            .omit("needIds")
                            .extend({
                                needIndexes: v.array(
                                    v.union(v.number(), v.null()),
                                ),
                            }),
                    ),
                }),
            ),
        }),
    }),
);
export const retainedCaptureExaminationValidator = captureExaminationValidator;
/**
 * What an agent reads about one need. Every list covers that need only and has a `<name>Total` for the
 * whole need, which stays the same in every part of a long result. Its contributions are listed once,
 * in `controlledDocuments`; `contributionCounts` is their only count for the need.
 */
export const preparedNeedInspectionValidator = v.object({
    preparationId: preparedMaterialInspectionValidator.fields.preparationId,
    needListRevision: v.number(),
    need: v.object({
        ...documentaryNeedValidator.fields,
        questionIdsTotal: v.number(),
    }),
    outcome: v.object({
        ...preparedNeedOutcomeValidator.omit("contributions").fields,
        gap: v.optional(
            v.union(
                statedGapValidator.extend({ pointsTotal: v.number() }),
                earlierStatedGapValidator,
                ...unstatedGapValidators,
            ),
        ),
        unperformedTotal: v.number(),
        workRequestIdsTotal: v.number(),
        coverageReadingsTotal: v.optional(v.number()),
    }),
    documentaryAssessment: v.optional(documentaryAssessmentValidator),
    controlledDocuments: v.array(controlledSourcesProjectionValidator),
    controlledDocumentsTotal: v.number(),
    restrictions: v.array(restrictedContributionValidator),
    restrictionsTotal: v.number(),
    nextCapability: preparedMaterialInspectionValidator.fields.nextCapability,
    contributionCounts: v.object({
        total: v.number(),
        /** `total` without the contributions blocked for this need. */
        usable: v.number(),
        /** Covers the whole need in every part, so its values always add up to `total`. */
        byUseForThisNeed: documentaryEffectiveUsesValidator,
        inThisResult: v.number(),
        notReturnable: v.number(),
        remaining: v.number(),
    }),
    unreturnedContributions: v.optional(
        v.array(
            v.object({
                qualificationTaskId: v.id("aiTaskResults"),
                contributionId: v.string(),
                version: v.number(),
                permittedUse: documentaryFindingValidator.fields.permittedUse,
                useForThisNeed: documentaryFindingValidator.fields.permittedUse,
                reason: v.literal("operation_result_capacity"),
            }),
        ),
    ),
    continuation: v.optional(v.string()),
});
/** Reading exposes bounded status and exact references; full snapshots stay with their owners. */
const retainedDocumentaryStatusValidator = v.object({
    capture: v.object({
        _id: sourceMaterialReferenceValidator.fields.captureId,
        contentHash: v.string(),
        readingCompleteness: v.optional(
            v.union(v.literal("complete"), v.literal("partial")),
        ),
        representationCompleteness: v.optional(
            v.union(v.literal("complete"), v.literal("partial")),
        ),
        /** Absent on retained results; absence and null both mean unknown. */
        captureOmittedPassageCount: v.optional(v.union(v.number(), v.null())),
        observedDestinationCount: v.number(),
    }),
    observedDestinations: v.optional(
        v.array(
            v.object({
                index: v.number(),
                urlPreview: v.string(),
                originPreview: v.string(),
            }),
        ),
    ),
    qualification: v.union(
        v.null(),
        v.object({
            taskId: v.id("aiTaskResults"),
            version: v.number(),
            controlTaskId: v.id("aiTaskResults"),
            coherence: v.boolean(),
            limitationsCount: v.number(),
            contributions: v.array(
                v.object({
                    id: v.string(),
                    version: v.number(),
                    permittedUse:
                        documentaryFindingValidator.fields.permittedUse,
                    diagnosticPreview: v.string(),
                    diagnosticComplete: v.boolean(),
                    restrictionCount: v.number(),
                }),
            ),
        }),
    ),
});
export const documentaryStatusValidator = v.object({
    ...retainedDocumentaryStatusValidator.fields,
    examination: v.optional(captureExaminationValidator),
});
export const sourcesPreparationValidator = v.object({
    restrictedContributions: v.array(restrictedContributionValidator),
    protocol: v.literal(SOURCES_PROTOCOL),
    phase: v.union(v.literal("initial"), v.literal("investigation_complement")),
    needListRevision: v.number(),
    needs: v.array(documentaryNeedValidator),
    envelope: sourcesEnvelopeValidator,
    coveragePolicy: v.optional(sourcesCoveragePolicy),
    searches: v.number(),
    acquisitions: v.number(),
    controls: v.number(),
    captureIds: v.array(sourceMaterialReferenceValidator.fields.captureId),
    qualifications: v.array(v.id("aiTaskResults")),
    work: v.array(
        v.object({
            requestId: v.id("agentOperationRequests"),
            sourceId: v.optional(
                sourceMaterialReferenceValidator.fields.sourceId,
            ),
            kind: v.string(),
            needIds: v.array(v.string()),
            discovery: v.optional(authorizedDiscovery),
        }),
    ),
    result: v.optional(preparedMaterialValidator),
});
export const qualificationObservations = v.object({
    contributionObservations: v.array(
        v.object({
            taskId: v.id("aiTaskResults"),
            captureId: v.id("sourceCaptures"),
            contributions: v.array(
                v.object({ id: v.string(), version: v.number() }),
            ),
        }),
    ),
});

export const sourcesOperationAdmission = v.object({
    activeWork: v.object({
        qualificationInputVersion: v.literal("observed_v1"),
        ...qualificationObservations.fields,
    }),
});

export const sourcesCompletionAdmission = v.object({
    activeWork: v.object({
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        needListRevision: v.number(),
        work: v.array(
            sourcesPreparationValidator.fields.work.element.pick(
                "requestId",
                "needIds",
            ),
        ),
    }),
});
const needInput = { needId: v.string() };
export const discoverSourcesInput = v.object({
    ...needInput,
    ...authorizedDiscovery.fields,
});
export const materializedQualificationInput = v.object({
    sourceId: sourceMaterialReferenceValidator.fields.sourceId,
    captureId: sourceMaterialReferenceValidator.fields.captureId,
    expectedTaskId: v.union(v.id("aiTaskResults"), v.null()),
    changes: v.array(
        v.object({
            contributionId: v.optional(v.string()),
            expectedVersion: v.optional(v.number()),
            distinctFromExisting: v.optional(v.boolean()),
            contribution: v.object({
                needIds: v.array(v.string()),
                statement: v.string(),
                period: v.string(),
                modality: v.string(),
                attribution: v.string(),
                kind: documentaryContributionValidator.fields.kind,
                evidence: v.array(documentaryQuoteValidator),
            }),
        }),
    ),
});
export const qualificationSubmissionInput = v.object({
    ...materializedQualificationInput.fields,
    // Optional so earlier retained requests stay valid and a correction can keep the recorded statement.
    producer: v.optional(documentProducerSelectionValidator),
    // Optional so earlier retained requests stay valid and a correction can keep the recorded title.
    documentTitle: v.optional(documentTitleSelectionValidator),
    changes: v.array(
        v.object({
            ...materializedQualificationInput.fields.changes.element.fields,
            contribution: v.object({
                ...materializedQualificationInput.fields.changes.element.fields
                    .contribution.fields,
                evidence: v.array(documentaryEvidenceSelectionValidator),
            }),
        }),
    ),
});
const materializedDocumentaryCheckInput = v.object({
    ...needInput,
    sourceId: sourceMaterialReferenceValidator.fields.sourceId,
    proposition: v.string(),
    evidence: v.array(documentaryQuoteValidator),
    targets: v.optional(
        v.array(
            v.object({
                qualificationTaskId: v.id("aiTaskResults"),
                contributionId: v.string(),
                version: v.number(),
                needId: v.optional(v.string()),
            }),
        ),
    ),
});
export const documentaryCheckInput = v.object({
    ...materializedDocumentaryCheckInput.fields,
    evidence: v.array(documentaryEvidenceSelectionValidator),
});
export const sourcesOperationValidator = v.union(
    v.object({
        kind: v.literal("discover_sources_for_need"),
        ...discoverSourcesInput.fields,
    }),
    v.object({
        kind: v.literal("submit_documentary_qualification"),
        ...qualificationSubmissionInput.fields,
    }),
    v.object({
        kind: v.literal("request_documentary_check"),
        ...documentaryCheckInput.fields,
    }),
);
export const sourcesCompletionValidator = v.object({
    kind: v.literal("complete"),
    needListRevision: v.number(),
    needs: v.array(needOutcomeValidator),
    workingNotes: v.optional(v.string()),
});
const proposedNeedValidator = v.object({
    needId: needOutcomeValidator.fields.needId,
    gap: documentaryGapDeclarationValidator,
    unperformed: needOutcomeValidator.fields.unperformed,
    readRequestIds: v.optional(v.array(v.id("agentOperationRequests"))),
});
export const sourcesCompletionProposalValidator = v.object({
    kind: v.literal("complete"),
    needs: v.array(proposedNeedValidator),
    workingNotes: v.optional(v.string()),
});
const sourcesResultValidator = v.object({
    kind: v.literal("sources_v1"),
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    material: preparedMaterialValidator,
});
export const sourcesSchemas = {
    id: v.literal("sources_v1"),
    scope: sourcesScopeValidator,
    state: sourcesStateValidator,
    completion: v.union(
        // Recorded proposals may hold an earlier gap; the agent's own schema accepts points only.
        sourcesCompletionProposalValidator.extend({
            needs: v.array(
                proposedNeedValidator.extend({
                    gap: recordedGapDeclarationValidator,
                }),
            ),
        }),
        sourcesCompletionValidator,
    ),
    result: sourcesResultValidator,
    // Historical requests retain their original bytes; current operation bindings admit selections only.
    operation: v.union(
        ...sourcesOperationValidator.members,
        v.object({
            kind: v.literal("submit_documentary_qualification"),
            ...materializedQualificationInput.fields,
        }),
        v.object({
            kind: v.literal("request_documentary_check"),
            ...materializedDocumentaryCheckInput.fields,
        }),
    ),
    pin: v.object({
        kind: v.literal("sources_v1"),
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        needListRevision: v.number(),
    }),
    // Input fields the executor derives for a model call; model-visible history omits them.
    executorInputFields: {
        submit_documentary_qualification: [
            ["expectedTaskId"],
            ["changes", "expectedVersion"],
        ],
    },
    success: commonOperationSuccessValidator,
};
export type SourcesOperation = Infer<typeof sourcesOperationValidator>;
export type SourcesPreparation = Infer<typeof sourcesPreparationValidator>;
export type DocumentaryContribution = Infer<
    typeof documentaryContributionValidator
>;

export const documentarySubmissionValue = v.object({
    taskId: v.id("aiTaskResults"),
    controlVersion: v.literal(3),
    reference: v.id("agentExecutionEvents"),
    producerIssue: v.optional(producerIssueValidator),
    titleIssue: v.optional(producerIssueValidator),
    restrictionCount: v.number(),
    needOrder: v.array(v.string()),
    effectiveContributions: v.array(
        v.object({
            id: v.string(),
            version: v.number(),
            permittedUse: documentaryFindingValidator.fields.permittedUse,
            // Each entry follows needOrder; null means the contribution did not address that need.
            usesByNeed: v.array(
                v.union(
                    v.null(),
                    documentaryFindingValidator.fields.permittedUse,
                ),
            ),
        }),
    ),
});
const sourceMembershipValidator = v.union(
    v.literal("pending"),
    v.literal("retained"),
    v.literal("not_retained"),
    v.literal("excluded"),
);
export const documentaryContributionTallyValidator = v.object({
    total: v.number(),
    kinds: v.object({
        asserted_fact: v.number(),
        attributed_argument: v.number(),
        forecast: v.number(),
        context: v.number(),
    }),
    supported: v.number(),
    conflict: v.number(),
    notEstablished: v.number(),
    unchecked: v.number(),
    restricted: v.number(),
    effectiveUses: documentaryEffectiveUsesValidator,
    inspectionOnly: v.number(),
});

export type SourceMembership = Infer<typeof sourceMembershipValidator>;
export type DocumentaryContributionTally = Infer<
    typeof documentaryContributionTallyValidator
>;
export type SourcesPreparationProgress = Infer<
    typeof sourcesPreparationProgressValidator
>;

const sourceCaptureIdentityValidator = v.object({
    captureId: preparedDocumentValidator.fields.captureId,
    contentHash: v.union(
        preparedDocumentValidator.fields.contentHash,
        v.null(),
    ),
});
export type SourceCaptureIdentity = Infer<
    typeof sourceCaptureIdentityValidator
>;
export const sourceDocumentStateValidator = v.object({
    preparationId: v.id("sourceSelectionProposalRebuilds"),
    capture: v.union(sourceCaptureIdentityValidator, v.null()),
    membership: sourceMembershipValidator,
    retainedSnapshot: v.union(
        v.object({
            needListRevision: v.number(),
            captureId: preparedDocumentValidator.fields.captureId,
            contentHash: preparedDocumentValidator.fields.contentHash,
            qualificationTaskId:
                preparedDocumentValidator.fields.qualificationTaskId,
            qualificationVersion:
                preparedDocumentValidator.fields.qualificationVersion,
        }),
        v.null(),
    ),
    qualification: v.union(
        v.object({ status: v.literal("not_recorded") }),
        v.object({
            status: v.literal("recorded"),
            taskId: preparedDocumentValidator.fields.qualificationTaskId,
            version: preparedDocumentValidator.fields.qualificationVersion,
            captureId: preparedDocumentValidator.fields.captureId,
            contentHash: preparedDocumentValidator.fields.contentHash,
        }),
    ),
    contextOnly: v.boolean(),
    contributions: v.union(documentaryContributionTallyValidator, v.null()),
    limitations: v.array(v.string()),
});
export type SourceDocumentState = Infer<typeof sourceDocumentStateValidator>;
