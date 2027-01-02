export {
    requestSourcesSettlement,
    sourcesSettlementBlock,
} from "./domain/sourcesSettlement";

import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import {
    internalMutation,
    internalQuery,
    type MutationCtx,
    type QueryCtx,
    query,
} from "@convex/_generated/server";
import {
    assertAiTaskResultFitsDocumentLimit,
    insertAiTaskResult,
} from "@convex/aiTaskResults";
import { requireSourcesAcquisitionRequest } from "@convex/domain/documentaryAccess";
import {
    documentaryControlTargets,
    isDocumentaryControl,
} from "@convex/domain/documentaryControls";
import { documentaryExaminationVersion } from "@convex/domain/documentaryExamination";
import { documentaryRefusals } from "@convex/domain/documentaryRefusals";
import {
    controlledDocumentaryUses,
    documentaryControlIssue,
    longestDocumentaryControl,
} from "@convex/domain/documentaryUsePolicy";
import {
    type DocumentTitle,
    displayedDocumentTitle,
} from "@convex/domain/documentTitle";
import { readPreparedNeed } from "@convex/domain/preparedNeed";
import { requireDocumentaryMaterialRequest } from "@convex/domain/savedMaterial";
import { acquireDocumentRequest } from "@convex/domain/savedMaterialOperations";
import { readSourceCandidateCapacity } from "@convex/domain/sourceCandidateCapacity";
import { sha256Hex, stableStringify } from "@convex/domain/sourcePassages";
import { readPreparationSourceDecision } from "@convex/domain/sourcePreparationAuthority";
import { SourceReviewReads } from "@convex/domain/sourceReviewReads";
import {
    authorizeDocumentaryDiscovery,
    controlledSourcesContributions,
    initializeSources,
    preparedMaterialTotals,
    projectPreparedMaterial,
    readEngagedSourcesWork,
    readSourcesMission,
    requireSourcesPreparation,
    type SourcesSettlementCause,
    sourcesContinuationAvailable,
    sourcesResourceStatus,
    sourcesSettlementNote,
} from "@convex/domain/sources";
import {
    assertSourcesCompletionCapacity,
    engagedSourcesControls,
    proposedQualification,
    restrictionCompletionBytes,
} from "@convex/domain/sourcesCompletionCapacity";
import {
    authorizedDiscovery,
    captureExaminationValidator,
    type DocumentaryControlV3,
    documentaryContributionValidator,
    documentaryControlV3Validator,
    documentaryNeedValidator,
    documentaryStatusValidator,
    documentarySubmissionValue,
    documentaryUseOrder,
    type ProducerIssue,
    preparedMaterialInspectionValidator,
    preparedNeedInspectionValidator,
    type SourcesOperation,
    sourcesEnvelopeValidator,
    sourcesOperationValidator,
} from "@convex/domain/sourcesContracts";
import { documentarySubmissionResult } from "@convex/domain/sourcesOperationResults";
import { sourcesRefusals } from "@convex/domain/sourcesRefusals";
import { isSourcesHandoffDue } from "@convex/domain/sourcesSettlement";
import {
    documentaryQuotationMatches,
    materializeDocumentaryEvidence,
    materializeDocumentProducer,
    materializeDocumentTitle,
    readDocumentTitle,
    readProducerStatement,
} from "@convex/domain/sourceUsage";
import {
    isResumableResearchPause,
    supportsResearchControl,
} from "@convex/domain/transitions";
import {
    hasWaitingWorkbenchInstructions,
    processWorkbenchInstructions,
} from "@convex/domain/workbenchInstructions";
import { workbenchRefusals } from "@convex/domain/workbenchRefusals";
import { getAgentDefinition } from "@convex/execution/agentCatalog";
import {
    requireDossierAuthority,
    requireMissionObservationAuthority,
    requireRunAuthority,
    requireSettlementAuthority,
} from "@convex/execution/authority";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import {
    isResumedExecution,
    operationHasStarted,
    operationOutcomeValidator,
    ownsScheduledEpoch,
} from "@convex/execution/executionProtocol";
import {
    readAdmittedInput,
    recordContextObservation,
} from "@convex/execution/journal";
import { missionObjectiveKey } from "@convex/execution/missionData";
import { operationSuccess } from "@convex/execution/operationResults";
import {
    closeParkedExecution,
    registerOperationWaitEvent,
} from "@convex/execution/operations";
import { suspendInterruptedResearch } from "@convex/execution/researchControlCore";
import {
    completeRetainedText,
    retainedTextRange,
    verifyRetainedText,
} from "@convex/execution/retainedText";
import { requireQualificationResultDeadline } from "@convex/providerCalls";
import { transitionResearchRun } from "@convex/researchRuns";
import {
    MAX_CONCURRENT_DOCUMENTARY_CONTROLS,
    MAX_OPERATION_RESULT_BYTES,
    SOURCES_HANDOFF_READ_CAPACITY,
    SOURCES_MAX_EVIDENCE_REFERENCES,
} from "@convex/resourcePolicy";
import {
    simulatedDocumentaryControl,
    sourcesSimulationEnabled,
} from "@convex/sourcesSimulation";
import { v } from "convex/values";
import { validate } from "convex-helpers/validators";
import { requireWorkspaceRun } from "./runWorkspace";
import schema from "./schema";

export const claim = internalMutation({
    args: {
        runId: v.id("researchRuns"),
        corpusRevisionId: v.id("corpusRevisions"),
        expectedGeneration: v.number(),
        envelope: sourcesEnvelopeValidator,
    },
    returns: v.id("sourceSelectionProposalRebuilds"),
    handler: async (
        ctx,
        args,
    ): Promise<Id<"sourceSelectionProposalRebuilds">> => {
        await requireRunAuthority(ctx, args.runId, args.expectedGeneration);
        const id = await ctx.runMutation(
            internal.sourcePreparation.claimForDiscovery,
            {
                runId: args.runId,
                corpusRevisionId: args.corpusRevisionId,
                expectedExecutionGeneration: args.expectedGeneration,
            },
        );
        await initializeSources(ctx, id, args.envelope);
        await ctx.scheduler.runAfter(
            0,
            internal.workbench.processInstructions,
            { runId: args.runId },
        );
        return id;
    },
});

export const inspect = internalQuery({
    args: { runId: v.id("researchRuns") },
    returns: v.union(schema.doc("sourceSelectionProposalRebuilds"), v.null()),
    handler: async (
        ctx,
        args,
    ): Promise<Doc<"sourceSelectionProposalRebuilds"> | null> => {
        const { run } = await requireDossierAuthority(ctx, args.runId);
        return run.sourcePreparationId
            ? ctx.db.get(run.sourcePreparationId)
            : null;
    },
});

