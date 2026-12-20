import { framingSourceCategory } from "@convex/domain/sourceSelectionPolicy";
import {
    canonicalFramingUrl,
    messageSuppliesFramingUrl,
    secArchiveFiling,
} from "./framingUrls";

export {
    canonicalFramingUrl,
    framingMessageUrls,
    messageSuppliesFramingUrl,
} from "./framingUrls";

import { requireSavedMaterialScope } from "./savedMaterialAuthority";

export { requireSavedMaterialScope } from "./savedMaterialAuthority";

import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import {
    originForReadingEntry,
    type ReadingEntry,
    type ReadingTarget,
    readingEntryForOrigin,
} from "@convex/domain/documentReadingPlan";
import type { AnalystTurnWording } from "@convex/domain/preparedAnalystWording";
import { referencedContextResult } from "@convex/domain/savedMaterialOperationResults";
import { requireMissionAuthority } from "@convex/execution/authority";
import { conversationInstructions } from "@convex/execution/conversationCore";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import { operationHasStarted } from "@convex/execution/executionProtocol";
import { missionScope } from "@convex/execution/missionData";
import {
    EXA_NORMALIZER_VERSION,
    QUALIFICATION_NORMALIZER_VERSION,
    SEC_NORMALIZER_VERSION,
} from "@convex/integrations/evidenceNormalization";
import { EXA_RETRIEVAL_VERSION } from "@convex/integrations/exaEvidence";
import { validate } from "convex-helpers/validators";
import { mergeRunCompanyMetadata } from "./companyMetadata";
import { SEC_RETRIEVAL_VERSION } from "./evidenceArtifacts";
import {
    documentaryReference,
    parseDocumentaryReference,
} from "./savedMaterialOperations";
import { sha256Hex, stableStringify } from "./sourcePassages";
import {
    admitsReading,
    assertPreparationExecutionFence,
    preparationFailureCode,
    readPreparationReadingPlan,
    readPreparationSourceDecision,
    sourcePreparationError,
} from "./sourcePreparationAuthority";
import { requireSourcesPreparation, sourcesResourceStatus } from "./sources";
import {
    explicitFramingPreservation,
    explicitResearchCommand,
    framingObservationRefusal,
    storedPublicSearchResultValidator,
} from "./workbenchContracts";

export const PINNED_PUBLIC_RETRIEVAL_VERSION = "pinned-public-document-v1";

function acquisitionIdentity(
    canonicalUrl: string,
    cik: string,
    retrievalVersion: string,
    normalizerVersion: string,
    refreshFrom?: Id<"sourceCaptures">,
) {
    return sha256Hex(
        stableStringify({
            canonicalUrl,
            cik,
            retrievalVersion,
            normalizerVersion,
            ...(refreshFrom ? { refreshFrom } : {}),
        }),
    );
}

/** Resolves a destination recorded on a capture available to this preparation. */
async function sourcesObservedDestination(
    ctx: QueryCtx,
    state: Awaited<ReturnType<typeof requireSourcesPreparation>>,
    captureId: Id<"sourceCaptures"> | undefined,
    index: number | undefined,
) {
    if (
        !captureId ||
        !state.data.captureIds.includes(captureId) ||
        index === undefined ||
        !Number.isSafeInteger(index) ||
        index < 0
    )
        throw executionError("observed_destination_unavailable");
    const capture = await ctx.db.get(captureId);
    const destination = capture?.observedDestinations?.[index];
    if (
        capture?.runId !== state.run._id ||
        capture.status !== "committed" ||
        !destination ||
        !canonicalFramingUrl(destination.url) ||
        (await readPreparationSourceDecision(ctx.db, {
            runId: state.run._id,
            corpusRevisionId: state.revision._id,
            sourceId: capture.sourceId,
        })) === "rejected"
    )
        throw executionError("observed_destination_unavailable");
    return {
        url: destination.url,
        providerReference: `capture:${captureId}:link:${index}`,
    };
}

