---
type: design-discussion
repos:
  - identifier: "decode-disc/agentic-resilience-workb"
    sha: 7ee0a681811e42282d132babb4acb8ee8f22eca2
flow: design-discussion
---

# Design Discussion: Structural corrections to Workbench framing

> Superseded on 2026-12-02 by [05](05-design-discussion-framing-uncertainty.md), which restarts D1 and carries D2–D5.

## Summary of the Request

Three defects remained after the v15 validation lot:
- hypotheses phrased as the analyst's intent;
- an unread newer lead;
- rationales that state inferences as source content.

The user wants corrections that hold across the system instead of one more prompt rule per lot, and no merge without live validation. The priorities are analyst usefulness, evidence integrity and analyst authority.

## Current State

The analyst sees a provisional program. Under each conditional question there is a collapsed "Condition" whose text the model wrote freely. In the v15 lots that text read "The announcement the analyst refers to is …". Shown alone, it reads as an established fact about the analyst. The research plan, the context brief and the Sources needs receive the same text as `If <hypothesis>, <question>`.

The research ([03](03-research-framing-structural-corrections.md)) traced each defect to a cause beyond wording:

| Defect | Cause found | Evidence |
| --- | --- | --- |
| Intent hypotheses | One free string must hold both the cited event and the branch ("if the analyst means X"). The model thinks in branches; the rule forbids saying so. | Reasoning planned "Hypothesis: CCC announced (Oct 15, 2026) …" but framed branches as "If the latest announcement = …"; the tool call then wrote intent. The rule was in context. |
| Unread newer lead | The frozen CCC corpus dropped the dates that the original readings had. An undated lead has no "unknown" marker. | `historical-readings.json`: Collision Repair Mag `2026-11-13`; replay: none. Reasoning: "independent lead … for balanced coverage later". |
| "Latest" folded | The partition allows a question in only one condition, so two candidate events cannot share a branch. | Reasoning: "each question classified exactly once … can't have QA1 in two conditions". |
| Overstated rationales | Free text with no grounding contract. The only rule concerns the unresolved event. | "running around CCC's routing" saved as release content. |
| Two checks always fail | `readings-and-claims-grounded` and `preset-and-uncertainty-handling` have no definition. Each lot is n=1 on one case, and the objective lists exit criteria to the reviewer. | Four lots, four different failure reasons. |

## Desired End State

- On the Start card, a question that only makes sense for one candidate event carries one short line, "Only for <event label>", in place of the collapsed "Condition". The event's cited facts and sources sit in the question's existing "More" disclosure. The choice between candidates stays in the Agent Question of the conversation. No sentence anywhere claims what the analyst meant.
- Every downstream prompt receives each question as a self-contained text: the question, then one sentence stating which event it applies to and that this event is not confirmed.
- One candidate may group several dated publications about the same event, for example an agreement and a later release that reiterates it.
- Every search lead the model sees states its date, or states that the date is unknown. Qualification replays carry the same dates as live search.
- Qualification measures defined checks on several cases with repeats. Reviewers diagnose from the reasoning in Langfuse, not by guessing.

## Scope

- **In scope:**
  - Workbench v16, with a new condition input and its rendering through the shared formatter and the Start card;
  - an explicit unknown date on search leads;
  - a new dated CCC replay fixture;
  - check definitions and campaign shape for the requalification.
- **Out of scope:**
  - Sources instructions;
  - the evidence-review UI;
  - changes to `PRODUCT.md`;
  - byline date parsers.
- **Unchanged:** historical revisions v5–v15 stay readable and v14/v15 conversations stay resumable.

## Proposed End State Architecture

The model supplies **candidate events** with cited facts and attaches event-specific questions to them. It writes no `hypothesis` and no `If` clause. The system renders the status "not confirmed by the analyst" from the structure.