const workArgs = {
    requestId: v.id("agentOperationRequests"),
    expectedGeneration: v.number(),
    epoch: v.optional(v.number()),
};
async function workContext(
    ctx: QueryCtx,
    args: {
        requestId: Id<"agentOperationRequests">;
        expectedGeneration: number;
        epoch?: number;
        recoveryAdoption?: true;
    },
    observation = false,
) {
    const request = await ctx.db.get(args.requestId);
    const fencedAdoption =
        args.recoveryAdoption &&
        request?.scheduledExecution?.phase === "waiting_provider" &&
        request.scheduledExecution.epoch === args.epoch &&
        (request.adoptionGeneration ?? request.expectedGeneration) ===
            args.expectedGeneration;
    if (
        request?.scheduledExecution &&
        !fencedAdoption &&
        (args.epoch === undefined ||
            !ownsScheduledEpoch(request, args.expectedGeneration, args.epoch) ||
            request.scheduledExecution.phase !== "running")
    )
        throw executionError("stale_execution");
    if (request?.input.kind === "acquire_document") {
        const target = await requireSourcesAcquisitionRequest(
            ctx,
            request,
            args.expectedGeneration,
        );
        return {
            ...target,
            request,
            input: request.input,
            acquisition: target,
        };
    }
    if (
        !request ||
        (!fencedAdoption &&
            (!operationHasStarted(request) ||
                (request.scheduledExecution?.dispatchGeneration ??
                    request.expectedGeneration) !== args.expectedGeneration)) ||
        request.pin?.kind !== "sources_v1" ||
        !validate(sourcesOperationValidator, request.input)
    )
        throw executionError("operation_not_dispatched");
    const state = await requireSourcesPreparation(
        ctx,
        request.pin.preparationId,
        observation ? "observation" : "execution",
    );
    if (observation && request.missionId)
        await requireMissionObservationAuthority(
            ctx,
            request.missionId,
            args.expectedGeneration,
        );
    else if (
        observation &&
        state.run.agentExecutionVersion === 3 &&
        isResumableResearchPause(state.run) &&
        state.run.executionGeneration === args.expectedGeneration + 1
    )
        await requireDossierAuthority(ctx, state.run._id);
    else await requireRunAuthority(ctx, state.run._id, args.expectedGeneration);
    if (
        request.runId !== state.run._id ||
        request.pin.needListRevision > state.data.needListRevision
    )
        throw executionError("sources_version_conflict");
    return {
        ...state,
        request,
        input: request.input as SourcesOperation,
        acquisition: undefined,
    };
}

const proposalReturn = v.object({
    scheduledRecovery: v.optional(v.literal("structured_model_v1")),
    originalExaminationJson: v.optional(v.string()),
    needContext: v.array(documentaryNeedValidator),
    preparation: schema.doc("sourceSelectionProposalRebuilds"),
    input: v.union(sourcesOperationValidator, acquireDocumentRequest),
    contributions: v.array(documentaryContributionValidator),
    inputHash: v.string(),
    sourceId: v.optional(v.id("sources")),
    discoveryLimit: v.optional(v.number()),
    discovery: v.optional(authorizedDiscovery),
});
type DocumentaryCheckSubject = Pick<
    Extract<SourcesOperation, { kind: "request_documentary_check" }>,
    "kind" | "sourceId" | "proposition" | "needId" | "targets"
>;

function checkedProposition(input: DocumentaryCheckSubject) {
    return {
        id: "target",
        version: 1,
        needIds: [input.needId],
        statement: input.proposition,
        period: "as referenced",
        modality: "documentary check",
        attribution: "as referenced",
        kind: "context" as const,
    };
}