export async function resolveSourcesAcquisition(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    token: string,
) {
    const scope = missionScope(mission);
    if (scope.kind !== "sources_v1")
        throw executionError("operation_not_allowed");
    const state = await requireSourcesPreparation(ctx, scope.preparationId);
    const company = mergeRunCompanyMetadata(
        state.run.companySnapshot,
        state.run.companyId ? await ctx.db.get(state.run.companyId) : null,
    );
    if (state.run._id !== mission.runId || !company)
        throw executionError("sources_scope_invalid");
    const reference = parseDocumentaryReference(token);
    let source: Doc<"sources"> | null = null;
    let observed:
        | Awaited<ReturnType<typeof sourcesObservedDestination>>
        | undefined;
    let refreshFrom: Id<"sourceCaptures"> | undefined;
    if (reference?.issuer === "source") {
        const sourceId = ctx.db.normalizeId("sources", reference.sourceId);
        source = sourceId ? await ctx.db.get(sourceId) : null;
    } else if (
        reference?.issuer === "capture_refresh" &&
        !reference.conversationCause
    ) {
        const captureId = ctx.db.normalizeId(
            "sourceCaptures",
            reference.captureId,
        );
        const capture = captureId ? await ctx.db.get(captureId) : null;
        if (
            capture?.runId !== state.run._id ||
            capture.status !== "committed" ||
            !capture.storageId ||
            !capture.contentHash ||
            !state.data.captureIds.includes(capture._id)
        )
            throw executionError("source_reference_not_observed");
        refreshFrom = capture._id;
        source = await ctx.db.get(capture.sourceId);
    } else if (
        reference?.issuer === "operation" &&
        reference.item === "destination"
    ) {
        const requestId = ctx.db.normalizeId(
            "agentOperationRequests",
            reference.operationId,
        );
        const issuer = requestId ? await ctx.db.get(requestId) : null;
        if (
            issuer?.runId !== state.run._id ||
            issuer.missionId !== mission._id ||
            issuer.expectedGeneration !== mission.generation ||
            issuer.adoptedAt === undefined ||
            issuer.input.kind !== "read_in_context" ||
            issuer.outcome?.kind !== "success"
        )
            throw executionError("observed_destination_unavailable");
        const result: unknown = JSON.parse(issuer.outcome.valueJson);
        if (
            !validate(referencedContextResult, result, { db: ctx.db }) ||
            !result.observedDestinations?.some(
                (item) =>
                    item.acquisitionReference ===
                    documentaryReference({
                        issuer: "operation",
                        operationId: issuer._id,
                        item: "destination",
                        index: reference.index,
                    }),
            )
        )
            throw executionError("observed_destination_unavailable");
        const destination = await sourcesObservedDestination(
            ctx,
            state,
            result.captureId,
            reference.index,
        );
        observed = destination;
        source = await ctx.db
            .query("sources")
            .withIndex("by_run_and_url", (q) =>
                q
                    .eq("runId", state.run._id)
                    .eq("canonicalUrl", destination.url),
            )
            .unique();
    }
    if (
        (!observed && source?.runId !== state.run._id) ||
        (source && source.runId !== state.run._id)
    )
        throw executionError("source_reference_not_observed");
    if (
        source &&
        (await readPreparationSourceDecision(ctx.db, {
            runId: state.run._id,
            corpusRevisionId: state.revision._id,
            sourceId: source._id,
        })) === "rejected"
    )
        throw executionError("source_rejected");
    const canonicalUrl = observed?.url ?? source?.canonicalUrl;
    if (!canonicalUrl) throw executionError("source_reference_not_observed");
    const isSec = source
        ? source.origin === "sec"
        : readingEntry(canonicalUrl, company.cik, "exa_search_result") ===
          "sec_filing";
    const normalizerVersion = `${isSec ? SEC_NORMALIZER_VERSION : EXA_NORMALIZER_VERSION}+${QUALIFICATION_NORMALIZER_VERSION}`;
    const requestInputHash = acquisitionIdentity(
        canonicalUrl,
        company.cik,
        isSec ? SEC_RETRIEVAL_VERSION : EXA_RETRIEVAL_VERSION,
        normalizerVersion,
        refreshFrom,
    );
    return {
        ...state,
        company,
        source,
        observed,
        normalizerVersion,
        pin: {
            kind: "documentary_v1",
            scope: {
                kind: "sources",
                preparationId: state.preparation._id,
                needListRevision: state.data.needListRevision,
            },
            target: { kind: "acquisition", canonicalUrl, requestInputHash },
        } as const,
    };
}

