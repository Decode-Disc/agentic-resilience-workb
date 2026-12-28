import { internal } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { resumeInterruptedAcquisition } from "@convex/domain/interruptedAcquisition";
import {
    acquireDocumentResult,
    documentaryPageModelValue,
    readInContextResult,
    savedMaterialWireContract,
    searchAvailableMaterialResult,
} from "@convex/domain/savedMaterialOperationResults";
import { commonRefusals } from "@convex/execution/commonRefusals";
import type {
    AgentOperationDefinition,
    NamedAgentOperation,
} from "@convex/execution/executionProtocol";
import {
    defineOperation,
    operationsRegistry,
} from "@convex/execution/executionProtocol";
import { operationReuseIdentity } from "@convex/execution/missionData";
import {
    ACQUIRE_DOCUMENT,
    READ_IN_CONTEXT,
    SEARCH_AVAILABLE_MATERIAL,
} from "@convex/execution/operationNames";
import { guideToolParameters } from "@convex/execution/toolParameterGuidance";
import { v } from "convex/values";
import { convexToZod } from "convex-helpers/server/zod4";
import { validate } from "convex-helpers/validators";
import {
    resolveFramingAcquisition,
    resolveSourcesAcquisition,
    sourcesAcquisitionRetry,
} from "./documentaryAccess";
import { documentaryRefusals } from "./documentaryRefusals";
import {
    executeReferencedMaterialOperation,
    resolveDocumentaryMaterialReference,
    resolveDocumentaryPinCapture,
} from "./savedMaterial";
import {
    acquireDocumentInput,
    documentaryReference,
    referencedSavedMaterialOperation,
} from "./savedMaterialOperations";
import {
    shownDatesValid,
    sourceMaterialReferenceValidator,
} from "./sourceRetrievalPolicy";

export const acquireDocumentOperation: NamedAgentOperation<
    typeof ACQUIRE_DOCUMENT
> = defineOperation(ACQUIRE_DOCUMENT, {
    effectKind: "durable_effect",
    version: 1,
    description:
        "Acquire one observed public document. Use an issued acquisition reference or an exact URL from the active analyst's message. Use an issued refresh reference when a new representation is needed. Returns document metadata and a reading reference.",
    inputValidator: acquireDocumentInput,
    inputZodSchema: guideToolParameters(convexToZod(acquireDocumentInput), {
        reference:
            "Identifies the document to acquire; the tool description states which issued references or exact URLs are accepted.",
    }),
    resultValidator: acquireDocumentResult,
    unknownOutcome: commonRefusals.unavailable("operation_outcome_unknown"),
    identity: operationReuseIdentity,
    retryUnavailable: sourcesAcquisitionRetry,
    resumeInterrupted: resumeInterruptedAcquisition,
    scheduledAction: internal.sourceCaptureActions.acquireDocument,
    async pin(ctx, mission, input, _runId, admitted) {
        if (input.kind !== "acquire_document")
            return commonRefusals.unavailable("operation_not_allowed");
        const { pin } =
            mission.definitionId === "sources_v1"
                ? await resolveSourcesAcquisition(
                      ctx,
                      mission,
                      input.reference,
                      admitted,
                  )
                : await resolveFramingAcquisition(
                      ctx,
                      mission,
                      input.reference,
                  );
        return { kind: "available", pin };
    },
    async validateOutcome(request, outcome, { db }) {
        if (outcome.kind !== "success") return outcome;
        const value = acquireDocumentResult.parse(
            JSON.parse(outcome.valueJson),
        );
        const [source, capture] = await Promise.all([
            db.get(value.sourceId),
            db.get(value.captureId),
        ]);
        const pin = request.pin;
        if (
            pin?.kind !== "documentary_v1" ||
            request.input.kind !== "acquire_document" ||
            pin.target.kind !== "acquisition" ||
            source?.runId !== request.runId ||
            source?.canonicalUrl !== pin.target.canonicalUrl ||
            capture?.protocol !== "documentary_v1" ||
            capture.runId !== request.runId ||
            capture.sourceId !== source._id ||
            capture.requestedUrl !== source.canonicalUrl ||
            capture.requestInputHash !== pin.target.requestInputHash ||
            capture.status !== "committed" ||
            !capture.storageId ||
            capture.contentHash !== value.contentHash ||
            value.canonicalUrl !== capture.requestedUrl ||
            capture.retrievedAt !== value.retrievedAt ||
            capture.representationCompleteness !==
                value.representationCompleteness ||
            !capture.document ||
            capture.document.title !== value.document.title ||
            capture.document.form !== value.document.form ||
            !shownDatesValid(value.document, source.dateEvidence) ||
            value.readingReference !==
                documentaryReference({
                    issuer: "operation",
                    operationId: request._id,
                    item: "document",
                }) ||
            ("captureId" in outcome && outcome.captureId !== value.captureId)
        )
            return documentaryRefusals.refused("capture_identity_conflict");
        return outcome;
    },
});

