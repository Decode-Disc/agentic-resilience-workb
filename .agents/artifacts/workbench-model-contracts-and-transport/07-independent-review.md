---
type: independent-review
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "6283aaa9f73c8629def1bafc168bc9634e49e97e"
status: request-changes
---

# Independent review: model contracts and transport

Historical checkpoint, superseded on 2026-12-06: the user requested a return to the approved four-phase scope. Removed proof/replay and relay-hardening mechanisms, previous source fingerprints, test counts and review verdicts describe the saved pre-pruning candidate, not the current implementation. The saved candidate is preserved on `backup/workbench-v21-pre-pruning-20261206` at `d7b711914b0daf45c506ffdb6a25f4b83c858929`. See [the scope reconciliation](11-approved-scope-reconciliation.md) for the current result.


**Verdict: REQUEST CHANGES. Architectural status: BLOCK.** This subsequent independent review supersedes the acceptance conclusion in the earlier implementation record; the earlier executed test results remain historical evidence. No implementation remedy was applied during this review.

## Scope and selection

The user confirmed all eight review angles. Each reviewer started in a fresh context against the uncommitted diff from `6283aaa9f73c8629def1bafc168bc9634e49e97e`, including new tests and snapshots. All 64 reviewed files remained byte-identical through the review. The implementation source fingerprint was `8c2c1e7bdc54eb279ea14e9159f6a3c267e6948f30227870193ad3de3488b336`. This report is new review output, outside that frozen baseline. No production source, test, configuration, dependency, deployment or backend data was modified.

| User-confirmed angle | Installed native reviewer and fixed profile | Trigger and result |
| --- | --- | --- |
| Correctness and spec | `code-reviewer`, gpt-6.2-sol, xhigh | Durable replay, output policy and v21 contracts; REQUEST CHANGES: reduced caps, old Pi results, unusable references and residual post-Start instructions. |
| Security | `security-reviewer`, gpt-6.2-sol, max | Private history and external dispatch; REQUEST CHANGES: old Pi replay is blocking; conditional relay options and evidence permissions are nonblocking. |
| Architecture | `architect`, gpt-6.2-sol, max | Frozen admission and shared policy boundaries; BLOCK: old Pi replay and the unenforced lifetime of a paid uncapped envelope. |
| Interface and compatibility | `api-reviewer`, gpt-6.2-sol, high | Persisted descriptors, history references and old bindings; REQUEST CHANGES: old Pi replay and advertised unreadable references. |
| Performance | `performance-reviewer`, gpt-6.2-sol, xhigh | Bounded scans, large reasoning payloads and calibration; REQUEST CHANGES: native context-reduced cap removal. Other resource observations are unmeasured, nonblocking. |
| Test adequacy and quality | `test-reviewer`, gpt-6.2-sol, high | Extensive new tests, recovery, numerical and rollback rules; REQUEST CHANGES: missing legacy-Pi and verified-context regressions, plus missing cross-turn thinking coverage. |
| Runtime and CLI | `qa-tester`, gpt-6.1-terra, xhigh | Real serializer, relay HTTP and worker behavior; REQUEST CHANGES: context-cap removal reproduced with installed SDK and production transformer. |
| Style and docs | `style-reviewer`, gpt-6-luna, high | Changed technical reference and conventions; REQUEST CHANGES: current TECH paragraph still identifies v20 as the default. |

No selected lane failed. All eight returned a complete report. Static lanes inspected source and installed dependencies without executing behavioral tests. The style lane also ran a read-only focused formatting check; relevant lanes ran `git diff --check`. QA owns the new runtime evidence below. No lane performed live provider qualification, paid inference, a dependency advisory audit or deployment data inspection.

## Summary

After deduplicating only identical defects, the synthesis contains **0 CRITICAL, 4 HIGH, 12 MEDIUM and 1 LOW** findings. Seven findings block acceptance: all four HIGH findings, unusable history references, the incomplete phase-scoped instructions and the stale current technical reference. The last item blocks completion of the documentation update. Six medium test gaps were reported as nonblocking; two independent history-test assertions are counted separately.

Severity and blocking disagreements are retained below. Security rated the legacy replay finding MEDIUM, while correctness, architecture, API and test review rated it HIGH; every reporting lane blocks it. Architecture considers unusable references nonblocking, whereas correctness and API explicitly block that contract. Style rates the stale default MEDIUM and blocks documentation completion; architecture rates it LOW and nonblocking. The endpoint snapshot guarantee is an architectural blocker for paid uncapped use, not a reproduced provider overrun; security treats it as an approved-design uncertainty.

