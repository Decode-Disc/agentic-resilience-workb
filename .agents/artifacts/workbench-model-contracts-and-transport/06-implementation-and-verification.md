---
type: implementation-record
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "6283aaa9"
flow: tdd
status: superseded
---

# Model contracts and transport implementation

Historical checkpoint, superseded on 2026-12-06: the user requested a return to the approved four-phase scope. Removed proof/replay and relay-hardening mechanisms, previous source fingerprints, test counts and review verdicts describe the saved pre-pruning candidate, not the current implementation. The saved candidate is preserved on `backup/workbench-v21-pre-pruning-20261206` at `d7b711914b0daf45c506ffdb6a25f4b83c858929`. See [the scope reconciliation](11-approved-scope-reconciliation.md) for the current result.


Acceptance withdrawn on 2026-12-06: [the independent review](07-independent-review.md) found material defects after this record was written. [Corrections and review iterations](08-corrections-and-review-iterations.md) own the current incomplete verification state. The original commands and outcomes below remain historical evidence, not current acceptance.

All four implementation phases are present in the primary checkout. The existing branch and unrelated committed RPI artifacts are preserved. No implementation commit, push, remote deployment or paid inference was requested or performed.

```text
Current dossier facts
  ├─ versioned model projection → generation + response review + revision hash
  └─ frozen operation admission → capacity + dispatch + native tools + adoption

Native assistant response
  ├─ canonical text + tools + thinking → durable replay and recovery
  └─ visible text + raw tools → observable journal

Verified endpoint metadata
  ├─ unpinned native request → omitted wire cap + verified reservation
  └─ explicit / native-context / pinned / historical / structured request → enforced cap
```

## Implemented contracts

- Workbench v21 is the new-conversation default. Idle unstarted framing exposes its research phase, status, generation, started flag, Start action and summary. Other states retain the complete research projection. Internal modern-Sources facts remain outside model bytes; every schema consumer receives the frozen admission. Post-launch instructions move into the launched method. Historical v4–v20 bindings and UI research state remain available.
- Pi retains thinking text, signatures and redaction metadata in canonical assistant commits and recovery bodies. Observable replies omit thinking. Model history excludes raw invocation requests and historical consultation outcomes that can contain them; exact audit readers remain unchanged. Cached history delivery revalidates source provenance, resolves legacy cursor ancestry and settles unsafe observed results with a durable refusal. Corrupt cached ancestry receives the same typed refusal without swallowing other errors.
- New unpinned model revisions receive a verified output envelope only when every active endpoint has a finite valid bound. Native requests may then omit both output-cap fields while reserving that envelope. Compaction, native context reductions, pinned routes, unverified historical revisions and structured one-shots keep enforced caps. Reasoning-active requests omit temperature. The relay enforces the same reasoning and cap contract and reserves at policy price maxima before upstream I/O.
- Generated profiles use the versioned native output policy and retain all 4,447 pre-task active and historical entries with identical measurements. Configured and retained local revisions were refreshed through the existing paginated offline owner. Historical descriptors remain unchanged and capped; new endpoint verification occurs through model preparation.

## Test-first and correction evidence

| Owning boundary | Observed failure | Corrected verification |
| --- | --- | --- |
| Pi native continuation | The next request lacked `reasoning_details`. | Native request-receipt and replay suites cover continuation, signature-only recovery, fragmented commits and reasoning-free replies. |
| Model mission-history reads | A direct reference returned a private request. A retained nested consultation also exposed its original request. | Journal tests cover direct references, retained pins, cursor continuation, bounded hidden scans, hidden frontiers, all three nested event carriers and unchanged audit bytes. |
| History recovery | An unsafe cached outcome stayed `observed`; corrupt ancestry escaped as `history_receipt_invalid`. | Targeted and chronological recovery now complete one durable refusal, retain the original success and leave no outstanding Pi operation. Legacy cross-mission collision and cyclic ancestry cases are covered. |
| Routing and metadata | Reasoning forced temperature zero; new metadata had no verified envelope; all five new output-policy cases failed. | Valid, inactive, malformed and mixed active endpoints; endpoint context clamping; explicit, historical, pinned and uncapped requests; structured HTTP caps and mutation rejection are covered. |
| Native compaction | The explicit cap replaced the SDK's smaller final context-reduced cap. | Existing one-token regression required retaining the minimum of explicit, native and descriptor bounds; no assertion was weakened. |
| Relay HTTP | Updated reasoning/cap requests were refused; a later null-cap probe reached the injected upstream. | Real loopback HTTP with injected upstream covers acceptance, exact reservation, underfunding before I/O, null/dual/unsupported fields, matching pins and reasoning overrides. |
| Workbench default and consumers | The default remained v20 instead of v21. | Rendered phase snapshots plus actual v21 native post-Start operation/adoption, tool-free correction, hash-only prepared wording and full terminal/started-idle research comparisons. |
| Qualification accounting | A verified envelope exceeds the old descriptor output cap. | Real admission reserves 65,536 output tokens at policy prices; 65,537 is refused without changing receipts, qualification usage or dossier accounting. |

