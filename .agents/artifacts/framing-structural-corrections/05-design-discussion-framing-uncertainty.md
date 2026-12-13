---
type: design-discussion
repos:
  - identifier: "decode-disc/agentic-resilience-workb"
    sha: e111b71be0f1abeb60fccf39be7525070d086438
flow: design-discussion
supersedes: 04-design-discussion-framing-structural-corrections.md
---

# Design Discussion: Where Workbench records an ambiguous event

## Summary of the Request

This document restarts D1 from the need, because the discussion in [04](04-design-discussion-framing-structural-corrections.md) drifted through four successive wordings ("If the analyst meant …", "Applies only to …", "Only for …", questions that name their event). D2–D5 are carried over unchanged.

The defect to remove: in every v15 lot, the model wrote what the analyst meant ("The announcement the analyst refers to is …"), and the app displayed and forwarded it as `If <hypothesis>, <question>`. The rule forbidding that wording was in context and did not hold ([03 §2, §8](03-research-framing-structural-corrections.md)).

## Current State

The need comes from `PRODUCT.md:53`. When a request names an event vaguely ("after the latest announcement"), Workbench keeps the event open, prepares common checks plus conditional lines of inquiry, asks one focused question, and the analyst **can launch research before answering**. So Sources, the research plan and synthesis may all run while the event is still open.

Today the uncertainty has no home of its own:

```text
eventBasis: { kind: "open",
              activityExcerpt,                 // anchors the activity ("claims routing"), not the vague event phrase
              conditions: [{ questionId,
                             hypothesis,       // free model prose: event + branch + intent, all mixed
                             basis }] }        // citations: seen by the Workbench model only
```

| Who | Receives today | Problem |
| --- | --- | --- |
| Analyst, Start card | "Condition ▸ <hypothesis>" under each conditional question | Repeated per question; reads as a fact about the analyst |
| Research plan, brief, Sources needs | `If <hypothesis>, <question>` | Must guess what is established |
| Synthesis, via the brief | nothing says the event is open | Can conclude "the announcement did X" as settled |
| Analyst, conversation | the model's clarification, as free text | Fine; this is the only place the choice is asked |

Two corrections to statements made in the thread:
- The clarification is the model's prose reply in the conversation. `FramingClarification` (an `AgentQuestion`) is only used in `src/development/workbench-ui/start-screen-examples.tsx`.
- `activityExcerpt` quotes the activity, not the vague event phrase. Quoting that phrase needs a new field.

## Desired End State

- The ambiguity is recorded **once, for the whole program**: the analyst's exact words, and the candidate events found with their citations.
- No field lets the model state what the analyst meant. The app writes the only sentence about the uncertainty, from structured data.
- Each downstream agent can tell what to search, and synthesis can tell that the event is not settled.
- The Start card gets lighter: one sentence for the program instead of one "Condition" per question.
- Rationales explain the stake to the analyst and no longer reach Sources.
- Every search lead states its date or that the date is unknown; the CCC replay carries the original dates.
- Qualification judges written checks on three cases with repeats, and the lot evidence holds the model's reasoning.

## Scope

- **In:**
  - Workbench v16 input and stored shape for an open event, the shared renderer, the Start card and the research brief (D1);
  - `publishedAt: ISO | null` on leads and a new dated CCC fixture (D2);
  - the `rationale` field contract, its server check and its removal from the Sources projection (D3);
  - written checks, neutral objective and the 3 × 3 campaign shape (D4);
  - reasoning received and journaled for administrators, with the `context/TECH.md` update (D5).
- **Out:** Sources instructions, the evidence-review UI, `PRODUCT.md`, the answer path (the model still saves a new framing after the analyst answers).
- **Unchanged:** v5–v15 revisions keep their `hypothesis` and `If …` rendering; v14/v15 conversations stay resumable.

## Proposed End State Architecture

```diff
 eventBasis: { kind: "open",
               activityExcerpt,
-              conditions: [{ questionId, hypothesis, basis }]
+              eventPhrase: "the latest announcement",        // verbatim from the request; server-checked
+              candidates: [{ id, label, references, questionIds }]
             }
```

- `eventPhrase` is a quotation, checked against the request the same way `activityExcerpt` is (`framingProvenance.ts:508-575`).
- `label` is a noun phrase naming one candidate ("the October 15, 2026 acquisition agreement"). It is the only model prose left. The server can refuse a label that contains `eventPhrase`, so "the latest announcement" cannot become a candidate's name.
- `references` are the cited passages. They are the candidate's facts; no model paraphrase sits beside them.
- One renderer in `framingCondition.ts` writes the sentence from a fixed template. The model supplies only the labels; the quoted phrase is the analyst's, server-checked:

```text
Your request mentions "<eventPhrase>". It could refer to <label 1> or <label 2>. Until you choose, the program covers both.
```

Rendered for each audience:

```text
Analyst (Start card):   Your request mentions "the latest announcement". It could refer to the October 15, 2026
                        acquisition agreement or the July 30, 2024 Intelligent Reinspection launch. Until you
                        choose, the program covers both.
Agents (research brief): The request mentions "the latest announcement". It could refer to … The analyst has not chosen.
No candidate found:     The request mentions "…". Workbench has not identified which event it refers to.
```

## Design Questions

All design questions are resolved.

## Resolved Design Questions

### D5. Model reasoning — resolved: received by the app and journaled for administrators

- **Chosen:** set `reasoning.exclude` to `false` (`convex/integrations/modelRouting.ts:165-180`) so the reasoning reaches the application, and journal it with the raw model reply for protected administration and qualification evidence.
- **Why:** the decisive cause of the v15-fix lot was in the reasoning, and the automated review and the developer agent read the journal, not Langfuse. Having it in the lot evidence lets the reviewer quote it directly.
- **Set aside:** A, Langfuse only, keeps the evidence outside the files the review reads.
- **Boundaries for the outline:**
  - never shown on analyst surfaces (`AGENTS.md`, demo integrity: no hidden chain-of-thought);
  - not replayed into later model turns unless the provider requires it, so model inputs, Pi profiles and token accounting do not change silently;
  - streaming stays governed by token capacity and timeouts, never by byte caps on reasoning deltas (`AGENTS.md`, resource policy);
  - `context/TECH.md` changes in place: "Hidden reasoning is excluded" (about line 189) and "excluding secrets/hidden reasoning" (Traceability, about line 222).

### D4. Measurement for the v16 requalification — resolved: defined checks, 3 cases × 3 repeats

- **Chosen:** each check gets a written definition in the manifest; the two catch-all checks (`readings-and-claims-grounded`, `preset-and-uncertainty-handling`) split into narrow ones: recency claim, lead handling, rationale content (D3), condition attribution (D1). The mandate objective no longer lists exit criteria. Cases: CCC Balanced, NVIDIA H20 supplied (named-event control; no NVIDIA unnamed case exists) and the Adobe `publication-event-order-heldout` case, 3 repeats each; a new unseen ambiguous case follows if this lot passes (see the outline). Diagnosis reads the reasoning retained in Langfuse.
- **Why:** four n=1 CCC lots failed the same two undefined checks for four different reasons, so they could not separate a fix from variance.
- **Set aside:** B, one CCC lot, for that reason.
- **Boundary:** the 9 paid runs and their reviews need the user's budget authorization before launch.

### D3. Rationales — resolved: the stake, kept on the card

- **Chosen:**
  1. Rationales stop reaching the Sources model projection (`sourcesAgent.ts:564-583` spreads each question today); they stay an explanation for the analyst on the Start card and in the Workbench context.
  2. The `rationale` field description in the v16 `adjust_framing` schema states its job: what the answer will distinguish for the economic question, with no facts about the company or the event. This matches the existing examples (`workbenchAgent.ts:138-159`, "Distinguish operational importance from pricing power.").
  3. The server refuses a rationale that contains `eventPhrase` or a candidate `label`; a candidate's question already names its event (D1b).
- **Why:** like `hypothesis`, the rationale is free prose where the model wrote unverified claims ("running around CCC's routing"). Containment removes the path into evidence work without relying on wording; facts belong to cited candidate passages (D1) or to research. A remaining wording slip only affects an explanation the analyst can see. D4 measures a defined check "a rationale asserts nothing about the company".
- **Set aside:** measure-only (no correction of a known path into Sources); a skill rule (the per-lot pattern); cited rationales (deep reading in framing, against `PRODUCT.md`).
- **For the outline:** decide whether the Sources projection change applies to all framings or only to v16 ones; D1 already changes that projection (`condition` becomes candidates).

### D2. Unknown dates on search leads — resolved: explicit `null` plus a new dated fixture

- **Chosen:** every lead, live and replay, carries `publishedAt` as an ISO date or `null`; the `search_public_context` description states that `null` means the date is unknown. A new `framing-dated-YYYYMMDD` replay fixture restores the dates from `historical-readings.json` with their provenance, under its own `materialHash`.
- **Why:** the corpus fix restores this lot's measurement; the explicit `null` covers live searches where Exa returns no date, so the model knows a date is missing before ranking an announcement as the latest.
- **Set aside:** B (fixture only) leaves the live case ambiguous; C (byline parser) fits one site.