/** Names how to ask again for a document that could not be read; null when the attempt policy or the allowance admits no further reading. */
export async function sourcesAcquisitionRetry(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    request: Doc<"agentOperationRequests">,
) {
    const scope = missionScope(mission);
    if (
        scope.kind !== "sources_v1" ||
        request.input.kind !== "acquire_document"
    )
        return null;
    try {
        const { data } = await requireSourcesPreparation(
            ctx,
            scope.preparationId,
        );
        if (sourcesResourceStatus(data).acquisitions.exhaustedCode) return null;
        const sourceId = data.work.find(
            ({ requestId }) => requestId === request._id,
        )?.sourceId;
        // A link shown by an earlier reading expires with its generation; the source it became does not.
        const reference =
            sourceId &&
            request.expectedGeneration < mission.generation &&
            parseDocumentaryReference(request.input.reference)?.issuer ===
                "operation"
                ? documentaryReference({ issuer: "source", sourceId })
                : request.input.reference;
        const { source, company, preparation, pin } =
            await resolveSourcesAcquisition(ctx, mission, reference);
        if (!source) return null;
        const now = Date.now();
        const { plan } = await readPreparationReadingPlan(
            ctx.db,
            source,
            storedReadingTarget(source, company.cik),
            pin.target.requestInputHash,
            preparation,
            now,
        );
        return admitsReading(plan, preparation, now)
            ? { kind: "acquire_document" as const, reference }
            : null;
    } catch (error) {
        if (!executionFailureCode(error) && !preparationFailureCode(error))
            throw error;
        return null;
    }
}

export async function requireSourcesAcquisitionRequest(
    ctx: QueryCtx,
    request: Doc<"agentOperationRequests"> | null,
    expectedGeneration: number,
) {
    if (
        !request?.missionId ||
        request.input.kind !== "acquire_document" ||
        !operationHasStarted(request) ||
        request.expectedGeneration !== expectedGeneration ||
        request.pin?.kind !== "documentary_v1" ||
        request.pin.scope.kind !== "sources"
    )
        throw executionError("operation_not_dispatched");
    const { mission } = await requireMissionAuthority(
        ctx,
        request.missionId,
        expectedGeneration,
    );
    const target = await resolveSourcesAcquisition(
        ctx,
        mission,
        request.input.reference,
    );
    if (
        request.runId !== target.run._id ||
        stableStringify(request.pin) !== stableStringify(target.pin)
    )
        throw executionError("sources_version_conflict");
    return target;
}

/** Rebuilds provider authority from the prepared source and its reserved capture. */
export async function requireSourcesReadingCapture(
    ctx: QueryCtx,
    captureId: Id<"sourceCaptures">,
    args: {
        runId?: Id<"researchRuns">;
        sourceId?: Id<"sources">;
        preparationId?: Id<"sourceSelectionProposalRebuilds">;
        corpusRevisionId?: Id<"corpusRevisions">;
        operationRequestId?: Id<"agentOperationRequests">;
        executionGeneration?: number;
        workflowVersion?: number;
    },
) {
    const refuse = () => sourcePreparationError("attempt_identity_conflict");
    if (!args.preparationId || !args.sourceId) throw refuse();
    const capture = await ctx.db.get(captureId);
    if (
        capture?.status !== "reserved" ||
        capture.runId !== args.runId ||
        capture.preparationId !== args.preparationId ||
        capture.sourceId !== args.sourceId ||
        capture.corpusRevisionId !== args.corpusRevisionId ||
        capture.executionGeneration !== args.executionGeneration ||
        capture.operationRequestId !== args.operationRequestId
    )
        throw refuse();
    const { run, preparation } = await assertPreparationExecutionFence(ctx.db, {
        preparationId: args.preparationId,
        sourceId: args.sourceId,
        now: Date.now(),
    });
    if (preparation.workflowVersion !== args.workflowVersion) throw refuse();
    if (args.operationRequestId) {
        const request = await ctx.db.get(args.operationRequestId);
        const target = await requireSourcesAcquisitionRequest(
            ctx,
            request,
            capture.executionGeneration,
        );
        if (
            target.pin.target.requestInputHash !== capture.requestInputHash ||
            target.source?._id !== capture.sourceId ||
            !target.data.work.some(
                ({ requestId, sourceId }) =>
                    requestId === args.operationRequestId &&
                    sourceId === capture.sourceId,
            )
        )
            throw refuse();
    }
    if (
        (await ctx.runQuery(internal.sourcesSimulation.enabled, {
            runId: run._id,
        })) ||
        (await ctx.runQuery(internal.qualificationSourceReplay.read, {
            runId: run._id,
        }))
    )
        throw refuse();
    const source = await ctx.db.get(args.sourceId);
    const company = mergeRunCompanyMetadata(
        run.companySnapshot,
        run.companyId ? await ctx.db.get(run.companyId) : null,
    );
    if (!source || !company) throw refuse();
    return {
        run,
        preparation,
        capture,
        target: storedReadingTarget(source, company.cik),
    };
}

