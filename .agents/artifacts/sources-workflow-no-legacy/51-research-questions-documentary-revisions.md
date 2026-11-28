---
type: research-questions
repos:
  - identifier: Decode-Disc/agentic-resilience-workb
    sha: "897ce4c69e151d1e36f1e4e220bfee2b5b38b9c1"
flow: design-discussion
---

# Research questions on documentary revisions

Start with the [request](50-request-documentary-revisions.md) and the [frozen CCC case](/home/abdwhb/.cache/workbench-evaluations/ccc-40a65cc1-requalification-20261127/discovery/lots/lot-1/ccc-independent-customer-discovery).

| Submitted changes | Examiner input and reply | Accepted controls and revisions | Material delivered |
| --- | --- | --- | --- |
| `requests-*.json` | `invocations-*.json` | `tasks-1.json` | `handoff-after.json` |

1. Across the three accepted 10-K revisions, which contributions, need definitions and cited passages are identical, added or amended? For each contribution and need, how do the model's proposed use, effective permission, objections and readable reasons change? Join by contribution ID and version, control task and qualification. Use the estimate-review claim and the insurer-authority claim as contrasting examples.
2. When Sources submits an amendment, what does it identify as changed, what does the server reconstruct, and what prior judgments, versions, restrictions and evidence can the examiner actually see? Compare the serialized requests against `reconstructQualification`, `sourcesMission.reserve` and `examineContributions`. Distinguish a new revision from a retry of the same examination.
3. What makes a new control valid and current? Trace how the system handles an unchanged permission with a missing reason, a changed permission, a targeted objection, and an amendment after an objection. Which checks concern identity and authority, and which concern evidentiary support? Start with `documentaryControlIssue`, `controlledDocumentaryUses` and `sourcesMission.retainControl`. Compare a qualification with a separately requested check.
4. What feedback reached Sources before the next amendment, and what can the analyst and downstream reader actually recover after adoption? Follow the insurer-authority objection into the revised wording. Trace the review-speed finding through `documentaryExplanation`, the current material projection, the frozen handoff and the audit trail. Identify where the current reason becomes unavailable and where its earlier version remains inspectable.
5. Which of these behaviors do existing tests distinguish? Check `src/__tests__/convex/sources/documentary-control-integration.test.ts`, `sources-completion.test.ts` and `sources-workspace.test.ts` in the same directory. Identify the smallest offline replay that could disprove the account of either example. Record separately what the retained run cannot establish about fresh model judgment.