### D1c. What the Start card shows — resolved: one block under the scope

- **Chosen:** while the event is open, the Start card shows the app-written D1a sentence once, under the scope, with a collapsed "Cited passages" disclosure listing each candidate's label, publisher, date and excerpt. The per-question "Condition" disclosure is removed. After the analyst answers, the existing "You clarified" disclosure takes this slot. Mockup: [05-d1c-start-card-mockup.html](05-d1c-start-card-mockup.html); its colours and styling are to be settled with `workbench-frontend` and `DESIGN.md` during implementation.
- **Why:** research can launch before the answer (`PRODUCT.md:53`), so the card itself must say once that the program covers several readings. One block replaces one disclosure per question, and the sources become visible.
- **Set aside:** B, sources under each question's "Read more", repeats the same passages across questions. C, nothing on the card, lets the analyst launch without seeing that the program covers two readings.

### D1b. How a candidate's question reads downstream — resolved: the question names its event

- **Chosen:** a candidate's question names its event in its own text ("Does the October 15, 2026 acquisition agreement change …?") and reaches the research plan, the research brief and the Sources needs unchanged. No `If`, prefix or added sentence. The link to the candidate stays in `candidates[].questionIds`.
- **Why:** research-plan prompts and Sources needs are read one by one (`claimGeneration.ts:148`, `sources.ts:327`), so each question must stand alone. A question about a named event is worth answering whatever the analyst meant; whether that event is the one in the request is carried once by the D1a sentence.
- **Set aside:** B, an app prefix "For <label>: …", repeats the event when the question already names it. C, the `If` clause, is the current source of confusion. Remaining risk: a question that fails to name its event is visible on the card and still linked structurally.

### D1a. Where the uncertainty lives — resolved: once per program

- **Chosen:** the open event stores `eventPhrase` (the analyst's exact words, checked against the request) and `candidates[{ id, label, references, questionIds }]`. v16 has no `hypothesis` field. The app writes the only sentence about the uncertainty, from a fixed template; the model contributes candidate labels only, and the server refuses a label that contains `eventPhrase`.
- **Why:** the ambiguity belongs to the request, not to one question. No field remains where the model could state what the analyst meant, and synthesis receives the open status once, in the research brief.
- **Set aside:** B, a per-question `hypothesis` with stricter instructions, is the v6–v15 pattern that failed with the rule in context (ccc-v15-fix). Remaining risk: a mislabelled candidate (wrong date, for example) stays possible, but it sits beside its cited passages, where the analyst can check it.

Also rejected in the thread: server-written "If the analyst meant …" (reads as a deduction); per-question "Applies only to …, which has not been confirmed …" (jargon that repeats the question); a "Candidate event — not confirmed by you" block on each card (overloads the card).

## Patterns to Follow

- **Verbatim anchor.** `requireActivityAnchor` (`convex/domain/framingProvenance.ts:508-575`) checks `activityExcerpt` against the request; `eventPhrase` follows it. Tests: `workbench-framing-attribution.test.ts`.
- **Request shape vs stored shape.** `attributedOpenEventInput` (`framingContracts.ts:29-43`) is request-only and unfolded by `prepareAttributedFraming` (`framingProvenance.ts:711-857`). v16 adds a stored member to `framingEventBasis` (`framingContracts.ts:107-115`); readers of v5–v15 members stay as they are. Shape guards: `workbench-framing-attribution.test.ts:380`, `workbench-framing-receipts.test.ts:1502`.
- **Labelled cited event.** `documentaryPublicEvent = adoptedDocumentaryBasis.extend({ label })` (`framingContracts.ts:25-27`) is the shape of one candidate.
- **One renderer.** `formatConditionalQuestion` and `displayedQuestionCondition` (`framingCondition.ts:23-49`) stay the single owners; the uncertainty sentence joins them. Consumers: `researchContext.ts:26-38`, `researchPlanning.ts:78-87`, `sources.ts:312-333`, `sourcesAgent.ts:565-585`, `connected-start-workspace.tsx:669-681`.
- **New definition version.** `replaceRetained` in `workbenchAgent.ts`, catalog entries, version predicates (`workbenchContracts.ts:534-570`), skill package `research-methods-v7`, regenerated Pi profiles. Tests: `agent-definition-selection.test.ts`, `agent-skills.test.ts`, `pi-input-capacity.test.ts`.