/** An operation-owned attachment remains protected while its admitted worker can still use it. */
export async function activeDocumentaryCaptureOwner(
    ctx: QueryCtx,
    capture: Doc<"sourceCaptures">,
) {
    if (!capture.operationRequestId) return false;
    const request = await ctx.db.get(capture.operationRequestId);
    if (
        !request?.missionId ||
        request.runId !== capture.runId ||
        request.expectedGeneration !== capture.executionGeneration ||
        !operationHasStarted(request)
    )
        return false;
    const mission = await ctx.db.get(request.missionId);
    if (
        !mission ||
        mission.generation !== request.expectedGeneration ||
        mission.deadlineAt <= Date.now() ||
        ["blocked", "cancelled", "completed"].includes(mission.status)
    )
        return false;
    if (mission.conversationTurnId) {
        const turn = await ctx.db.get(mission.conversationTurnId);
        return (
            turn?.status === "active" &&
            turn.missionId === mission._id &&
            turn.instructionVersion === request.instructionVersion
        );
    }
    const run = await ctx.db.get(capture.runId);
    return (
        run?.executionStatus === "running" &&
        run.executionGeneration === request.expectedGeneration
    );
}

/** A Start handoff exposes committed framing captures without granting evidence membership. */
export async function reusableFramingCaptureIds(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    corpusRevisionId: Id<"corpusRevisions">,
) {
    if (!run.fixedFramingRevisionId || run.researchStartedAt === undefined)
        return [];
    const result: Id<"sourceCaptures">[] = [];
    const committed = ctx.db
        .query("sourceCaptures")
        .withIndex("by_run_and_status", (q) =>
            q.eq("runId", run._id).eq("status", "committed"),
        );
    for await (const capture of committed) {
        if (
            capture.protocol !== "documentary_v1" ||
            capture.corpusRevisionId !== corpusRevisionId ||
            !capture.storageId ||
            !capture.contentHash ||
            !capture.document ||
            capture.preparationId !== undefined ||
            capture.updatedAt > run.researchStartedAt
        )
            continue;
        const source = await ctx.db.get(capture.sourceId);
        if (
            source?.runId === run._id &&
            (await ctx.db.system.get("_storage", capture.storageId)) &&
            (await readPreparationSourceDecision(ctx.db, {
                runId: run._id,
                corpusRevisionId,
                sourceId: capture.sourceId,
            })) !== "rejected"
        )
            result.push(capture._id);
    }
    return result;
}

export function confirmedFramingFiling(canonicalUrl: string, cik: string) {
    const filing = secArchiveFiling(canonicalUrl);
    return filing?.cik === cik.replace(/^0+/u, "") ? filing : undefined;
}

/** Classifies a URL before it becomes a stored source. */
export function readingEntry(
    url: string,
    cik: string,
    provenance: "exa_search_result" | "analyst",
): ReadingEntry {
    if (confirmedFramingFiling(url, cik)) return "sec_filing";
    return provenance === "analyst" ? "analyst_page" : "exa_search_result";
}