## Blocking findings

### HIGH: verified requests remove the SDK's context-reduced cap

**Reported by:** correctness, performance, test quality and QA. **Evidence:** runtime reproduced at the installed SDK-to-production transformer boundary. **Disposition:** open, blocking.

`convex/integrations/modelInput.ts:184` removes both output-cap fields whenever the route is verified and unpinned and the original caller provided no explicit cap. `convex/integrations/piMission.ts:1395` supplies only that original option. Pi can independently reduce the serialized cap to fit the actual transcript. The runtime probe observed an SDK cap of **1**, an absent prepared wire cap, and a **12,000-token** reservation. This contradicts preservation of native context reductions in `context/TECH.md:220`; the omission predicate in the approved outline is incomplete for this case. Provider rejection, truncation or overspending was not reproduced.

Restore the invariant at the shared native payload policy: distinguish an ordinary default from a real context reduction, retain the smaller enforced cap, and journal/reserve the same effective value. Verify a normal verified turn and a context-constrained verified turn, including receipt state before I/O. Existing tests cover verified omission and explicit compaction separately, while the normal near-context fixture is unverified (`src/__tests__/convex/execution/pi-native-transport-compaction-capacity.test.ts:288`, `:365`).

### HIGH: an already committed legacy Pi history result bypasses visibility checks

**Reported by:** correctness, security, architecture, API and test quality. Security rates it MEDIUM; all reporting lanes block acceptance. **Evidence:** static trace through baseline behavior, current source and installed Pi. **Disposition:** open.

The new guard at `convex/execution/operations.ts:873` protects a cached Convex operation when claimed. An old `consult_mission_state` result may already have been committed as native tool text. `convex/integrations/piStorage.ts:214` replays those writes verbatim; `convex/integrations/piMission.ts:1162` and `:1335` forward the reconstructed transcript without another claim. Installed Pi Durable stores the tool message in `dist/harness/tool.js:1118` and includes tool-result text in `dist/harness/compaction.js:359`. A retained private request can therefore re-enter generation or compaction. Whether any deployed session contains such a result is unknown.

Have the history owner determine a model-facing disposition before retained consultation results enter either path. Preserve immutable audit bytes, valid native ordering and same-model assistant thinking. A migration that rewrites stored commits is not required: projection or a typed recovery disposition can preserve audit storage. Verify a real reopen with a pre-upgrade private tool result, a visible result and unchanged authorized audit access. Current new regressions stop at redispatching the operation row (`src/__tests__/convex/execution/journal.test.ts:1517`).

### HIGH: paid uncapped reservations lack an enforced lifetime bound

**Reported by:** architecture; explicitly blocking paid uncapped use and the architectural verdict. **Evidence:** a code-derived missing guarantee, not an observed route change or charge overrun. **Disposition:** open design prerequisite; security records the same boundary as an approved-design uncertainty.

`convex/modelConfigurationActions.ts:260` verifies endpoints once and freezes a numeric maximum. `convex/integrations/modelRouting.ts:144` leaves routing unpinned; `convex/integrations/modelInput.ts:184` removes wire bounds indefinitely. Receipts and relay reserve against the saved maximum (`convex/execution/providerCallReceipts.ts:745`, `scripts/evaluations/workbench-browser/relay.mjs:75`), while `convex/qualificationUsage.ts:110` records an overrun after charge. If eligible membership or capacity changes, the inspected contract does not enforce the earlier envelope for every request.

This implements the approved serialization design and exposes a missing prerequisite in its accounting guarantee. Establish provider evidence or a conservative enforceable bound valid for every eligible endpoint for the grant's lifetime, or explicitly settle an activation constraint. The existing capped branch is a viable interim option with the endpoint-filtering tradeoff that motivated this work. No remedy or expansion of existing grants was authorized by this review.

### HIGH: thinking replay across completed Workbench turns is unguarded

**Reported by:** test quality. **Evidence:** source-derived missing regression, not a reproduced implementation failure. **Disposition:** open, explicitly merge blocking.

`src/__tests__/convex/execution/pi-thinking-replay.test.ts:16` uses the saved-material inspection fixture. Its continuation and acknowledgement-loss cases prove replay within one mission, not after final turn adoption and a later analyst message. Dropping thinking at either conversation boundary could pass the new tests despite the contract in `04-tdd-model-contracts-and-transport.md:54`.

