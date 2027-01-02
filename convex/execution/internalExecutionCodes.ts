/**
 * Canonical owner for internal, non-model-facing execution and source-preparation
 * error codes. Zero-dependency leaf module so Tier 1 hot-path modules can reference
 * its type without runtime bundle growth.
 *
 * Every code listed here MUST remain strictly disjoint from the five refusal
 * catalogs and MUST carry a concise reason explaining why it never reaches a
 * model as an OperationOutcome refusal.
 */
export const INTERNAL_EXECUTION_CODES = {
    acquisition_target_invalid:
        "Internal capture-action argument invariant checked before provider dispatch.",
    ai_task_result_capacity:
        "Internal aiTaskResults Convex 1 MiB document size guard.",
    ai_task_result_unavailable:
        "Internal aiTaskResults persistence lookup failure.",
    analysis_limit_reached:
        "Visitor analysis-count reservation limit at research launch.",
    approval_already_decided:
        "Analyst approval UI/mutation conflict; never an agent operation refusal.",
    approval_choice_unavailable:
        "Analyst approval UI/mutation choice validation.",
    attempt_already_recorded:
        "Internal provider-call attempt deduplication guard.",
    attempt_outcome_unknown:
        "Internal provider-attempt settlement state; never an agent tool refusal.",
    attempt_result_conflict:
        "Internal provider-call or response-control receipt conflict.",
    capture_already_attached:
        "Internal source-capture attachment invariant in sourceCaptures.",
    capture_history_limit_reached:
        "Internal source-capture history retention bound in sourceCaptures.",
    capture_identity_changed:
        "Internal source-capture content-hash mismatch in sourceCaptures.",
    capture_limit_reached:
        "Internal source-capture table bound in sourceCaptures.",
    capture_missing:
        "Internal missing source-capture record lookup in sourceCaptures.",
    company_unavailable:
        "Internal company record missing during source capture.",
    completion_correlation_invalid:
        "Internal Pi completion/invocation correlation mismatch.",
    continuation_capacity:
        "Internal continuation payload capacity bound in execution context.",
    continuation_request_unavailable:
        "Internal continuation request missing in execution context.",
    continuation_unavailable: "Internal Pi continuation state missing.",
    controller_disabled: "Internal response-control controller disabled guard.",
    conversation_definition_required:
        "Internal conversation mission definition prerequisite.",
    conversation_message_unavailable:
        "Internal conversation message delivery lookup missing.",
    conversation_publication_invalid:
        "Internal conversation publication state invariant.",
    definition_contract_invalid:
        "Internal agent definition registration contract violation.",
    definition_version_conflict:
        "Stored mission definition version no longer matches active code version.",
    discovery_result_invalid:
        "Internal source-discovery action result validation.",
    embedding_budget_exhausted:
        "Internal embedding provider budget limit in providerCalls.",
    embedding_concurrency_limit:
        "Internal embedding provider concurrency limit in providerCalls.",
    embedding_receipt_invalid:
        "Internal embedding receipt validation in sourceRetrieval.",
    embedding_reservation_invalid:
        "Internal embedding reservation state in providerCalls.",
    embedding_vector_invalid:
        "Internal embedding vector validation in sourceRetrieval.",
    evaluation_dossier_not_authorized:
        "Internal evaluation dossier authorization guard in piMission.",
    execution_slot_unavailable:
        "Visitor execution concurrency slot unavailable at mission launch/resume.",
    fixed_framing_unavailable:
        "Internal research-context invariant when fixed framing is missing.",
    generation_backend_interrupted:
        "Internal generation backend interruption signal in invokeAgentModel.",
    generation_backend_unknown:
        "Internal unknown generation backend identifier in executionProtocol.",
    handoff_correlation_invalid:
        "Internal child-mission handoff correlation mismatch.",
    history_page_capacity: "Internal conversation history page capacity guard.",
    history_projection_conflict:
        "Internal mission history projection sequence conflict.",
    history_receipt_invalid:
        "Internal history read receipt validation failure.",
    initial_fixture_already_active:
        "Qualification initial-fixture setup guard; never model-facing.",
    initial_fixture_already_loaded:
        "Qualification initial-fixture setup guard; never model-facing.",
    initial_fixture_identity_conflict:
        "Qualification initial-fixture setup guard; never model-facing.",
    initial_fixture_not_authorized:
        "Qualification initial-fixture setup authorization guard.",
    initial_fixture_read_unavailable:
        "Qualification initial-fixture setup read failure.",
    instruction_correlation_invalid:
        "Internal sourceMessageId correlation check in persistOperationRequest.",
    instruction_receipt_unavailable:
        "Internal forwarded-request receipt missing.",
    invalid_completion:
        "Internal completion payload validation failure before publication.",
    invalid_delivery_target:
        "Internal message delivery target validation in conversations/missions.",
    invalid_model_configuration:
        "Admin/UI model configuration validation in modelConfiguration.",
    invalid_model_output_limit:
        "Internal provider/model output limit configuration invariant.",
    invalid_model_request: "Internal Pi model request construction invariant.",
    invalid_operation_cause:
        "Internal caller-supplied operation cause validation.",
    invalid_reason: "Admin/UI run-recovery reason validation in runRecovery.",
    invalid_request_key: "Internal idempotency request key validation.",
    invalid_task_key: "Internal invocation task key validation.",
    invalid_wait_reference:
        "Internal waiting-outcome reference validation in operations.",
    invocation_identity_conflict:
        "Internal invocation idempotency key conflict.",
    invocation_input_invalid: "Internal invocation input validation.",
    invocation_input_requires_fragment:
        "Internal journal fragmentation invariant for invocation input.",
    invocation_pending:
        "Internal invocation lifecycle guard while another invocation is pending.",
    invocation_receipt_invalid: "Internal invocation receipt validation.",
    invocation_result_conflict:
        "Internal invocation result immutability conflict.",
    invocation_result_invalid:
        "Internal invocation result schema/state validation.",
    invocation_result_not_prepared:
        "Internal invocation result not yet prepared for adoption/publication.",
    invocation_unavailable: "Internal invocation record lookup missing.",
    journal_event_unavailable:
        "Internal execution journal event record missing.",
    journal_payload_backfill_required:
        "Internal execution journal payload backfill invariant.",
    journal_payload_conflict:
        "Internal execution journal payload immutability conflict.",
    journal_payload_invalid: "Internal execution journal payload validation.",
    journal_payload_requires_pagination:
        "Internal execution journal payload pagination invariant.",
    journal_payload_unavailable:
        "Internal execution journal payload lookup missing.",
    journal_request_unavailable:
        "Internal execution journal operation-request lookup missing.",
    message_capacity:
        "Analyst message size/capacity guard at conversation ingress.",
    message_identity_conflict:
        "Analyst message idempotency conflict at conversation ingress.",
    message_not_queued: "Internal conversation queue state invariant.",
    missing_authorized_route:
        "Internal provider routing configuration missing in piMission.",
    mission_context_changed:
        "Internal response-control context-staleness signal.",
    mission_contract_invalid:
        "Internal mission record/scope contract invariant violation.",
    mission_history_invalid: "Internal mission history integrity failure.",
    mission_history_unavailable:
        "Internal mission history record lookup missing.",
    mission_identity_conflict: "Internal mission idempotency key conflict.",
    mission_not_eligible:
        "Admin/UI run-recovery mission eligibility check in runRecovery.",
    mission_scope_invalid: "Internal mission creation scope validation.",
    mission_state_invalid:
        "Internal mission state machine invariant violation.",
    mission_unavailable: "Internal mission record lookup missing.",
    model_catalog_capacity:
        "Admin/UI model catalog size guard in modelConfiguration.",
    model_configuration_conflict:
        "Admin/UI model configuration concurrency conflict.",
    model_effort_unavailable:
        "Admin/UI model reasoning-effort capability check.",
    model_initialization_capacity:
        "Admin/UI model initialization bound in modelConfiguration.",
    model_input_profile_unavailable:
        "Internal model input profile lookup missing in modelInput.",
    model_not_compatible:
        "Admin/UI model compatibility check in modelConfiguration.",
    model_preparation_pending:
        "Admin/UI model preparation guard in modelConfiguration.",
    model_profile_conflict: "Admin/UI model profile identity conflict.",
    model_profile_version_conflict: "Admin/UI model profile version conflict.",
    model_tool_schema_invalid:
        "Internal tool schema compilation invariant in modelInput.",
    model_unavailable: "Admin/UI model lookup missing in modelConfiguration.",
    native_control_capacity: "Internal Pi native control queue capacity guard.",
    native_control_unavailable: "Internal Pi native control record missing.",
    native_conversation_required:
        "Internal Pi native conversation scope guard.",
    native_input_capacity: "Internal Pi native input size bound in journal.",
    native_input_changed:
        "Internal Pi native input drift check in invocationLifecycle.",
    native_input_unavailable: "Internal Pi native input record missing.",
    native_input_unprepared: "Internal Pi native input not yet prepared.",
    native_observation_gap: "Internal Pi native observation sequence gap.",
    native_observation_invalid:
        "Internal Pi native observation integrity failure.",
    native_observation_unavailable:
        "Internal Pi native observation lookup missing.",
    native_preparation_stalled: "Internal Pi native preparation stall signal.",
    native_settlement_incomplete:
        "Internal Pi native settlement precondition check in conversations.",
    native_state_unavailable: "Internal Pi native session state missing.",
    native_tool_arguments_unavailable:
        "Internal Pi native tool-call arguments missing.",
    node_action_deadline:
        "Internal Node action deadline signal in invokeAgentModel.",
    not_authenticated:
        "Public query/mutation authentication guard in review-read authorization.",
    one_shot_not_authorized:
        "Internal one-shot invocation authorization guard.",
    operation_definition_conflict:
        "Internal duplicate operation definition registration error.",
    operation_not_dispatched:
        "Internal operation dispatch state machine invariant.",
    operation_result_conflict:
        "Internal operation effect/result immutability conflict.",
    operation_result_unavailable: "Internal operation result lookup missing.",
    operation_unavailable: "Internal operation-request record lookup missing.",
    pending_operations:
        "Internal Pi mission guard while operations are still pending.",
    pi_commit_capacity: "Internal Pi durable log commit capacity bound.",
    pi_commit_conflict: "Internal Pi durable log commit conflict.",
    pi_commit_invalid: "Internal Pi durable log commit validation.",
    pi_id_exhausted: "Internal Pi durable entry ID space bound.",
    pi_log_sequence_conflict: "Internal Pi durable log sequence conflict.",
    pi_previous_unsettled: "Internal Pi previous invocation not yet settled.",
    pi_rebind_invalid: "Internal Pi lease rebind invariant.",
    pi_request_task_unavailable: "Internal Pi request-task lookup missing.",
    pi_slice_complete: "Internal Pi slice-boundary control-flow signal.",
    pi_storage_capacity: "Internal Pi storage capacity bound.",
    pi_task_mission_conflict: "Internal Pi task-to-mission ownership mismatch.",
    pi_terminal_dispatch_forbidden:
        "Internal Pi dispatch guard on terminal mission.",
    pi_wake_count_invalid: "Internal Pi wake-count invariant.",
    pi_writer_busy: "Internal Pi writer lease contention signal.",
    pi_writer_invalid: "Internal Pi writer lease identity validation.",
    preparation_budget_conversion_required:
        "Internal qualification usage budget conversion guard.",
    preparation_not_eligible:
        "Admin/UI run-recovery preparation eligibility check in runRecovery.",
    price_approval_required:
        "Admin/UI model price approval missing in modelConfiguration.",
    progress_contract_invalid:
        "Internal operation progress-delta contract violation.",
    provider_receipt_required:
        "Internal invocation settlement guard requiring provider receipt.",
    provider_unavailable:
        "Admin/UI model offer availability guard in modelConfigurationActions.",
    public_context_allowance_unavailable:
        "Internal public-context allowance reservation lookup missing.",
    publication_conflict: "Internal publication immutability/version conflict.",
    publication_context_unavailable: "Internal publication context missing.",
    publication_hold_required: "Internal publication-hold operator invariant.",
    publication_recovery_capacity: "Internal publication-recovery batch bound.",
    publication_workers_active:
        "Internal operator guard while publication workers are active.",
    qualification_attempt_invalid:
        "Internal qualification provider-attempt invariant.",
    qualification_input_version_unavailable:
        "Internal Sources qualification input version lookup missing.",
    qualification_outcome_unresolved:
        "Internal qualification usage settlement invariant.",
    qualification_structured_capacity_not_authorized:
        "Internal structured-output capacity guard in providerCalls.",
    repetition_stop: "Internal Pi repetition-stop control-flow signal.",
    research_already_started:
        "Research launch guard when framing/research has already started.",
    research_control_not_supported:
        "Internal research-control action unsupported on run/mission.",
    response_capacity: "Internal model response storage capacity bound.",
    response_control_policy_invalid:
        "Admin/UI response-control policy validation.",
    response_retention_failed:
        "Internal model response retention failure in modelTransport.",
    retained_response_invalid:
        "Internal retained provider response integrity failure.",
    retained_response_not_reusable:
        "Internal retained response reuse guard in missions.",
    retained_text_conflict: "Internal retained-text immutability conflict.",
    retained_text_manifest_capacity:
        "Internal retained-text manifest size bound.",
    retained_text_range: "Internal retained-text fragment range invariant.",
    retained_text_sequence:
        "Internal retained-text fragment sequence invariant.",
    retrieval_batch_limit:
        "Internal source-retrieval batch limit in sourceRetrieval.",
    retrieval_identity_conflict:
        "Internal source-retrieval identity conflict in sourceRetrieval.",
    retrieval_index_incomplete:
        "Internal source-retrieval index state in sourceRetrieval.",
    retrieval_read_limit:
        "Internal source-retrieval read limit in sourceRetrievalActions.",
    run_not_eligible: "Admin/UI run-recovery eligibility check in runRecovery.",
    run_unavailable: "Internal research-run record lookup missing.",
    sec_annex_not_authorized:
        "Internal SEC annex access guard in secFilingIndex.",
    sec_index_fill_invalid:
        "Internal SEC filing index fill validation in secFilingIndex.",
    sec_retry_not_admitted:
        "Internal SEC retry admission guard in sourcePreparationAuthority.",
    simulation_not_authorized: "Internal test/simulation authorization guard.",
    simulation_not_configured: "Internal simulation configuration missing.",
    simulation_redispatch_forbidden: "Internal simulation redispatch guard.",
    skill_package_mismatch: "Internal skill package binding integrity check.",
    source_decision_invalid:
        "Analyst source-review decision validation in sourcePreparationAuthority.",
    source_outside_preparation:
        "Internal source-to-preparation ownership guard.",
    sources_capacity_exhausted:
        "Analyst approval availability guard when Sources continuation capacity is exhausted.",
    sources_configuration_unavailable:
        "Internal Sources workflow configuration missing at launch.",
    sources_context_invalid: "Internal Source preparation context invariant.",
    sources_mission_incomplete:
        "Internal Source preparation completion readiness invariant.",
    sources_need_capacity: "Internal Sources need list capacity bound.",
    sources_replay_not_authorized:
        "Internal qualification source-replay authorization guard.",
    sources_replay_target_unavailable:
        "Internal qualification source-replay target missing.",
    sources_settlement_requested:
        "Research-control guard when Sources settlement has already been requested.",
    sources_time_limit_decision:
        "Internal Sources time-limit control decision.",
    stale_invocation: "Internal invocation generation/staleness guard.",
    structured_output_policy_unsupported:
        "Internal structured-output policy guard in providerCalls.",
    structured_output_whitespace:
        "Internal structured-output whitespace transport check.",
    summary_threshold_too_high:
        "Admin/UI history summarization threshold above the available compaction reserve in modelConfiguration.",
    turn_already_claimed:
        "Internal conversation turn claim concurrency conflict.",
    unauthorized: "Public workbench mutation authorization guard.",
    unsupported_native_tool_choice:
        "Internal Pi native tool-choice capability guard.",
    visible_output_invalid_unicode:
        "Internal model output unicode validation in modelTransport.",
    wait_reference_unavailable:
        "Internal waiting-operation reference missing in operations.",
    workbench_not_available:
        "Internal workbench authority catalog availability guard.",
} as const satisfies Record<string, string>;

export type InternalExecutionCode = keyof typeof INTERNAL_EXECUTION_CODES;