/** Resolves identity for an existing row without changing its retrieval channel. */
export function storedReadingTarget(
    source: Pick<
        Doc<"sources">,
        "canonicalUrl" | "origin" | "secAccessionNumber" | "secPrimaryDocument"
    >,
    cik: string,
): ReadingTarget {
    const url = source.canonicalUrl;
    const entry = readingEntryForOrigin(source.origin);
    if (entry !== "sec_filing") return { url, entry };
    const recovered = confirmedFramingFiling(url, cik);
    const accession = source.secAccessionNumber ?? recovered?.accession;
    const primaryDocument =
        source.secPrimaryDocument ??
        (recovered ? new URL(url).pathname.split("/").pop() : undefined);
    return {
        url,
        entry,
        ...(accession && primaryDocument
            ? { sec: { cik, accession, primaryDocument } }
            : {}),
    };
}

/** Resolve only a search result actually returned by the selected, adopted discovery. */
export async function observedFramingSearchResult(
    ctx: QueryCtx,
    searchId: Id<"agentOperationRequests">,
    index: number,
    cause: Parameters<typeof framingObservationRefusal>[1],
) {
    const search = await ctx.db.get(searchId);
    const refusal = framingObservationRefusal(search, cause);
    if (refusal) throw executionError(refusal);
    if (
        search?.input.kind !== "search_public_context" ||
        search.outcome?.kind !== "success"
    )
        throw executionError("source_reference_not_observed");
    const result: unknown = JSON.parse(search.outcome.valueJson);
    if (
        !validate(storedPublicSearchResultValidator, result) ||
        result.searchId !== search._id
    )
        throw executionError("source_reference_not_observed");
    if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        !result.searchResults[index]
    )
        throw executionError("source_search_result_invalid");
    const searchResult = result.searchResults[index];
    const publishedDate =
        ("publishedDate" in searchResult
            ? searchResult.publishedDate
            : undefined) ??
        ("searchDateEvidence" in search.outcome
            ? search.outcome.searchDateEvidence?.find(
                  (item) => item.url === searchResult.url,
              )?.date
            : undefined);
    return { ...searchResult, publishedDate };
}

type CompleteTurnInstructions = NonNullable<
    Awaited<ReturnType<typeof conversationInstructions>>
>;

/** Binds a conversation reading to its current draft or to the fixed material view. */
async function workbenchDocumentaryContext<
    Wording extends
        | CompleteTurnInstructions
        | AnalystTurnWording = CompleteTurnInstructions,
>(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    instructionTexts?: Map<Id<"agentMessageDeliveries">, string>,
    preparedWording?: Wording,
) {
    const run = await ctx.db.get(mission.runId);
    if (mission.definitionId !== "workbench_v1")
        throw executionError("operation_not_allowed");
    if (!run?.activeCorpusRevisionId)
        throw executionError("documentary_material_unavailable");
    const company = mergeRunCompanyMetadata(
        run.companySnapshot,
        run.companyId ? await ctx.db.get(run.companyId) : null,
    );
    if (!company) throw executionError("documentary_material_unavailable");
    const corpusRevisionId = run.activeCorpusRevisionId;
    const revision = await ctx.db.get(corpusRevisionId);
    if (revision?.runId !== run._id)
        throw executionError("capture_identity_conflict");
    const framing =
        run.lifecycleState === "framing" &&
        run.researchStartedAt === undefined &&
        run.currentFramingRevisionId;
    const preparation =
        !framing &&
        run.sourcesProtocol === "sources_mission_v1" &&
        run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null;
    if (
        !framing &&
        !run.fixedFramingRevisionId &&
        (run.sourcesProtocol === "sources_mission_v1"
            ? !preparation
            : revision.status !== "approved")
    )
        throw executionError("documentary_material_unavailable");
    if (
        preparation &&
        (preparation.runId !== run._id ||
            preparation.corpusRevisionId !== corpusRevisionId)
    )
        throw executionError("capture_identity_conflict");
    if (
        !framing &&
        run.sourcesProtocol !== "sources_mission_v1" &&
        revision.status !== "approved"
    )
        throw executionError("documentary_material_unavailable");
    const instructions =
        preparedWording ??
        (await conversationInstructions(ctx, mission, instructionTexts));
    const turn = instructions ? await ctx.db.get(instructions.turnId) : null;
    if (
        !instructions ||
        turn?.responseControl?.correction?.instructionVersion ===
            instructions.instructionVersion ||
        (framing &&
            instructions.messages.some((message) =>
                "preservesFraming" in message
                    ? message.preservesFraming
                    : explicitFramingPreservation(message.text),
            ))
    )
        throw executionError("instruction_not_authorized");
    return {
        run,
        instructions,
        mission,
        company,
        corpusRevisionId,
        preparation,
        scope: framing
            ? { kind: "framing" as const, revisionId: framing }
            : {
                  kind: "workbench_read" as const,
                  corpusRevisionId,
                  ...(preparation ? { preparationId: preparation._id } : {}),
              },
    };
}

