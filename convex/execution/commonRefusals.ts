import {
    CONSULT_CONVERSATION,
    CONSULT_MISSION_STATE,
    SUBMIT_COMPLETION_TOOL,
} from "./operationNames";
import { defineRefusalCatalog } from "./refusalCatalog";

/** Engine-owned refusal/unavailable codes: adoption, history, deadlines, authorization and request plumbing. */
export const commonRefusals = defineRefusalCatalog({
    operation_adoption_failed: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The observed result was retained, but could not be adopted. Do not repeat the operation or infer non-execution; inspect confirmed effects and wait for authorized recovery.",
    },
    operation_effect_receipt_missing: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The observed result was retained, but could not be adopted. Do not repeat the operation or infer non-execution; inspect confirmed effects and wait for authorized recovery.",
    },
    operation_outcome_unknown: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The operation outcome is unconfirmed. Do not repeat it or claim success or non-execution. Inspect retained state and wait for authorized recovery.",
    },
    history_cursor_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `No history page was read. Omit cursor to start at the first page; for later pages copy only continueCursor returned by the same history operation. A null result cursor ends pagination. Use ${CONSULT_CONVERSATION} for prior analyst exchanges; ${CONSULT_MISSION_STATE} reads only the current mission.`,
    },
    completion_must_be_sole_call: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `Completion cannot be combined with other tool calls or submitted more than once in the same turn. Review the executed operation results and current required state, then call ${SUBMIT_COMPLETION_TOOL} alone when work is finished.`,
    },
    research_paused: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Research is paused, so this operation cannot run now. Inspect the current research state and wait for an authorized resume before retrying.",
    },
    operation_in_progress: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "An operation is already in progress. Inspect its retained state and wait for it to settle before starting another.",
    },
    execution_deadline: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The execution deadline for this operation has passed. Inspect retained state before choosing another action; do not claim the operation succeeded or failed on its merits.",
    },
    operation_not_allowed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This operation is not allowed for the supplied input or current state. No change was applied. Choose an authorized operation for the current state.",
    },
    operation_not_authorized: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This operation is not authorized in the current scope. No change was applied.",
    },
    request_unavailable: {
        defaultKind: "refused",
        nature: "temporary",
        diagnostic:
            "The retained operation request is unavailable, so no action was taken. Inspect current state before retrying.",
    },
    not_authorized: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The current scope does not authorize this operation. No change was applied.",
    },
    stale_execution: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This execution is stale and can no longer act. Inspect recorded state under the active execution before choosing another action.",
    },
    pi_writer_fenced: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The execution writer lease is no longer active, so this attempt cannot proceed. Inspect retained state under the active execution before choosing another action.",
    },
    version_conflict: {
        defaultKind: "refused",
        nature: "temporary",
        diagnostic:
            "The observed version changed. Inspect the current retained state and reconsider the action.",
    },
    invalid_operation_input: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "Use the reported validation path and expected input. Keep valid supplied references when repairing the proposal.",
    },
    missing_configuration: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "A required configuration is missing, so this operation cannot run. Do not treat this as a finding about the underlying material; explain that the operation is unavailable.",
    },
    mission_required: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "This operation needs an admitted mission scope, which the current request does not have. No change was applied.",
    },
    operation_contract_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The operation result did not satisfy its contract and was not adopted. Inspect retained state before choosing another action.",
    },
    operation_execution_failed: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The operation failed during execution and no result was adopted. Inspect retained state before deciding whether to retry differently.",
    },
    operation_result_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The result exceeds the retained capacity for a single operation outcome. Narrow the request so the returned material fits, then retry.",
    },
    operation_input_capacity: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The supplied input exceeds this operation's capacity. Reduce it and retry; no part of the oversized input was applied.",
    },
    history_index_pending: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The history index is not ready yet. Wait for fresh context before reading history again.",
    },
    history_reference_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic: `The supplied history reference is invalid. Use a reference returned by ${CONSULT_MISSION_STATE} in this mission, or omit reference to browse chronologically.`,
    },
    history_reference_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic: `The supplied history reference is not available in this mission. Use a reference returned by ${CONSULT_MISSION_STATE}, or browse from the first page.`,
    },
    history_result_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The requested history page exceeds the retained result capacity. Narrow the page request and retry.",
    },
    history_scan_capacity: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "History cannot be scanned within the current capacity. Narrow the request or wait for fresh context before retrying.",
    },
    conversation_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic: `Prior conversation is unavailable through ${CONSULT_CONVERSATION} right now. Inspect current required state instead of inferring earlier exchanges.`,
    },
    child_mission_incomplete: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The child mission has not completed, so its result is unavailable. Inspect retained state and wait for authorized completion.",
    },
    mission_already_assigned: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The mission is already assigned and cannot be reassigned. Inspect its current state before choosing another action.",
    },
    mission_handoff_not_allowed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "A handoff is not allowed from the current mission state. Inspect retained state before choosing another action.",
    },
    mission_return_limit: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The mission return limit has been reached, so no further return can be admitted. Preserve the retained result and explain the limit.",
    },
    skill_package_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The bound skill package is unavailable, so the requested skill resource cannot be read. Continue without inventing its contents.",
    },
    skill_resource_not_allowed: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The requested skill resource is not admitted for this scope. Use only resources listed in the admitted skill catalogue.",
    },
    skill_resource_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The requested skill resource is unavailable right now. Continue without inventing its contents, or retry after fresh context.",
    },
    run_cancelled: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The run was cancelled, so this operation cannot proceed. Inspect the final retained state instead of retrying.",
    },
    active_turn_required: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This operation requires an active reply, which is no longer active. Inspect current state and wait for a new authorized reply.",
    },
    execution_not_running: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Execution is not currently running, so this operation cannot proceed. Inspect current execution state and wait for an authorized resume.",
    },
    execution_interrupted: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Execution was interrupted before this operation could settle. Inspect retained state before deciding whether to retry.",
    },
    mission_cancelled: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The mission was cancelled, so this operation cannot proceed. Inspect the final retained state instead of retrying.",
    },
    mission_completed: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The mission is already completed, so no further operation can be admitted. Inspect the completed state instead of retrying.",
    },
    mission_blocked: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The mission is blocked and cannot run this operation. Inspect the blocking state and wait for authorized resolution.",
    },
    operation_version_conflict: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The operation version no longer matches the active execution state. Inspect current retained state before retrying.",
    },
    stale_instructions: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The analyst changed the active instructions. Read the current state before choosing another action.",
    },
    resource_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The mission reached its authorized resource limit, so this operation cannot proceed. Preserve retained work and explain the limit.",
    },
    resource_policy_unsupported: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "This operation's resource policy version is unsupported in the current execution scope, so no work was dispatched.",
    },
    operation_correlation_invalid: {
        defaultKind: "refused",
        nature: "permanent",
        diagnostic:
            "The operation request correlation is invalid, so no result was adopted. Inspect current retained state before choosing another action.",
    },
    execution_time_limit: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The execution time limit for this mission has been reached, so no further operation can run. Preserve retained work and explain the time limit.",
    },
    working_memory_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "Working memory reached its retained capacity, so this operation cannot proceed. Preserve retained work and wait for authorized recovery.",
    },
    context_capacity: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "The mission context reached its retained capacity, so this operation cannot be adopted. Preserve retained work and wait for authorized recovery.",
    },
    paid_work_disabled: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "Paid external work is not enabled for this dossier, so no external search or fallback read was performed. This is a configuration state, not evidence that no public sources exist. Continue with saved material and explain that paid external work is disabled.",
    },
    configuration_unavailable: {
        defaultKind: "unavailable",
        nature: "permanent",
        diagnostic:
            "Required model or provider configuration is unavailable right now, so this operation could not run. Preserve retained work and explain the unavailable configuration.",
    },
    explicit_recovery_required: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "Previous work for this operation requires explicit recovery before another attempt can proceed. Inspect current retained state instead of replaying automatically.",
    },
    request_timeout: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The external request timed out before completing, so no result was adopted. This establishes nothing about the underlying material; retry later or continue with other authorized work.",
    },
    observable_reply_unavailable: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The model reply could not be observed or retained, so no result was adopted. Inspect current retained state before choosing another action.",
    },
    spending_limit_reached: {
        defaultKind: "unavailable",
        nature: "temporary",
        diagnostic:
            "The spending budget is reached, so this operation was not carried out. Nothing was established about its subject. It can be requested again once work resumes.",
    },
});