export const reserve = internalMutation({
    args: workArgs,
    returns: proposalReturn,
    handler: async (
        ctx,
        args,
    ): Promise<import("convex/values").Infer<typeof proposalReturn>> => {
        const { preparation, run, data, input, request, acquisition } =
            await workContext(ctx, args);
        if (data.result) throw executionError("preparation_completed");
        const reads = new SourceReviewReads(
            ctx.db,
            run._id,
            SOURCES_HANDOFF_READ_CAPACITY,
        );
        const needIds =
            input.kind === "submit_documentary_qualification"
                ? [
                      ...new Set(
                          input.changes.flatMap((c) => c.contribution.needIds),
                      ),
                  ]
                : input.kind === "acquire_document"
                  ? []
                  : [input.needId];
        if (needIds.some((id) => !data.needs.some((n) => n.id === id)))
            throw executionError("documentary_need_unknown");
        const scheduled = request.scheduledExecution;
        const firstInvocationId =
            scheduled?.phase === "running"
                ? scheduled.firstInvocationId
                : undefined;
        const priorWork = data.work.find((w) => w.requestId === request._id);
        // The resumed run of a lost acquisition keeps the work its first run reserved.
        const resumedAcquisition =
            input.kind === "acquire_document" && isResumedExecution(request);
        if (priorWork && !firstInvocationId && !resumedAcquisition)
            throw executionError("operation_outcome_unknown");
        if (isDocumentaryControl(input.kind)) {
            const targets = new Set(documentaryControlTargets(input));
            const engaged = (await engagedSourcesControls(reads, data)).filter(
                (control) => control._id !== request._id,
            );
            if (
                engaged.length >= MAX_CONCURRENT_DOCUMENTARY_CONTROLS ||
                engaged.some((control) =>
                    documentaryControlTargets(control.input).some((target) =>
                        targets.has(target),
                    ),
                )
            )
                throw executionError("documentary_control_in_progress");
        }
        const field =
            input.kind === "discover_sources_for_need"
                ? "searches"
                : input.kind === "acquire_document"
                  ? "acquisitions"
                  : "controls";
        const resources = sourcesResourceStatus(data);
        const exhausted =
            resources[field].exhaustedCode ?? resources.work.exhaustedCode;
        if (exhausted && !priorWork) throw executionError(exhausted);
        const discovery =
            input.kind === "discover_sources_for_need"
                ? authorizeDocumentaryDiscovery(
                      data.coveragePolicy?.preset,
                      input,
                  )
                : undefined;
        const capacity =
            input.kind === "discover_sources_for_need"
                ? await readSourceCandidateCapacity(
                      ctx.db,
                      run._id,
                      data.phase === "initial"
                          ? "initial_discovery"
                          : "dossier",
                  )
                : null;
        if (capacity?.remaining === 0)
            throw executionError("source_search_result_limit");
        let sourceId =
            acquisition?.source?._id ??
            ("sourceId" in input ? input.sourceId : undefined);
        const observed = acquisition?.observed;
        if (!sourceId && observed) {
            const { url, providerReference } = observed;
            await ctx.runMutation(
                internal.sourceDiscovery.persistSearchResults,
                {
                    runId: run._id,
                    corpusRevisionId: preparation.corpusRevisionId,
                    executionGeneration: args.expectedGeneration,
                    operationKey: `observed:${request._id}`,
                    foundByRequestId: request._id,
                    addressesFixed: true,
                    searchResults: [
                        {
                            canonicalUrl: url,
                            title: url,
                            origin: "exa",
                            category: "observed_destination",
                            providerReference,
                        },
                    ],
                },
            );
            const searchResult = await ctx.db
                .query("sources")
                .withIndex("by_run_and_url", (q) =>
                    q.eq("runId", run._id).eq("canonicalUrl", url),
                )
                .unique();
            if (!searchResult)
                throw executionError("source_search_result_limit");
            sourceId = searchResult._id;
        }
        if (
            sourceId &&
            (await readPreparationSourceDecision(ctx.db, {
                runId: run._id,
                corpusRevisionId: preparation.corpusRevisionId,
                sourceId,
            })) === "rejected"
        )
            throw executionError("source_rejected");
        let contributions: import("@convex/domain/sourcesContracts").DocumentaryContribution[] =
            [];
        let producer:
            | import("@convex/domain/sourcesContracts").DocumentProducer
            | undefined;
        let documentTitle: DocumentTitle | undefined;
        let candidate: Parameters<typeof assertSourcesCompletionCapacity>[3] =
            null;
        if (input.kind === "submit_documentary_qualification") {
            const current = await Promise.all(
                data.qualifications.map((id) => reads.task(id)),
            );
            const previous = current.find(
                (task) => task?.sourceId === input.sourceId,
            );
            if (
                (previous?._id ?? null) !== input.expectedTaskId ||
                (previous &&
                    previous.output.kind !== "documentary_qualification")
            )
                throw executionError("qualification_version_conflict");
            const capture = await reads.capture(input.captureId);
            if (
                !capture ||
                capture.sourceId !== input.sourceId ||
                capture.runId !== run._id ||
                capture.status !== "committed"
            )
                throw executionError("capture_unavailable");
            const proposed = await proposedQualification(
                reads,
                request,
                input,
                data,
                previous,
            );
            contributions = proposed.contributions;
            const statement = await materializeDocumentProducer(
                ctx.db,
                reads,
                request,
                data,
                capture._id,
                input.producer,
                previous?.output.kind === "documentary_qualification"
                    ? previous.output.producer
                    : undefined,
            );
            producer = statement.producer;
            const source = await ctx.db.get(input.sourceId);
            const titleStatement = await materializeDocumentTitle(
                ctx.db,
                capture,
                source,
                input.documentTitle,
                previous,
            );
            documentTitle = titleStatement.documentTitle;
            const placeholderId = "x".repeat(64);
            const record = {
                runId: run._id,
                corpusRevisionId: preparation.corpusRevisionId,
                sourceId: input.sourceId,
                executionMode: "showcase" as const,
                fixtureId: "sources-simulation",
                fixtureVersion: "1",
                adapterVersion: "one-shot-v1",
                inputHash: placeholderId,
                providerCallId: placeholderId,
                createdAt: Date.now(),
            };
            assertAiTaskResultFitsDocumentLimit(
                {
                    ...record,
                    sourceCaptureId: capture._id,
                    taskType: "documentary_qualification",
                    schemaVersion: "documentary-qualification-v1",
                    output: {
                        kind: "documentary_qualification",
                        preparationId: preparation._id,
                        captureId: capture._id,
                        contentHash: capture.contentHash ?? "",
                        version:
                            previous?.output.kind ===
                            "documentary_qualification"
                                ? previous.output.version + 1
                                : 1,
                        ...(previous ? { previousTaskId: previous._id } : {}),
                        contributions,
                        controlTaskId: placeholderId,
                        producer,
                        ...(documentTitle ? { documentTitle } : {}),
                    },
                },
                "sources_result_capacity",
            );
            // The examination is paid before its control and receipt exist: refuse here what could not retain them.
            const control = longestDocumentaryControl(contributions);
            assertAiTaskResultFitsDocumentLimit(
                {
                    ...record,
                    taskType: "documentary_control",
                    schemaVersion: "documentary-control-v3",
                    output: {
                        kind: "documentary_control",
                        preparationId: preparation._id,
                        evidence: contributions.flatMap((c) => c.evidence),
                        inputHash: placeholderId,
                        examination: {
                            state: "examined",
                            contractVersion: 3,
                            control,
                        },
                    },
                },
                "sources_result_capacity",
            );
            boundedControlReceipt(
                placeholderId as Id<"aiTaskResults">,
                placeholderId as Id<"agentExecutionEvents">,
                0,
                // Sized on the longest use values: controlled uses would shorten an unsupported finding to `blocked`.
                contributions.map(({ id, version, needIds }) => ({
                    id,
                    version,
                    permittedUse: "attributed_argument_only",
                    needs: Object.fromEntries(
                        needIds.map((need) => [
                            need,
                            "attributed_argument_only",
                        ]),
                    ),
                })),
                statement.issue,
                titleStatement.issue,
            );
            candidate = {
                ...proposed,
                contentHash: capture.contentHash ?? "",
            };
        } else if (input.kind === "request_documentary_check") {
            if (
                !input.proposition.trim() ||
                input.proposition.length > 4000 ||
                !input.evidence.length ||
                input.evidence.length > SOURCES_MAX_EVIDENCE_REFERENCES
            )
                throw executionError("documentary_check_invalid");
            const evidence = await materializeDocumentaryEvidence(
                reads,
                request,
                data,
                input.evidence,
            );
            contributions = [{ ...checkedProposition(input), evidence }];
            if (input.targets?.length) {
                if (input.targets.length > 15)
                    throw executionError("documentary_check_invalid");
                contributions = [];
                for (const target of input.targets) {
                    const task = await ctx.db.get(target.qualificationTaskId);
                    const contribution =
                        task?.output.kind === "documentary_qualification"
                            ? task.output.contributions.find(
                                  (c) =>
                                      c.id === target.contributionId &&
                                      c.version === target.version,
                              )
                            : null;
                    if (
                        !contribution ||
                        task?.runId !== run._id ||
                        contribution.statement !== input.proposition ||
                        (target.needId !== undefined &&
                            (target.needId !== input.needId ||
                                !contribution.needIds.includes(target.needId)))
                    )
                        throw executionError("documentary_target_invalid");
                    contributions.push({
                        ...contribution,
                        evidence,
                    });
                }
            }
        }
        const evidence = [
            ...contributions.flatMap((c) => c.evidence),
            ...(producer?.state === "stated" ? [producer.evidence] : []),
        ];
        for (const quote of evidence) {
            const capture = await reads.capture(quote.captureId);
            if (
                !capture ||
                capture.runId !== run._id ||
                !data.captureIds.includes(capture._id) ||
                capture.status !== "committed" ||
                !capture.contentHash ||
                (await reads.decision(
                    preparation.corpusRevisionId,
                    capture.sourceId,
                )) === "rejected"
            )
                throw executionError("capture_unavailable");
            const passage = await reads.passage(
                preparation.corpusRevisionId,
                capture._id,
                quote.passageOrder,
            );
            if (
                !documentaryQuotationMatches(
                    passage,
                    capture.contentHash,
                    quote.quotation,
                )
            )
                throw executionError("documentary_quote_invalid");
        }
        const restrictionBytes =
            input.kind === "request_documentary_check"
                ? restrictionCompletionBytes(input.targets)
                : 0;
        const nextData = priorWork
            ? data
            : {
                  ...data,
                  [field]: data[field] + 1,
                  work: [
                      ...data.work,
                      {
                          requestId: request._id,
                          kind: input.kind,
                          needIds,
                          ...(discovery ? { discovery } : {}),
                          ...(sourceId ? { sourceId } : {}),
                      },
                  ],
              };
        await assertSourcesCompletionCapacity(
            reads,
            preparation,
            nextData,
            candidate,
            request._id,
            restrictionBytes,
        );
        const inputHash =
            acquisition?.pin.target.requestInputHash ??
            sha256Hex(
                stableStringify({
                    protocol: data.protocol,
                    preparationId: preparation._id,
                    purpose: input.kind,
                    ...(input.kind === "discover_sources_for_need"
                        ? { input }
                        : {}),
                    ...(discovery?.focus ? { discovery } : {}),
                    ...(input.kind === "submit_documentary_qualification" ||
                    input.kind === "request_documentary_check"
                        ? {
                              examinationVersion:
                                  documentaryExaminationVersion(),
                              restrictions:
                                  input.kind === "request_documentary_check"
                                      ? (input.targets ?? [])
                                      : [],
                          }
                        : {}),
                    contributions,
                    needs: data.needs.filter((n) =>
                        contributions.some((c) => c.needIds.includes(n.id)),
                    ),
                }),
            );
        let originalExaminationJson: string | undefined;
        if (firstInvocationId) {
            const original = await ctx.db.get(firstInvocationId);
            if (original?.preparationInputHash !== inputHash || !priorWork)
                throw executionError("version_conflict");
            originalExaminationJson = await readAdmittedInput(ctx, original);
        } else
            await ctx.db.patch(preparation._id, { sourcesMission: nextData });
        const mission = await ctx.db.get(request.missionId);
        if (!mission) throw executionError("mission_unavailable");
        const definition = getAgentDefinition(
            mission.definitionId,
            mission.definitionVersion,
        );
        const operation = definition.operations[input.kind];
        return {
            preparation,
            originalExaminationJson,
            ...(operation?.effectKind === "durable_effect" &&
            operation.scheduledAction &&
            operation.scheduledRecovery
                ? { scheduledRecovery: operation.scheduledRecovery }
                : {}),
            input,
            contributions,
            inputHash,
            ...(discovery ? { discovery } : {}),
            needContext: data.needs.filter((n) =>
                contributions.some((c) => c.needIds.includes(n.id)),
            ),
            ...(sourceId ? { sourceId } : {}),
            ...(capacity
                ? { discoveryLimit: Math.min(4, capacity.remaining) }
                : {}),
        };
    },
});