export async function documentaryMaterialContext<
    Wording extends
        | CompleteTurnInstructions
        | AnalystTurnWording = CompleteTurnInstructions,
>(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    instructionTexts?: Map<Id<"agentMessageDeliveries">, string>,
    preparedWording?: Wording,
) {
    if (mission.definitionId === "workbench_v1")
        return workbenchDocumentaryContext(
            ctx,
            mission,
            instructionTexts,
            preparedWording,
        );
    const scope = missionScope(mission);
    if (scope.kind === "sources_v1") {
        const view = await requireSourcesPreparation(ctx, scope.preparationId);
        if (view.run._id !== mission.runId)
            throw executionError("sources_scope_invalid");
        return {
            run: view.run,
            mission,
            corpusRevisionId: view.revision._id,
            preparation: view.preparation,
            scope: {
                kind: "sources" as const,
                preparationId: view.preparation._id,
                needListRevision: view.data.needListRevision,
            },
        };
    }
    if (scope.kind !== "saved_material_inspection_v1")
        throw executionError("operation_not_allowed");
    const run = await ctx.db.get(mission.runId);
    if (!run) throw executionError("not_authorized");
    const revision = await requireSavedMaterialScope(ctx, mission, run);
    return {
        run,
        mission,
        corpusRevisionId: revision._id,
        preparation: null,
        scope: { kind: "inspection" as const, corpusRevisionId: revision._id },
    };
}

/** A rejected source is an approval refusal, not a capture identity change. Framing does not consult source decisions. */
export async function documentaryCaptureRejectedSource(
    ctx: QueryCtx,
    view: Omit<
        Awaited<ReturnType<typeof documentaryMaterialContext>>,
        "instructions"
    >,
    capture: Doc<"sourceCaptures">,
) {
    if (view.scope.kind === "framing") return false;
    return (
        (await readPreparationSourceDecision(ctx.db, {
            runId: view.run._id,
            corpusRevisionId: view.corpusRevisionId,
            sourceId: capture.sourceId,
        })) === "rejected"
    );
}

export async function documentaryCaptureAvailable(
    ctx: QueryCtx,
    view: Omit<
        Awaited<ReturnType<typeof documentaryMaterialContext>>,
        "instructions"
    >,
    capture: Doc<"sourceCaptures">,
) {
    if (
        capture.status !== "committed" ||
        capture.runId !== view.run._id ||
        !capture.storageId ||
        !capture.contentHash
    )
        return false;
    if (view.scope.kind === "framing")
        return (
            capture.protocol === "documentary_v1" &&
            capture.corpusRevisionId === view.corpusRevisionId
        );
    if (await documentaryCaptureRejectedSource(ctx, view, capture))
        return false;
    if (
        view.scope.kind === "workbench_read" &&
        capture.retainedImport &&
        view.run.sourcesProtocol === "sources_mission_v1"
    )
        return true;
    if (
        view.scope.kind === "sources" ||
        (view.scope.kind === "workbench_read" &&
            view.run.sourcesProtocol === "sources_mission_v1")
    )
        return (
            view.preparation?.sourcesMission?.captureIds.includes(
                capture._id,
            ) ?? false
        );
    const approved = await ctx.runQuery(
        internal.sourceRetrieval.approvedCaptureForMission,
        {
            missionId: view.mission._id,
            expectedGeneration: view.mission.generation,
            sourceId: capture.sourceId,
        },
    );
    return (
        approved.status === "available" && approved.capture._id === capture._id
    );
}