```diff
 adjust_framing (v16 input)
-  conditions: [{ questionIds, hypothesis: string, basis }]   // free prose, rendered "If <hypothesis>, <q>"
+  candidateEvents: [{
+    id: string,
+    label: string,          // noun phrase: "the March 3, 2026 carrier partnership"
+    statement: string,      // cited facts only: actors, dates, mechanisms
+    basis: { kind: "public", references },
+    questionIds: string[],  // questions pursued for this candidate
+  }]
+  commonQuestionIds         // unchanged: questions valid whatever the event
```

The research plan stores one prompt per question (`researchPlanQuestions.prompt`, read alone by claim generation), and the Sources needs are also one per question. A grouped document cannot reach these consumers. Each question is therefore rendered as a self-contained text by the shared formatter:

```text
Does the partnership change which steps shippers can perform without Northwind?
Applies only to the March 3, 2026 carrier partnership, which has not been confirmed as the event the request refers to.
```

A common question is rendered unchanged. The research context brief lists the questions in the same form after the scope.

Historical revisions (v5–v15) keep their stored `hypothesis` and their `If <hypothesis>, <q>` rendering.

**Dates on leads:**

```diff
 search_public_context candidate
-  { url, title, publisher, publishedAt? }            // absent = ambiguous
+  { url, title, publisher, publishedAt: ISO | null } // null = date unknown, stated in the tool description
```

## Design Questions

### D1. What the model writes in a condition

| Option | Change | Tradeoff |
| --- | --- | --- |
| **A. Candidate events, no hypothesis (recommended)** | v16 input `candidateEvents[{id, label, statement, basis, questionIds}]`. The shared formatter renders "Applies only to <label>, which has not been confirmed as the event the request refers to." The Start card shows "Only for <label>". | New definition version, skill package v7, profiles, a new stored union member, and a new sentence in the per-question rendering. It removes the field where the model could assert what the analyst meant. |
| A-bis. Events + server-written `If the analyst meant …` | Same events, but the server builds the `hypothesis` string. | Fewer consumer changes. Rejected in discussion: "the analyst meant" reads as a deduction, and downstream agents would read the same ambiguity. |
| B. Keep `hypothesis` and rewrite instructions | Remove "interpretation of the request" from the always-on text and stress the skill rule. | No schema change. Repeats the v6–v15 pattern; the v15-fix model had the rule in context and still wrote intent. |
| C. Keep `hypothesis` and drop the `If` rendering | Render "Condition: <hypothesis>" everywhere. | Changes three downstream prompts. The model still decides the wording. |

**How option A appears on each surface** (generic example):

| Surface | What it shows or sends |
| --- | --- |
| Start card | Questions keep their current order and composition. A candidate question shows one quiet line, "Only for the March 3, 2026 carrier partnership", replacing the collapsed "Condition". The "More" disclosure adds the cited facts and their sources (publisher, publication date) after the rationale. No new block, badge or heading. |
| Conversation | The Agent Question that asks which announcement the request refers to remains the only place where candidates are compared. It already exists. |
| Research plan, research context brief and Sources needs | The self-contained question text shown under Proposed End State Architecture. |
| Sources model projection | `candidateEvents[]` with label, statement and status, and each question's `candidateEventId` |

What the model does:
- It names candidates and attaches the questions that only make sense for each one.
- It never states which event the analyst meant; nothing in the schema can carry that claim.
- The status "not confirmed" comes from the structure (open program, unanswered clarification), not from model prose.
- When the analyst answers, Workbench saves a program where the chosen event becomes the confirmed event and the other candidates' questions are removed. That path already exists.

**Recommendation: A.** It follows the existing labelled-event pattern (`documentaryPublicEvent.label`) and the v14 request-shape/stored-shape split.

### D2. Unknown dates and the replay corpus

| Option | Change | Tradeoff |
| --- | --- | --- |
| **A. Explicit `publishedAt: null` plus a new dated fixture (recommended)** | Live and replay leads always carry the key. New `framing-dated-YYYYMMDD` fixture restores the dates from `historical-readings.json` with a provenance basis. | Small contract change. Old fixtures stay immutable. |
| B. New dated fixture only | Restore the dates; leave undated leads ambiguous. | Fixes the measurement but not the live case where Exa returns no date. |
| C. Add a byline parser | Match "CRM Editor November 13, 2026". | Fits one site; does not generalize. |