export const assertActive = internalQuery({
    args: workArgs,
    returns: v.union(v.null(), v.object({ discoveryLimit: v.number() })),
    handler: async (ctx, args) => {
        const { run, data, input } = await workContext(ctx, args);
        if (input.kind === "discover_sources_for_need") {
            const capacity = await readSourceCandidateCapacity(
                ctx.db,
                run._id,
                data.phase === "initial" ? "initial_discovery" : "dossier",
            );
            if (!capacity.remaining)
                throw executionError("source_search_result_limit");
            return { discoveryLimit: Math.min(4, capacity.remaining) };
        }
        return null;
    },
});

/** The model-visible control receipt; refused when one operation result cannot hold it. */
function boundedControlReceipt(
    taskId: Id<"aiTaskResults">,
    reference: Id<"agentExecutionEvents">,
    restrictionCount: number,
    contributions: Array<
        { id: string; version: number } & ReturnType<
            typeof controlledDocumentaryUses
        >
    >,
    producerIssue?: ProducerIssue,
    titleIssue?: ProducerIssue,
): import("convex/values").Infer<typeof documentarySubmissionValue> {
    const needOrder = [
        ...new Set(contributions.flatMap(({ needs }) => Object.keys(needs))),
    ].sort();
    const receipt = {
        taskId,
        controlVersion: 3 as const,
        reference,
        ...(producerIssue ? { producerIssue } : {}),
        ...(titleIssue ? { titleIssue } : {}),
        restrictionCount,
        needOrder,
        effectiveContributions: contributions.map(
            ({ id, version, permittedUse, needs }) => ({
                id,
                version,
                permittedUse,
                usesByNeed: needOrder.map((need) => needs[need] ?? null),
            }),
        ),
    };
    if (
        new TextEncoder().encode(JSON.stringify(receipt)).length >
        MAX_OPERATION_RESULT_BYTES
    )
        throw executionError("sources_result_capacity");
    return receipt;
}

async function documentaryControlReceipt(
    ctx: QueryCtx,
    preparationId: Id<"sourceSelectionProposalRebuilds">,
    request: Doc<"agentOperationRequests">,
    input:
        | Pick<
              Extract<
                  SourcesOperation,
                  { kind: "submit_documentary_qualification" }
              >,
              "kind" | "sourceId" | "captureId" | "producer" | "documentTitle"
          >
        | DocumentaryCheckSubject,
    taskId: Id<"aiTaskResults">,
    reference: Id<"agentExecutionEvents">,
    control: DocumentaryControlV3,
): Promise<import("convex/values").Infer<typeof documentarySubmissionValue>> {
    const current = await ctx.db.get(preparationId);
    if (!current?.sourcesMission)
        throw executionError("sources_mission_unavailable");
    let contributions: Array<
        { id: string; version: number } & ReturnType<
            typeof controlledDocumentaryUses
        >
    >;
    if (input.kind === "request_documentary_check" && !input.targets?.length) {
        const proposition = checkedProposition(input);
        const decision = await readPreparationSourceDecision(ctx.db, {
            runId: current.runId,
            corpusRevisionId: current.corpusRevisionId,
            sourceId: input.sourceId,
        });
        contributions = [
            {
                ...proposition,
                ...controlledDocumentaryUses(
                    proposition,
                    decision === "rejected" ? null : control,
                ),
            },
        ];
    } else {
        const qualifications =
            input.kind === "submit_documentary_qualification"
                ? [taskId]
                : [
                      ...new Set(
                          input.targets?.map(
                              (target) => target.qualificationTaskId,
                          ),
                      ),
                  ];
        const projected = await controlledSourcesContributions(ctx, {
            ...current,
            sourcesMission: { ...current.sourcesMission, qualifications },
        });
        contributions = projected.flatMap(
            (qualification) => qualification.contributions,
        );
    }
    // Read again from the submission, so a receipt rebuilt after an interruption states the same reason.
    const { issue } =
        input.kind === "submit_documentary_qualification" && input.producer
            ? await readProducerStatement(
                  ctx.db,
                  new SourceReviewReads(
                      ctx.db,
                      current.runId,
                      SOURCES_HANDOFF_READ_CAPACITY,
                  ),
                  request,
                  current.sourcesMission,
                  input.captureId,
                  input.producer,
              )
            : {};
    let titleIssue: ProducerIssue | undefined;
    if (
        input.kind === "submit_documentary_qualification" &&
        input.documentTitle
    ) {
        const capture = await ctx.db.get(input.captureId);
        if (!capture) throw executionError("capture_unavailable");
        ({ issue: titleIssue } = await readDocumentTitle(
            ctx.db,
            capture,
            await ctx.db.get(input.sourceId),
            input.documentTitle,
        ));
    }
    return boundedControlReceipt(
        taskId,
        reference,
        control.restrictions.length,
        contributions,
        issue,
        titleIssue,
    );
}

async function retainedControlTask(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
    taskType: "documentary_control" | "documentary_qualification",
    inputHash: string,
) {
    return ctx.db
        .query("aiTaskResults")
        .withIndex("by_run_and_task_type_and_input_hash", (q) =>
            q
                .eq("runId", runId)
                .eq("taskType", taskType)
                .eq("inputHash", inputHash),
        )
        .unique();
}

