---
type: design-discussion
repos:
  - identifier: Decode-Disc/agentic-resilience-workb
    sha: "4c93c661e3a6b66d20f1dd7bacd5dbbba4a293e7"
flow: design-discussion
status: resolved
---

# Documentary decisions across Sources revisions

When an analyst asks whether CCC makes estimate review faster, a 10-K passage can provide context about the product or support an argument attributed to CCC. Independent customer evidence would be needed to establish measured improvements. The goal is to make the currently permitted use, its evidence and any change in judgment easy to check. [Request](50-request-documentary-revisions.md) · [Research](52-research-documentary-revisions.md)

## A fresh examination can change the decision without changing the statement

| CCC 10-K contribution | Observed result |
| --- | --- |
| Estimate-review speed | Sources submitted a financing addition and the server sent the full revised contribution set and selected passages to the examiner. The speed statement and its citations stayed identical. Its use changed from context only to an argument attributed to CCC. The first decision explained the absence of independent measures. The reader has no readable reason for the new decision. |
| Insurer review authority | A fresh examination objected to a claim that implied absence across the filing. Sources received the full objection and limited its next statement to the passage read. The amended statement cites the same passage. |

The reader shows the current use and cited excerpt. Earlier controls remain in the audit trail. The reader gives the analyst no way to see the change or retrieve the earlier rationale from the citation. [Current projection](../../../convex/domain/sources.ts#L969) · [Reader](../../../convex/sourcesWorkspace.ts#L548) · [Handoff](../../../convex/domain/sources.ts#L1525)

## The analyst can see the decision for this question and inspect its previous basis

The citation note shows the current permitted use and its recorded reason beside the passage. If the reason is unavailable, the note says so. When the use, a restriction or the statement changes, a collapsed disclosure in that note opens the relevant earlier decision. Its reason stays with the decision it explains.

The first version uses recorded decisions and reasons. Sources continues preparation under the launch mandate. The existing reader follow-up drafts an editable Workbench message for a focused check. Evaluation timing remains a separate workstream. [Product contract](../../../PRODUCT.md#source-preparation-and-corpus-review) · [Reader contract](../../../PRODUCT.md#sources-view)

## The reader can compare decisions using the existing qualification history

The previous qualification and control tasks retain the original wording, evidence and rationale. A server projection can expose the current decision and the relevant earlier decision to the citation note. In the speed example, the reader can report that the permission changed and the reason for the new use is unavailable. In the authority example, it can explain the scope correction from the retained objection. [Qualification lineage](../../../convex/sourcesMission.ts#L1078) · [Citation note](../../../src/components/workbench-ui/source-reader.tsx#L913)

```text
Qualification and restrictions → current effective use → citation note
                                     Earlier decision ↗  on disclosure
```

Current permission comes from the shared effective-use policy. Historical permission must reflect what applied to that contribution and need at the time. A retained receipt records the effective use at submission. If an earlier effective use cannot be established from retained records, show the historical examiner's reported use as such or show that the effective use is unavailable. Applying present restrictions to the older finding would answer a different question. [Shared effective-use policy](../../../convex/domain/sourceSelectionPolicy.ts#L2624) · [Submission receipt](../../../convex/sourcesMission.ts#L715)

## Resolved Design Questions

### A missing reason leaves the recorded permission in effect

The user chose to keep the current use and show the change. For estimate-review speed the dossier can cite an argument attributed to CCC. The citation note makes visible that the earlier permission was context only and that the new decision has no readable reason. The earlier reason stays with the earlier permission. Suspending use would remove material before a check supplied a reason. Freezing independent decisions would require a separate trigger to surface the insurer-authority objection.

### The first version shows the reasons Sources already recorded

The user chose to show what changed and identify missing reasons. The existing examiner continues to assess submitted passages and ask for passage-specific reasons. Providing the previous use to the examiner could yield a change-specific reason in the same call, with a risk of anchoring the new judgment. A separate automatic check would consume another call. Both approaches are deferred. The existing follow-up drafts a request for a focused check in Workbench. Any resulting finding belongs to its own decision. [Examiner instructions](../../../convex/integrations/documentaryControl.ts#L108) · [Reader follow-up contract](../../../PRODUCT.md#sources-view)

### The previous decision opens inside the citation note

The user chose the existing citation note for the comparison. For estimate-review speed, show the last decision with a different permission and its reason. For insurer authority, show the earlier wording, the objection and the revision. The disclosure sits in the note whether that note appears in the margin or below the passage. A document-wide timeline would help compare changes across several statements. The citation note gives direct access to the decision for the passage under review. [Citation-note mockup](documentary-revisions-citation-note.html) · [Reader structure](../../../src/components/workbench-ui/source-reader.tsx#L913) · [Presentation owner](../../../src/lib/presentation/sources.tsx#L989) · [Layout guidance](../../../DESIGN.md#overview-sources--inventory)

## Existing patterns and verification

- **Use the qualification lineage.** The existing `previousTaskId` chain and journal retain control provenance. Extend the Sources read boundary to resolve decision history for the same authorized source and preparation. Include coverage for missing historic records and intervening restrictions when presenting a previous effective use. [Qualification lineage](../../../convex/sourcesMission.ts#L1078) · [Archived observations](../../../convex/execution/commonOperations.ts#L24)
- **Replay the two CCC outcomes together.** Drive the actual submission and handoff owners with retained or controlled provider replies. Verify that the settled use is consistent in the receipt, consultation and reader, the earlier reason belongs to the earlier decision, and the scoped objection explains the next amendment. [Existing control integration](../../../src/__tests__/convex/sources/documentary-control-integration.test.ts#L2377) · [Version binding](../../../src/__tests__/convex/sources/sources-observed-evidence.test.ts#L394)
- **Verify the citation note in place.** Exercise the real reader query and its connected state for one unresolved change and one corrected statement. Check passage navigation, disclosure and prior/current attribution in the margin and inline layouts. Fresh examiner quality requires separately authorized evaluation. [Connected reader fixture](../../../src/__tests__/components/workspace/connected-sources.test.tsx#L620)
