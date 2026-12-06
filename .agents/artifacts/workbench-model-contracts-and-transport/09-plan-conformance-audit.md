---
type: independent-review
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "6283aaa9f73c8629def1bafc168bc9634e49e97e"
status: request-changes
---

# Plan-conformance audit of the corrected implementation

Historical checkpoint, superseded on 2026-12-06: the user requested a return to the approved four-phase scope. Removed proof/replay and relay-hardening mechanisms, previous source fingerprints, test counts and review verdicts describe the saved pre-pruning candidate, not the current implementation. The saved candidate is preserved on `backup/workbench-v21-pre-pruning-20261206` at `d7b711914b0daf45c506ffdb6a25f4b83c858929`. See [the scope reconciliation](11-approved-scope-reconciliation.md) for the current result.


**Verdict: REQUEST CHANGES. Architecture: BLOCK for accepting the complete correction bundle as conforming to the approved plan.** The audit confirms that some review corrections introduced additional compatibility, recovery and operator policies. Passing tests establish those policies' behavior, not their authorization.

## Authority and frozen scope

The user requested a full audit after identifying a proposed output-cap reversal. Scout first mapped the complete working diff and untracked files against the original approved design and four-phase outline. The comparison used their contents at commit `6283aaa9f73c8629def1bafc168bc9634e49e97e`, before assistant status annotations. The approved design SHA-256 was `51fe6d84ef0c659bdc796a3cd7ae1547db453d05a2ddb244fffc12800b4d761c`; the outline SHA-256 was `f52b657de215933946b6e946c98f28476f09001a7ca38b9a3aa4e90b1c759805`. The current [design](04-tdd-model-contracts-and-transport.md) and [outline](05-structure-outline-model-contracts-and-transport.md) retain those requirements. Added review notes and reports do not authorize new requirements.

The frozen candidate contained 95 changed/untracked files. Its path-to-hash manifest fingerprint was `1a778d6329a376408386a935917fa20d57ebe4bd061cff21a4c75343daf34f06`. Scout and all eight specialist lanes checked that all 95 hashes and the inventory remained unchanged. No reviewer edited source. Local-only frozen copies, hashes and execution logs are retained under `/tmp/workbench-plan-drift-g7zo_kl9` and the log paths below; they are not portable acceptance attachments. This audit report is new output outside that frozen candidate.

## Confirmed deviations

### High, blocking: an absent new marker refuses clean historical work

The approved Phase 1 filters protected model-facing history while preserving historical execution. The new `filtered_history_v1` marker additionally becomes an authority condition for every fresh Pi non-read effect, scheduled start/successor and coherence review. Missing the marker alone can refuse valid pre-upgrade work. The operation and coherence regressions demonstrate this by removing only the marker from otherwise valid fixtures; the coherence fixture reads `consult_run_state`, not protected mission history.

An actually unsafe origin needs containment before external I/O, including scheduled jobs that can start before Pi replay. That does not establish a reason to reject a demonstrably clean origin. The correction must preserve that distinction at the existing effect and review owners, or separately authorize a broader migration policy. Owners: [operations](../../../convex/execution/operations.ts), [response control](../../../convex/responseControl.ts), [origin regression](../../../src/__tests__/convex/execution/native-operation-history-policy.test.ts), [coherence regression](../../../src/__tests__/convex/execution/response-control.test.ts). Reported by correctness, architecture, API, security, test quality and performance.

### Medium, blocking: safe consultation results lose readable history references

The planned filter excludes `invocation_request_recorded` and must close indirect copies of protected content. The current visibility predicate suppresses every mission-history consultation observation/completion/reuse, including fresh safe results. The old shared-recovery test required a successful consultation to remain readable without granting restoration credit. The new test instead asserts a null reference and moves the credit check to `consult_run_state`.

Rejecting an unsafe or unverifiable retained outcome is justified; removing the safe event class is additional behavior. The corrective direction is to validate the actual retained result and lineage while preserving safe references. Owners: [history](../../../convex/execution/history.ts), [shared recovery test](../../../src/__tests__/convex/execution/shared-recovery.test.ts). Correctness and test quality block acceptance; architecture and API identify the compatibility choice. Security supports result-specific validation.