export const retainControl = internalMutation({
    args: {
        ...workArgs,
        inputHash: v.string(),
        contributions: v.array(documentaryContributionValidator),
        control: documentaryControlV3Validator,
        recoveryAdoption: v.optional(v.literal(true)),
        providerCallId: v.optional(v.id("providerCalls")),
    },
    returns: documentarySubmissionValue,
    handler: async (
        ctx,
        args,
    ): Promise<
        import("convex/values").Infer<typeof documentarySubmissionValue>
    > => {
        const { preparation, run, data, input, request } = await workContext(
            ctx,
            args,
            true,
        );
        const simulation = await sourcesSimulationEnabled(ctx, run._id);
        const call = args.providerCallId
            ? await ctx.db.get(args.providerCallId)
            : null;
        if (
            simulation &&
            (args.providerCallId ||
                stableStringify(args.control) !==
                    stableStringify(
                        simulatedDocumentaryControl(args.contributions),
                    ))
        )
            throw executionError("documentary_control_unavailable");
        if (
            !simulation &&
            (!call ||
                call.runId !== run._id ||
                call.preparationId !== preparation._id ||
                (request.scheduledExecution &&
                    call.operationRequestId === request._id &&
                    call.operationEpoch !== args.epoch) ||
                call.inputHash !== args.inputHash ||
                call.status !== "succeeded" ||
                call.operation !== "source_documentary_control")
        )
            throw executionError("documentary_control_unavailable");
        if (call) await requireQualificationResultDeadline(ctx, call);
        const issue = documentaryControlIssue(args.contributions, args.control);
        if (issue)
            throw executionError("documentary_control_invalid", [
                { path: "control", expected: issue.code },
            ]);
        const sourceId = "sourceId" in input ? input.sourceId : undefined;
        if (!sourceId) throw executionError("documentary_control_invalid");
        const reads = new SourceReviewReads(
            ctx.db,
            run._id,
            SOURCES_HANDOFF_READ_CAPACITY,
        );
        if (
            input.kind !== "submit_documentary_qualification" &&
            input.kind !== "request_documentary_check"
        )
            throw executionError("documentary_control_invalid");
        const existing = await retainedControlTask(
            ctx,
            run._id,
            "documentary_control",
            args.inputHash,
        );
        const result = (
            taskId: Id<"aiTaskResults">,
            reference: Id<"agentExecutionEvents">,
        ) =>
            documentaryControlReceipt(
                ctx,
                preparation._id,
                request,
                input,
                taskId,
                reference,
                args.control,
            );
        const base = {
            runId: run._id,
            corpusRevisionId: preparation.corpusRevisionId,
            sourceId,
            executionMode: simulation
                ? ("showcase" as const)
                : ("live" as const),
            ...(simulation
                ? { fixtureId: "sources-simulation", fixtureVersion: "1" }
                : {}),
            schemaVersion: "documentary-control-v3",
            adapterVersion: "one-shot-v1",
            inputHash: args.inputHash,
            ...(call ? { providerCallId: call._id } : {}),
            createdAt: Date.now(),
        };
        const output = {
            kind: "documentary_control" as const,
            preparationId: preparation._id,
            evidence: args.contributions.flatMap((c) => c.evidence),
            inputHash: args.inputHash,
            examination: {
                state: "examined" as const,
                contractVersion: 3 as const,
                control: args.control,
            },
        };
        if (
            existing &&
            (existing.output.kind !== "documentary_control" ||
                stableStringify(existing.output) !== stableStringify(output) ||
                existing.providerCallId !== call?._id)
        )
            throw executionError("documentary_control_invalid");
        const controlRecord = {
            ...base,
            taskType: "documentary_control" as const,
            output,
        };
        const controlTaskId =
            existing?._id ??
            (await insertAiTaskResult(
                ctx,
                controlRecord,
                "sources_result_capacity",
            ));
        if (input.kind === "request_documentary_check") {
            const restrictions = (input.targets ?? []).flatMap((target) => {
                const contribution = args.contributions.find(
                    (item) => item.id === target.contributionId,
                );
                if (!contribution)
                    throw executionError("documentary_target_invalid");
                const uses = controlledDocumentaryUses(
                    contribution,
                    args.control,
                );
                const rootUse = uses.permittedUse;
                const scopes =
                    target.needId !== undefined
                        ? [target.needId]
                        : [undefined, ...contribution.needIds];
                return scopes.flatMap((needId) => {
                    const use =
                        needId === undefined
                            ? rootUse
                            : (uses.needs[needId] ?? "blocked");
                    if (
                        use === "documentary" ||
                        (target.needId === undefined &&
                            needId !== undefined &&
                            use === rootUse)
                    )
                        return [];
                    return [
                        {
                            ...target,
                            ...(needId !== undefined ? { needId } : {}),
                            controlTaskId,
                            permittedUse: use,
                        },
                    ];
                });
            });
            if (restrictions.length)
                await ctx.db.patch(preparation._id, {
                    sourcesMission: {
                        ...data,
                        restrictedContributions: [
                            ...data.restrictedContributions,
                            ...restrictions.filter(
                                (restriction) =>
                                    !data.restrictedContributions.some(
                                        (prior) =>
                                            prior.controlTaskId ===
                                                restriction.controlTaskId &&
                                            prior.contributionId ===
                                                restriction.contributionId &&
                                            prior.version ===
                                                restriction.version &&
                                            prior.needId === restriction.needId,
                                    ),
                            ),
                        ],
                    },
                });
            const reference = await recordContextObservation(ctx, run._id, {
                key: `documentary-restrictions:${controlTaskId}`,
                topic: "documentary",
                actor: { type: "system" },
                value: {
                    event: "contributions_restricted",
                    preparationId: preparation._id,
                    controlTaskId,
                    restrictions,
                    control: args.control,
                },
            });
            return result(controlTaskId, reference);
        }
        if (input.kind !== "submit_documentary_qualification")
            throw executionError("documentary_control_invalid");
        const capture = await ctx.db.get(input.captureId);
        if (!capture?.contentHash) throw executionError("capture_unavailable");
        const previous = input.expectedTaskId
            ? await ctx.db.get(input.expectedTaskId)
            : null;
        const { contributions: reconstructed } = await proposedQualification(
            reads,
            request,
            input,
            data,
            previous,
        );
        const { producer } = await materializeDocumentProducer(
            ctx.db,
            reads,
            request,
            data,
            capture._id,
            input.producer,
            previous?.output.kind === "documentary_qualification"
                ? previous.output.producer
                : undefined,
        );
        const source = await ctx.db.get(input.sourceId);
        const { documentTitle } = await materializeDocumentTitle(
            ctx.db,
            capture,
            source,
            input.documentTitle,
            previous,
        );
        if (
            stableStringify(reconstructed) !==
            stableStringify(args.contributions)
        )
            throw executionError("qualification_version_conflict");
        const current = await Promise.all(
            data.qualifications.map((id) => ctx.db.get(id)),
        );
        if (
            (current.find((task) => task?.sourceId === sourceId)?._id ??
                null) !== input.expectedTaskId
        )
            throw executionError("qualification_version_conflict");
        if (
            previous?.output.kind === "documentary_qualification" &&
            previous.output.controlTaskId === controlTaskId &&
            stableStringify(previous.output.contributions) ===
                stableStringify(reconstructed) &&
            stableStringify(previous.output.producer ?? null) ===
                stableStringify(producer) &&
            stableStringify(previous.output.documentTitle ?? null) ===
                stableStringify(documentTitle ?? null)
        ) {
            const observation = await ctx.db
                .query("agentExecutionEvents")
                .withIndex("by_run_and_context_key", (q) =>
                    q
                        .eq("runId", run._id)
                        .eq(
                            "contextObservation.key",
                            `documentary-qualification:${previous._id}`,
                        ),
                )
                .unique();
            if (!observation)
                throw executionError("documentary_control_unavailable");
            return result(previous._id, observation._id);
        }
        const taskId = await insertAiTaskResult(
            ctx,
            {
                ...base,
                schemaVersion: "documentary-qualification-v1",
                sourceCaptureId: capture._id,
                taskType: "documentary_qualification",
                output: {
                    kind: "documentary_qualification",
                    preparationId: preparation._id,
                    captureId: capture._id,
                    contentHash: capture.contentHash,
                    version:
                        previous?.output.kind === "documentary_qualification"
                            ? previous.output.version + 1
                            : 1,
                    ...(previous ? { previousTaskId: previous._id } : {}),
                    contributions: reconstructed,
                    controlTaskId,
                    producer,
                    ...(documentTitle ? { documentTitle } : {}),
                },
            },
            "sources_result_capacity",
        );
        const withdrawnTitle =
            !documentTitle &&
            previous?.output.kind === "documentary_qualification" &&
            previous.output.documentTitle !== undefined;
        const title = documentTitle
            ? displayedDocumentTitle(documentTitle)
            : withdrawnTitle
              ? capture.document?.title
              : undefined;
        if (source && title && source.title !== title)
            await ctx.db.patch(source._id, { title });
        await ctx.db.patch(preparation._id, {
            sourcesMission: {
                ...data,
                qualifications: [
                    ...data.qualifications.filter(
                        (id) => id !== input.expectedTaskId,
                    ),
                    taskId,
                ],
            },
        });
        const reference = await recordContextObservation(ctx, run._id, {
            key: `documentary-qualification:${taskId}`,
            topic: "documentary",
            actor: { type: "system" },
            value: {
                event: "contributions_qualified",
                preparationId: preparation._id,
                taskId,
                captureId: capture._id,
                contentHash: capture.contentHash,
                contributions: reconstructed,
                controlTaskId,
                control: args.control,
            },
        });
        return result(taskId, reference);
    },
});

