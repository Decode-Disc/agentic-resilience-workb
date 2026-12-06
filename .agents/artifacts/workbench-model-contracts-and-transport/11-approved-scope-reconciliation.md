---
title: Approved four-phase scope reconciliation
status: locally-validated-with-known-instability
repos:
  - identifier: agentic-resilience-workbench-proto
    sha: 6283aaa9f73c8629def1bafc168bc9634e49e97e
---

# Approved four-phase scope reconciliation

The user approved removing the unplanned retroactive history proof and qualification harness additions on 2026-12-06. The implementation follows [the technical design](04-tdd-model-contracts-and-transport.md) and [the structure outline](05-structure-outline-model-contracts-and-transport.md). The pre-pruning candidate remains preserved on `backup/workbench-v21-pre-pruning-20261206` at `d7b711914b0daf45c506ffdb6a25f4b83c858929`; the active branch and running Convex development watcher are preserved.

```text
Native request
  verified unpinned + no explicit cap -> omit wire cap, reserve verified bound
  explicit cap / pinned / unverified -> clamped wire cap and reservation
Mission history
  model reader -> refuse or skip raw invocation requests
  authorized audit -> verbatim retained bytes
Qualification relay
  shared request policy -> validate route -> dry return or live budget check
Workbench v21
  frozen operation admission -> schemas and capacity
  phase-clean facts -> generation and advisory review
```

## Changes

The native output policy no longer treats an automatic SDK context clamp as an explicit caller limit. A million-token route with `maxTokens: 943718` and an SDK limit of `942000` omits both output-limit fields and reserves `943718`; explicit compaction still emits its clamped limit. Structured calls, pinned routes and unverified revisions keep their existing bounded behavior.

Phase 1 retains canonical thinking, signature-only replay, reasoning-free observable replies, published-response thinking retention, recovery, compaction and the cumulative 32 MiB storage boundary. The mission-history owner refuses raw invocation requests through explicit references, retained pins and cursor references, and skips them in bounded pagination while advancing the cursor. Audit reconstruction remains unchanged. The recursive proof/replay layer, invocation schema marker and its effect/coherence admission requirements are removed. Original operation and cancellation/recovery contracts are restored.

Phase 3 retains the original relay lifecycle and existing scenarios. Its shared policy validates model, reasoning-aware sampling, reasoning settings, provider routing, output limits and price ceilings, then reserves full input capacity plus the selected output ceiling at policy prices. Dry validation returns before live budget refusal. The added POSIX evidence layer, custom JSON lexer, gate ownership APIs, scenario rewrites and their exclusive fixtures/tests are removed. Phase 2 metadata, reservation, versioned profiles and Phase 4 frozen admission and rendered contracts are retained.

The technical reference removes descriptions of the retired mechanisms and distinguishes saved endpoint capacity from live provider assurance. This known route-snapshot limitation does not block conformance with the approved plan. No paid provider qualification, dependency change, commit or push is part of this correction batch. Earlier review reports remain historical evidence and are explicitly marked superseded; no additional review agents were launched.

## Validation

Native policy RED: two regressions failed on the unwanted wire limits; after the fix, all seven focused cases passed. The history/replay characterization battery passed 49 cases before pruning; the retained Phase 1 boundary battery passed 51 cases after pruning. The simplified relay passed 32 cases. In-memory mutations to remove history filtering and relay budget enforcement produced the expected assertion failures without modifying or publishing broken production sources.

The first preserved-contract run passed 108 cases and failed three: compaction adoption and ordinary advisory qualification timed out at the existing 15-second deadline, and the following Sources advisory case observed two calls instead of one. These results remain recorded; serial diagnosis passed all 49 cases without source changes; their root cause remains unknown. The final repository test command completed successfully. The initial typecheck also detected stale unused imports after pruning; those imports were removed before final validation.


The required global documentation, typecheck, lint and format checks passed. Existing advisories remain visible: TECH word count, development CSS/non-null lint warnings and an oversized frozen archive formatting warning. The profile regeneration command passed 13 cases and produced identical bytes for both bundled profile artifacts. The original qualification campaign/protocol/scenario files are restored exactly to HEAD; twenty protected Phase 2/4 files, including the rendered-contract test and snapshot, match the backup byte for byte.

The initial publication regression exercised unchanged response text and did not detect removal of the publication-edit thinking branch. It was extended with an actual framing adjustment and a different application-published response; the first edited fixture exposed nullable tool-message content, which was corrected in the test. Both unchanged and edited publication cases now pass, and removing thinking retention fails the edited-publication assertion. Logs preserve the ineffective first mutation and the final detected mutation separately. The relay's initial HEAD-restoration run failed at the missing helper export; that import error is not counted as behavioral RED evidence. Its budget mutation fails the live underfunded-dispatch case and the exact fractional-budget boundary. The original duplication diagnostic for the two verified-route prerequisites was resolved through one shared fixture owner; the final duplication check reports no repeated blocks.

Local Convex watcher publication succeeded at 21:29:16 Africa/Lagos after the final production edits. Its process was preserved. No production source changed after that publication. The later edits affect tests and evidence records only.


## Final executed checks