### High, blocking product decision: permanent recovery failure and new-dossier-only guidance

The implementation makes `history_recovery_required` immediately permanent, refuses queue Resume, removes Resume from the analyst UI and directs the analyst to start a new dossier. Opaque output downstream of protected history must not be replayed merely to retain an affordance. Permanently retiring the affected conversation is a separate continuation policy not established by the approved plan. Missing proof can currently trigger it even for a benign old consultation.

The server and UI must agree on a truthful available recovery action, preserve recorded work and avoid inventing a migration policy. Owners: [Pi control](../../../convex/execution/piControl.ts), [queue Resume](../../../convex/execution/conversations.ts), [workspace](../../../src/components/workspace/start/connected-start-workspace.tsx), [presentation](../../../src/lib/presentation/workbench.ts). Architecture and test quality rate this high and blocking. API, security and correctness identify the same product/compatibility decision. Style found no separate presentation-ownership violation; that does not approve the workflow change.

### Medium: qualification operating contracts changed beyond the narrow relay phase

Durable request/refusal accounting, live call-and-mission ownership and a framing-save witness address concrete reservation and false-qualification defects. Additional changes require separate justification:

- The standalone relay entry point still starts a server, but its old release-file command no longer releases a hold and it exposes no in-process release method to that external operator. Both maintained in-process launchers migrated; the standalone path did not.
- Campaign authorization/execution rejects action orders accepted by the historical parser. Some rejected orders cannot demonstrate their declared concurrent edit, so preflight can prevent misleading evidence before spending. Architecture and test quality nevertheless classify the executable-manifest restriction as an extension beyond Phase 3; correctness considers its corrective rationale defensible. This disagreement remains visible.
- The new predecessor-settlement wait also applies to deterministic `stop_before_generation`, whose publication gate does not share the transport-control dependency that justified the concurrent-edit guard. It can delay the intended Stop without a cited regression establishing the broader requirement.
- Exact `JSON.stringify` equality rejects otherwise valid JSON whitespace and lexical forms. Rejecting duplicate members or route/billing overrides has a distinct rationale; byte-canonical encoding is a broader requirement.
- Private evidence is necessary because captures include reasoning and fixture credentials. Requiring every pre-existing root and artifact to meet the new owner/mode/link policy also changes accepted historical operator directories. Security distinguishes the confidentiality requirement from the selected destination/migration policy.

Owners: [relay](../../../scripts/evaluations/workbench-browser/relay.mjs), [scenario runner](../../../scripts/evaluations/workbench-browser/scenarios.ts), [campaign policy](../../../convex/qualificationCampaignPolicy.ts), [private evidence](../../../scripts/evaluations/workbench-browser/evidence-files.ts). API identifies the standalone command regression; performance identifies the broader Stop wait; all relevant lanes preserve the necessary evidence and accounting fixes.

### Documentation: the withdrawn routing choice remains in current references

TECH and parts of the correction ledger still describe an open choice between systematic caps and refusing omission. The user reaffirmed the approved ordinary verified unpinned omission. Replace stale decision wording with that direction and retain provider-lifetime assurance as a distinct uncertainty. Do not rewrite the plan to make unapproved restrictions appear authorized. Owners: [TECH](../../../context/TECH.md), [correction record](08-corrections-and-review-iterations.md). Style rates reconciliation medium and blocking completion of documentation; correctness rates the text low.

## Conforming work and necessary corrections to preserve