/** Resolves factual control or a validated one-shot commit before the operation is marked unknown. */
export const recoverScheduledControl = internalMutation({
    args: workArgs,
    returns: v.union(operationOutcomeValidator, v.null()),
    handler: async (
        ctx,
        args,
    ): Promise<
        import("convex/values").Infer<typeof operationOutcomeValidator> | null
    > => {
        const request = await ctx.db.get(args.requestId);
        if (
            request?.pin?.kind !== "sources_v1" ||
            (request.input.kind !== "submit_documentary_qualification" &&
                request.input.kind !== "request_documentary_check")
        )
            return null;
        const call = await ctx.db
            .query("providerCalls")
            .withIndex("by_operation_request_and_attempt", (q) =>
                q.eq("operationRequestId", request._id),
            )
            .order("desc")
            .first();
        const preparationId = request.pin.preparationId;
        const runId = request.runId;
        if (
            !call?.inputHash ||
            !call.invocationId ||
            call.service !== "model" ||
            call.operation !== "source_documentary_control" ||
            call.status !== "succeeded" ||
            call.preparationId !== preparationId ||
            call.runId !== request.runId ||
            (request.scheduledExecution &&
                (call.operationEpoch !== request.scheduledExecution.epoch ||
                    call.executionGeneration !==
                        request.scheduledExecution.dispatchGeneration))
        )
            return null;
        const outcome = (
            receipt: import("convex/values").Infer<
                typeof documentarySubmissionValue
            >,
        ) =>
            operationSuccess(documentarySubmissionResult, receipt, {
                progressKeys: [sha256Hex(`control:${call.inputHash}`)],
            });
        const control = await retainedControlTask(
            ctx,
            request.runId,
            "documentary_control",
            call.inputHash,
        );
        if (
            control?.output.kind === "documentary_control" &&
            control.output.examination.state === "examined" &&
            control.providerCallId === call._id
        ) {
            const check = request.input.kind === "request_documentary_check";
            const task = check
                ? control
                : await retainedControlTask(
                      ctx,
                      request.runId,
                      "documentary_qualification",
                      call.inputHash,
                  );
            if (
                task &&
                (check ||
                    (task.output.kind === "documentary_qualification" &&
                        task.output.controlTaskId === control._id))
            ) {
                const key = check
                    ? `documentary-restrictions:${task._id}`
                    : `documentary-qualification:${task._id}`;
                const event = await ctx.db
                    .query("agentExecutionEvents")
                    .withIndex("by_run_and_context_key", (q) =>
                        q.eq("runId", runId).eq("contextObservation.key", key),
                    )
                    .unique();
                if (event?.contextObservation)
                    return outcome(
                        await documentaryControlReceipt(
                            ctx,
                            preparationId,
                            request,
                            request.input,
                            task._id,
                            event._id,
                            control.output.examination.control,
                        ),
                    );
            }
        }
        const invocation = await ctx.db.get(call.invocationId);
        if (
            !invocation ||
            invocation.providerCallId !== call._id ||
            invocation.preparationInputHash !== call.inputHash ||
            invocation.generation !== call.executionGeneration
        )
            return null;
        if (invocation.status === "blocked" && invocation.blockCode)
            return sourcesRefusals.has(invocation.blockCode) ||
                documentaryRefusals.has(invocation.blockCode) ||
                commonRefusals.has(invocation.blockCode)
                ? {
                      kind: "unavailable" as const,
                      code: invocation.blockCode,
                  }
                : sourcesRefusals.unavailable(
                      "documentary_control_unperformed",
                  );
        if (invocation.status !== "returned") return null;
        const run = await ctx.db.get(runId);
        if (
            run?.executionStatus !== "running" ||
            run.executionGeneration !== args.expectedGeneration ||
            run.researchPauseRequested
        )
            return null;
        let output = invocation.outputJson;
        if (invocation.outputTextId) {
            const text = await completeRetainedText(
                ctx,
                invocation.outputTextId,
            );
            output = verifyRetainedText(
                text,
                await retainedTextRange(ctx, text, 0, text.characters),
            );
        }
        if (!output) return null;
        const observed: unknown = JSON.parse(output);
        const original: unknown = JSON.parse(
            await readAdmittedInput(ctx, invocation),
        );
        if (
            !validate(
                v.object({
                    status: v.literal("succeeded"),
                    result: documentaryControlV3Validator,
                }),
                observed,
            ) ||
            !validate(
                v.object({
                    contributions: v.array(documentaryContributionValidator),
                }),
                original,
                { allowUnknownFields: true },
            )
        )
            return null;
        try {
            return outcome(
                await ctx.runMutation(internal.sourcesMission.retainControl, {
                    ...args,
                    ...(request.scheduledExecution?.phase === "waiting_provider"
                        ? { recoveryAdoption: true as const }
                        : {}),
                    inputHash: call.inputHash,
                    contributions: original.contributions,
                    control: observed.result,
                    providerCallId: call._id,
                }),
            );
        } catch (error) {
            const code = executionFailureCode(error);
            if (
                !code ||
                (!sourcesRefusals.has(code) &&
                    !documentaryRefusals.has(code) &&
                    !commonRefusals.has(code))
            )
                throw error;
            return { kind: "refused" as const, code };
        }
    },
});

async function appendAvailableCapture(
    ctx: MutationCtx,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    data: NonNullable<Doc<"sourceSelectionProposalRebuilds">["sourcesMission"]>,
    captureId: Id<"sourceCaptures">,
) {
    if (!data.captureIds.includes(captureId))
        await ctx.db.patch(preparation._id, {
            sourcesMission: {
                ...data,
                captureIds: [...data.captureIds, captureId],
            },
        });
}

export const retainCapture = internalMutation({
    args: { ...workArgs, captureId: v.id("sourceCaptures") },
    returns: v.null(),
    handler: async (ctx, args): Promise<null> => {
        const { preparation, data, run, input, acquisition } =
            await workContext(ctx, args);
        const capture = await ctx.db.get(args.captureId);
        if (
            !capture ||
            input.kind !== "acquire_document" ||
            capture.sourceId !==
                data.work.find((w) => w.requestId === args.requestId)
                    ?.sourceId ||
            capture.runId !== run._id ||
            capture.status !== "committed" ||
            (acquisition &&
                capture.requestInputHash !==
                    acquisition.pin.target.requestInputHash)
        )
            throw executionError("capture_identity_conflict");
        await appendAvailableCapture(ctx, preparation, data, capture._id);
        return null;
    },
});

import { completeSources } from "@convex/domain/sources";
import {
    type EventId,
    vEventId,
    vWorkflowId,
    type WorkflowId,
} from "@convex-dev/workflow";
import { workflow } from "./workflow";

export const start = internalMutation({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        expectedGeneration: v.number(),
        workflowId: vWorkflowId,
    },
    returns: v.object({
        missionId: v.id("agentMissions"),
        eventId: vEventId(),
    }),
    handler: async (
        ctx,
        args,
    ): Promise<{ missionId: Id<"agentMissions">; eventId: EventId }> => {
        const { run } = await requireSourcesPreparation(
            ctx,
            args.preparationId,
        );
        if (
            run.executionGeneration !== args.expectedGeneration ||
            run.workflowId !== args.workflowId
        )
            throw executionError("stale_execution");
        const scope = {
            kind: "sources_v1" as const,
            preparationId: args.preparationId,
        };
        const requestKey = missionObjectiveKey(scope);
        const previous = await ctx.db
            .query("agentMissions")
            .withIndex("by_run_and_request_key", (q) =>
                q.eq("runId", run._id).eq("requestKey", requestKey),
            )
            .unique();
        const retainedEventId = previous?.completionEventId;
        const eventId =
            retainedEventId ??
            (await workflow.createEvent(ctx, {
                name: requestKey,
                workflowId: args.workflowId,
            }));
        const missionId: Id<"agentMissions"> = await ctx.runMutation(
            internal.execution.missions.start,
            {
                runId: run._id,
                expectedGeneration: args.expectedGeneration,
                definitionId: scope.kind,
                scope,
                requestKey,
                completionEventId: eventId,
            },
        );
        if (retainedEventId) return { missionId, eventId };
        await ctx.runMutation(internal.execution.missions.resume, {
            missionId,
            expectedGeneration: args.expectedGeneration,
            simulation: await sourcesSimulationEnabled(ctx, run._id),
        });
        const pinned = await ctx.db.get(missionId);
        if (pinned?.modelRevisionId)
            await ctx.db.patch(args.preparationId, {
                modelRevisionId: pinned.modelRevisionId,
            });
        return { missionId, eventId };
    },
});

