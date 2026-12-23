import { requireSourcesPreparation } from "./sourcesAuthority";

export { requireSourcesPreparation } from "./sourcesAuthority";

import { internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { MutationCtx, QueryCtx } from "@convex/_generated/server";
import {
    requireRunAuthority,
    requireSettlementAuthority,
} from "@convex/execution/authority";
import { commonRefusals } from "@convex/execution/commonRefusals";
import { executionError, executionFailureCode } from "@convex/execution/errors";
import { operationHistoryReference } from "@convex/execution/journal";
import { missionObjectiveKey } from "@convex/execution/missionData";
import {
    ACQUIRE_DOCUMENT,
    CONSULT_PREPARED_MATERIAL,
    DISCOVER_SOURCES_FOR_NEED,
    READ_IN_CONTEXT,
    REQUEST_DOCUMENTARY_CHECK,
    SEARCH_AVAILABLE_MATERIAL,
    SUBMIT_DOCUMENTARY_QUALIFICATION,
} from "@convex/execution/operationNames";
import type { ExecutionErrorCode } from "@convex/execution/refusalCodes";
import { sourceDossierCandidateLimit } from "@convex/resourceLimits";
import {
    CONVEX_MAX_DOCUMENT_BYTES,
    DOCUMENTARY_SEARCH_QUERY_MAX_CHARS,
    MAX_OPERATION_RESULT_BYTES,
    MAX_POLICY_REASON_CODE_CHARS,
    SOURCES_HANDOFF_BASE_READ_RESERVE_BYTES,
    SOURCES_HANDOFF_READ_CAPACITY,
    SOURCES_MAX_EVIDENCE_REFERENCES,
    SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS,
    SOURCES_WORK_ENTRY_CAPACITY,
} from "@convex/resourcePolicy";
import { getConvexSize, getDocumentSize, type Infer } from "convex/values";
import { agentName } from "./agentIdentities";
import { reusableFramingCaptureIds } from "./documentaryAccess";
import { documentaryRefusals } from "./documentaryRefusals";
import {
    controlledDocumentaryUses,
    documentaryFindingFor,
} from "./documentaryUsePolicy";
import {
    formatConditionalQuestion,
    framingQuestionCondition,
} from "./framingCondition";
import { readResearchContext } from "./researchContext";
import {
    type CoveragePreset,
    MAX_RESEARCH_PLAN_QUESTIONS,
} from "./researchPlan";
import type { ResearchState } from "./researchStateContracts";
import {
    captureAvailability,
    type SourceCaptureAvailability,
} from "./sourceCaptureState";
import { sha256Hex, stableStringify } from "./sourcePassages";
import {
    assertPreparationExecutionFence,
    preparationBudgetBlock,
    readPreparationBudget,
    readPreparationLimits,
} from "./sourcePreparationAuthority";
import {
    documentMetadata,
    modelSourceDocumentMetadata,
    sourcePublishedAt,
} from "./sourceRetrievalPolicy";
import { SourceReviewReads } from "./sourceReviewReads";
import { hasAnalystSourceProvenance } from "./sourceSelectionPolicy";
import {
    type authorizedDiscovery,
    type DocumentaryContribution,
    type DocumentaryContributionTally,
    type documentaryAssessmentAuthorValidator,
    documentaryExplanation,
    type materializedQualificationInput,
    type preparedMaterialValidator,
    retainedDocumentaryControl,
    SOURCES_PROTOCOL,
    type SourceCaptureIdentity,
    type SourceDocumentState,
    type SourcesPreparation,
    type SourcesPreparationProgress,
    type sourcesCompletionValidator,
    type sourcesCoverage,
} from "./sourcesContracts";
import {
    admittedDocumentaryReading,
    documentaryContributionEvidenceAvailable,
} from "./sourceUsage";
import { isDocumentaryResearchPhase } from "./transitions";
import type { sourcesPhaseValidator } from "./validators";
import { workbenchRefusals } from "./workbenchRefusals";

const SOURCES_RESOURCE_LIMIT_CODES = {
    searches: "sources_discovery_limit",
    acquisitions: "sources_acquisition_limit",
    controls: "sources_control_limit",
    work: "sources_work_limit",
} as const;

/** These codes are deterministic domain refusals — an exhausted allowance or capacity, an analyst-rejected source, or a handed-over preparation — so a reserve caller reports them as a typed refusal. In acquireDocument they come from a rolled-back reserve; on executeSourcesOperation, source_rejected may follow already-consumed work, which only changes the outcome label. */
export function isSourcesDomainRefusalCode(code: string): boolean {
    return (
        code === "source_search_result_limit" ||
        code === "source_rejected" ||
        code === "preparation_completed" ||
        Object.values(SOURCES_RESOURCE_LIMIT_CODES).some(
            (limitCode) => limitCode === code,
        )
    );
}

/** The same preparation counters govern reservation and explain current capacity. */
export function sourcesResourceStatus(data: SourcesPreparation) {
    const capacity = (
        resource: keyof typeof SOURCES_RESOURCE_LIMIT_CODES,
        used: number,
        limit: number,
    ) => ({
        used,
        limit,
        exhaustedCode:
            used >= limit ? SOURCES_RESOURCE_LIMIT_CODES[resource] : null,
    });
    return {
        searches: {
            ...capacity(
                "searches",
                data.searches,
                data.phase === "initial"
                    ? data.envelope.initialSearches
                    : data.envelope.complementSearches,
            ),
            operation: DISCOVER_SOURCES_FOR_NEED,
        },
        acquisitions: {
            ...capacity(
                "acquisitions",
                data.acquisitions,
                data.envelope.acquisitions,
            ),
            operation: ACQUIRE_DOCUMENT,
        },
        controls: {
            ...capacity("controls", data.controls, data.envelope.controls),
            operations: [
                SUBMIT_DOCUMENTARY_QUALIFICATION,
                REQUEST_DOCUMENTARY_CHECK,
            ],
        },
        work: capacity("work", data.work.length, SOURCES_WORK_ENTRY_CAPACITY),
    };
}

export { sourcesPhaseValidator } from "./validators";
export type SourcesPhase = Infer<typeof sourcesPhaseValidator>;

export type SourcesSettlementCause =
    | "decision"
    | "allowance_exhausted"
    | "outcome_unknown"
    | "window_ended"
    | "execution_interrupted";

/** Explains why documentary work stopped on a need with unperformed work, naming the Source researcher consistently. */
export function sourcesSettlementNote(cause: SourcesSettlementCause): string {
    const actor = `The ${agentName("sources")}`;
    switch (cause) {
        case "decision":
            return `${actor} stopped here because you chose to use what was prepared.`;
        case "allowance_exhausted":
            return `${actor} stopped here because the dossier's searches, retrievals or checks were used up.`;
        case "outcome_unknown":
            return `${actor} stopped here because the outcome of its last check is unknown.`;
        case "window_ended":
            return `${actor} stopped here because its time window ended.`;
        case "execution_interrupted":
            return `${actor} stopped here because of a technical interruption. Retained material remains available.`;
    }
}

const settlementCauses: readonly SourcesSettlementCause[] = [
    "decision",
    "allowance_exhausted",
    "outcome_unknown",
    "window_ended",
    "execution_interrupted",
];

/** Short analyst wording for a settlement cause, beside the recorded note it explains. */
export function sourcesSettlementReason(cause: SourcesSettlementCause): string {
    switch (cause) {
        case "decision":
            return "You chose to use what was prepared.";
        case "allowance_exhausted":
            return "The dossier's searches, retrievals or checks were used up.";
        case "outcome_unknown":
            return "The outcome of its last check is unknown.";
        case "window_ended":
            return "Its time window ended.";
        case "execution_interrupted":
            return "A technical interruption stopped its work.";
    }
}

/** Resolves a recorded settlement note back to its cause by exact match; any other note is not a settlement note. */
export function sourcesSettlementCause(
    note: string,
): SourcesSettlementCause | null {
    return (
        settlementCauses.find(
            (cause) => sourcesSettlementNote(cause) === note,
        ) ?? null
    );
}

/** Display outcome of a recorded modern handoff, without reading its mission or history. */
export function settledSourcesPhase(
    preparation:
        | (Pick<Doc<"sourceSelectionProposalRebuilds">, "status"> &
              Partial<
                  Pick<Doc<"sourceSelectionProposalRebuilds">, "sourcesMission">
              >)
        | null,
):
    | "completed"
    | "completed_with_limits"
    | "ended_without_material"
    | undefined {
    const result = preparation?.sourcesMission?.result;
    if (!preparation || !result || preparation.status === "started")
        return undefined;
    if (!result.documents.length || result.outcome === "blocked")
        return "ended_without_material";
    // A stated documentary gap limits the handoff like unperformed work; only the latter makes the material partial.
    return result.outcome === "partial" ||
        result.needs.some((need) => need.gap?.kind === "stated")
        ? "completed_with_limits"
        : "completed";
}

/** The single reading of Sources progress for the workspace and Workbench. A settled preparation keeps its outcome when later work starts or fails; a limit never reads as interruption once material is handed off. */
export function sourcesPreparationPhase(
    run: Pick<
        Doc<"researchRuns">,
        | "lifecycleState"
        | "executionStatus"
        | "pauseReason"
        | "completionOutcome"
    >,
    preparation:
        | (Pick<Doc<"sourceSelectionProposalRebuilds">, "status"> &
              Partial<
                  Pick<Doc<"sourceSelectionProposalRebuilds">, "sourcesMission">
              >)
        | null,
    mission: Pick<Doc<"agentMissions">, "status" | "blockCode"> | null,
): SourcesPhase {
    if (run.completionOutcome === "insufficient_public_evidence")
        return "insufficient_evidence";
    if (run.lifecycleState === "framing") return "waiting";
    const modernHandoff = settledSourcesPhase(preparation);
    if (modernHandoff) return modernHandoff;
    const settled =
        preparation &&
        preparation.status !== "started" &&
        (!!preparation.sourcesMission?.result ||
            run.lifecycleState === "sources_prepared" ||
            mission?.status === "completed");
    if (settled)
        return preparation.status === "complete"
            ? "completed"
            : preparation.status === "blocked"
              ? "ended_without_material"
              : "completed_with_limits";
    if (mission?.status === "completed" && !preparation?.sourcesMission)
        return "completed";
    // A later analytical stage, including its failure, does not rewrite source preparation.
    if (
        !isDocumentaryResearchPhase(run.lifecycleState) &&
        run.lifecycleState !== "sources_prepared"
    )
        return "completed";
    if (run.pauseReason === "sources_time_limit") return "time_limit";
    if (run.executionStatus === "failed") return "failed";
    if (run.lifecycleState === "sources_prepared") return "waiting";
    if (
        run.executionStatus === "cancelled" ||
        run.pauseReason === "execution_interrupted"
    )
        return "interrupted";
    if (
        mission &&
        ["blocked", "failed", "cancelled"].includes(mission.status) &&
        mission.blockCode !== "execution_time_limit"
    )
        return "interrupted";
    if (
        run.lifecycleState === "awaiting_source_review" &&
        preparation?.status !== "started"
    )
        return preparation?.status === "blocked"
            ? "ended_without_material"
            : preparation?.status === "partial"
              ? "completed_with_limits"
              : "completed";
    if (run.pauseReason === "analyst") return "paused";
    if (preparation?.status === "started" && mission?.status === "completed")
        return "waiting";
    if (run.executionStatus === "running") return "collecting";
    return "waiting";
}

/** A time-limited preparation is worth another window only while its envelope, registered work and model budget still admit work and no settlement was requested. */
export function sourcesContinuationAvailable(
    run: Doc<"researchRuns">,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
) {
    const data = preparation.sourcesMission;
    if (
        !data ||
        data.result ||
        preparation.status !== "started" ||
        preparation.settlementRequestedAt !== undefined ||
        run.sourcePreparationId !== preparation._id
    )
        return false;
    const status = sourcesResourceStatus(data);
    if (
        status.work.exhaustedCode ||
        [status.searches, status.acquisitions, status.controls].every(
            (resource) => resource.exhaustedCode,
        )
    )
        return false;
    return !preparationBudgetBlock(
        readPreparationBudget(run),
        readPreparationLimits(preparation),
    );
}

/** One need for common context and one per framed question; Start checks the same list against the envelope. */
function initialDocumentaryNeeds(
    scope: string | undefined,
    questions: readonly { id: string; text: string }[],
    eventBasis?: Doc<"framingRevisions">["eventBasis"],
) {
    return [
        {
            id: "common-context",
            version: 1,
            information: `Document the company and studied activity within this scope: ${scope ?? "company context"}`,
            questionIds: [] as string[],
            commonContext: true,
        },
        ...questions.map((question) => ({
            id: `question:${question.id}`,
            version: 1,
            information: formatConditionalQuestion(
                question.text,
                framingQuestionCondition(eventBasis, question.id)?.hypothesis,
            ),
            questionIds: [question.id],
            commonContext: false,
        })),
    ];
}

/** Framed questions the envelope can prepare beside the shared needs, within the research plan's own question bound. */
export function documentaryQuestionCapacity(envelope: { maxNeeds: number }) {
    return Math.min(
        envelope.maxNeeds - initialDocumentaryNeeds(undefined, []).length,
        MAX_RESEARCH_PLAN_QUESTIONS,
    );
}

/** The system constructs the shared brief once; conversation is never its storage authority. */
export async function initializeSources(
    ctx: MutationCtx,
    preparationId: Id<"sourceSelectionProposalRebuilds">,
    envelope: SourcesPreparation["envelope"],
) {
    const { preparation, run } = await assertPreparationExecutionFence(ctx.db, {
        preparationId,
        now: Date.now(),
    });
    if (run.sourcesProtocol !== SOURCES_PROTOCOL)
        throw executionError("sources_scope_invalid");
    if (preparation.sourcesMission) return preparation.sourcesMission;
    const research = await readResearchContext(ctx, run);
    const needs = initialDocumentaryNeeds(
        research.scope ?? run.researchAngle,
        research.framing?.content.questions ?? [],
        research.framing?.eventBasis,
    );
    if (needs.length > envelope.maxNeeds)
        throw executionError("sources_need_capacity");
    const data: SourcesPreparation = {
        protocol: SOURCES_PROTOCOL,
        phase: "initial",
        needListRevision: 1,
        needs,
        envelope,
        ...(run.sourcesCoveragePolicyVersion && run.coveragePreset
            ? {
                  coveragePolicy: {
                      version: run.sourcesCoveragePolicyVersion,
                      preset: run.coveragePreset,
                  },
              }
            : {}),
        searches: 0,
        acquisitions: 0,
        controls: 0,
        restrictedContributions: [],
        captureIds: await reusableFramingCaptureIds(
            ctx,
            run,
            preparation.corpusRevisionId,
        ),
        qualifications: [],
        work: [],
    };
    await ctx.db.patch(preparationId, { sourcesMission: data });
    return data;
}

const presetFocus = {
    balanced: "mixed",
    first_party_depth: "official",
    independent_scrutiny: "independent",
} as const;

const discoveryOrientation = {
    mixed: "Seek official material and independent sources that can challenge it.",
    official: "Prioritize relevant issuer and regulatory publications.",
    independent: "Prioritize independent material that can test the account.",
};

/** Parameter guidance for the discovery focus wherever a search tool offers it. */
export const DISCOVERY_FOCUS_GUIDANCE = `Omit to follow the launch coverage priority. Choose a focus only for a targeted check based on observed gaps. mixed: ${discoveryOrientation.mixed} official: ${discoveryOrientation.official} independent: ${discoveryOrientation.independent}`;

/** Coverage priorities have the same meaning during framing and documentary discovery. */
export function coveragePresetGuidance(preset?: CoveragePreset) {
    return preset
        ? discoveryOrientation[presetFocus[preset]]
        : "Coverage priority is unknown for this historical dossier.";
}

/** Resolve the exact provider input before reserving shared search capacity. */
export function authorizeDocumentaryDiscovery(
    preset: CoveragePreset | undefined,
    input: Infer<typeof authorizedDiscovery>,
): Infer<typeof authorizedDiscovery> {
    const focus = preset ? (input.focus ?? presetFocus[preset]) : undefined;
    const query = focus
        ? `${input.query.trim()}
${discoveryOrientation[focus]}`
        : input.query;
    if (
        !input.query.trim() ||
        query.length > DOCUMENTARY_SEARCH_QUERY_MAX_CHARS
    )
        throw executionError("discovery_query_invalid", [
            {
                path: "query",
                expected: `Use a nonblank query that fits within ${DOCUMENTARY_SEARCH_QUERY_MAX_CHARS} characters including the selected search orientation.`,
            },
        ]);
    return { query, ...(focus ? { focus } : {}) };
}

/** Reconstruct an entire qualification while preserving independently identified contributions. */
export function reconstructQualification(
    input: Infer<typeof materializedQualificationInput>,
    previous: Extract<
        Doc<"aiTaskResults">["output"],
        { kind: "documentary_qualification" }
    > | null,
    data: SourcesPreparation,
    requestKey: string,
) {
    if (
        input.changes.length < 1 ||
        input.changes.length > SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS
    )
        throw executionError("qualification_invalid", [
            {
                path: "changes",
                expected: `Supply 1–${SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS} contribution changes for this capture; no contribution from this submission was adopted.`,
            },
        ]);
    if (previous?.captureId && previous.captureId !== input.captureId)
        throw executionError("qualification_invalid");
    const contributions: DocumentaryContribution[] = previous
        ? previous.contributions.map((c) => ({ ...c }))
        : [];
    const changed = new Set<string>();
    for (const [index, change] of input.changes.entries()) {
        const id = change.contributionId ?? sha256Hex(`${requestKey}:${index}`);
        const existing = contributions.findIndex((c) => c.id === id);
        // Contributions are only replaced or appended, so an unobserved or repeated identity is an input mistake, never staleness.
        if (change.contributionId !== undefined && existing < 0)
            throw executionError("qualification_invalid", [
                {
                    path: `changes[${index}].contributionId`,
                    expected:
                        "Omit contributionId for a new contribution; for a correction, supply the observed identity of a contribution of this capture's qualification.",
                },
            ]);
        if (changed.has(id))
            throw executionError("qualification_invalid", [
                {
                    path: `changes[${index}].contributionId`,
                    expected:
                        "Correct each contribution at most once per submission; combine its changes into one entry.",
                },
            ]);
        if (
            (change.contributionId !== undefined &&
                contributions[existing]?.version !== change.expectedVersion) ||
            (change.contributionId === undefined &&
                change.expectedVersion !== undefined)
        )
            throw executionError("qualification_version_conflict");
        const c = change.contribution;
        if (
            !c.statement.trim() ||
            c.statement.length > 4000 ||
            c.needIds.length < 1 ||
            c.needIds.some(
                (id) => !data.needs.some((need) => need.id === id),
            ) ||
            !c.evidence.length ||
            c.evidence.length > SOURCES_MAX_EVIDENCE_REFERENCES ||
            c.evidence.some(
                (q) =>
                    !q.quotation.trim() ||
                    q.quotation.length > 6000 ||
                    !Number.isSafeInteger(q.passageOrder) ||
                    q.passageOrder < 0,
            )
        )
            throw executionError("qualification_invalid");
        if (!c.evidence.some((q) => q.captureId === input.captureId))
            throw executionError("qualification_invalid", [
                {
                    path: `changes[${index}].contribution.evidence`,
                    expected:
                        "At least one exact evidence reference from the submission's primary captureId; submit contributions supported only by another capture separately.",
                },
            ]);
        const prior = contributions[existing];
        if (prior) {
            const { id: _id, version: _version, ...priorContent } = prior;
            if (stableStringify(priorContent) === stableStringify(c)) {
                changed.add(id);
                continue;
            }
        }
        const next = {
            ...c,
            id,
            version:
                existing < 0 ? 1 : (contributions[existing]?.version ?? 0) + 1,
        };
        if (existing < 0) contributions.push(next);
        else contributions[existing] = next;
        changed.add(id);
    }
    if (contributions.length > SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS)
        throw executionError("qualification_capacity", [
            {
                path: "changes",
                expected: `The resulting qualification may contain at most ${SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS} contributions; correct an observed contribution or submit material for another capture separately.`,
            },
        ]);
    return contributions;
}

/** Phase admission for additional instructions; execution and request-specific capacity still gate treatment. */
export function sourcesInstructionTreatment(
    preparation: Pick<
        Doc<"sourceSelectionProposalRebuilds">,
        "status" | "sourcesMission"
    > | null,
) {
    const data = preparation?.sourcesMission;
    if (preparation?.status !== "started" || !data || data.result)
        return {
            status: "closed" as const,
            description:
                "This preparation is not accepting additional documentary requests. Existing material remains available for inspection. Recording a request does not authorize further preparation.",
        };
    if (data.needs.length >= data.envelope.maxNeeds)
        return {
            status: "at_capacity" as const,
            description:
                "This preparation has reached its documentary need limit. Additional requests cannot enlarge it or start another documentary phase. Existing material remains available for inspection.",
        };
    return {
        status: "open" as const,
        description:
            "Additional needs may join the current preparation, subject to framing, authority, execution and capacity checks. Registration is not completed treatment and cannot start another documentary phase.",
    };
}

export async function readSourcesMission(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
) {
    const preparationId = run.sourcePreparationId;
    if (!preparationId || run.sourcesProtocol !== "sources_mission_v1")
        return null;
    const mission = await ctx.db
        .query("agentMissions")
        .withIndex("by_run_and_objective_key", (q) =>
            q
                .eq("runId", run._id)
                .eq(
                    "objectiveKey",
                    missionObjectiveKey({ kind: "sources_v1", preparationId }),
                ),
        )
        .order("desc")
        .first();
    if (
        mission &&
        (!("scope" in mission) ||
            mission.scope.kind !== "sources_v1" ||
            mission.scope.preparationId !== preparationId)
    )
        throw executionError("mission_contract_invalid");
    return mission;
}

/** Totals of a prepared result, stated so that no reader derives them from need lists that share contributions. */
export function preparedMaterialTotals(
    material: Infer<typeof preparedMaterialValidator>,
) {
    return {
        documentCount: material.documents.length,
        contributionCount: material.documents.reduce(
            (count, document) => count + document.contributions.length,
            0,
        ),
    };
}

/** Required conversational state stays bounded; exact source material remains available through saved-material reads. */
export function summarizeSourcesPreparation(
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    observation?: ResearchState["sources"],
) {
    const data = preparation.sourcesMission;
    if (!data) return null;
    const preview = (value: string | undefined, limit: number) =>
        value ? Array.from(value).slice(0, limit).join("") : null;
    return {
        preparationId: preparation._id,
        executionStop: observation?.executionStop ?? null,
        needListRevision: data.needListRevision,
        phase: data.phase,
        detailsHash: sha256Hex(
            stableStringify({
                needs: data.needs,
                material: data.result ?? null,
                restrictions: data.restrictedContributions,
            }),
        ),
        needCount: data.needs.length,
        // The list below is a preview: state its true total, not its length.
        needsTotal: data.needs.length,
        needReferences: data.needs.map(({ id, version }) => ({ id, version })),
        settledNeedIds: data.result?.needs.map(({ needId }) => needId) ?? [],
        instructionTreatment: sourcesInstructionTreatment(preparation),
        needsPreviewComplete: data.needs.length <= 8,
        needs: data.needs.slice(0, 8).map((need) => {
            const result = data.result?.needs.find((n) => n.needId === need.id);
            const statedGap =
                result?.gap?.kind === "stated"
                    ? result.gap.statement
                    : undefined;
            return {
                id: need.id,
                version: need.version,
                informationPreview: preview(need.information, 128),
                contributionCount: result?.contributions.length ?? 0,
                unperformedCount: result?.unperformed.length ?? 0,
                gapPreview: preview(statedGap, 160),
                gapPreviewComplete:
                    !statedGap || Array.from(statedGap).length <= 160,
                detailOperation: CONSULT_PREPARED_MATERIAL,
            };
        }),
        work: {
            registered: data.work.length,
            searches: data.searches,
            acquisitions: data.acquisitions,
            controls: data.controls,
        },
        allowance: sourcesResourceStatus(data),
        documentaryAssessment:
            projectPreparedMaterial(preparation)?.documentaryAssessment ?? null,
        restrictionCount: data.restrictedContributions.length,
        result: data.result
            ? {
                  outcome: data.result.outcome,
                  ...preparedMaterialTotals(data.result),
                  documents: data.result.documents.map((document) => ({
                      sourceId: document.sourceId,
                      title:
                          observation?.retainedDocuments.find(
                              (entry) => entry.sourceId === document.sourceId,
                          )?.title ?? null,
                      captureId: document.captureId,
                      contentHash: document.contentHash,
                      qualificationTaskId: document.qualificationTaskId,
                      qualificationVersion: document.qualificationVersion,
                      contributionCount: document.contributions.length,
                  })),
              }
            : null,
        inspection:
            "Use saved-material search and contextual reading for exact passages and current contribution permissions. Previews are incomplete status, not evidence.",
        nextCapability: "investigation_unavailable",
    };
}

type CoverageSearch = NonNullable<
    Infer<typeof preparedMaterialValidator>["coverageSearches"]
>[number];

async function observeCoverageSearch(
    reads: SourceReviewReads,
    requestId: Id<"agentOperationRequests">,
): Promise<CoverageSearch> {
    const request = await reads.request(requestId);
    if (
        request?.status === "completed" &&
        request.adoptedAt !== undefined &&
        request.outcome?.kind === "success" &&
        !request.adoptionRefusalCode
    )
        return { requestId, outcome: "performed" };
    const reasonCode =
        request?.adoptionRefusalCode ??
        (request?.outcome && "code" in request.outcome
            ? request.outcome.code
            : undefined) ??
        (request?.status === "unknown"
            ? "operation_outcome_unknown"
            : undefined);
    return {
        requestId,
        outcome: "unperformed",
        ...(reasonCode && reasonCode.length <= MAX_POLICY_REASON_CODE_CHARS
            ? { reasonCode }
            : {}),
    };
}

/** A settled preparation reports the snapshot it handed off even if a receipt arrives later. */
export async function readSourcesCoverage(
    ctx: QueryCtx,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    reads = new SourceReviewReads(
        ctx.db,
        preparation.runId,
        SOURCES_HANDOFF_READ_CAPACITY,
    ),
): Promise<Infer<typeof sourcesCoverage> | undefined> {
    const data = preparation.sourcesMission;
    const policy = data?.result
        ? data.result.coveragePolicy
        : data?.coveragePolicy;
    if (!data || !policy) return undefined;
    const searches = new Map(data.work.map((work) => [work.requestId, work]));
    const observations = data.result
        ? (data.result.coverageSearches ?? [])
        : await Promise.all(
              data.work.flatMap((work) =>
                  work.discovery
                      ? [observeCoverageSearch(reads, work.requestId)]
                      : [],
              ),
          );
    const author = data.result?.documentaryAssessment?.author;
    return {
        policy,
        assessments:
            author?.type === "agent"
                ? (data.result?.needs ?? []).flatMap((need) =>
                      need.gap?.kind === "stated" &&
                      need.coverageReadings?.length
                          ? [
                                {
                                    needId: need.needId,
                                    statement: need.gap.statement,
                                    author,
                                    readings: need.coverageReadings,
                                },
                            ]
                          : [],
                  )
                : [],
        searches: observations.flatMap((observation) => {
            const work = searches.get(observation.requestId);
            return work?.discovery
                ? [{ ...observation, ...work.discovery, needIds: work.needIds }]
                : [];
        }),
    };
}

/** Shared inspection payload; authorization is enforced by each public or mission entrypoint. */
export function projectPreparedMaterial(
    preparation: Doc<"sourceSelectionProposalRebuilds">,
) {
    const data = preparation.sourcesMission;
    return data
        ? {
              preparationId: preparation._id,
              needs: data.needs,
              material: data.result ?? null,
              documentaryAssessment: data.result
                  ? (data.result.documentaryAssessment ?? {
                        author: { type: "unrecorded" as const },
                        verification: "not_semantically_reviewed" as const,
                    })
                  : null,
              restrictions: data.restrictedContributions,
              nextCapability: "investigation_unavailable" as const,
          }
        : null;
}

/** Reads one complete need without hydrating captures or silently trimming its limitations. */
export async function readPreparedNeed(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    needId: string,
) {
    const preparation = run.sourcePreparationId
        ? await ctx.db.get(run.sourcePreparationId)
        : null;
    if (!preparation?.sourcesMission || preparation.runId !== run._id)
        return workbenchRefusals.unavailable("prepared_material_unavailable");
    const prepared = projectPreparedMaterial(preparation);
    if (!prepared?.material)
        return workbenchRefusals.unavailable("prepared_material_unavailable");
    const need = prepared.needs.find((entry) => entry.id === needId);
    const outcome = prepared.material.needs.find(
        (entry) => entry.needId === needId,
    );
    if (!need || !outcome)
        return documentaryRefusals.unavailable("documentary_need_unavailable");
    const qualifications = new Set(
        outcome.contributions.map((entry) => entry.qualificationTaskId),
    );
    const restrictedVersions = new Set<string>();
    const reads = new SourceReviewReads(
        ctx.db,
        run._id,
        SOURCES_HANDOFF_READ_CAPACITY,
    );
    if (prepared.restrictions.length) {
        for (const taskId of preparation.sourcesMission?.qualifications ?? []) {
            const task = await reads.task(taskId);
            if (
                task?.runId !== run._id ||
                task.output.kind !== "documentary_qualification" ||
                task.output.preparationId !== preparation._id
            )
                throw executionError("qualification_invalid");
            for (const contribution of task.output.contributions)
                if (contribution.needIds.includes(needId))
                    restrictedVersions.add(
                        JSON.stringify([contribution.id, contribution.version]),
                    );
        }
    }
    const value = {
        preparationId: prepared.preparationId,
        needListRevision: prepared.material.needListRevision,
        ...(prepared.documentaryAssessment
            ? { documentaryAssessment: prepared.documentaryAssessment }
            : {}),
        need,
        outcome,
        controlledContributions: (
            await controlledSourcesContributions(ctx, preparation, reads)
        )
            .map((qualification) => ({
                ...qualification,
                contributions: qualification.contributions
                    .filter((contribution) =>
                        contribution.needIds.includes(needId),
                    )
                    .map((contribution) => ({
                        ...contribution,
                        permittedUse:
                            contribution.needs[needId] ?? ("blocked" as const),
                        restrictions: contribution.restrictions.filter(
                            (restriction) =>
                                restriction.needIds.includes(null) ||
                                restriction.needIds.includes(needId),
                        ),
                        useStatus:
                            contribution.needs[needId] &&
                            contribution.needs[needId] !== "blocked"
                                ? ("support_with_restrictions" as const)
                                : ("inspection_only" as const),
                    })),
            }))
            .filter((qualification) => qualification.contributions.length),
        documents: prepared.material.documents.filter((document) =>
            qualifications.has(document.qualificationTaskId),
        ),
        restrictions: prepared.restrictions.filter(
            (restriction) =>
                (restriction.needId === undefined ||
                    restriction.needId === needId) &&
                restrictedVersions.has(
                    JSON.stringify([
                        restriction.contributionId,
                        restriction.version,
                    ]),
                ),
        ),
        nextCapability: prepared.nextCapability,
    };
    if (
        new TextEncoder().encode(JSON.stringify(value)).length >
        MAX_OPERATION_RESULT_BYTES
    )
        return commonRefusals.unavailable("operation_result_capacity");
    return {
        kind: "available" as const,
        value,
        pin: {
            kind: "prepared_material" as const,
            preparationId: prepared.preparationId,
            hash: sha256Hex(stableStringify(value)),
        },
    };
}

/** Preparation-owned work must settle before terminal handoff; unknown observations cannot adopt new material. */
export async function readEngagedSourcesWork(
    reads: SourceReviewReads,
    preparationId: Id<"sourceSelectionProposalRebuilds">,
) {
    const blockers = await Promise.all(
        (["running", "waiting"] as const).map((status) =>
            reads.firstPreparationRequest(preparationId, status),
        ),
    );
    return blockers.filter((request) => request !== null);
}

/** Current task outcomes and complete controlled contributions survive qualitative compaction. */
export async function sourcesTaskObservations(
    ctx: QueryCtx,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    reads = new SourceReviewReads(
        ctx.db,
        preparation.runId,
        SOURCES_HANDOFF_READ_CAPACITY,
    ),
) {
    const { sourcesMission: data } = preparation;
    if (!data) throw executionError("sources_mission_unavailable");
    const workOutcomes = await Promise.all(
        data.work.map(async (work) => {
            const request = await reads.request(work.requestId);
            return {
                requestId: work.requestId,
                status: request?.status ?? "unavailable",
                outcome: request?.outcome
                    ? {
                          kind: request.outcome.kind,
                          ...("code" in request.outcome
                              ? { code: request.outcome.code }
                              : {}),
                      }
                    : null,
                adopted:
                    request?.status === "completed" &&
                    request.outcome?.kind === "success" &&
                    !request.adoptionRefusalCode,
            };
        }),
    );
    const contributionObservations = await controlledSourcesContributions(
        ctx,
        preparation,
        reads,
    );
    return { workOutcomes, contributionObservations };
}

/** One documentary projection serves native state, targeted consultation and advisory review. Exact quotations remain capture-bound reads. */
export async function controlledSourcesContributions(
    ctx: QueryCtx,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    reads = new SourceReviewReads(
        ctx.db,
        preparation.runId,
        SOURCES_HANDOFF_READ_CAPACITY,
    ),
) {
    const { runId, sourcesMission: data } = preparation;
    if (!data) throw executionError("sources_mission_unavailable");
    return Promise.all(
        data.qualifications.map(async (taskId) => {
            const task = await reads.task(taskId);
            if (
                !task ||
                task.runId !== runId ||
                task.output.kind !== "documentary_qualification" ||
                task.output.preparationId !== preparation._id
            )
                throw executionError("qualification_invalid");
            const qualification = task.output;
            const controlTask = await reads.task(qualification.controlTaskId);
            if (
                controlTask?.runId !== runId ||
                controlTask.output.kind !== "documentary_control"
            )
                throw executionError("documentary_control_unavailable");
            const control = retainedDocumentaryControl(controlTask.output);
            const historicalExamination =
                controlTask.output.examination.state === "not_examined"
                    ? controlTask.output.examination
                    : null;
            const capture = await reads.capture(qualification.captureId);
            if (
                !capture ||
                capture.runId !== runId ||
                capture.contentHash !== qualification.contentHash
            )
                throw executionError("capture_unavailable");
            const sourceDecision = await reads.decision(
                preparation.corpusRevisionId,
                capture.sourceId,
                true,
            );
            return {
                taskId,
                sourceId: capture.sourceId,
                sourceDecision,
                captureId: qualification.captureId,
                contentHash: qualification.contentHash,
                version: qualification.version,
                controlTaskId: qualification.controlTaskId,
                limitations: [],
                ...(control
                    ? { restrictionCount: control.restrictions.length }
                    : {}),
                ...(historicalExamination
                    ? { examination: historicalExamination }
                    : {}),
                contributions: qualification.contributions.map(
                    ({ evidence, ...contribution }) => {
                        const { permittedUse, needs } =
                            controlledDocumentaryUses(
                                contribution,
                                sourceDecision === "rejected" ? null : control,
                                data.restrictedContributions,
                            );
                        const finding = documentaryFindingFor(
                            control,
                            contribution.id,
                        );
                        const restrictions =
                            control?.restrictions.flatMap((restriction) => {
                                const needIds = restriction.targets.flatMap(
                                    (target) =>
                                        target.contributionId ===
                                        contribution.id
                                            ? [target.needId]
                                            : [],
                                );
                                if (!needIds.length) return [];
                                const reason = documentaryExplanation(
                                    restriction.diagnostic,
                                );
                                const diagnosticPreview =
                                    reason === null
                                        ? null
                                        : Array.from(reason)
                                              .slice(0, 96)
                                              .join("");
                                return [
                                    {
                                        needIds,
                                        maximumUse: restriction.maximumUse,
                                        diagnosticPreview,
                                        diagnosticComplete:
                                            diagnosticPreview === reason,
                                    },
                                ];
                            }) ?? [];
                        return {
                            ...contribution,
                            evidence: evidence.map(
                                ({ captureId, passageOrder }) => ({
                                    captureId,
                                    passageOrder,
                                }),
                            ),
                            permittedUse,
                            needs,
                            restrictions,
                            useStatus:
                                permittedUse === "blocked"
                                    ? ("inspection_only" as const)
                                    : ("support_with_restrictions" as const),
                            finding: finding
                                ? {
                                      contributionId: contribution.id,
                                      conclusion: finding.conclusion,
                                      diagnostic: documentaryExplanation(
                                          finding.diagnostic,
                                      ),
                                      reportedUse: finding.permittedUse,
                                  }
                                : null,
                            checkRestrictions:
                                data.restrictedContributions.filter(
                                    (restriction) =>
                                        restriction.contributionId ===
                                        contribution.id,
                                ),
                        };
                    },
                ),
                contributionCount: qualification.contributions.length,
            };
        }),
    );
}

const SOURCES_READING_REFERENCE_LIMIT = 32;

/** Reads the bounded admitted reading window once for both detailed handles and compact counts. */
export async function sourcesReadingReferenceWindow(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    data: SourcesPreparation,
    reads?: SourceReviewReads,
) {
    if (!data.captureIds.length)
        return { references: [], referencesComplete: true, referenceCount: 0 };
    const limit = SOURCES_READING_REFERENCE_LIMIT;
    const pages = reads
        ? await reads.readingRequests(mission._id, limit)
        : await Promise.all(
              ([SEARCH_AVAILABLE_MATERIAL, READ_IN_CONTEXT] as const).map(
                  (kind) =>
                      ctx.db
                          .query("agentOperationRequests")
                          .withIndex("by_mission_and_input_kind", (q) =>
                              q
                                  .eq("missionId", mission._id)
                                  .eq("input.kind", kind),
                          )
                          .order("desc")
                          .take(limit + 1),
              ),
          );
    const references = pages
        .flat()
        .sort(
            (a, b) =>
                b._creationTime - a._creationTime || b._id.localeCompare(a._id),
        )
        .flatMap((request) => {
            const material = admittedDocumentaryReading(
                request,
                { runId: mission.runId, missionId: mission._id },
                data,
            );
            return material
                ? [
                      {
                          readRequestId: request._id,
                          kind: material.kind,
                          sourceId: material.sourceId,
                          captureId: material.captureId,
                          contentHash: material.contentHash,
                          passageOrders: material.passages.map(
                              (p) => p.passageOrder,
                          ),
                      },
                  ]
                : [];
        });
    const referenceCountExact = pages.every((page) => page.length <= limit);
    return {
        references: references.slice(0, limit),
        referencesComplete: referenceCountExact && references.length <= limit,
        // Null when a full page may hide older requests: the true total is unknown.
        referenceCount: referenceCountExact ? references.length : null,
    };
}

/** Current evidence handles remain available when Pi compacts its conversation history. */
export async function sourcesReadingReferences(
    ctx: QueryCtx,
    mission: Doc<"agentMissions">,
    data: SourcesPreparation,
    reads?: SourceReviewReads,
) {
    const { references, referencesComplete, referenceCount } =
        await sourcesReadingReferenceWindow(ctx, mission, data, reads);
    return {
        readingReferences: await Promise.all(
            references.map(async (reference) => ({
                ...reference,
                historyReference: await operationHistoryReference(
                    ctx,
                    reference.readRequestId,
                ),
            })),
        ),
        readingReferencesComplete: referencesComplete,
        // Null states an unknown true total when the read window is full.
        readingReferencesTotal: referenceCount,
    };
}

/** Reserved controls hold completion capacity until their proposal is retained or cannot be adopted. */
export async function hasEngagedSourcesControl(
    reads: SourceReviewReads,
    data: SourcesPreparation,
) {
    for (const work of data.work) {
        if (
            work.kind !== "submit_documentary_qualification" &&
            work.kind !== "request_documentary_check"
        )
            continue;
        const request = await reads.request(work.requestId);
        if (request && ["running", "waiting"].includes(request.status))
            return true;
    }
    return false;
}

/** Preserves handoff format and dependency capacity before qualifications, controls or needs enlarge the preparation. */
export async function assertSourcesCompletionCapacity(
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    data: SourcesPreparation,
    qualification: {
        input: Infer<typeof materializedQualificationInput>;
        contributions: DocumentaryContribution[];
        contentHash: string;
    } | null,
    requestId: Id<"agentOperationRequests">,
    additionalPreparationBytes = 0,
) {
    const needOutcomes = data.needs.map((need) => ({
        needId: need.id,
        gap: { kind: "none_identified" as const },
        unperformed: [],
        workRequestIds: data.work
            .filter((work) => work.needIds.includes(need.id))
            .map((work) => work.requestId),
    }));
    let bytes =
        getDocumentSize({
            ...preparation,
            sourcesMission: { ...data, result: undefined },
        }) +
        additionalPreparationBytes +
        64 * 1024;
    bytes += getDocumentSize({
        needs: needOutcomes.map((need) => ({ ...need, contributions: [] })),
    });
    if (data.coveragePolicy) {
        // Convex IDs share the deployment's encoding. Use an existing ID to size the two reference fields.
        const readingReference = {
            sourceId: preparation._id,
            captureId: preparation._id,
            passageOrder: 0,
        };
        const coverageReadings = Array.from(
            { length: SOURCES_MAX_EVIDENCE_REFERENCES },
            () => readingReference,
        );
        bytes += data.needs.length * getConvexSize({ coverageReadings });
        bytes += getDocumentSize({
            coveragePolicy: data.coveragePolicy,
            coverageSearches: data.work.flatMap((work) =>
                work.discovery
                    ? [
                          {
                              requestId: work.requestId,
                              outcome: "unperformed",
                              reasonCode: "x".repeat(
                                  MAX_POLICY_REASON_CODE_CHARS,
                              ),
                          },
                      ]
                    : [],
            ),
        });
    }
    if (bytes > CONVEX_MAX_DOCUMENT_BYTES)
        throw executionError("sources_result_capacity");
    const count = (
        taskKey: string,
        sourceId: Id<"sources">,
        captureId: Id<"sourceCaptures">,
        hash: string,
        version: number,
        items: DocumentaryContribution[],
    ) => {
        bytes += getDocumentSize({
            sourceId,
            captureId,
            contentHash: hash,
            qualificationTaskId: taskKey,
            qualificationVersion: version,
            contributions: items.map((c) => ({ id: c.id, version: c.version })),
        });
        for (const item of items)
            bytes +=
                getDocumentSize({
                    qualificationTaskId: taskKey,
                    contributionId: item.id,
                    version: item.version,
                }) * item.needIds.length;
        if (bytes > CONVEX_MAX_DOCUMENT_BYTES)
            throw executionError("sources_result_capacity");
    };
    for (const id of data.qualifications) {
        const task = await reads.task(id);
        if (qualification && task?.sourceId === qualification.input.sourceId)
            continue;
        if (!task?.sourceId || task.output.kind !== "documentary_qualification")
            throw executionError("qualification_invalid");
        const primaryCapture = await reads.capture(task.output.captureId);
        if (
            primaryCapture &&
            (await reads.decision(
                preparation.corpusRevisionId,
                primaryCapture.sourceId,
            )) === "rejected"
        )
            continue;
        count(
            task._id,
            task.sourceId,
            task.output.captureId,
            task.output.contentHash,
            task.output.version,
            task.output.contributions,
        );
        const control = await reads.task(task.output.controlTaskId);
        if (control?.output.kind !== "documentary_control")
            throw executionError("documentary_control_unavailable");
        await reads.prefetchPassages(
            preparation.corpusRevisionId,
            task.output.contributions.flatMap((c) => c.evidence),
        );
        // Existing unusable contributions are excluded at completion; capacity planning must preserve independent work.
        for (const contribution of task.output.contributions)
            await documentaryContributionEvidenceAvailable(
                reads,
                preparation.runId,
                preparation.corpusRevisionId,
                contribution,
            );
    }
    // The operation's 64-byte logical key is a conservative identity allowance until the task is persisted.
    const contributions = qualification?.contributions ?? [];
    if (qualification)
        count(
            "x".repeat(64),
            qualification.input.sourceId,
            qualification.input.captureId,
            qualification.contentHash,
            1,
            contributions,
        );
    await reads.prefetchPassages(
        preparation.corpusRevisionId,
        contributions.flatMap((c) => c.evidence),
    );
    for (const contribution of contributions)
        if (
            !(await documentaryContributionEvidenceAvailable(
                reads,
                preparation.runId,
                preparation.corpusRevisionId,
                contribution,
            ))
        )
            throw executionError("documentary_quote_invalid");
    let pendingReceiptBytes = SOURCES_HANDOFF_BASE_READ_RESERVE_BYTES;
    for (const work of data.work) {
        const request = await reads.request(work.requestId);
        if (request && request.status !== "completed")
            pendingReceiptBytes += 64 * 1024;
    }
    await reads.request(requestId);
    // The qualification is known; its future control is bounded by the storage document limit.
    reads.requireCapacity(
        (qualification
            ? getDocumentSize({ contributions }) +
              1024 +
              CONVEX_MAX_DOCUMENT_BYTES
            : 0) + pendingReceiptBytes,
        8,
    );
}

/** Validates accounting and distinguishes new work from omissions in the admitted context. */
export function sourcesCompletionAccounting(
    data: SourcesPreparation,
    response: Infer<typeof sourcesCompletionValidator>,
    admittedWork: readonly Pick<
        SourcesPreparation["work"][number],
        "requestId"
    >[] = data.work,
) {
    const issues: {
        path: string;
        expected: string;
        code: ExecutionErrorCode;
    }[] = [];
    const add = (path: string, expected: string, code: ExecutionErrorCode) =>
        issues.push({ path, expected, code });
    if (response.needListRevision !== data.needListRevision)
        add(
            "needListRevision",
            `Current need-list revision ${data.needListRevision}.`,
            "sources_needs_unaccounted",
        );
    const actual = response.needs.map((need) => need.needId);
    if (
        response.needs.length !== data.needs.length ||
        new Set(actual).size !== data.needs.length ||
        data.needs.some((need) => !actual.includes(need.id))
    )
        add(
            "needs",
            `Exactly one outcome for each of the ${data.needs.length} current IDs in activeWork.needs; do not duplicate or invent an ID.`,
            "sources_needs_unaccounted",
        );
    if (response.needs.length > data.envelope.maxNeeds)
        throw executionError(
            "sources_needs_unaccounted",
            issues.map(({ path, expected }) => ({ path, expected })),
        );
    const missing = new Set<Id<"agentOperationRequests">>();
    for (const [index, outcome] of response.needs.entries()) {
        const path = `needs[${index}]`;
        if (!data.needs.some((need) => need.id === outcome.needId))
            add(
                `${path}.needId`,
                "Copy an ID from the current needs.",
                "sources_need_invalid",
            );
        if (outcome.unperformed.some((text) => !text.trim()))
            add(
                `${path}.unperformed`,
                "Nonempty explanations of work not completed; omit blank entries.",
                "sources_need_invalid",
            );
        if (outcome.gap?.kind === "stated" && !outcome.gap.statement.trim())
            add(
                `${path}.gap.statement`,
                "A nonempty examined documentary gap statement, or declare none_identified.",
                "sources_need_invalid",
            );
        if (!outcome.unperformed.length && outcome.gap === undefined)
            add(
                `${path}.gap`,
                "Declare this need's documentary gap: a stated gap, or none_identified.",
                "sources_need_invalid",
            );
        if (
            new Set(outcome.workRequestIds).size !==
            outcome.workRequestIds.length
        )
            add(
                `${path}.workRequestIds`,
                "Each exact request ID once per need.",
                "sources_work_unaccounted",
            );
        const omitted = data.work.filter(
            (work) =>
                work.needIds.includes(outcome.needId) &&
                !outcome.workRequestIds.includes(work.requestId),
        );
        for (const work of omitted) missing.add(work.requestId);
        const known = omitted.filter((work) =>
            admittedWork.some(
                (admitted) => admitted.requestId === work.requestId,
            ),
        );
        if (known.length)
            add(
                `${path}.workRequestIds`,
                `Include all ${known.length} omitted work references for this need from activeWork.work, including failed work. Completion names any failed or unknown work that still needs an unperformed-work explanation.`,
                "sources_work_unaccounted",
            );
    }
    return { issues, stale: missing.size > 0 };
}

/** Completion resolves persisted work and current restrictions; it never adopts model-authored source membership. */
export async function completeSources(
    ctx: MutationCtx,
    preparationId: Id<"sourceSelectionProposalRebuilds">,
    response: Infer<typeof sourcesCompletionValidator>,
    sharedReads?: SourceReviewReads,
    assessmentAuthor?: Infer<typeof documentaryAssessmentAuthorValidator>,
) {
    const prepared = await prepareSourcesMaterial(
        ctx,
        preparationId,
        response,
        sharedReads,
        assessmentAuthor,
    );
    await prepared.adopt(ctx);
    return prepared.material;
}

/** Computes material without publishing it; completion builds a fresh candidate before adopting it. */
export async function prepareSourcesMaterial(
    ctx: QueryCtx,
    preparationId: Id<"sourceSelectionProposalRebuilds">,
    response: Infer<typeof sourcesCompletionValidator>,
    sharedReads?: SourceReviewReads,
    assessmentAuthor?: Infer<typeof documentaryAssessmentAuthorValidator>,
) {
    const settlement = assessmentAuthor?.type === "system";
    const { preparation, run, data } = await requireSourcesPreparation(
        ctx,
        preparationId,
        settlement ? "settlement" : "execution",
    );
    if (settlement)
        await requireSettlementAuthority(ctx, run._id, run.executionGeneration);
    else {
        await requireRunAuthority(ctx, run._id, run.executionGeneration);
        const blocked = preparationBudgetBlock(
            readPreparationBudget(run),
            readPreparationLimits(preparation),
        );
        if (blocked) throw executionError(blocked);
        if ((run.executionHarnessDeadlineAt ?? Infinity) <= Date.now())
            throw executionError("execution_deadline");
    }
    const accounting = sourcesCompletionAccounting(data, response);
    const coveredNeeds = new Map<
        string,
        Infer<
            typeof import("./sourcesContracts").preparedContributionReferenceValidator
        >[]
    >();
    const documents: Infer<
        typeof import("./sourcesContracts").preparedDocumentValidator
    >[] = [];
    const reads =
        sharedReads ??
        new SourceReviewReads(ctx.db, run._id, SOURCES_HANDOFF_READ_CAPACITY);
    for (const taskId of data.qualifications) {
        const task = await reads.task(taskId);
        if (
            task?.output.kind !== "documentary_qualification" ||
            task.runId !== run._id
        )
            throw executionError("qualification_invalid");
        const q = task.output;
        const capture = await reads.capture(q.captureId);
        if (
            capture?.status !== "committed" ||
            capture.contentHash !== q.contentHash ||
            !capture.storageId ||
            !(await reads.artifact(capture.storageId))
        )
            throw executionError("capture_unavailable");
        if (
            (await reads.decision(
                preparation.corpusRevisionId,
                capture.sourceId,
            )) === "rejected"
        )
            continue;
        const control = await reads.task(q.controlTaskId);
        if (control?.output.kind !== "documentary_control")
            throw executionError("documentary_control_unavailable");
        const permitted = [];
        await reads.prefetchPassages(
            preparation.corpusRevisionId,
            q.contributions.flatMap((c) => c.evidence),
        );
        const examination = retainedDocumentaryControl(control.output);
        for (const contribution of q.contributions) {
            const uses = controlledDocumentaryUses(
                contribution,
                examination,
                data.restrictedContributions,
            );
            if (
                uses.permittedUse === "blocked" ||
                !(await documentaryContributionEvidenceAvailable(
                    reads,
                    run._id,
                    preparation.corpusRevisionId,
                    contribution,
                ))
            )
                continue;
            permitted.push(contribution);
            for (const id of contribution.needIds) {
                if (uses.needs[id] === "blocked") continue;
                const references = coveredNeeds.get(id) ?? [];
                references.push({
                    qualificationTaskId: task._id,
                    contributionId: contribution.id,
                    version: contribution.version,
                });
                coveredNeeds.set(id, references);
            }
        }
        if (permitted.length)
            documents.push({
                sourceId: capture.sourceId,
                captureId: capture._id,
                contentHash: q.contentHash,
                qualificationTaskId: task._id,
                qualificationVersion: q.version,
                contributions: permitted.map(({ id, version }) => ({
                    id,
                    version,
                })),
            });
    }
    const coverageReadings = new Map<
        string,
        NonNullable<
            Infer<
                typeof preparedMaterialValidator
            >["needs"][number]["coverageReadings"]
        >
    >();
    const issues = [...accounting.issues];
    const invalid = (
        outcome: (typeof response.needs)[number],
        code: ExecutionErrorCode,
        expected: string,
        field?: string,
    ) =>
        issues.push({
            path: `needs[${response.needs.indexOf(outcome)}]${field ? `.${field}` : ""}`,
            expected,
            code,
        });
    for (const outcome of response.needs) {
        const work = data.work.filter((w) =>
            w.needIds.includes(outcome.needId),
        );
        const submissions = await Promise.all(
            work
                .filter(
                    (w) =>
                        w.kind === "submit_documentary_qualification" &&
                        outcome.workRequestIds.includes(w.requestId),
                )
                .map((w) => reads.request(w.requestId)),
        );
        /** A refused or unavailable qualification leaves no material, so a later success on its capture for this need replaces it. */
        const recoveredSubmission = (
            request: Doc<"agentOperationRequests">,
        ) => {
            const { input } = request;
            return (
                input.kind === "submit_documentary_qualification" &&
                request.status === "completed" &&
                (request.outcome?.kind === "unavailable" ||
                    request.outcome?.kind === "refused") &&
                submissions.some(
                    (later) =>
                        later?.input.kind ===
                            "submit_documentary_qualification" &&
                        later.input.captureId === input.captureId &&
                        later._creationTime > request._creationTime &&
                        later.runId === run._id &&
                        later.pin?.kind === "sources_v1" &&
                        later.pin.preparationId === preparationId &&
                        later.status === "completed" &&
                        later.outcome?.kind === "success",
                )
            );
        };
        const unperformedRequestIds: Id<"agentOperationRequests">[] = [];
        let examinedNeed = false;
        const readings: NonNullable<
            Infer<
                typeof preparedMaterialValidator
            >["needs"][number]["coverageReadings"]
        > = [];
        for (const requestId of outcome.workRequestIds) {
            const request = await reads.request(requestId);
            if (!work.some((w) => w.requestId === requestId)) {
                const pin = request?.pin;
                const readingBelongsToPreparation =
                    pin?.kind === "documentary_v1" &&
                    pin.scope.kind === "sources" &&
                    pin.scope.preparationId === preparationId &&
                    !!request?.missionId &&
                    !!admittedDocumentaryReading(request, request, data);
                if (
                    !request ||
                    ![SEARCH_AVAILABLE_MATERIAL, READ_IN_CONTEXT].includes(
                        request.input.kind as
                            | typeof SEARCH_AVAILABLE_MATERIAL
                            | typeof READ_IN_CONTEXT,
                    ) ||
                    !readingBelongsToPreparation
                )
                    invalid(
                        outcome,
                        "sources_work_invalid",
                        "Use only work belonging to this need and preparation, or exact saved-material reads within its retained captures.",
                    );
                if (request?.missionId) {
                    const owner = await ctx.db.get(request.missionId);
                    if (
                        !owner ||
                        !("scope" in owner) ||
                        owner.scope.kind !== "sources_v1" ||
                        owner.scope.preparationId !== preparationId
                    )
                        invalid(
                            outcome,
                            "sources_work_invalid",
                            "Use only work belonging to this need and preparation, or exact saved-material reads within its retained captures.",
                        );
                } else if (request?.actor !== "system")
                    invalid(
                        outcome,
                        "sources_work_invalid",
                        "Use only work belonging to this need and preparation, or exact saved-material reads within its retained captures.",
                    );
            }
            if (
                outcome.gap?.kind === "stated" &&
                assessmentAuthor?.type === "agent" &&
                request?.input.kind === "read_in_context"
            ) {
                let read: ReturnType<typeof admittedDocumentaryReading>;
                try {
                    read = admittedDocumentaryReading(
                        request,
                        {
                            runId: run._id,
                            missionId: assessmentAuthor.missionId,
                        },
                        data,
                    );
                } catch (error) {
                    if (
                        executionFailureCode(error) !==
                        "documentary_quote_invalid"
                    )
                        throw error;
                    invalid(
                        outcome,
                        "documentary_quote_invalid",
                        "Use an adopted contextual reading matching its immutable capture. Recover a valid reading or record unperformed work instead of a gap.",
                    );
                    continue;
                }
                const passage = read?.passages[0];
                if (read && passage) {
                    examinedNeed = true;
                    if (
                        data.coveragePolicy &&
                        readings.length < SOURCES_MAX_EVIDENCE_REFERENCES &&
                        !readings.some(
                            (entry) =>
                                entry.captureId === read.captureId &&
                                entry.passageOrder === passage.passageOrder,
                        )
                    )
                        readings.push({
                            sourceId: read.sourceId,
                            captureId: read.captureId,
                            passageOrder: passage.passageOrder,
                        });
                }
            }
            if (!request || request.runId !== run._id)
                invalid(
                    outcome,
                    "sources_work_invalid",
                    "Use only work belonging to this need and preparation, or exact saved-material reads within its retained captures.",
                );
            if (
                request?.status !== "completed" ||
                request.outcome?.kind !== "success"
            ) {
                if (!request || !recoveredSubmission(request))
                    unperformedRequestIds.push(requestId);
            } else if (
                (
                    [
                        DISCOVER_SOURCES_FOR_NEED,
                        SEARCH_AVAILABLE_MATERIAL,
                    ] as readonly string[]
                ).includes(request?.input.kind ?? "") &&
                request &&
                "query" in request.input &&
                request.input.query.trim().length > 0
            )
                examinedNeed = true;
        }
        if (unperformedRequestIds.length && !outcome.unperformed.length)
            invalid(
                outcome,
                "sources_work_unperformed",
                `Explain unperformed work for request IDs ${unperformedRequestIds.join(", ")} explicitly; unperformed, failed or unknown work is not a documentary gap.`,
            );
        if (
            !coveredNeeds.has(outcome.needId) &&
            outcome.gap?.kind !== "stated" &&
            !outcome.unperformed.length
        )
            invalid(
                outcome,
                "sources_need_unresolved",
                "Provide usable controlled material, a stated examined gap, or an explicit unperformed-work explanation; not_examined is valid only with that explanation.",
            );
        if (readings.length) coverageReadings.set(outcome.needId, readings);
        if (outcome.gap?.kind === "stated" && !examinedNeed)
            invalid(
                outcome,
                "documentary_gap_not_examined",
                "State the gap only from examined material: a successful nonblank discovery/search or an adopted contextual reading. Otherwise record unperformed work.",
            );
        const examined = examinedNeed || coveredNeeds.has(outcome.needId);
        if (outcome.gap?.kind === "none_identified" && !examined)
            invalid(
                outcome,
                "documentary_gap_not_examined",
                "Declare none_identified only after this need was examined, through a successful nonblank search, an adopted contextual reading, or usable controlled material. Otherwise declare not_examined and explain the unperformed work.",
                "gap",
            );
        if (outcome.gap?.kind === "not_examined" && examined)
            invalid(
                outcome,
                "documentary_need_examined",
                "Declare not_examined only when no search or reading examined this need. This need has examination or controlled material: state the documentary gap or declare none_identified.",
                "gap",
            );
        if (!outcome.workRequestIds.length && !outcome.unperformed.length)
            invalid(
                outcome,
                "sources_work_unperformed",
                "Explain unperformed work explicitly; unperformed, failed or unknown work is not a documentary gap.",
            );
    }
    if (issues.length) {
        // Share repeated explanations while retaining every affected path within the correction budget.
        const grouped = new Map<string, Set<string>>();
        for (const { path, expected } of issues) {
            const paths = grouped.get(expected) ?? new Set<string>();
            paths.add(path);
            grouped.set(expected, paths);
        }
        throw executionError(issues[0]?.code ?? "sources_completion_invalid", [
            ...[...grouped].map(([expected, paths]) => ({
                path: [...paths].join(", "),
                expected,
            })),
            {
                path: "needs",
                expected: `Outcome indexes identify these need IDs: ${JSON.stringify(response.needs.slice(0, 8).map((outcome) => outcome.needId.slice(0, 32)))}${response.needs.length > 8 ? ` ... (+${response.needs.length - 8} more)` : ""}`,
            },
        ]);
    }
    const result: Infer<
        typeof import("./sourcesContracts").preparedMaterialValidator
    > = {
        version: 1 as const,
        needListRevision: data.needListRevision,
        outcome: response.needs.some((n) => n.unperformed.length)
            ? documents.length
                ? "partial"
                : "blocked"
            : "complete",
        documents,
        needs: response.needs.map((need) => ({
            ...need,
            contributions: coveredNeeds.get(need.needId) ?? [],
            ...(coverageReadings.has(need.needId)
                ? { coverageReadings: coverageReadings.get(need.needId) }
                : {}),
        })),
        ...(assessmentAuthor
            ? {
                  documentaryAssessment: {
                      author: assessmentAuthor,
                      verification: "not_semantically_reviewed" as const,
                  },
              }
            : {}),
        ...(data.coveragePolicy
            ? {
                  coveragePolicy: data.coveragePolicy,
                  coverageSearches: await Promise.all(
                      data.work.flatMap((work) =>
                          work.discovery
                              ? [observeCoverageSearch(reads, work.requestId)]
                              : [],
                      ),
                  ),
              }
            : {}),
        retentionAuthority: "system_mandate" as const,
        policyVersion: SOURCES_PROTOCOL as typeof SOURCES_PROTOCOL,
    };
    if (
        getDocumentSize({
            ...preparation,
            sourcesMission: { ...data, result },
        }) > CONVEX_MAX_DOCUMENT_BYTES
    )
        throw executionError("sources_result_capacity");
    return {
        material: result,
        async adopt(writer: MutationCtx) {
            await writer.db.patch(preparationId, {
                sourcesMission: { ...data, result },
            });
            if (documents.length)
                await writer.scheduler.runAfter(
                    0,
                    internal.producerCheckActions.step,
                    { preparationId, index: 0, attempt: 1 },
                );
        },
    };
}

type ControlledSourceQualification = Awaited<
    ReturnType<typeof controlledSourcesContributions>
>[number];
/** The latest qualification per source; earlier versions stay with their owners. */
export function latestSourceQualifications(
    controlled: readonly ControlledSourceQualification[],
) {
    const bySource = new Map<Id<"sources">, ControlledSourceQualification>();
    for (const qualification of controlled) {
        const current = bySource.get(qualification.sourceId);
        if (!current || current.version < qualification.version)
            bySource.set(qualification.sourceId, qualification);
    }
    return bySource;
}

/** Counts effective permissions independently from the control's evidentiary conclusions. */
export function tallyDocumentaryContributions(
    contributions: ControlledSourceQualification["contributions"],
): DocumentaryContributionTally {
    const into: DocumentaryContributionTally = {
        total: 0,
        kinds: {
            asserted_fact: 0,
            attributed_argument: 0,
            forecast: 0,
            context: 0,
        },
        supported: 0,
        conflict: 0,
        notEstablished: 0,
        unchecked: 0,
        restricted: 0,
        effectiveUses: {
            documentary: 0,
            attributed_argument_only: 0,
            context_only: 0,
            blocked: 0,
        },
        inspectionOnly: 0,
    };
    for (const contribution of contributions) {
        into.total++;
        into.kinds[contribution.kind]++;
        const found = contribution.finding?.conclusion;
        if (found === "supported") into.supported++;
        else if (found === "documentary_conflict") into.conflict++;
        else if (found === "not_established") into.notEstablished++;
        else into.unchecked++;
        if (contribution.checkRestrictions.length) into.restricted++;
        into.effectiveUses[contribution.permittedUse]++;
        if (contribution.permittedUse === "blocked") into.inspectionOnly++;
    }
    return into;
}

/** Qualification belongs to one saved representation; retention separately describes the frozen handoff. */
export function projectSourceDocumentState(input: {
    preparationId: Id<"sourceSelectionProposalRebuilds">;
    sourceId: Id<"sources">;
    capture: SourceCaptureIdentity | null;
    result: SourcesPreparation["result"] | undefined;
    decision: ControlledSourceQualification["sourceDecision"] | null;
    qualifications: readonly ControlledSourceQualification[];
}): SourceDocumentState {
    const {
        preparationId,
        sourceId,
        capture,
        result,
        decision,
        qualifications,
    } = input;
    const retained = result?.documents.find(
        (document) => document.sourceId === sourceId,
    );
    const qualification = latestSourceQualifications(
        qualifications.filter(
            (item) =>
                item.sourceId === sourceId &&
                capture?.contentHash !== null &&
                item.captureId === capture?.captureId &&
                item.contentHash === capture?.contentHash,
        ),
    ).get(sourceId);
    return {
        preparationId,
        capture,
        membership:
            decision === "rejected"
                ? "excluded"
                : !result
                  ? "pending"
                  : retained
                    ? "retained"
                    : "not_retained",
        retainedSnapshot:
            retained && result
                ? {
                      needListRevision: result.needListRevision,
                      captureId: retained.captureId,
                      contentHash: retained.contentHash,
                      qualificationTaskId: retained.qualificationTaskId,
                      qualificationVersion: retained.qualificationVersion,
                  }
                : null,
        qualification: qualification
            ? {
                  status: "recorded",
                  taskId: qualification.taskId,
                  version: qualification.version,
                  captureId: qualification.captureId,
                  contentHash: qualification.contentHash,
              }
            : { status: "not_recorded" },
        contextOnly:
            !!qualification?.contributions.some(
                (item) => item.permittedUse === "context_only",
            ) &&
            qualification.contributions.every(
                (item) =>
                    item.permittedUse === "context_only" ||
                    item.permittedUse === "blocked",
            ),
        contributions: qualification
            ? tallyDocumentaryContributions(qualification.contributions)
            : null,
        limitations: qualification?.limitations ?? [],
    };
}

/** The latest qualification's decision, or the dossier decision row an unqualified document still has. */
async function preparationSourceDecision(
    reads: SourceReviewReads,
    corpusRevisionId: Id<"corpusRevisions">,
    sourceId: Id<"sources">,
    qualification?: ControlledSourceQualification | null,
) {
    return (
        qualification?.sourceDecision ??
        (await reads.decision(corpusRevisionId, sourceId))
    );
}

/** One dossier document as both readers need it: capture availability, analyst provenance and handoff membership. */
export async function projectDossierSource(
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    source: Doc<"sources">,
    controlled: readonly ControlledSourceQualification[],
    latest: ReadonlyMap<Id<"sources">, ControlledSourceQualification>,
) {
    const capture = await reads.captureState(source._id);
    const publishedAt = sourcePublishedAt(source);
    const decision = await preparationSourceDecision(
        reads,
        preparation.corpusRevisionId,
        source._id,
        latest.get(source._id),
    );
    return {
        sourceId: source._id,
        title: source.title,
        url: source.canonicalUrl,
        ...(publishedAt !== undefined ? { publishedAt } : {}),
        analystSupplied: hasAnalystSourceProvenance(source),
        reading: captureAvailability(capture),
        // Every controlled qualification contributes: the projection keeps those matching the current capture.
        ...projectSourceDocumentState({
            preparationId: preparation._id,
            sourceId: source._id,
            capture: capture.committed
                ? {
                      captureId: capture.committed._id,
                      contentHash: capture.committed.contentHash ?? null,
                  }
                : null,
            result: preparation.sourcesMission?.result,
            decision,
            qualifications: controlled,
        }),
    };
}

/** A handed-off search result that was left out, never captured, and not supplied by the analyst. */
function isUnreadSearchResult(row: {
    membership: SourceDocumentState["membership"];
    reading: SourceCaptureAvailability;
    analystSupplied: boolean;
}) {
    return (
        row.membership === "not_retained" &&
        row.reading === "not_captured" &&
        !row.analystSupplied
    );
}

/** Selects the dossier rows found but not read, in dossier order; computed on read and never stored. */
export function unreadSearchResultRows<
    Row extends Parameters<typeof isUnreadSearchResult>[0],
>(rows: readonly Row[]): Row[] {
    return rows.filter(isUnreadSearchResult);
}

/** The needs the preparation work item that first added a document was seeking; empty without a recorded origin. */
export function foundForNeedIds(
    work: SourcesPreparation["work"],
    source: Pick<Doc<"sources">, "foundByRequestId">,
) {
    if (!source.foundByRequestId) return [];
    return (
        work.find((item) => item.requestId === source.foundByRequestId)
            ?.needIds ?? []
    );
}

/** The preparation's admitted captures, loaded through the shared review cache and owned by its run. */
export async function readAdmittedCaptures(
    reads: SourceReviewReads,
    runId: Id<"researchRuns">,
    captureIds: readonly Id<"sourceCaptures">[],
) {
    return Promise.all(
        captureIds.map(async (captureId) => {
            const capture = await reads.capture(captureId);
            if (!capture || capture.runId !== runId)
                throw executionError("capture_unavailable");
            return capture;
        }),
    );
}

/** The latest committed capture per source; later update, creation time then id wins. */
export function latestCommittedCapturesBySource(
    captures: readonly Doc<"sourceCaptures">[],
) {
    const latest = new Map<Id<"sources">, Doc<"sourceCaptures">>();
    for (const capture of captures) {
        if (capture.status !== "committed") continue;
        const previous = latest.get(capture.sourceId);
        if (
            !previous ||
            capture.updatedAt > previous.updatedAt ||
            (capture.updatedAt === previous.updatedAt &&
                (capture._creationTime > previous._creationTime ||
                    (capture._creationTime === previous._creationTime &&
                        capture._id > previous._id)))
        )
            latest.set(capture.sourceId, capture);
    }
    return latest;
}

/** Reads a handed-off dossier's unread search results through the shared review cache; empty before handoff. */
export async function readUnreadSearchResults(
    reads: SourceReviewReads,
    preparation: Doc<"sourceSelectionProposalRebuilds">,
    controlled: readonly ControlledSourceQualification[],
) {
    const data = preparation.sourcesMission;
    if (!data?.result) return [];
    const latest = latestSourceQualifications(controlled);
    const sources = await reads.sources();
    if (sources.length > sourceDossierCandidateLimit(preparation._id))
        throw executionError("context_capacity");
    const latestCommitted = latestCommittedCapturesBySource(
        await readAdmittedCaptures(reads, preparation.runId, data.captureIds),
    );
    const retained = new Set(
        data.result.documents.map((document) => document.sourceId),
    );
    // These documents can never be unread; skipping them avoids reading their captures again.
    const remaining = sources.filter(
        (source) =>
            !latestCommitted.has(source._id) &&
            !retained.has(source._id) &&
            !hasAnalystSourceProvenance(source),
    );
    const rows = await Promise.all(
        remaining.map((source) =>
            projectDossierSource(
                reads,
                preparation,
                source,
                controlled,
                latest,
            ),
        ),
    );
    const bySource = new Map(remaining.map((source) => [source._id, source]));
    return unreadSearchResultRows(rows).map(({ sourceId }) => {
        const source = bySource.get(sourceId);
        if (!source) throw executionError("source_not_owned");
        return {
            sourceId,
            ...modelSourceDocumentMetadata(documentMetadata(source)),
            url: source.canonicalUrl,
            foundForNeedIds: foundForNeedIds(data.work, source),
        };
    });
}

/** Compact ongoing preparation progress derived from current capture, qualification and reading owners without hydrating passages. */
export async function projectSourcesPreparationProgress(
    ctx: QueryCtx,
    args: {
        preparation: Doc<"sourceSelectionProposalRebuilds">;
        mission: Doc<"agentMissions"> | null;
        reads?: SourceReviewReads;
        controlled?: ControlledSourceQualification[];
        readings?: SourcesPreparationProgress["readings"];
    },
): Promise<SourcesPreparationProgress> {
    const { preparation, mission } = args;
    const data = preparation.sourcesMission;
    if (!data) throw executionError("sources_mission_unavailable");
    const reads =
        args.reads ??
        new SourceReviewReads(
            ctx.db,
            preparation.runId,
            SOURCES_HANDOFF_READ_CAPACITY,
        );
    const controlled =
        args.controlled ??
        (await controlledSourcesContributions(ctx, preparation, reads));

    const admittedCaptureIds = new Set(data.captureIds);
    const admittedCaptures = await readAdmittedCaptures(
        reads,
        preparation.runId,
        data.captureIds,
    );
    const latestCommittedBySource =
        latestCommittedCapturesBySource(admittedCaptures);
    const sourceIds = new Set<Id<"sources">>(
        admittedCaptures.map((capture) => capture.sourceId),
    );
    for (const work of data.work)
        if (work.sourceId) sourceIds.add(work.sourceId);
    for (const qualification of controlled)
        sourceIds.add(qualification.sourceId);
    for (const document of data.result?.documents ?? [])
        sourceIds.add(document.sourceId);

    const captures: SourcesPreparationProgress["captures"] = {
        full: 0,
        partial: 0,
        unknown: 0,
        capturing: 0,
        unavailable: 0,
        notCaptured: 0,
    };
    const effectiveUses: SourcesPreparationProgress["qualifications"]["effectiveUses"] =
        {
            documentary: 0,
            attributed_argument_only: 0,
            context_only: 0,
            blocked: 0,
        };
    let recordedSources = 0;

    const pendingCaptureStates = new Map(
        await Promise.all(
            [...sourceIds]
                .filter((id) => !latestCommittedBySource.has(id))
                .map(
                    async (id) =>
                        [
                            id,
                            await reads.captureState(id, admittedCaptureIds),
                        ] as const,
                ),
        ),
    );
    for (const sourceId of sourceIds) {
        const committed = latestCommittedBySource.get(sourceId) ?? null;
        let state: {
            committed: Doc<"sourceCaptures"> | null;
            capturing: boolean;
            unavailable: boolean;
        };
        if (committed) {
            state = { committed, capturing: false, unavailable: false };
        } else {
            const observed = pendingCaptureStates.get(sourceId);
            if (!observed) throw executionError("capture_unavailable");
            state = observed;
        }
        const availability = captureAvailability(state);
        if (availability === "not_captured") captures.notCaptured++;
        else captures[availability]++;

        const docState = projectSourceDocumentState({
            preparationId: preparation._id,
            sourceId,
            capture: state.committed
                ? {
                      captureId: state.committed._id,
                      contentHash: state.committed.contentHash ?? null,
                  }
                : null,
            result: data.result,
            decision:
                controlled.find((item) => item.sourceId === sourceId)
                    ?.sourceDecision ?? null,
            qualifications: controlled,
        });
        if (
            docState.qualification.status === "recorded" &&
            docState.contributions
        ) {
            recordedSources++;
            effectiveUses.documentary +=
                docState.contributions.effectiveUses.documentary;
            effectiveUses.attributed_argument_only +=
                docState.contributions.effectiveUses.attributed_argument_only;
            effectiveUses.context_only +=
                docState.contributions.effectiveUses.context_only;
            effectiveUses.blocked +=
                docState.contributions.effectiveUses.blocked;
        }
    }

    let readings: SourcesPreparationProgress["readings"];
    if (args.readings) {
        readings = args.readings;
    } else if (mission) {
        const window = await sourcesReadingReferenceWindow(
            ctx,
            mission,
            data,
            reads,
        );
        readings = {
            visibleReferenceCount: window.references.length,
            referencesComplete: window.referencesComplete,
        };
    } else {
        readings = { visibleReferenceCount: 0, referencesComplete: true };
    }

    return {
        version: 1,
        handoff: data.result ? "settled" : "pending",
        captures,
        qualifications: {
            recordedSources,
            effectiveUses,
        },
        readings,
    };
}