| Check | Result and boundary |
| --- | --- |
| `pnpm test` | Exit 0: 275 Node protocol cases and 3,938 Vitest cases across 374 files; no failures or skipped cases. Vitest took 679.54 seconds. Log: `/tmp/workbench-prune-test.log`. |
| Stability accounting | Runner total: **4,213 passes**. Conservative stable count: **4,207**, excluding six retained cases with unexplained same-code failure history: ordinary and Sources Jev qualification, tool-free correction for versions 5 and 21, the scheduled Sources successor wake, and compaction adoption. Two earlier historical-proof coherence cases were removed with their retired contract. The three fresh failures in the 111-case focused run overlap two of these earlier cases and add compaction adoption; the unchanged serial rerun passed all 49 cases. |
| `pnpm typecheck` | Frontend and Convex checks passed, including after the final native publication test correction. Log: `/tmp/workbench-prune-final-typecheck.log`. |
| `pnpm lint` | Exit 0, including file lines, imports, execution ownership and resource-policy checks. Existing 34 warnings and 11 informational diagnostics remained. The final two edited test files then passed scoped lint with zero diagnostics. Logs: `/tmp/workbench-prune-lint.log`, `/tmp/workbench-prune-final-test-lint.log`. |
| `pnpm format:check` | Exit 0. Existing oversized frozen-archive advisory preserved. Final edited test files also passed focused formatting. Logs: `/tmp/workbench-prune-format-check.log`, `/tmp/workbench-prune-final-test-format.log`. |
| `pnpm docs:check` | Exit 0: 86 Markdown files and 468 links, zero errors; TECH word-count advisory retained. Log: `/tmp/workbench-prune-final-docs.log`. |
| Profile regeneration | 13 cases passed, both generated files unchanged. Log: `/tmp/workbench-prune-profiles.log`. |
| Final relay fixtures | 32 cases passed after extracting their shared verified-route prerequisite; this test-only factoring followed the full command's protocol stage. Log: `/tmp/workbench-prune-relay-final.log`. |
| `pnpm test:duplication 6283aaa9f73c8629def1bafc168bc9634e49e97e` | Exit 0 with no repeated blocks reported. Log: `/tmp/workbench-prune-test-duplication-final.log`. |
| Falsification | Removing request-event filtering failed three journal cases; removing budget enforcement failed live underfunded admission and the fractional-budget boundary; removing published-response thinking retention failed the edited-publication replay. These source-load mutations never altered the running implementation. |
| Convex development publication | Successful at 21:29:16 Africa/Lagos after the final production edits, with the original watcher preserved. |
| `pnpm build` | Exit 0: client and server bundles completed. Existing client chunk-size advisory retained. Log: `/tmp/workbench-prune-build.log`. |

The full suite again emitted an unattributed `context canceled` diagnostic while returning exit 0 with all cases passing. Its emitter remains unverified; this is not presented as a proven harmless warning. Paid OpenRouter dispatch, cross-endpoint reasoning acceptance, model quality, protected browser interactions and deployed long-history performance were not qualified by these deterministic checks. Saved endpoint bounds remain a snapshot assumption of the approved design, not a claim of permanent provider enforcement.

## Final source identity and preservation

The working branch remains `sources-workflow-no-legacy` at `6283aaa9f73c8629def1bafc168bc9634e49e97e`, with uncommitted changes. The backup branch remains at `d7b711914b0daf45c506ffdb6a25f4b83c858929`. Its tree matches the originally supplied snapshot despite the user-requested backup rename. No commit, push or dependency change was performed by this correction batch.

The final manifest covers 72 modified or new files, including historical workflow evidence and excluding only this mutable reconciliation record: fingerprint `af506947c0c9885b7cd71873ee60e73dc8f2c80635e2e128d6d76a69354dfa33`, stored at `/tmp/workbench-prune-final-fingerprints.json`. Twenty protected Phase 2/4 files match the backup byte for byte (`/tmp/workbench-prune-preserved-files.json`). Seven pruned files are absent: `piHistoryReplay.ts`, the two retroactive history-policy/cancellation suites, `evidence-files.ts`, the scenario-cleanup suite and its two dedicated relay setup modules. `history.ts` shrank from 1,844 to 1,115 lines, and the relay from 1,294 to 935 lines. Across the 25 source/test files whose actual working bytes differ from the backup, including removed files, the net reduction is 5,525 physical lines. Comparisons include untracked files directly rather than treating them as index deletions.

Documentation was reviewed for ownership and meaning: TECH owns current mechanisms, ROADMAP only records the v21 capability, the approved design/outline point to this evidence, and earlier reports are explicitly historical. The four approved phases and their acceptance boundaries remain the implementation scope; no new normative document or assurance requirement was introduced.


Outcome notification: project `agentic-resilience-workbench`, sender `Codex`, event `validation-complete`, key `workbench-v21-approved-scope-af506947c0c9885b`, revision fingerprint `af506947c0c9885b7cd71873ee60e73dc8f2c80635e2e128d6d76a69354dfa33`. Delivery was accepted with message ID `1416`; receipt `/home/abdwhb/.local/state/agent-stack/notify/ef421ba90408f507a29d9e6f1b5e619ed208ec7d117a88cd31ac91989dff92eb.json` (`duplicate: false`).
