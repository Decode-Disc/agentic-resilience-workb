/**
 * Canonical operation names. Zero-dependency leaf module: imports nothing from
 * `convex/` or external packages so Tier 1 hot-path modules and refusal
 * catalogs can reference operation names without circular imports or bundle
 * growth. Every registered agent operation is named exactly once, here.
 */
export const CONSULT_CONVERSATION = "consult_conversation" as const;
export const CONSULT_MISSION_STATE = "consult_mission_state" as const;
export const CONSULT_RUN_STATE = "consult_run_state" as const;
export const SUBMIT_COMPLETION_TOOL = "submit_completion" as const;
/** Skill-read operation offered through the admitted skill catalogue. */
export const SKILL_READ = "read" as const;
export const ACQUIRE_DOCUMENT = "acquire_document" as const;
export const SEARCH_AVAILABLE_MATERIAL = "search_available_material" as const;
export const READ_IN_CONTEXT = "read_in_context" as const;
export const CONSULT_PREPARED_MATERIAL = "consult_prepared_material" as const;
export const CHECK_RESPONSE_COHERENCE = "check_response_coherence" as const;
export const ADJUST_FRAMING = "adjust_framing" as const;
export const CONTROL_RESEARCH = "control_research" as const;
export const REQUEST_APPROVAL = "request_approval" as const;
export const TRANSMIT_SOURCE_REQUEST = "transmit_source_request" as const;
export const VERIFY_PUBLIC_CONTEXT = "verify_public_context" as const;
export const READ_PUBLIC_CONTEXT = "read_public_context" as const;
export const SEARCH_PUBLIC_CONTEXT = "search_public_context" as const;
export const DISCOVER_SOURCES_FOR_NEED = "discover_sources_for_need" as const;
export const SUBMIT_DOCUMENTARY_QUALIFICATION =
    "submit_documentary_qualification" as const;
export const REQUEST_DOCUMENTARY_CHECK = "request_documentary_check" as const;
export const REQUEST_FIXTURE_VALIDATION = "request_fixture_validation" as const;
export const WAIT_FIXTURE_RESULT = "wait_fixture_result" as const;
export const CHECK_FIXTURE_VALUE = "check_fixture_value" as const;

/** All canonical operation names as a readonly tuple (read via AST by scripts/check-model-contracts.ts). */
const OPERATION_NAME_VALUES = [
    CONSULT_CONVERSATION,
    CONSULT_MISSION_STATE,
    CONSULT_RUN_STATE,
    SUBMIT_COMPLETION_TOOL,
    SKILL_READ,
    ACQUIRE_DOCUMENT,
    SEARCH_AVAILABLE_MATERIAL,
    READ_IN_CONTEXT,
    CONSULT_PREPARED_MATERIAL,
    CHECK_RESPONSE_COHERENCE,
    ADJUST_FRAMING,
    CONTROL_RESEARCH,
    REQUEST_APPROVAL,
    TRANSMIT_SOURCE_REQUEST,
    VERIFY_PUBLIC_CONTEXT,
    READ_PUBLIC_CONTEXT,
    SEARCH_PUBLIC_CONTEXT,
    DISCOVER_SOURCES_FOR_NEED,
    SUBMIT_DOCUMENTARY_QUALIFICATION,
    REQUEST_DOCUMENTARY_CHECK,
    REQUEST_FIXTURE_VALIDATION,
    WAIT_FIXTURE_RESULT,
    CHECK_FIXTURE_VALUE,
] as const;

export type OperationName = (typeof OPERATION_NAME_VALUES)[number];