export const reattach = internalMutation({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        workflowId: v.string(),
    },
    returns: v.object({
        missionId: v.id("agentMissions"),
        eventId: vEventId(),
    }),
    handler: async (
        ctx,
        args,
    ): Promise<{ missionId: Id<"agentMissions">; eventId: EventId }> => {
        const { run } = await requireSourcesPreparation(
            ctx,
            args.preparationId,
            "settlement",
        );
        if (run.workflowId !== args.workflowId)
            throw executionError("stale_execution");
        // Continuation renews the generation, but the recovery workflow retains its completion binding.
        await requireSettlementAuthority(ctx, run._id, run.executionGeneration);
        const mission = await readSourcesMission(ctx, run);
        if (
            !mission ||
            !("scope" in mission) ||
            mission.scope.kind !== "sources_v1" ||
            mission.scope.preparationId !== args.preparationId
        )
            throw executionError("sources_mission_unavailable");
        const eventId = await workflow.createEvent(ctx, {
            name: `sources:${args.preparationId}:reattach:${run.executionGeneration}`,
            workflowId: args.workflowId as WorkflowId,
        });
        await ctx.runMutation(
            internal.execution.missions.rebindCompletionEvent,
            {
                missionId: mission._id,
                eventId,
                expectedGeneration: run.executionGeneration,
            },
        );
        return { missionId: mission._id, eventId };
    },
});

export const finish = internalMutation({
    args: {
        preparationId: v.id("sourceSelectionProposalRebuilds"),
        missionId: v.id("agentMissions"),
        expectedGeneration: v.number(),
    },
    returns: v.union(
        v.null(),
        v.object({
            kind: v.literal("waiting"),
            eventId: v.optional(vEventId()),
        }),
    ),
    handler: async (
        ctx,
        args,
    ): Promise<null | { kind: "waiting"; eventId?: EventId }> => {
        const { preparation, run } = await requireSourcesPreparation(
            ctx,
            args.preparationId,
            "settlement",
        );
        await requireSettlementAuthority(ctx, run._id, args.expectedGeneration);
        const mission = await ctx.db.get(args.missionId);
        if (
            !mission ||
            mission.runId !== run._id ||
            !("scope" in mission) ||
            mission.scope.kind !== "sources_v1" ||
            mission.scope.preparationId !== preparation._id ||
            !["completed", "blocked"].includes(mission.status)
        )
            throw executionError("sources_mission_incomplete");
        const reads = new SourceReviewReads(
            ctx.db,
            run._id,
            SOURCES_HANDOFF_READ_CAPACITY,
        );
        if (isSourcesHandoffDue(run, preparation)) {
            const waiting = await ctx.db
                .query("agentOperationRequests")
                .withIndex("by_mission_and_status", (q) =>
                    q.eq("missionId", mission._id).eq("status", "waiting"),
                )
                .take(9);
            for (const request of waiting)
                await closeParkedExecution(ctx, request);
        }
        const [engaged] = await readEngagedSourcesWork(reads, preparation._id);
        if (engaged) {
            if (!run.workflowId) return { kind: "waiting" };
            const eventId = await registerOperationWaitEvent(ctx, {
                requestId: engaged._id,
                workflowId: run.workflowId as WorkflowId,
                expectedGeneration: args.expectedGeneration,
            });
            return { kind: "waiting", ...(eventId ? { eventId } : {}) };
        }
        if (
            mission.status === "blocked" &&
            mission.blockCode !== "operation_outcome_unknown" &&
            run.startMode === "framed" &&
            supportsResearchControl(run) &&
            !(
                ["execution_deadline", "operation_outcome_unknown"].includes(
                    mission.blockCode ?? "",
                ) &&
                preparation.deadlineAt !== undefined &&
                preparation.deadlineAt <= Date.now()
            ) &&
            preparation.settlementRequestedAt === undefined &&
            sourcesContinuationAvailable(run, preparation)
        ) {
            if (await suspendInterruptedResearch(ctx, mission))
                return { kind: "waiting" };
            throw executionError("sources_mission_incomplete");
        }
        await processWorkbenchInstructions(ctx, { runId: run._id }, reads);
        // Settlement cannot wait for instructions when no authorized continuation remains.
        if (
            preparation.settlementRequestedAt === undefined &&
            sourcesContinuationAvailable(run, preparation) &&
            (await hasWaitingWorkbenchInstructions(ctx, run._id))
        )
            return { kind: "waiting" };
        const current = await requireSourcesPreparation(
            ctx,
            preparation._id,
            "settlement",
        );
        const settlementCause: SourcesSettlementCause | null = current.data
            .result
            ? null
            : current.preparation.settlementRequestedAt !== undefined
              ? "decision"
              : !sourcesContinuationAvailable(current.run, current.preparation)
                ? "allowance_exhausted"
                : mission.blockCode === "operation_outcome_unknown"
                  ? "outcome_unknown"
                  : current.preparation.deadlineAt !== undefined &&
                      current.preparation.deadlineAt <= Date.now()
                    ? "window_ended"
                    : "execution_interrupted";
        const settlementNote = settlementCause
            ? sourcesSettlementNote(settlementCause)
            : "";
        const material =
            current.data.result ??
            (await completeSources(
                ctx,
                preparation._id,
                {
                    kind: "complete",
                    needListRevision: current.data.needListRevision,
                    needs: current.data.needs.map((need) => ({
                        needId: need.id,
                        unperformed: [settlementNote],
                        workRequestIds: current.data.work
                            .filter((w) => w.needIds.includes(need.id))
                            .map((w) => w.requestId),
                    })),
                },
                reads,
                { type: "system" },
            ));
        await ctx.db.patch(preparation._id, {
            status: material.outcome,
            completedAt: Date.now(),
        });
        await transitionResearchRun(ctx, {
            runId: run._id,
            expectedExecutionGeneration: args.expectedGeneration,
            lifecycleState: "sources_prepared",
            executionStatus: "idle",
            stepKey: "sources_prepared",
        });
        await recordContextObservation(ctx, run._id, {
            key: `sources-handoff:${preparation._id}:${material.needListRevision}`,
            topic: "documentary",
            actor: { type: "system" },
            value: {
                event: "sources_prepared",
                preparationId: preparation._id,
                outcome: material.outcome,
                ...preparedMaterialTotals(material),
                material,
                allowance: sourcesResourceStatus(current.data),
            },
        });
        return null;
    },
});

async function activeCaptureQualification(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
    captureId: Id<"sourceCaptures">,
    preparation: Doc<"sourceSelectionProposalRebuilds"> | null,
) {
    if (!preparation?.sourcesMission) return null;
    const data = preparation.sourcesMission;
    const reads = new SourceReviewReads(
        ctx.db,
        runId,
        SOURCES_HANDOFF_READ_CAPACITY,
    );
    const task = await reads.latestDocumentaryQualification(
        preparation._id,
        captureId,
    );
    if (!task || !data.qualifications.includes(task._id)) return null;
    const [qualification] = await controlledSourcesContributions(
        ctx,
        {
            ...preparation,
            sourcesMission: { ...data, qualifications: [task._id] },
        },
        reads,
    );
    if (!qualification) return null;
    const {
        taskId,
        version,
        controlTaskId,
        restrictionCount = 0,
        contributions,
        examination,
    } = qualification;
    return {
        identity: {
            taskId,
            version,
            captureId,
            controlTaskId,
            restrictionCount,
        },
        contributions,
        historical: examination && {
            state: "not_examined" as const,
            originalReference: examination.originalReference,
        },
    };
}