const savedMaterialOperationBehavior: Pick<
    Extract<
        AgentOperationDefinition,
        { effectKind: "durable_effect"; execute: unknown }
    >,
    "effectKind" | "pin" | "execute" | "validateOutcome" | "identity"
> = {
    effectKind: "durable_effect",
    identity: operationReuseIdentity,
    async execute(ctx, args) {
        if (!validate(referencedSavedMaterialOperation, args.input))
            return {
                outcome: commonRefusals.refused("operation_not_allowed"),
            };
        if (!args.requestId)
            return {
                outcome: commonRefusals.refused("request_unavailable"),
            };
        return {
            outcome: await executeReferencedMaterialOperation(ctx, {
                ...args,
                requestId: args.requestId,
                input: args.input,
            }),
        };
    },
    async validateOutcome(request, outcome, ctx) {
        if (request.pin?.kind !== "documentary_v1")
            return documentaryRefusals.refused("capture_identity_conflict");
        if (outcome.kind !== "success") return outcome;
        const value: unknown = JSON.parse(outcome.valueJson);
        const wire = savedMaterialWireContract(request.input.kind);
        const capture = await resolveDocumentaryPinCapture(
            ctx,
            request.pin.target,
        );
        if (
            !wire?.resultValidator.safeParse(value).success ||
            !validate(sourceMaterialReferenceValidator, value, {
                db: ctx.db,
                allowUnknownFields: true,
            }) ||
            capture?.runId !== request.runId ||
            capture?.status !== "committed" ||
            value.sourceId !== capture.sourceId ||
            value.captureId !== capture._id ||
            value.contentHash !== capture.contentHash ||
            ("captureId" in outcome && outcome.captureId !== value.captureId)
        )
            return documentaryRefusals.refused("capture_identity_conflict");
        return outcome;
    },
    async pin(ctx: QueryCtx, mission: Doc<"agentMissions">, input) {
        if (!validate(referencedSavedMaterialOperation, input))
            return commonRefusals.unavailable("operation_not_allowed");
        const { pin } = await resolveDocumentaryMaterialReference(
            ctx,
            mission,
            input,
        );
        return { kind: "available", pin };
    },
};

const readingProvenanceGuidance =
    "The document field supplies recorded title, form and date metadata: dateKind distinguishes filing from publication, and null dates are unknown. Acquisition time is not a document date or reporting period. limitReached concerns the returned passage page, not a mission or reading allowance; use continuation for more passages. Saved-material reading does not consume external discovery allowance, but authority and overall execution limits still apply. Continuations are pagination data, not documentary evidence.";

const searchAvailableMaterialOperation: NamedAgentOperation<
    typeof SEARCH_AVAILABLE_MATERIAL
> = defineOperation(SEARCH_AVAILABLE_MATERIAL, {
    ...savedMaterialOperationBehavior,
    materialRead: true,
    version: 1,
    description: `Search one authorized saved capture with a nonblank query. Returns exact quotations and passageOrder locators; only returned locators can be read with ${READ_IN_CONTEXT}. Empty matches do not prove documentary absence. Inspect capture completeness and response omissions before concluding coverage. Copy continuation unchanged with the same source and query to read the next page; it never restarts on another capture. ${readingProvenanceGuidance}`,
    inputValidator: v
        .object({
            sourceId: sourceMaterialReferenceValidator.fields.sourceId,
            query: v.string(),
            continuation: v.optional(v.string()),
        })
        .partial()
        .extend({
            reference: v.optional(v.string()),
            query: v.string(),
        }),
    resultValidator: searchAvailableMaterialResult,
});

const readInContextOperation: NamedAgentOperation<typeof READ_IN_CONTEXT> =
    defineOperation(READ_IN_CONTEXT, {
        ...savedMaterialOperationBehavior,
        materialRead: true,
        version: 1,
        description: `Read a passageOrder returned by ${SEARCH_AVAILABLE_MATERIAL} in the same capture. Returns an exact quotation with paged context; optionally request a range in capture character offsets that includes the focal passage, then copy continuation unchanged to continue that same range. Capture and response omissions are separate. Returns bounded context and current documentary-use permissions. Capture/index omissions differ from response truncation; an unavailable locator was not read. Search again rather than guessing an order. ${readingProvenanceGuidance}`,
        inputValidator: v
            .object({
                sourceId: sourceMaterialReferenceValidator.fields.sourceId,
                passageOrder: v.number(),
                continuation: v.optional(v.string()),
                range: v.optional(
                    v.object({
                        startOffset: v.number(),
                        endOffset: v.number(),
                    }),
                ),
            })
            .partial()
            .extend({ reference: v.optional(v.string()) }),
        resultValidator: readInContextResult,
        modelValue: documentaryPageModelValue,
    });

export const savedMaterialOperations = operationsRegistry([
    searchAvailableMaterialOperation,
    readInContextOperation,
]);