Extend a real two-turn Workbench test, such as the surviving interface at `src/__tests__/convex/execution/native-delivery-replay.test.ts:612`. Put signed thinking on the first final response, then assert exact same-identity `reasoning_details` in the second provider request and absence from the published first response.

### MEDIUM: current context offers references that its history reader rejects

**Reported by:** correctness, API and architecture. Correctness and API explicitly block; architecture considers it nonblocking. **Evidence:** static, deterministic producer/reader contradiction. **Disposition:** open, blocking in synthesis.

`convex/execution/context.ts:96` obtains `historyReference` from the completed/observed lookup in `convex/execution/journal.ts:139`. `convex/execution/history.ts:88` rejects all such events for `consult_mission_state`, including a fresh sanitized result. Following a reference supplied by the application therefore returns `history_reference_unavailable`. The prior positive case was switched to `consult_run_state` at `src/__tests__/convex/execution/shared-recovery.test.ts:196`.

The history owner must issue only references with a valid model-readable disposition. Keeping consultation results opaque and omitting their audit-only references is one option; retaining a proven-safe projection is another. Preserve positive coverage for a current safe reference and negative coverage for legacy private content. Provide an actionable recovery diagnostic for unavailable historical references.

### MEDIUM: framing retains instructions for post-Start-only facts

**Reported by:** correctness, explicitly blocking the v21 contract. **Evidence:** actual framing snapshot and static source. **Disposition:** open.

`convex/domain/workbenchAgent.ts:334` and `:340` still tell idle framing to use retained Sources outcomes, preparation allowance and stop/handoff facts. The actual framing snapshot retains these instructions at `src/__tests__/convex/execution/__snapshots__/workbench-v21-rendered-contract.test.ts.snap:78`; v21 only relocates three named clauses at `workbenchAgent.ts:1412`. The new test at `workbench-v21-rendered-contract.test.ts:77` checks those three phrases and snapshots the remaining mismatch.

Move the strictly post-Start clauses into the launched method while keeping the cross-phase status/summary, Start, attribution and documentary search/read rules. Do not move entire mixed-purpose paragraphs without preserving the cross-phase parts. Assert absence of the post-Start-only dependencies in framing and preservation after Start.

### MEDIUM: the current technical reference still declares v20 as default

**Reported by:** style/docs and architecture. Style rates it MEDIUM and blocks documentation completion; architecture rates it LOW and nonblocking. **Evidence:** static current-reference contradiction. **Disposition:** open.

`context/TECH.md:64` says new conversations pin version 20 and lists v20 as the current default. `convex/execution/agentCatalog.ts:61` selects v21 and retains v20 at `:196`. Correct this current-contract owner in place to identify v21 as current and v20 as retained. This is separate from preservation of historical design evidence.

## Nonblocking findings

### MEDIUM: route and reservation derivation has two owners

**Reported by:** architecture. **Evidence:** code-derived maintenance risk; no present mismatch on valid prepared routes. **Disposition:** open, nonblocking.

`scripts/evaluations/workbench-browser/relay.mjs:21` separately derives reasoning, temperature, cap spelling, omission and reservation rules already owned by `convex/integrations/modelRouting.ts:143`, `convex/integrations/modelInput.ts:184` and `convex/qualificationUsage.ts:17`. A rule change requires coordinated changes. Consider sharing the pure derivation when resolving the accounting boundary, retaining inbound validation and aggregate-grant enforcement in the relay; assess deployment compatibility rather than introducing a speculative wrapper.

### MEDIUM: hidden-event scan boundedness is not falsified

**Reported by:** test quality. **Evidence:** source-derived missing assertion; no mutation executed in this lane. **Disposition:** open, nonblocking.

`src/__tests__/convex/execution/journal.test.ts:1379` asserts eventual visible output and fewer than ten pages. Removing the hidden-path page-limit break at `convex/execution/history.ts:944` could still satisfy the test. Require a continuation and no visible tail on the first bounded page, then find the tail after continuation.

### MEDIUM: the durable refusal event is not independently asserted

**Reported by:** test quality. **Evidence:** source-derived missing persistence assertion. **Disposition:** open, nonblocking.

The recovery test at `src/__tests__/convex/execution/journal.test.ts:1541` checks completed request state and the queue but not the single `operation_adoption_failed` journal event from `convex/execution/operations.ts:825`. Omitting that event could pass. Assert exactly one persisted refusal event after a repeated dispatch.