async function captureExamination(
    ctx: QueryCtx,
    runId: Id<"researchRuns">,
    captureId: Id<"sourceCaptures">,
    preparation: Doc<"sourceSelectionProposalRebuilds"> | null,
): Promise<import("convex/values").Infer<typeof captureExaminationValidator>> {
    const qualification = await activeCaptureQualification(
        ctx,
        runId,
        captureId,
        preparation,
    );
    if (!qualification) return { state: "not_examined" };
    const { identity, historical } = qualification;
    if (historical) return historical;
    const needOrder = [
        ...new Set(
            qualification.contributions.flatMap(({ needs }) =>
                Object.keys(needs),
            ),
        ),
    ].sort();
    const needIndexes = new Map(needOrder.map((need, index) => [need, index]));
    const event = await ctx.db
        .query("agentExecutionEvents")
        .withIndex("by_run_and_context_key", (q) =>
            q
                .eq("runId", runId)
                .eq(
                    "contextObservation.key",
                    `documentary-qualification:${identity.taskId}`,
                ),
        )
        .unique();
    return {
        state: "examined",
        qualification: {
            ...identity,
            needOrder,
            useOrder: [...documentaryUseOrder],
            reference: event?._id,
            contributions: qualification.contributions.map(
                ({ id, version, permittedUse, needs, restrictions }) => ({
                    id,
                    version,
                    permittedUse,
                    usesByNeed: needOrder.map((need) => {
                        const use = needs[need];
                        return use === undefined
                            ? null
                            : documentaryUseOrder.indexOf(use);
                    }),
                    restrictions: restrictions.map(
                        ({ needIds, ...restriction }) => ({
                            ...restriction,
                            needIndexes: needIds.map((need) => {
                                if (need === null) return null;
                                const index = needIndexes.get(need);
                                if (index === undefined)
                                    throw executionError(
                                        "documentary_control_invalid",
                                    );
                                return index;
                            }),
                        }),
                    ),
                }),
            ),
        },
    };
}

/** Supplies the same examination projection through a capture-bound reading. */
export const inspectCaptureExamination = internalQuery({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
    },
    returns: v.union(captureExaminationValidator, v.null()),
    handler: async (
        ctx,
        args,
    ): Promise<
        import("convex/values").Infer<typeof captureExaminationValidator> | null
    > => {
        const admitted = await requireDocumentaryMaterialRequest(ctx, args);
        const { run } = await requireDossierAuthority(
            ctx,
            admitted.capture.runId,
        );
        const preparation = run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null;
        return captureExamination(
            ctx,
            run._id,
            admitted.capture._id,
            preparation,
        );
    },
});

export const materialStatus = internalQuery({
    args: {
        runId: v.optional(v.id("researchRuns")),
        missionId: v.optional(v.id("agentMissions")),
        expectedGeneration: v.number(),
        sourceId: v.id("sources"),
    },
    returns: v.union(v.null(), documentaryStatusValidator),
    handler: async (
        ctx,
        args,
    ): Promise<
        import("convex/values").Infer<typeof documentaryStatusValidator> | null
    > => {
        const mission = args.missionId
            ? await ctx.db.get(args.missionId)
            : null;
        const runId = mission?.runId ?? args.runId;
        if (!runId) throw executionError("not_authorized");
        const { run } = await requireDossierAuthority(ctx, runId);
        if (run.sourcesProtocol !== "sources_mission_v1") return null;
        const acquisitionAvailable = !mission;
        const allowed = await ctx.runQuery(
            internal.sourceRetrieval.approvedCaptureForMission,
            { ...args, observation: true },
        );
        if (allowed.status !== "available")
            throw executionError("capture_unavailable");
        const preparation = run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null;
        const preview = (text: string, length: number) =>
            Array.from(text).slice(0, length).join("");
        const capture = allowed.capture;
        return {
            capture: {
                _id: capture._id,
                contentHash: capture.contentHash ?? "",
                readingCompleteness: capture.readingCompleteness,
                captureOmittedPassageCount: capture.omittedPassageCount ?? null,
                representationCompleteness:
                    capture.representationCompleteness === "unknown"
                        ? undefined
                        : capture.representationCompleteness,
                observedDestinationCount:
                    capture.observedDestinations?.length ?? 0,
            },
            ...(acquisitionAvailable
                ? {
                      observedDestinations: (
                          capture.observedDestinations ?? []
                      ).map((link, index) => ({
                          index,
                          urlPreview: preview(link.url, 80),
                          originPreview: preview(link.originText, 16),
                      })),
                  }
                : {}),
            examination: await captureExamination(
                ctx,
                run._id,
                capture._id,
                preparation,
            ),
            qualification: null,
        };
    },
});

export const cachedControl = internalQuery({
    args: { ...workArgs, inputHash: v.string() },
    returns: v.union(schema.doc("aiTaskResults"), v.null()),
    handler: async (ctx, args): Promise<Doc<"aiTaskResults"> | null> => {
        const { run, preparation } = await workContext(ctx, args);
        const task = await ctx.db
            .query("aiTaskResults")
            .withIndex("by_run_and_task_type_and_input_hash", (q) =>
                q
                    .eq("runId", run._id)
                    .eq("taskType", "documentary_control")
                    .eq("inputHash", args.inputHash),
            )
            .unique();
        return task?.output.kind === "documentary_control" &&
            task.output.preparationId === preparation._id &&
            task.output.examination.state === "examined"
            ? task
            : null;
    },
});

/** Analyst-owned inspection of the versioned handoff; membership never implies human approval. */
export const getPreparedMaterial = query({
    args: { runId: v.id("researchRuns") },
    returns: v.union(v.null(), preparedMaterialInspectionValidator),
    handler: async (ctx, args) => {
        await requireWorkspaceRun(ctx, args.runId);
        const { run } = await requireDossierAuthority(ctx, args.runId);
        const preparation = run.sourcePreparationId
            ? await ctx.db.get(run.sourcePreparationId)
            : null;
        if (!preparation) return null;
        if (preparation.runId !== run._id)
            throw executionError("not_authorized");
        return projectPreparedMaterial(preparation);
    },
});

export const inspectPreparedNeed = internalQuery({
    args: {
        requestId: v.id("agentOperationRequests"),
        expectedGeneration: v.number(),
    },
    returns: v.union(
        v.object({
            kind: v.literal("available"),
            value: preparedNeedInspectionValidator,
        }),
        v.object({ kind: v.literal("unavailable"), code: v.string() }),
    ),
    handler: async (ctx, args) => {
        const request = await ctx.db.get(args.requestId);
        if (
            request?.status !== "running" ||
            request.expectedGeneration !== args.expectedGeneration ||
            request.input.kind !== "consult_prepared_material" ||
            request.pin?.kind !== "prepared_material"
        )
            throw executionError("operation_not_dispatched");
        const { run } = await requireMissionObservationAuthority(
            ctx,
            request.missionId,
            args.expectedGeneration,
        );
        if (run._id !== request.runId) throw executionError("stale_execution");
        const result = await readPreparedNeed(
            ctx,
            run,
            request.input.needId,
            request.input.continuation,
        );
        if (result.kind !== "available") return result;
        if (
            result.pin.preparationId !== request.pin.preparationId ||
            result.pin.hash !== request.pin.hash
        )
            return workbenchRefusals.unavailable(
                "prepared_material_version_conflict",
            );
        return { kind: "available" as const, value: result.value };
    },
});
