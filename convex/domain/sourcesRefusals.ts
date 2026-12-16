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

/** Sources-specific discovery, qualification and control refusal codes. */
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
            "The preparation documentary-control allowance is exhausted. Do not describe an unperformed control as a finding; preserve independent admitted material and explicit unfinished work.",
    },
    sources_work_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The preparation cannot admit more registered documentary work. This is a work-capacity limit, not an exhausted saved-material reading allowance.",
    },
    source_candidate_limit: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The candidate limit for this preparation is reached, so no further candidate was admitted. Continue with already admitted material.",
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
    documentary_control_unfinished: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The documentary examination did not complete. No contribution from this submission was adopted and no absence of support was established. Inspect the validation feedback and retained examination before choosing another action; do not treat a malformed examination as a rejected proposition.",
    },
    source_index_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The source index is unavailable right now, so no passage was obtained. Retry after fresh context or continue with other authorized material.",
    },
    qualification_version_conflict: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `No correction was adopted. Continue with fresh qualification observations in a new invocation, selecting the contribution by its observed identity and following the version-field contract exposed by ${SUBMIT_DOCUMENTARY_QUALIFICATION}. Preserve independent contributions.`,
    },
    qualification_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `No qualification was adopted. Supply 1–${SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS} complete contributions with known need IDs, a statement, attribution, period, modality and 1–${SOURCES_MAX_EVIDENCE_REFERENCES} exact evidence references. Use a declared kind value; modality describes how the statement is expressed, not its kind.`,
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
            "A discovery reservation is unavailable right now, so no candidates were obtained. Inspect current preparation state before retrying discovery.",
    },
    invalid_provider_response: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The discovery provider returned an invalid response, so no candidates were adopted. Reformulate if useful or retry later; this establishes nothing about documentary coverage.",
    },
    documentary_need_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The documentary need is not available in the prepared material yet. Inspect documentary preparation and retry once the need is shown.",
    },
    sources_scope_invalid: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "This operation needs a valid Sources preparation scope, which the current request does not have. No change was applied.",
    },
    model_input_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The model input exceeds the retained capacity for this control. Narrow the submitted material and retry; no contribution was adopted.",
    },
    source_not_owned: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The selected source is not owned by this preparation, so it was not examined. Select a source from the current preparation observations.",
    },
    discovery_query_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No discovery was performed. Supply a valid discovery query within the tool limits; this refusal cannot establish a documentary gap.",
    },
    qualification_capacity: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `No qualification was adopted. Supply at most ${SOURCES_MAX_QUALIFICATION_CONTRIBUTIONS} complete contributions, each with at most ${SOURCES_MAX_EVIDENCE_REFERENCES} exact evidence references, and retry.`,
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
        diagnostic:
            "The Sources result exceeds the retained capacity for a single operation outcome. Narrow the request so the returned material fits, then retry.",
    },
    sources_mission_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The Sources mission is unavailable right now. Inspect current preparation state instead of inferring its contents.",
    },
    sources_completion_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The Sources completion is invalid and was not adopted. Use the reported validation feedback and current activeWork observations before resubmitting.",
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
    prepared_material_version_conflict: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The prepared material version changed. Inspect current documentary preparation before choosing another action.",
    },
});
