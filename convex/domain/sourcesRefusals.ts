import {
    READ_IN_CONTEXT,
    SEARCH_AVAILABLE_MATERIAL,
    SUBMIT_DOCUMENTARY_QUALIFICATION,
} from "@convex/execution/operationNames";
import { defineRefusalCatalog } from "@convex/execution/refusalCatalog";
import {
    SOURCES_MAX_EVIDENCE_REFERENCES,
    SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS,
} from "@convex/resourcePolicy";
import { phaseName } from "./agentIdentities";

/** Source-preparation discovery, qualification and control refusal codes. */
export const sourcesRefusals = defineRefusalCatalog({
    sources_discovery_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The external discovery allowance for this phase is exhausted. Saved-material search and contextual reading do not consume that allowance and remain subject to their own authority and overall execution limits.",
    },
    sources_acquisition_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The preparation acquisition allowance is exhausted. Existing captures remain available for authorized reading and documentary work.",
    },
    sources_control_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The preparation documentary-control allowance is exhausted. Do not describe an unperformed control as a finding; preserve independent admitted material and explicit unperformed work.",
    },
    sources_work_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The preparation cannot admit more registered documentary work. This is a work-capacity limit, not an exhausted saved-material reading allowance.",
    },
    preparation_completed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Preparation is already completed, so no further work can be admitted. Explain that preparation has finished instead of retrying.",
    },
    documentary_control_in_progress: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "A documentary control is already in progress. Inspect retained examination state and wait for it to settle before submitting again.",
    },
    documentary_control_unperformed: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The documentary examination did not complete. No contribution from this submission was adopted and no absence of support was established. Inspect the validation feedback and retained examination before choosing another action; do not treat a malformed examination as a rejected proposition.",
    },
    documentary_examination_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "This document's set of contributions is too large for the selected model to examine: the examination does not fit in the model's context window. No contribution from this submission was adopted and no absence of support was established. Contributions accepted earlier stay stored and usable. Do not submit this addition again or add more to this document; report it as unexamined.",
    },
    qualification_version_conflict: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `Nothing from this submission was recorded: this document's qualification changed after the state you were shown, for example through another submission sent in the same turn. Contributions recorded earlier stay. In your next turn, compare with the contributions now recorded for this document and submit only what is still missing, selecting a contribution to correct by its observed identity and following the version-field contract exposed by ${SUBMIT_DOCUMENTARY_QUALIFICATION}.`,
    },
    qualification_overlap_refused: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `Nothing from this submission was recorded because this document already has recorded contributions that overlap it. Skip entries already covered in activeWork.contributionObservations, omit producer on follow-up additions, pass contributionId to correct an existing contribution, or set distinctFromExisting: true only for a genuinely different fact on an already-cited passage.`,
    },
    qualification_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `No qualification was adopted. Supply 1–${SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS} complete contributions per submission (add others of the same document in a later turn) with known need IDs, a statement, attribution, period, modality and 1–${SOURCES_MAX_EVIDENCE_REFERENCES} exact evidence references. Use a declared kind value; modality describes how the statement is expressed, not its kind.`,
    },
    documentary_quote_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `No contribution was adopted. Select readRequestId and passageOrder from a successful adopted search or contextual-read result in this scope (see ${SEARCH_AVAILABLE_MATERIAL} and ${READ_IN_CONTEXT}). Only passages actually returned in that result are eligible; search or read again to obtain missing evidence.`,
    },
    qualification_observation_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "No qualification was adopted because the observed qualification state for this capture is unavailable or ambiguous. Inspect current activeWork observations or wait for fresh context before resubmitting.",
    },
    discovery_reservation_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "A discovery reservation is unavailable right now, so no search results were obtained. Inspect current preparation state before retrying discovery.",
    },
    discovery_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Discovery is unavailable right now, so no search results were obtained. This failure says nothing about documentary coverage; retry later or continue with other authorized material.",
    },
    invalid_provider_response: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The discovery provider returned an invalid response, so no search results were adopted. Reformulate if useful or retry later; this establishes nothing about documentary coverage.",
    },
    sources_scope_invalid: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic: `This operation needs a valid ${phaseName("sourcePreparation")} scope, which the current request does not have. No change was applied.`,
    },
    source_not_owned: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The selected document is not owned by this preparation, so it was not examined. Select a document from the current preparation observations.",
    },
    documentary_control_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Documentary control is unavailable right now, so no contribution was adopted. Inspect retained examination state or wait for fresh context before resubmitting.",
    },
    sources_result_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic: `The ${phaseName("sourcePreparation")} result exceeds the retained capacity for a single operation outcome. Narrow the request so the returned material fits, then retry.`,
    },
    sources_mission_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic: `${phaseName("sourcePreparation")} is unavailable right now. Inspect current preparation state instead of inferring its contents.`,
    },
    sources_completion_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `The ${phaseName("sourcePreparation")} completion is invalid and was not adopted. Use the reported validation feedback and current activeWork observations before resubmitting.`,
    },
    documentary_target_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No documentary check was requested. Each target must name a qualification task of this run and a contribution id and version observed in it, the proposition must repeat that contribution's statement exactly, and any target needId must equal the request needId and belong to that contribution. Do not resubmit the same targets; correct them from current qualification observations or request the check without targets.",
    },
    documentary_check_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `No documentary check was requested. Supply a nonblank proposition and targets within the tool limits, with 1–${SOURCES_MAX_EVIDENCE_REFERENCES} exact evidence references.`,
    },
    documentary_need_unknown: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No work was admitted because a needId is not one of this preparation's needs. Select need identifiers from the current preparation observations.",
    },
    sources_version_conflict: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic: `The ${phaseName("sourcePreparation")} version changed since this operation was pinned. Inspect current preparation state before retrying.`,
    },
    documentary_control_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The documentary control payload is invalid and was not adopted. Inspect the reported validation feedback and current examination state before resubmitting.",
    },
    sources_work_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "One or more cited workRequestIds do not belong to this need and preparation. Use only work belonging to this need and preparation, or exact saved-material reads within its retained captures.",
    },
    sources_work_unperformed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Unperformed, failed, or unknown work must be explained explicitly in unperformed; unperformed work cannot be declared as a stated documentary gap.",
    },
    sources_need_unresolved: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Each need must provide usable controlled material, a stated examined gap, or an explicit unperformed-work explanation.",
    },
    documentary_gap_not_examined: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Declare a stated gap or none_identified only when a successful nonblank discovery/search or an adopted contextual reading examined this need, or controlled material covers it. Otherwise declare not_examined and record the unperformed work.",
    },
    documentary_need_examined: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This need was examined by work or controlled material, so not_examined does not describe it. State the documentary gap or declare none_identified from that examination.",
    },
    sources_need_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `The ${phaseName("sourcePreparation")} completion references an unknown, duplicated, or missing need. Account for every preparation need exactly once using its observed needId.`,
    },
    sources_work_unaccounted: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `One or more admitted work requests were omitted from the ${phaseName("sourcePreparation")} completion. Account for every admitted workRequestId under its corresponding need or unperformed-work explanation.`,
    },
    sources_needs_unaccounted: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `One or more preparation needs were omitted from the ${phaseName("sourcePreparation")} completion. Account for every observed needId in needs before resubmitting.`,
    },
    source_review_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The source-review retention capacity for this preparation was reached, so no further examination was admitted. Preserve retained qualifications and explain the capacity limit.",
    },
    sources_replay_hash_mismatch: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic: `The frozen ${phaseName("sourcePreparation")} replay document-set hash does not match the recorded preparation, so discovery was refused without network I/O.`,
    },
});
