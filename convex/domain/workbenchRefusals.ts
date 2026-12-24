import {
    CONSULT_PREPARED_MATERIAL,
    READ_IN_CONTEXT,
    TRANSMIT_SOURCE_REQUEST,
} from "@convex/execution/operationNames";
import { defineRefusalCatalog } from "@convex/execution/refusalCatalog";

/** Framing-basis diagnostic shared with the workbench method (v20 uncertainty text). */
export const framingEventBasisDiagnostic =
    "Copy the unresolved event phrase verbatim without surrounding quotation marks. Identify each plausible event that materially changes the program with displayed passage references — including any passage-backed alternative offered in a clarification — while keeping routine earnings, financing or valuation commentary out of candidates. Keep scope neutral across candidates; when multiple candidates materially change the program, include both common baseline activity question(s) (omitting candidateIds) and candidate-specific question(s) (listing applicable candidateIds) rather than making every question common or binding every question to one candidate. Omit candidateIds only on questions that apply under every candidate, and list every applicable candidate ID on any question referencing a candidate or candidate-specific mechanism. Never call an older candidate the newest or latest dated issuer announcement when a newer dated issuer release was observed, and do not present observed search results as an exhaustive ranking. Phrase questions so contrary documentary findings stay open. Request a choice only when the alternatives materially change the program.";

/** Workbench-specific framing, approval and source-request refusal codes. */
export const workbenchRefusals = defineRefusalCatalog({
    framing_public_context_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `Read the document with ${READ_IN_CONTEXT} and cite the displayed passage reference returned by that reading.`,
    },
    framing_public_lookup_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Cite exact passage references from results adopted for this analyst message. Acquisition and continuation references contain no displayed evidence.",
    },
    framing_public_reference_undated: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Cite a displayed passage with applicable date evidence, or leave the event open.",
    },
    framing_event_basis_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: framingEventBasisDiagnostic,
    },
    framing_event_basis_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: framingEventBasisDiagnostic,
    },
    framing_search_results_unhandled: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Search results are unread and are newer than the cited documents or have no publication date. Read each one, or list its reference in setAsideResults with the reason it does not change the event or program, then save again.",
    },
    framing_observation_stale: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The observation belongs to earlier instructions or a different active message. Discover or read evidence under the current authorized request before using it.",
    },
    framing_read_only: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The active instructions do not authorize this framing change. Answer without editing the saved program, or use a separate active edit request when permitted.",
    },
    source_request_target_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No documentary target was selected. Choose a supported coverage role, or explicitly select null when none matches. Missing routing information does not establish that the requested operation is unavailable.",
    },
    framing_analyst_conflict: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The analyst directly edited part of the research program after this message was received. Their newer edit takes precedence. Keep it unchanged; do not retry the original refinement on that part. Explain that the newer edit was preserved, or continue independent changes to parts the analyst did not edit. A later analyst message can authorize a new refinement.",
    },
    framing_authority_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The original request's framing authority cannot be established within the retained revision boundary. Preserve the current program and explain that a new analyst request is needed before changing it.",
    },
    framing_authority_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The original request's framing authority cannot be established within the retained revision boundary. Preserve the current program and explain that a new analyst request is needed before changing it.",
    },
    framing_version_conflict: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The observed version changed. Inspect the current program, preserve the analyst's edits and reconsider the action.",
    },
    human_prerequisite_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Research is waiting for a human decision. Inspect the pending review; resuming cannot bypass it.",
    },
    action_not_applicable: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "That control action does not apply to the dossier's current state. Inspect research state before choosing a next step.",
    },
    documentary_need_not_observed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No prepared need was read. Select an observed needId from documentaryPreparation.needReferences.",
    },
    prepared_material_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic: `Prepared material is not available yet because source preparation has not returned settled needs for this run. ${CONSULT_PREPARED_MATERIAL} can only read a need after preparation returns it; inspect current state and retry once settled needs are shown.`,
    },
    prepared_material_version_conflict: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The prepared material changed, so nothing was read and earlier parts of this need are outdated. Consult the need again without continuation.",
    },
    instruction_not_observed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The selected messageId is not part of the active reply. Select a messageId from conversationInstructions.messages.",
    },
    instruction_not_authorized: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `This message does not authorize that operation. No change was applied. Re-read the actual analyst request and choose an authorized operation; forwarded requests can be registered with ${TRANSMIT_SOURCE_REQUEST} while research is paused. Clarify only if the analyst's actual request is ambiguous, not to obtain permission for an action they did not request.`,
    },
    explicit_research_intent_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `This message does not authorize that operation. No change was applied. Re-read the actual analyst request and choose an authorized operation; forwarded requests can be registered with ${TRANSMIT_SOURCE_REQUEST} while research is paused. Clarify only if the analyst's actual request is ambiguous, not to obtain permission for an action they did not request.`,
    },
    framing_question_capacity: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The research program already holds as many questions as documentary preparation can take on (framing.questionCapacity). No change was applied. Refine or replace an existing question instead of adding one, and tell the analyst about the limit when their request needs more questions.",
    },
    framing_fixed: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "Research has started and framing is fixed. Explain the limitation instead of editing the fixed research program.",
    },
    framing_documentary_reference_in_text: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The framing text contains a documentary reference instead of analyst-authored wording. Restate the program in the analyst's terms and cite displayed passage references separately.",
    },
    framing_citation_policy_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The citation policy for this framing cannot be established, so no change was applied. Preserve the current program and explain that a new analyst request is needed before changing it.",
    },
    instruction_capacity: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The active instructions exceed the retained capacity for a single proposal. Narrow the proposal and retry; no change was applied.",
    },
    framing_chronology_review_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The event chronology needs analyst review before this framing can be saved. Explain the open chronology instead of settling it without displayed evidence.",
    },
    framing_program_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "A saved research program is required before this operation can proceed. Inspect current state and continue under the active request.",
    },
    framing_receipt_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The framing receipt for the latest attempt is unavailable. Inspect retained framing state before claiming whether the change was saved.",
    },
    prepared_material_identity_conflict: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The prepared material identity does not match the observed need, so no result was adopted. Re-observe documentary preparation before trying again.",
    },
    response_review_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The response review is unavailable right now, so coherence was not checked. Inspect current state instead of claiming the response was reviewed.",
    },
    framing_provider_failed: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The framing provider failed for this reading, so no passage from it was obtained. This establishes nothing about the underlying material; continue with other authorized material.",
    },
    framing_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The proposed research program is invalid and was not saved. Repair the framing fields using the reported validation feedback and current state.",
    },
    framing_identity_conflict: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This framing request conflicts with an already retained framing revision under the same identity. Inspect the current saved program before proposing a new change.",
    },
    response_review_stale: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "Dossier facts changed before the response review completed, so the pending check is stale. Re-read current dossier state before answering.",
    },
});