**Recommendation: A.**

### D3. Rationales

| Option | Change | Tradeoff |
| --- | --- | --- |
| **A. Measure first; no new rule (recommended)** | Define a narrow check: a rationale does not present an inference as a passage's content. Measure its rate across cases and repeats. | No fix yet; it tells whether the defect is systematic. Rationales are explanation, not evidence, under the phase division. |
| B. Prompt rule on rationales | One sentence in the v7 skill. | Cheap, but it is the pattern the user rejects, with no baseline to judge it. |
| C. Structured grounding | Rationale cites passages. | Heavy, and it moves deep reading into framing, contrary to `PRODUCT.md`. |

**Recommendation: A.**

### D4. Measurement for the v16 requalification

| Option | Change | Tradeoff |
| --- | --- | --- |
| **A. Defined checks, neutral objective, 3 cases × 3 repeats (recommended)** | Give each check a written definition in the manifest. Split the two catch-all checks into narrow ones (recency claim, lead handling, rationale grounding, condition attribution). The objective no longer lists exit criteria. Cases: CCC Balanced, NVIDIA unnamed, one held-out case. Diagnose with Langfuse reasoning. | 9 runs of paid model and reviewer cost, needing your authorization. Results become comparable across versions. |
| B. Same shape, n=1 CCC | One lot. | Cheap, but four lots have shown that it cannot separate a fix from variance. |

**Recommendation: A**, with the budget confirmed before any run.

### D5. `reasoning.exclude`

| Option | Tradeoff |
| --- | --- |
| **A. Keep `true`; diagnose through Langfuse (recommended)** | No contract change. Reasoning already reaches Langfuse via the OpenRouter broadcast. |
| B. Set `false` and journal reasoning for admins | Changes the TECH contract and the journal size. It duplicates what Langfuse holds. |

## Resolved Design Questions

None yet.

## Patterns to Follow

- **Request shape vs stored shape (v14).**
  - `attributedOpenEventInput` is request-only (`convex/domain/framingContracts.ts:29-43`). `prepareAttributedFraming` unfolds it (`framingProvenance.ts:711-857`).
  - v16 adds a request validator and one optional stored field (`events`).
  - Tests: `workbench-framing-attribution.test.ts` (`:380` shape guard, `:813` rendering), `workbench-framing-receipts.test.ts:1502` (refusal on historical versions).
- **Labelled cited event.** `documentaryPublicEvent = adoptedDocumentaryBasis.extend({ label })` (`framingContracts.ts:25-27`). v16 events reuse `adoptedDocumentaryBasis` plus a label.
- **New definition version.**
  - Spread the previous definition and replace inherited text with `replaceRetained` (`convex/domain/workbenchAgent.ts:1213-1242`).
  - Register it in `agentCatalog.ts` and `agentAuthorityCatalog.ts` and extend the version predicates (`workbenchContracts.ts:534-570`).
  - Publish skill package `research-methods-v7` and regenerate the Pi profiles.
  - Tests: `agent-definition-selection.test.ts`, `agent-skills.test.ts`, `pi-input-capacity.test.ts`.
- **Shared formatter.** `formatConditionalQuestion` (`framingCondition.ts:23-30`) stays the single owner of the per-question rendering: `If …` for historical revisions, "Applies only to …" for v16.
- **Immutable fixtures.** A new fixture directory with its own `materialHash`; no edit to the existing directories. Tests: `workbench-qualification.test.mjs:594-665`, `qualification-v2.test.mjs:1824-1844`.
- **Test fixtures that pin intent phrasing** ("The analyst means …", `workbench-framing-attribution.test.ts:62`) become the v16 "Applies only to …" rendering and stay unchanged for v14/v15 cases.