### MEDIUM: prepared-wording hashes are checked outside real adoption

**Reported by:** test quality. **Evidence:** source-derived missing consuming-path assertion. **Disposition:** open, nonblocking.

The fetch fixture at `src/__tests__/convex/execution/workbench-v21-rendered-contract.test.ts:403` manually invokes wording and facts producers and compares them. Later assertions at `:534` do not verify the adopted turn's `responseControl.factsRevisionHash`, so dropping the assignment in `convex/responseControlCore.ts:449` could pass. Assert the persisted hash against the exact-wording projection and retained review disposition for oversized wording.

### MEDIUM: the new profile rollout case starts already calibrated

**Reported by:** test quality. **Evidence:** source-derived narrower-than-claimed rollout coverage. **Disposition:** open, nonblocking.

`src/__tests__/convex/execution/profile-recovery.test.ts:420` starts the default v5 test binding, installs v2 profiles via `src/__tests__/setup/model-configuration.ts:86`, then patches the active mission's revision at `profile-recovery.test.ts:515`. The lookup and pagination checks are real, and older stale-profile tests remain useful, but the new current-v21 plus retained-historical rollout combination is not exercised from missing calibration. Establish absent relevant profiles first, refresh, then admit a current turn and a genuinely historically bound conversation without replacing its pin.

### MEDIUM: the relay test observes reservation only after upstream completion

**Reported by:** test quality. **Evidence:** source-derived ordering assertion gap. **Disposition:** open, nonblocking.

`src/__tests__/config/workbench-relay.test.mjs:1135` reads the dispatch ledger after the HTTP response. Moving durable reservation after fetch could still pass; the underfunded test proves no upstream call but not an empty dispatch ledger. Read the matching reservation from the injected provider on entry and assert the refusal's ledger stays empty (`:1166`). The inspected production reservation is currently before fetch.

### MEDIUM: turn-capacity tests do not discriminate admission schemas

**Reported by:** test quality. **Evidence:** source-derived missing boundary case. **Disposition:** open, nonblocking.

The standard-sized v21 worker case at `src/__tests__/convex/execution/workbench-v21-rendered-contract.test.ts:366` verifies wire tools but cannot detect `startTurn` or `appendQueuedToTurn` using the smaller wrong schema at `convex/execution/conversations.ts:639` and `:816`. Add a post-Start queued message between the two measured schema capacities and assert admission/refusal plus consistent queue and active-turn state.

### MEDIUM: relay forwards unvalidated provider options

**Reported by:** security. **Evidence:** source-confirmed admission/forwarding, conditional upstream effect. **Disposition:** open, nonblocking, pre-existing behavior with newly uncapped consequences.

`scripts/evaluations/workbench-browser/relay.mjs:45` checks selected fields and forwards the original body at `:631`. Recognized options such as `models`, `plugins` or nested reasoning budgets can remain outside validation. The normal server-side Pi caller, fixture credential, live mode and frozen fingerprints reduce reachability. Installed SDK serialization establishes these fields exist, not OpenRouter precedence or actual alternate charges. Validate and forward a single supported canonical envelope; do not claim an unauthenticated exploit or a reproduced routing bypass.

### MEDIUM: an existing shared output directory can expose reasoning artifacts

**Reported by:** security. **Evidence:** source-confirmed conditional permissions path; local exposure not measured. **Disposition:** open, nonblocking, existing tooling exposure carrying additional replay data.

`scripts/evaluations/workbench-browser/qualify.ts:171` permits an existing output directory. Creation with `0700` does not change existing mode, and relay writes at `scripts/evaluations/workbench-browser/relay.mjs:333` and `:578` inherit file modes. A traversable directory plus permissive umask can expose request thinking/signature data to another host user. Default private directories mitigate the standard path; raw request/SSE evidence already had this exposure. Enforce the intended ownership/privacy at the existing evidence boundary for custom output roots and all write paths before relying on that mode for paid qualification.

### LOW: one invalid endpoint fixture repeats a validation guard

**Reported by:** test quality. **Evidence:** source-derived test duplication. **Disposition:** open, nonblocking.

The single active endpoint with null context in `src/__tests__/convex/admin/model-configuration.test.ts:170` repeats the invalid-bound guard exercised by the mixed valid/unbounded case. The mixed case also catches ignoring an invalid active endpoint. Keep distinct empty-endpoint and fractional-maximum cases; remove duplication only without losing the all-active-endpoints invariant.