- Phase 1 canonical thinking, reasoning-free observable history, protected history reads, immutable audit access and byte accounting follow the plan. Projection before Pi reconstructs its working context, copied-result validation and fencing opaque descendants of actual redaction close genuine bypasses. New policy markers can support those checks, but do not alone authorize a blanket upgrade policy.
- Phases 2 and 3 preserve ordinary verified unpinned wire omission, route-snapshot accounting, reasoning-aware sampling, explicit/pinned/unverified caps and structured one-shot ceilings. Preserving a real SDK context reduction corrects the reproduced one-token omission. QA notes that it refines the literal omission predicate; correctness, test quality and performance consider it necessary to preserve native context safety. No systematic cap reversal exists in the frozen code.
- Shared request policy and reservation arithmetic localize the existing rule without changing its intended behavior. The last extraction has focused current-revision validation. All 4,447 baseline profile measurements retain their exact values and SDK versions.
- Phase 3 durable intent, correlated refusal, unsent-refund and evidence-ID corrections preserve before-I/O admission and cumulative accounting after failure/restart. They must survive any operator compatibility correction.
- Phase 4 selects v21, retains v20 and earlier supported definitions, carries one frozen operation admission outside rendered domain bytes, and separates idle framing from post-Start guidance. No separate v21 projection drift was identified.

The saved endpoint maximum's validity across future OpenRouter routing changes remains an uncertainty in the approved accounting design. The architecture review separately approves phase serializer/relay conformance and blocks claiming an enforced paid lifetime maximum. No actual Workbench overrun or changed endpoint was observed. The issue is not a reason to replace the approved wire behavior silently.

## Independent lane results

The original user-confirmed eight angles were retained after scout exploration. Correctness covers plan compliance; architecture covers changed authority/recovery boundaries; API covers historical and operator compatibility; security covers privacy containment; test review covers invented requirements and weakened old assertions; performance covers resource semantics; style/docs covers reference authority; QA checks the frozen executable behavior. Installed fixed native specialist profiles were retained for those risks.

| Lane | Result and scope | Executed evidence and limits |
| --- | --- | --- |
| Correctness/spec | REQUEST CHANGES: clean legacy gates, safe history references, recovery policy and stale routing text. | Source audit, frozen hashes, diff check; no behavioral test. |
| Architecture | BLOCK: blanket migration authority and permanent recovery; qualification operating contract is separately scoped. | Source/fixture audit and frozen hashes; no behavioral test. |
| API/compatibility | Changes needed: safe old work, old read references, recovery and standalone relay release. | Source and frozen hashes; no browser/provider test. |
| Security | Necessary privacy fixes retained; blanket quarantine and permanent retirement are separate choices. | Source/fixture audit and frozen hashes; no provider call. |
| Test quality | REQUEST CHANGES: assertions encode new compatibility/recovery/history/campaign policies. | Source/fixture audit, frozen hashes and supplied logs; no new test execution. |
| Performance | No new numerical resource ceiling found; extra legacy/Stop prerequisites and stale documentation identified. | Source, profile artifact and frozen-hash comparison; no production benchmark. |
| Style/docs | COMMENT: current-reference and ledger reconciliation required; no separate style drift. | Documentation/source audit and frozen hashes; no executable check. |
| Runtime/CLI | COMMENT: tested behavior passes, authorization not established by tests. | Independently executed 6 native-policy tests, 57 real-loopback relay tests and frontend/backend typecheck, all exit zero without retries. |

## Validation and disposition

Parent execution on the frozen revision passed 56 focused Vitest tests across native policy, calibration, real worker compaction and two-turn delivery, plus 57 relay tests. Independent QA passed 63 tests and typecheck on the same 95-file fingerprint. Its local-only logs are under `/tmp/workbench-independent-qa-plan-G3LFkWa5`. The earlier 4,270-test aggregate and production build predate the final three-file extraction and are not asserted as a full aggregate on this frozen revision. No paid inference, authenticated metadata refresh, browser qualification, commit, push or deployment occurred in this audit. The existing local watcher/backend were preserved.

Do not accept the current bundle as wholly plan-conformant. Correct the demonstrated compatibility drift while retaining actual privacy and accounting protections. Treat any remaining migration, recovery or operator policy as an explicit scope decision rather than an implied consequence of green tests. Every retained or disputed extension must keep its causal justification and reviewer disagreement visible.