The RED runs used `pnpm exec vitest run` at the named owning files, with test-name filters during iteration: `convex/integrations/native-output-policy.test.ts` (five wire-cap failures), `convex/admin/model-configuration.test.ts` plus `convex/integrations/model-routing.test.ts` (seven metadata/sampling failures), `convex/execution/workbench-v21-rendered-contract.test.ts` (default 20 instead of 21), `convex/execution/journal.test.ts` (three nested exposure failures, then two observed-result settlement failures), and `convex/execution/mission-history.test.ts` (corrupt cached ancestry). These paths are relative to `src/__tests__/`. The relay RED command was `node --experimental-strip-types --test src/__tests__/config/workbench-relay.test.mjs`; its additional null-cap regression failed before the guard was added.

The generation boundary remains deterministic in these tests: only external model/metadata responses are injected. The relay's client-to-server HTTP path is real. These checks establish execution contracts, not real-model semantic quality.

## Independent review disposition

| Lane | Findings and closure |
| --- | --- |
| Code reviewer | Approved after corrections to indirect historical exposure, cached delivery, legacy cross-mission ancestry, observed-result draining, corrupt retained ancestry, reasoning shape and explicit cap validation. No reported finding remains open. |
| Test reviewer | Approved after extending qualification reservations/rollback, real v21 worker and correction, thinking-induced capacity exhaustion, all-active endpoint verification, prepared wording, historical/current profile lookup, structured HTTP caps and independent relay guards; duplicated setup was shared and an intended v20 test was explicitly pinned. |
| QA tester | Approved the corrected revision after 33 relay protocol tests and 69 focused integration tests passed. No real provider, browser UI or paid campaign was exercised. |

## Final verification

Final `pnpm test` exited 0: 276 protocol tests and 3,938 Vitest tests across 373 files passed, with zero failures or skipped tests. Stable passing count: 4,214; runner total on the last complete run: 4,214. The corrected fixture code had no failed-then-passed same-code rerun.

The first complete run passed 276 protocol tests and 3,935 of 3,938 Vitest tests across 373 files. Its three failures led to test-only corrections: the historical/current profile fixture now calibrates two reasoning levels while retaining both pages and every profile/capacity assertion; the review-deadline fixture waits until the real injected transport has attached its abort listener before advancing its 300 ms clock; the audit-credit test reads a visible `consult_run_state` observation instead of a now-private nested mission-history result. No timeout or business assertion was relaxed. The test reviewer approved all three fixture changes. Earlier failures remain recorded; the final passing rerun exercised the complete corrected suites. An earlier interrupted run also identified obsolete historical profile hashes and stale generated profiles, both corrected through their real owners.

Local publication targets only `local-aboul_panga-dd_proto` on port 3210. The single development watcher successfully published the final production changes at 13:26:53 on 2026-12-06 and remains running. The paginated offline refresh completed for all five configured catalogs; all 112 model revision records were identical before and after. The implementation source fingerprint is `8c2c1e7bdc54eb279ea14e9159f6a3c267e6948f30227870193ad3de3488b336` on repository head `6283aaa9f73c8629def1bafc168bc9634e49e97e`; implementation changes remain uncommitted.

| Final check | Result |
| --- | --- |
| `pnpm test` | Exit 0; 276 protocol + 3,938 Vitest tests. |
| `pnpm typecheck` | Exit 0, including backend types; rerun after the final test changes. |
| `pnpm lint` | Exit 0; 33 warnings and 10 informational diagnostics remain from existing code. Focused lint on the three final test changes reported no diagnostics. |
| `pnpm format:check` | Exit 0; the existing archived JSON size warning remains. Final changed tests also pass focused formatting. |
| `pnpm docs:check`, `pnpm design:check`, `pnpm agent-skills:check` | Exit 0. Documentation has zero errors; the technical reference remains above its advisory word limit. |
| `pnpm test:duplication`, `git diff --check` | Exit 0, including final test changes. |
| `pnpm build` | Exit 0; existing bundle size and plugin timing advisories remain. |

Documentation review kept durable contracts in `context/TECH.md`, delivery state in `docs/ROADMAP.md` and execution evidence in this task directory. The historical research receives a dated supersession link; no new normative document or ADR was introduced. The approved cap pseudocode was clarified to preserve the native SDK's smaller final context reduction.

## Outcome receipt

Accepted notification: project `agentic-resilience-workbench`, sender `Codex`, event `validation-complete`, key `workbench-model-contracts-and-transport-v21-8c2c1e7bdc54`, message ID `1400`, implementation revision `8c2c1e7bdc54eb279ea14e9159f6a3c267e6948f30227870193ad3de3488b336`. Receipt: `/home/abdwhb/.local/state/agent-stack/notify/ba5d9774e87af329225af6a7ed211d704e034a7b52549256e795a275eb6b1b14.json`. Delivery was accepted once; device display is not asserted.

## Limits

No paid inference or semantic qualification was run. Endpoint metadata verification does not prove cross-endpoint reasoning acceptance or improve model task quality by itself. Existing immutable model revisions keep their original descriptors; the new omission policy applies to newly prepared verified revisions. Already committed legacy Pi transcripts are preserved rather than migrated.
