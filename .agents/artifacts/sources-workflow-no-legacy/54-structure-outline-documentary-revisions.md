---
type: structure-outline
repos:
  - identifier: Decode-Disc/agentic-resilience-workb
    sha: "9e99ea06ac7059f6559921d71779c0e516fd2453"
flow: design-discussion
status: ready-for-review
---

# Documentary decision history in citation notes

Extend the Sources reader to show the last relevant change beside the passage. The server identifies the earlier decision from retained records. The citation note shows the current permitted use and its reason first, with the earlier decision one disclosure away. [Request](50-request-documentary-revisions.md) · [Research](52-research-documentary-revisions.md) · [Resolved design](53-design-discussion-documentary-revisions.md)

Implementation baseline is `origin/sources-workflow-no-legacy` at the commit above, after the qualification latency and writer-lease changes. [Remote baseline](https://github.com/Decode-Disc/agentic-resilience-workb/commit/9e99ea06ac7059f6559921d71779c0e516fd2453)

## Desired End State

| Case | Current citation note | Earlier decision on disclosure |
| --- | --- | --- |
| Estimate-review speed | Attributed argument only for the customer-outcomes need. The current explanation is unavailable. | Context only, with the first examination's reason about the issuer claim and the absence of independent measurements. Skip the intervening revision with the same use as today. |
| Insurer review authority | The amended statement is scoped to the passage read. | Earlier wording and the objection to the filing-wide claim, scoped to the review-authority need. |
| Targeted restriction | The existing policy's effective use and the targeted check's reason for the affected need or statement, or an explicit explanation gap. | The earlier use when retained evidence establishes it. After an amendment, the prior version keeps its restriction and reason in history. |

A missing explanation leaves the current effective permission in force for consultation and handoff. The reader's existing follow-up remains an editable Workbench draft. The first release uses retained evidence and the existing examination workflow. [Citation-note mockup](documentary-revisions-citation-note.html) · [Product contract](../../../PRODUCT.md#sources-view)

## Implementation Overview

- [x] Phase 1 — Return the applicable earlier decision from the protected reader query ✅
- [x] Phase 2 — Show the change inside the existing citation note ✅

## Phase 1 — Return the applicable earlier decision from the protected reader query ✅

The reader needs historical provenance before it can say which use changed or explain what prompted a wording correction.

### Change Outline

```diff
getSource(runId, sourceId)
  authorize the dossier and select its current qualification
  current effective use ← controlledSourcesContributions
+ current reason ← qualification finding and applicable scoped checks
+ earlier decision ← verified qualification and decision order
+ optional history ← remaining capacity of the whole reader query
```

- Extend [getSource and its return validator](../../../convex/sourcesWorkspace.ts#L548) with optional per-contribution history. Keep this projection at the reader boundary. Current permissions still come from [controlledSourcesContributions](../../../convex/domain/sources.ts) and the [shared effective-use policy](../../../convex/domain/sourceSelectionPolicy.ts), which also serve consultation and handoff.
- Follow `previousTaskId` newest first inside the same run, preparation, source and corpus. Align snapshots by stable contribution ID and linked need, allowing an earlier version for an amended statement. Bind each receipt entry, restriction and linked control finding to the contribution version in its own snapshot. Verify each capture and hash against that qualification and retain its own passage references. For a wording correction, use the scoped objection to the earlier wording. [Qualification lineage](../../../convex/sourcesMission.ts#L1078)
- Order committed qualifications, restrictions and source decisions by their journal `nativeInputSequence`. Reuse `isContextObservation` from the read-side journal module. For each scope, walk back past repetitions of the current use to its most recent material transition. Compare with the effective state just before that transition, including intervening restrictions and the source decision then in force. Reuse the effective-use policy for that historical state. A permission recorded at submission can differ from what applied just before the transition. [Journal reads](https://github.com/Decode-Disc/agentic-resilience-workb/blob/9e99ea06ac7059f6559921d71779c0e516fd2453/convex/execution/journalReads.ts#L133) · [Source decision lineage](../../../convex/sources.ts#L489)
- Find candidate receipts through the qualification's provider call or the preparation's source-scoped work entries. A provider receipt identifies an attempt. Establish adoption through the matching retained qualification or check and its journal observation. Validate the operation success payload against the current `documentarySubmissionValue` contract, including request scope, qualification, observation, contribution version and need index. Its operation-result adapter now lives in `sourcesOperationResults.ts`. A reused call can belong to another request, and recovery can regenerate a receipt against later state. Use a receipt only when its provenance and the intervening observations establish the historical state. When that state is uncertain, label the older control's use as reported or show that effective use is unavailable. Reserve “changed from” for a comparison between established effective uses. [Receipt contract](../../../convex/domain/sourcesContracts.ts) · [Result adapter](https://github.com/Decode-Disc/agentic-resilience-workb/blob/9e99ea06ac7059f6559921d71779c0e516fd2453/convex/domain/sourcesOperationResults.ts#L29) · [Recovery](../../../convex/sourcesMission.ts#L1200)
- Use the same retained check records for current restrictions and history. A targeted check can narrow use while the qualification pointer stays the same, and the current qualification diagnostic still describes that qualification. Project the applicable scoped check reason separately, or record its absence. Verify each check against its own target qualification, contribution version, need or statement scope, and supplying control. An applicable restriction follows the same contribution version across requalifications and becomes historical when that version changes. [Restriction adoption](../../../convex/sourcesMission.ts#L938) · [Reader projection](../../../convex/sourcesWorkspace.ts#L728)
- Load the current reader first. Reuse [SourceReviewReads](../../../convex/domain/sourceReviewReads.ts) for repeated reads and its [policy ceiling](../../../convex/resourcePolicy.ts#L314). Gate optional history on remaining bytes and reads for the whole transaction, including uncached excerpt and link reads. Check Convex transaction metrics and reserve capacity for the next bounded read or batch before starting it. If capacity or lineage is insufficient, return the current reader with the comparison marked unavailable. Return only the relevant earlier decision and its evidence identity. The path uses existing storage, with no backfill or new examiner call. [Existing transaction headroom check](../../../convex/execution/retainedText.ts#L597)

### Validation

#### Automated Verification

Start with failing cases at the existing Convex reader and operation boundaries. Observe the failure before changing production code.

| Case | Result to assert |
| --- | --- |
| Three CCC-like submissions through the production qualification path | The speed statement keeps its version and passages. The current attributed use agrees across the receipt, reader and prepared-need consultation after handoff. The reader skips the repeated permission and attributes the context-only reason to the first decision. The authority note compares version 2 with version 1 and retains the objection available to Sources with the earlier wording. |
| Targeted check followed by an amendment | Only the targeted need narrows. The current check reason is distinct from the qualification reason, including explicit absence if the check gave no readable reason. After an amendment, the obsolete restriction and reason appear only with the earlier version. |
| Intervening restriction or source exclusion | A receipt from the earlier qualification and a recovered receipt that sees newer state cannot stand in for the effective use just before the transition. Assert the use at the journal boundary when established and reported-use or unavailable fallback when intervening effects cannot be proven. |
| No material change, mismatched lineage or unauthorized access | Equivalent decisions alone produce no disclosure. A predecessor from another scope or an attempt receipt without adoption contributes no decision. An unauthorized caller receives neither current nor historical data. |
| Substantial current reader with a long retained lineage | The history stops before the next read would exceed the remaining total budget. The response still includes the current excerpts, links and uses, and labels the comparison unavailable. |

- [x] Run `pnpm exec vitest run src/__tests__/convex/sources/documentary-control-integration.test.ts src/__tests__/convex/sources/sources-workspace.test.ts`. Use the existing provider-wire and captured-source fixtures. Use `dispatchSourcesOperation` and `beginFixtureInvocation` where the fixture drives a Pi-backed operation or invocation so the real writer-lease checks apply. Keep submission, retention, reader, consultation and handoff real. Check adjacent completion and version-binding suites individually when touching their owners. [Sources fixtures](../../../src/__tests__/setup/sources-mission.ts) · [Pi fixtures](https://github.com/Decode-Disc/agentic-resilience-workb/blob/9e99ea06ac7059f6559921d71779c0e516fd2453/src/__tests__/setup/pi-mission.ts#L205)
- [x] Run `pnpm convex:check`, scoped Biome checks on the changed files, and `node --experimental-strip-types scripts/check-execution-boundaries.ts` to check imports against the current execution module boundaries.

#### Manual Verification

Check one retained multi-revision source against the original qualification, receipt and control records. Confirm the earlier use, need and diagnostic belong to that decision. Measure the full reader query against a local Convex backend with substantial current excerpts and links plus a longer lineage. Check both a completed history and a budget-limited response that preserves the current reader. Deterministic fixtures establish the fallback contract. The live transaction metrics establish headroom.

## Phase 2 — Show the change inside the existing citation note

The analyst can read the current use at a glance and inspect the earlier decision only when needed.

### Change Outline

- Extend [sourcesReaderDocument](../../../src/lib/presentation/sources.tsx#L989) using the existing use names, need labels, explanation normalization and analyst-facing text safeguards. Label reasons by their supplying qualification or targeted check and its scope. Identify historical reported use explicitly. Render the earlier wording and scoped objection together when a statement was amended. Only link an earlier citation to a visible passage if the capture and passage identity match.
- Extend [NoteEntry](../../../src/components/workbench-ui/source-reader.tsx#L914) with a collapsed disclosure below the current note, using the reader's existing [Collapsible primitive](../../../src/components/ui/collapsible.tsx). Both layouts already use `NoteEntry`. Key the disclosure to the displayed citation and the qualification or applicable check decision. Reset only the disclosure when a new decision arrives on the same source and leave the selected passage, note toggle and follow-up draft in the existing connected reader. [Reader layout](../../../DESIGN.md#overview-sources--inventory)
- At delivery, record the approved citation-note behavior in the existing [Sources view](../../../PRODUCT.md#sources-view) and the historical-use contract in [Semantic Controls](../../../context/TECH.md#semantic-controls-and-analytical-outputs), with verified delivery in [Phase 7](../../../docs/ROADMAP.md#phase-7--shared-execution-and-sources). Keep the visual specification in the existing reader guidance if its composition needs a durable update.

### Validation

#### Automated Verification

- [x] Run `pnpm exec vitest run src/__tests__/components/workspace/connected-sources.test.tsx`. Start with failing connected-reader assertions for current use and reason attribution, collapsed prior reason, expanded earlier wording and objection, and reported-use fallback. Check first qualification and source switching. Open the disclosure and update the same source's query result for a requalification with unchanged contribution ID, version and passage, then test a restriction-only update with unchanged qualification. In each case assert the new decision and history, reset disclosure, and preserved passage, note toggle and follow-up behavior. Check that raw identifiers and placeholder explanations stay out of analyst copy.
- [x] Run `pnpm typecheck`, scoped Biome checks and `pnpm docs:check`. Run `pnpm design:check` if the visual guidance changes.

#### Manual Verification

Capture the existing reader before editing. After the local Convex watcher has published the changes, use the admitted reader with saved or controlled data. Check inline notes at 390 px and margin notes at 1440 px. Open both example histories with pointer and keyboard, use the citation stepper, switch sources, and confirm the follow-up still only drafts a message. The browser check establishes reader behavior with retained data. Fresh examiner quality and evaluation timing remain separate.

## Open Questions

None. The implementation should verify receipt provenance against retained records and use the agreed fallback wherever the original effective use cannot be established.
