import {
    ACQUIRE_DOCUMENT,
    READ_IN_CONTEXT,
    SEARCH_AVAILABLE_MATERIAL,
} from "@convex/execution/operationNames";
import { defineRefusalCatalog } from "@convex/execution/refusalCatalog";

/**
 * Shared documentary, acquisition and saved-material refusal codes.
 * Per-reference reading failures are `permanent_for_reference`: retrying that
 * exact reference will not succeed, but the failure says nothing about other
 * references. `no_saved_material` stays neutral here because
 * `saved_material_inspection_v1` shares this catalog without offering
 * acquisition; acquisition-capable agents request the acquisition-scoped
 * diagnostic through `diagnosticForDocumentary` below.
 */
export const documentaryRefusals = defineRefusalCatalog({
    source_read_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "This single reference could not be read, so no passage from it was obtained. The failure applies only to that reference and does not establish that other references cannot be read. Explain the limitation for this reference and continue with other authorized material.",
    },
    publisher_refused: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "The publisher refused this single reference, so no passage from it was obtained. This refusal applies only to that reference and does not establish that other references cannot be read.",
    },
    publisher_unresponsive: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "The publisher did not respond for this single reference, so no passage from it was obtained. This failure applies only to that reference and does not establish that other references cannot be read.",
    },
    unsupported_representation: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "This single reference is not in a supported representation, so no passage from it was obtained. The limitation applies only to that reference and does not establish that other references cannot be read.",
    },
    sec_not_configured: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "SEC filing access is not configured, so SEC references cannot be read. Do not treat this as a finding about the filing; explain that SEC reading is unavailable.",
    },
    source_redirect_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "This single reference redirects to a location that cannot be followed, so no passage from it was obtained. The failure applies only to that reference.",
    },
    sec_filing_identity_changed: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "The SEC filing identity changed for this single reference, so it was not read as the requested filing. The failure applies only to that reference.",
    },
    sec_identity_mismatch: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "The SEC identity does not match for this single reference, so it was not read as the requested filing. The failure applies only to that reference.",
    },
    sec_provider_failed: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The SEC provider failed for this reference, so no passage from it was obtained. This says nothing about the filing itself; retry later or use other authorized material.",
    },
    sec_rate_limit: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "SEC access is rate-limited right now, so this reference was not read. Wait before retrying SEC references; other authorized material remains usable.",
    },
    source_url_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "This single reference URL is unavailable, so no passage from it was obtained. The failure applies only to that reference and does not establish that other references cannot be read.",
    },
    source_url_not_public: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This reference URL is not a public address and was refused without being read. Supply a public reference instead.",
    },
    source_reference_not_observed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Use a reference from an adopted observation in this mission. No document was read by this refused operation.",
    },
    source_search_result_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Select an index present in the observed search results. No document was read.",
    },
    source_continuation_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Use a continuation from an observed reading of this exact target, or omit continuation to begin a newly authorized reading. No continuation was read.",
    },
    passage_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic: `Use ${SEARCH_AVAILABLE_MATERIAL} on an issued document reference, then open a returned match reference with ${READ_IN_CONTEXT}. If nothing matches, explain the reading limitation for that document.`,
    },
    retrieval_passage_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `Use ${SEARCH_AVAILABLE_MATERIAL} on an issued document reference, then open a returned match reference with ${READ_IN_CONTEXT}. If nothing matches, explain the reading limitation.`,
    },
    retained_text_invalid: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The historical text for this document is unavailable. Explain that limit and continue with other authorized material.",
    },
    retained_text_incomplete: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "The retained text for this single document is incomplete, so only the returned extent was read. Explain that limit for this document and continue with other authorized material.",
    },
    retrieval_query_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No search was performed. Supply a nonblank query within the tool limits; this refusal cannot establish a documentary gap.",
    },
    source_not_approved: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This document is not approved for use in this scope, so it was not read. Explain the limitation and continue with approved material.",
    },
    source_rejected: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This source was rejected, so it cannot be used. Explain the rejection and continue with other authorized material.",
    },
    no_saved_material: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No saved material is available in this scope, so nothing was read. Explain that limitation and continue with other authorized material.",
    },
    capture_identity_conflict: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The capture identity does not match the observed material, so no result was adopted. Re-observe the material before trying again.",
    },
    capture_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The capture is invalid and cannot be used. Explain that limitation and continue with other authorized material.",
    },
    capture_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The capture is unavailable right now, so it was not read. Inspect current observations before retrying.",
    },
    inspection_in_progress: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Inspection of this capture is already in progress. Wait for its retained result before reading it again.",
    },
    attempt_identity_conflict: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "This reading attempt conflicts with an already recorded attempt, so it was not carried out again. Inspect retained observations before retrying.",
    },
    material_continuation_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Use a continuation returned by an observed reading of this exact material, or omit continuation to begin a new reading. No continuation was read.",
    },
    retrieval_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Retrieval is unavailable right now, so no passage was obtained. This establishes nothing about the underlying material; retry later or use other authorized material.",
    },
    public_context_allowance_exhausted: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The external public-context allowance for this scope is exhausted, so this lookup was not dispatched. Continue with already-retained material or explain the coverage limit.",
    },
    qualification_budget_exhausted: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The authorized provider budget for this scope is exhausted, so this request was not dispatched. Continue with already-retained material or explain the limit.",
    },
    provider_publication_held: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "External provider dispatch is currently held for this dossier, so this request was not dispatched. Continue with retained material or explain the limitation.",
    },
    work_budget_exhausted: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The authorized work budget for this scope is exhausted, so this request was not dispatched. This limit is not retryable within the current scope; continue with already-retained material or explain the coverage limit.",
    },
    model_attempt_limit_reached: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The model attempt limit for this scope has been reached, so this request was not dispatched. This limit is not retryable within the current scope; continue with already-retained material or explain the coverage limit.",
    },
    corpus_not_approved: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The active corpus revision is not approved for documentary reading in this scope. Explain the limitation instead of reading unapproved material.",
    },
    documentary_material_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "Documentary material is not available for this scope right now. Explain the limitation instead of assuming what the underlying material contains.",
    },
    observed_destination_unavailable: {
        defaultKind: "refused",
        nature: "permanent_for_reference",
        diagnostic:
            "The selected observed destination is no longer available or was rejected in this scope. Choose another observed reference from current results.",
    },
    incident_budget_exhausted: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The incident allowance for this scope has been exhausted, so this request was not dispatched. This limit is not retryable within the current scope; continue with already-retained material or explain the coverage limit.",
    },
    documentary_need_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The documentary need is not available in the prepared material yet. Inspect documentary preparation and retry once the need is shown.",
    },
    capture_corrupt: {
        defaultKind: "unavailable",
        nature: "permanent_for_reference",
        diagnostic:
            "The retained capture failed integrity verification and cannot be read. Explain this limitation for this capture and continue with other authorized material.",
    },
    retrieval_index_invalid: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The retrieval index for this capture is invalid right now, so no passage was obtained. Continue with other authorized material or retry after index recovery.",
    },
    retrieval_candidate_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The retrieval search reached its search-result limit. Narrow the query or target specific documents, then retry.",
    },
    source_search_result_limit: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The search-result limit for this preparation is reached, so no further search result was admitted. Continue with already admitted material.",
    },
    no_prepared_capture: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "No prepared capture is available for this material, so nothing was read. Explain that limitation and continue with other authorized material.",
    },
    material_continuation_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The continuation of this material is unavailable right now, so no further passage was obtained. This establishes nothing about the underlying material; retry later or begin a new reading.",
    },
    discovery_query_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "No discovery was performed. Supply a valid discovery query within the tool limits; this refusal cannot establish a documentary gap.",
    },
    documentary_import_in_progress: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The retained document is already being imported into documentary storage, so no passage was obtained yet. Retry after fresh context or continue with other authorized material.",
    },
    source_index_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The source index is unavailable right now, so no passage was obtained. Retry after fresh context or continue with other authorized material.",
    },
});

/** Documentary diagnostic, optionally naming acquisition as the next step for `no_saved_material`. */
export function diagnosticForDocumentary(
    code: string,
    options?: { acquisition?: boolean },
): string | undefined {
    if (code === "no_saved_material" && options?.acquisition === true)
        return `No saved material is available in this scope, so nothing was read. Acquire the document first with ${ACQUIRE_DOCUMENT}, then read it with ${READ_IN_CONTEXT}.`;
    return documentaryRefusals.diagnostic(code);
}