## Runtime evidence and limits

QA ran `node --experimental-strip-types --test src/__tests__/config/workbench-relay.test.mjs`: **33 passed, exit 0**. It then ran the complete journal, mission-history, pi-thinking-replay, workbench-v21-rendered-contract, native-output-policy, model-configuration, pi-input-capacity and shared-recovery files: **120 passed across eight files, exit 0**. Stable passing count for these batches: **153**; last passing Vitest batch runner total: **120**. No failed-then-passed same-code retry occurred.

The additional regression probe imported the actual installed `streamSimple` provider and production `preparePiModelPayload`, using only an injected external SSE response. Command: `env -u UPDATE_PI_INPUT_PROFILES -u PI_INPUT_PROFILE_BASELINE TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run --config /tmp/workbench-independent-qa-MYt4DoRY/vitest.config.mjs`. **Last diagnostic runner total: one test, one failure, exit 1.** Captured values were `before: 1`, `after: absent`, `reserve: 12000`. Probe and log: `/tmp/workbench-independent-qa-MYt4DoRY/sdk-probe.test.ts`, `/tmp/workbench-independent-qa-MYt4DoRY/sdk-probe.log`. A separate adapted compaction probe preserved its explicit cap of 1; its unchanged legacy expectation for the following uncapped normal turn was inapplicable and is not a second defect or an unstable retry.

The relay used real ephemeral loopback HTTP with injected upstream responses, including SSE over 1 MiB. Convex tests used isolated deterministic fixtures. The existing backend and watcher on 3210/3211 were preserved, no own listener remains, and no synchronization or data mutation occurred. The earlier full-suite result of 3,938 Vitest plus 276 protocol tests was not independently repeated in this review and does not close newly found defects.

Performance inspection found bounded current history scans (20 events/64 KiB), indexed profile lookup and bounded 256-endpoint metadata work. Remaining observations require measurement rather than new limits: legacy replay can repeat an O(depth) ancestry walk; signature-only thinking contributes storage and repeated request bytes without the estimator counting signature bytes. Twenty retained 660,000-byte signatures imply a scenario total of 125.4 MB re-journaled across outbound bodies, not observed traffic. Profile data grew from 369,478 to 577,794 bytes while all 4,447 previous measurements were preserved. No heap/time/RPC benchmark was run.

## Reconciled dispositions

The initial style concern that the research note should link directly to implementation record 06 is **withdrawn**: the outline really tracks validation and links the record; a direct link is optional navigation. The stale current-default statement is a separate confirmed issue.

The endpoint lifetime finding is a **blocking architectural prerequisite for paid uncapped use**, not a proven violation of the approved serializer pseudocode or a measured charge. Security treats it as an approved-design uncertainty. The user must resolve that guarantee or the activation constraint; this synthesis does not silently downgrade the architectural BLOCK.

All other findings remain open. No suggested remedy was implemented, no finding has closure evidence on a corrected revision, and no independent re-review of a remedy occurred. Corrections to durable visibility, output policy, reference contracts or admission require targeted behavioral verification and independent re-review. A mechanical documentation correction can use focused consistency checks without another broad fan-out.

## Final recommendation

**REQUEST CHANGES.** Acceptance is blocked by the lost native context cap, legacy committed-history replay, the missing lifetime guarantee for paid uncapped output, missing cross-turn thinking regression, advertised unreadable history references, remaining post-Start instructions in framing and the stale current technical default. The ten nonblocking findings above remain part of the review and are not implied closed by this blocking list.

The review does not establish affected deployed transcripts, actual provider rejection/overrun, override precedence, local multi-user exposure frequency or real-model semantic quality. Those limits do not erase the reproduced cap failure or the source-confirmed replay path.

## Outcome receipt

Project `agentic-resilience-workbench`; sender `Codex`; event `review-complete`; key `workbench-model-contracts-and-transport-v21-8c2c1e7bdc54-independent-eight-lanes`; accepted message ID `1401`; implementation revision `8c2c1e7bdc54eb279ea14e9159f6a3c267e6948f30227870193ad3de3488b336`. Local receipt: `/home/abdwhb/.local/state/agent-stack/notify/b9e1ef8f12e951a13cfbd94b1daa2e99819aebec1ec2eabfb5255acf635f36f8.json`. Acceptance does not establish device display.