async function retainedSourceRejected(
    ctx: QueryCtx,
    view: RetainedDocumentView,
    source: Doc<"sources">,
) {
    return (
        (await readPreparationSourceDecision(ctx.db, {
            runId: view.run._id,
            corpusRevisionId: view.corpusRevisionId,
            sourceId: source._id,
        })) === "rejected"
    );
}

type RetainedDocumentView = Omit<
    Awaited<ReturnType<typeof documentaryMaterialContext>>,
    "instructions"
>;

/** Source decisions apply only outside framing on scopes that consult approval. */
function retainedDecisionApplies(view: RetainedDocumentView) {
    return (
        view.scope.kind !== "framing" &&
        view.scope.kind !== "inspection" &&
        !(
            view.scope.kind === "workbench_read" &&
            view.run.sourcesProtocol !== "sources_mission_v1"
        )
    );
}

function retainedSourceByUrl(
    ctx: QueryCtx,
    view: RetainedDocumentView,
    canonicalUrl: string,
) {
    return ctx.db
        .query("sources")
        .withIndex("by_run_and_url", (q) =>
            q.eq("runId", view.run._id).eq("canonicalUrl", canonicalUrl),
        )
        .first();
}

/** The same decision scope as retainedDocumentAvailable, reported instead of filtered out. */
export async function retainedDocumentSourceRejected(
    ctx: QueryCtx,
    view: RetainedDocumentView,
    canonicalUrl: string,
) {
    if (!retainedDecisionApplies(view)) return false;
    const source = await retainedSourceByUrl(ctx, view, canonicalUrl);
    return !!source && (await retainedSourceRejected(ctx, view, source));
}

/** Historical text was already acquired for the dossier. Current approval and source restrictions still apply. */
export async function retainedDocumentAvailable(
    ctx: QueryCtx,
    view: RetainedDocumentView,
    canonicalUrl: string,
) {
    const source = await retainedSourceByUrl(ctx, view, canonicalUrl);
    if (view.scope.kind === "framing") return { source };
    if (!retainedDecisionApplies(view)) return null;
    if (source && (await retainedSourceRejected(ctx, view, source)))
        return null;
    return { source };
}

/** Resolve an acquisition from active instructions before any source mutation or network access. */
export async function resolveFramingAcquisition(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    token: string,
) {
    const frame = await workbenchDocumentaryContext(ctx, mission);
    const { run, instructions, company, scope, corpusRevisionId } = frame;
    if (scope.kind !== "framing") throw executionError("framing_fixed");
    const parsed = parseDocumentaryReference(token);
    let canonicalUrl: string | undefined;
    let messageId: Id<"agentMessageDeliveries"> | undefined;
    let refresh: Doc<"sources"> | null = null;
    let refreshFrom: Id<"sourceCaptures"> | undefined;
    let searchResult:
        | Awaited<ReturnType<typeof observedFramingSearchResult>>
        | undefined;
    if (parsed?.issuer === "operation" && parsed.item === "searchResult") {
        const searchId = ctx.db.normalizeId(
            "agentOperationRequests",
            parsed.operationId,
        );
        const search = searchId ? await ctx.db.get(searchId) : null;
        if (search?.input.kind !== "search_public_context")
            throw executionError("source_reference_not_observed");
        messageId = search.input.messageId;
        searchResult = await observedFramingSearchResult(
            ctx,
            search._id,
            parsed.index,
            {
                runId: run._id,
                missionId: mission._id,
                instructionVersion: instructions.instructionVersion,
                messageId,
            },
        );
        canonicalUrl = canonicalFramingUrl(searchResult.url);
    } else if (parsed?.issuer === "capture_refresh") {
        const cause = parsed.conversationCause;
        const captureId = ctx.db.normalizeId(
            "sourceCaptures",
            parsed.captureId,
        );
        const capture = captureId ? await ctx.db.get(captureId) : null;
        if (
            !cause ||
            cause.instructionVersion !== instructions.instructionVersion ||
            !capture ||
            !(await documentaryCaptureAvailable(ctx, frame, capture))
        )
            throw executionError("source_reference_not_observed");
        refresh = await ctx.db.get(capture.sourceId);
        if (
            refresh?.runId !== run._id ||
            refresh.canonicalUrl !== capture.requestedUrl
        )
            throw executionError("source_reference_not_observed");
        messageId = cause.messageId;
        canonicalUrl = canonicalFramingUrl(refresh.canonicalUrl);
        refreshFrom = capture._id;
    } else if (parsed?.issuer === "analyst_url") {
        messageId = parsed.messageId;
        canonicalUrl = canonicalFramingUrl(parsed.url);
    } else if (!parsed) {
        canonicalUrl = canonicalFramingUrl(token);
        if (instructions.messages.length === 1)
            messageId = instructions.messages[0]?.messageId;
    }
    const message = instructions.messages.find(
        (entry) => entry.messageId === messageId,
    );
    if (
        !canonicalUrl ||
        !message ||
        explicitResearchCommand(message.text) ||
        (!searchResult &&
            !refresh &&
            !messageSuppliesFramingUrl(message.text, canonicalUrl))
    )
        throw executionError("source_reference_not_observed");

    const provenance =
        searchResult || refresh?.origin === "exa"
            ? "exa_search_result"
            : "analyst";
    const entry = readingEntry(canonicalUrl, company.cik, provenance);
    const confirmedSec =
        entry === "sec_filing"
            ? confirmedFramingFiling(canonicalUrl, company.cik)
            : undefined;
    const origin: Doc<"sources">["origin"] = originForReadingEntry(entry);
    const retrievalVersion =
        origin === "sec"
            ? SEC_RETRIEVAL_VERSION
            : origin === "exa"
              ? EXA_RETRIEVAL_VERSION
              : PINNED_PUBLIC_RETRIEVAL_VERSION;
    const normalizerVersion = `${origin === "exa" ? EXA_NORMALIZER_VERSION : SEC_NORMALIZER_VERSION}+${QUALIFICATION_NORMALIZER_VERSION}`;
    const requestInputHash = acquisitionIdentity(
        canonicalUrl,
        company.cik,
        retrievalVersion,
        normalizerVersion,
        refreshFrom,
    );
    return {
        run,
        corpusRevisionId,
        pin: {
            kind: "documentary_v1",
            scope: {
                ...scope,
                cause: {
                    messageId: message.messageId,
                    instructionVersion: instructions.instructionVersion,
                },
            },
            target: { kind: "acquisition", canonicalUrl, requestInputHash },
        } as const,
        reference: {
            url: canonicalUrl,
            publishedDate: searchResult?.publishedDate,
            publishedAt:
                searchResult?.publishedAt == null
                    ? undefined
                    : Date.parse(searchResult.publishedAt),
            confirmedSec,
        },
        title:
            searchResult?.title ??
            refresh?.title ??
            new URL(canonicalUrl).hostname,
        selectedSearchResult: origin === "exa",
        origin,
        category: framingSourceCategory(origin, provenance),
        retrievalVersion,
        normalizerVersion,
    };
}

export async function requireFramingAcquisitionRequest(
    ctx: QueryCtx,
    requestId: Id<"agentOperationRequests">,
    expectedGeneration: number,
) {
    const request = await ctx.db.get(requestId);
    if (
        !request?.missionId ||
        request.input.kind !== "acquire_document" ||
        !operationHasStarted(request) ||
        request.expectedGeneration !== expectedGeneration
    )
        throw executionError("request_unavailable");
    const { mission } = await requireMissionAuthority(
        ctx,
        request.missionId,
        expectedGeneration,
    );
    const target = await resolveFramingAcquisition(
        ctx,
        mission,
        request.input.reference,
    );
    if (
        request.runId !== target.run._id ||
        request.instructionVersion !==
            target.pin.scope.cause.instructionVersion ||
        stableStringify(request.pin) !== stableStringify(target.pin)
    )
        throw executionError("version_conflict");
    return { ...target, mission, request };
}
