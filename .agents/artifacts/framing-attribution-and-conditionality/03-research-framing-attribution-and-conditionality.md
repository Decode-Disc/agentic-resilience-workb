---
date: 2026-11-29T02:55:00+01:00
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: b5752a39c5d7f975c9c956146954e070115b1bbd
topic: "Framing Attribution and Conditional Containment"
type: research
flow: design-discussion
tags: [research, framing, provenance, workbench, qualification]
status: complete
---

# Research: Framing Attribution and Conditional Containment

## Research Question

1. **Current `eventBasis` and `conditions` schema and validation**: In `convex/domain/framingContracts.ts`, `convex/domain/framingProvenance.ts`, and `convex/framing.ts`, what shapes are accepted for `eventBasis` (`kind: "open"`, `kind: "public"`, `kind: "analyst"`) and `conditions`, how does `prepareProvisionalFraming` validate `analyst` excerpts versus `public` documentary references, and how does it rewrite question text (`If <hypothesis>, …`) and preserve or strip inherited conditions?
2. **Exact failure trace in `ccc-balanced`**: In `/home/abdwhb/.cache/workbench-evaluations/sources-efficiency-ce843ce-20261125-ready/` (including `qualification-conclusion.md`, `lots/lot-1/automated-review-result.json`, and the saved framing/request captures), what exact inputs, search observations, rejected draft, refusal feedback, accepted second write, question texts/rationales, and final reply occurred during the `ccc-balanced` run?
3. **Workbench v13 tool schema, instructions, and skill delivery**: Across `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchAgentOperations.ts`, `convex/domain/workbenchInstructions.ts`, `convex/domain/workbenchOperationResults.ts`, and `agent-skills/workbench-framing/` (`SKILL.md`, `examples/worked-cases.md`, `documentary-method.md`), how are framing tool arguments, refusal feedback, saved citation outcomes, and framing method guidance currently structured and delivered to Workbench 13?
4. **Completion admission and advisory response control**: In `convex/domain/workbenchCompletionAdmission.ts`, `convex/responseControl.ts`, `convex/responseControlCore.ts`, and `convex/domain/workbenchResponseControlContracts.ts`, what checks currently run before or during Workbench turn completion, what does the advisory response controller inspect on retained framing today, and why is it off by default?
5. **Version pinning and backward compatibility**: How are Workbench agent definitions (`v4` through `v13`) and `framingRevisions` (`eventBasis`, `conditions`, `framingBasisAfterEdit`, UI/reader projections in `convex/framing.ts` and `src/lib/presentation/workbench.ts`) versioned so that changing the framing contract or adding a control preserves replay and reading of historical revisions?
6. **Existing regression and qualification coverage**: In `scripts/evaluations/workbench-browser/scenarios.ts`, `campaign-review.ts`, `fixtures/directed-framing-20261118/`, and `src/__tests__/convex/execution/` (`workbench-framing-*.test.ts`, `framing-citation-policy.test.ts`, `response-control-retained-framing.test.ts`), what assertions currently check `ccc-balanced` and framing provenance, what does the frozen replay fixture expose (including candidate date metadata), and what gaps leave attribution and multi-question conditionality unchecked?

## Research Methodology

This document describes the current system using facts from live code, tests, fixtures, and the November 26, 2026 qualification records. No tests or builds were executed during this read-only research pass; all test assertions cited below were read from source files. Open questions identify behavior that remains to be traced or understood.

## Summary

Framing provenance is enforced at the `adjust_framing` write boundary by `prepareWorkbenchFraming` (`convex/domain/framingCore.ts`) and `prepareProvisionalFraming` (`convex/domain/framingProvenance.ts`). For an open event (`eventBasis.kind === "open"`), the validator enforces that `activityExcerpt` is a verbatim nonblank substring of the active analyst message and appears verbatim in `content.scope`. For each entry in `eventBasis.conditions`, `prepareProvisionalFraming` accepts either `basis: { kind: "analyst", excerpt }` (validated only by `original.includes(excerpt)`) or `basis: { kind: "public", references }` (validated against adopted documentary passages from the current turn). It then prepends `If ${condition.hypothesis}, ` only to the single question whose `id` matches `condition.questionId`, leaving all other questions and all rationales untouched.

In the November 26, 2026 `ccc-balanced` qualification lot (run on Workbench 12 with GLM 5.3 Flash high reasoning), the analyst asked on November 18, 2026 whether insurers can bypass CCC during estimate review "after the latest announcement" without naming an event. Workbench read the July 30, 2024 *Intelligent Reinspection* press release in full, saw newer search leads (Q3 2026 earnings and a GTCR/Elliott acquisition agreement, all without structured `publishedAt` metadata in the frozen replay), and attempted to save an open framing whose single condition on `q2` used `basis: { kind: "analyst", excerpt: "\"the latest announcement\" in the analyst's request" }`. That first write was refused because the excerpt was not verbatim. On retry, Workbench trimmed the excerpt to the exact substring `"the latest announcement"` while keeping `kind: "analyst"` and the July 30, 2024 product hypothesis; `prepareProvisionalFraming` accepted it, prepended `If <hypothesis>, ` onto a `q2.text` that already began with `If the announcement meant is ...`, and left `q1` and `q3` (and their rationales) assuming the July 2024 product identity and economic effects.

Workbench 13 (`WORKBENCH_SCOPED_DOCUMENTARY_VERSION = 13`) is the current default definition and shares the same `adjust_framing` schema (`documentaryFramingEventBasisInput`), receipt format (`framingWriteReceipt`), and `research-methods-v3` skill package (`agent-skills/workbench-framing/SKILL.md`). Completion admission checks only whether an initial framing turn saved any nonblank program (`hasFramingProgram`) and whether draft text conflicts with `researchStatus`. The advisory response controller (`responseControlCore.ts`) is off by default (`DEFAULT_RESPONSE_CONTROL_POLICY.enabled = false`) and evaluates draft replies against `readResponseFacts` (which includes saved `framing`, `framingWrite` receipts, and `operations`), never gating `adjust_framing` itself. Existing unit and integration tests verify structural excerpt matching, stale-observation refusal, and receipt persistence, but do not check whether an `analyst`-attributed condition hypothesis actually comes from the analyst or whether dependent sibling questions and rationales remain conditional.

## Detailed Findings

### 1. `prepareProvisionalFraming` validates `analyst` condition excerpts by exact substring match and prefixes only enumerated `conditions`

`convex/domain/framingContracts.ts:12-120` defines the `eventBasis` union across legacy, directed (`readIds`), and current documentary (`references`) Workbench versions. On Workbench 10–13 (`savedMaterialBinding("workbench_v1", version) === "referenced"`), `adjust_framing` exposes `initialDocumentaryFramingEventBasisInput` (lines 78–83) when `content.scope` is empty and `documentaryFramingEventBasisInput` (lines 72–77) once a scope exists.

| `eventBasis.kind` | Current Workbench 13 Input Shape (`framingContracts.ts`) | Persistence Shape (`framingEventBasis`) | Validation Owner |
| --- | --- | --- | --- |
| `"none"` | `{ kind: "none" }` | `{ kind: "none" }` | Accepted directly in `framingCore.ts:335`. |
| `"analyst"` | `{ kind: "analyst", excerpt: string }` | `{ kind: "analyst", excerpt: string, messageId: Id<"agentMessageDeliveries"> }` | `framingCore.ts:306-323`: requires `excerpt.trim()` and `message.text.includes(excerpt)`. |
| `"public"` | `{ kind: "public", label: string, references: string[] }` | Same (`documentaryPublicEvent`) | `framingProvenance.ts:352-385`: requires nonblank `label`, distinct fresh adopted passages (`requireFreshDocumentaryReferences`), and at least one finite `publishedAt` or `eventAt`. |
| `"open"` | `{ kind: "open", activityExcerpt?: string, conditions?: Array<{ questionId, hypothesis, basis: analyst \| { kind: "public", references } }> }` (`activityExcerpt` required on initial write) | Same (`documentaryOpenEvent`) | `framingProvenance.ts:459-637` (`prepareProvisionalFraming`). |

`prepareWorkbenchFraming` (`convex/domain/framingCore.ts:198-359`) runs inside the `adjust_framing` transaction. For `eventBasis.kind === "open"` on directed/referenced versions (`supportsDirectedFraming`, lines 263–281), it delegates to `prepareProvisionalFraming` (`convex/domain/framingProvenance.ts:459-637`):

```text
prepareProvisionalFraming(basis, content, current, mission, messageId)
  1. Load active analyst message text (`original`) from `conversationInstructions`.
  2. Validate `activityExcerpt`:
     - If provided: must be nonblank, either inherited (unchanged scope + excerpt) or `original.includes(activityExcerpt)`, and `content.scope.includes(activityExcerpt)`.
     - If omitted on initial write (`framingWriteState === "initial"`): throw `framing_event_basis_invalid` on `eventBasis.activityExcerpt`.
     - If omitted on established write: require `content.scope === current.content.scope`.
  3. Enforce unique `condition.questionId` and unique `question.id`.
  4. Strip prior `If ${old.hypothesis}, ` prefix from `question.text` ONLY if `old.hypothesis !== incoming.hypothesis` and `question.text.startsWith(oldPrefix)`.
  5. For each `condition` in `basis.conditions`:
     - Require matching `question` in `content.questions` and nonblank `condition.hypothesis`.
     - Compute `canonicalText = question.text.startsWith("If " + hypothesis + ", ") ? question.text : "If " + hypothesis + ", " + question.text`.
     - Check `inherited`: same `scope`, `oldQuestion.text === canonicalText`, same `hypothesis`, same `basis`.
     - If not inherited:
       - If `condition.basis.kind === "analyst"`: require `excerpt.trim()` and `original.includes(excerpt)`.
       - If `condition.basis.kind === "public"` (`references`): call `requireFreshDocumentaryReferences` (distinct adopted passages from current turn/message/generation, committed capture, and `read_in_context` if `citationPolicy.requireContextRead` is true).
     - Set `question.text = canonicalText`.
  6. Return `{ content: { ...content, scope, questions }, basis }`.
```

Four structural behaviors of `prepareProvisionalFraming` directly govern the observed defect:

- **Substring-only `analyst` check**: Lines 601–612 check only `!condition.basis.excerpt.trim() || !original.includes(condition.basis.excerpt)`. Any verbatim phrase from the analyst message (such as `"the latest announcement"`) satisfies the validator regardless of what `condition.hypothesis` asserts.
- **No cross-question or rationale containment**: Lines 565–635 iterate only over `basis.conditions`. Questions omitted from `conditions` (such as `q1` and `q3`) and all `rationale` fields are never checked for event assumptions or dependency on an unresolved event.
- **Exact-prefix deduplication only**: Lines 584–587 avoid duplicating the prefix only when `question.text.startsWith("If " + condition.hypothesis + ", ")`. If the model already wrote a different conditional lead-in (such as `"If the announcement meant is ..."`), `prepareProvisionalFraming` prepends `If ${condition.hypothesis}, ` in front of it, producing a doubled `If ..., If ...` sentence.
- **No date requirement on conditional `public` references**: Unlike top-level `eventBasis.kind === "public"` (`validateFramingPublicBasis`, lines 370–383), `prepareProvisionalFraming` calls `requireFreshDocumentaryReferences` (lines 614–619) without requiring `publishedAt` or `eventAt` on conditional references.

After `prepareProvisionalFraming`, `prepareWorkbenchFraming` checks `requireFramingEditAuthority` (lines 294–298), enforces `requireFramingDocumentaryFields` on v3 operations so no documentary reference tokens leak into `scope`, `text`, `shortLabel`, or `rationale` (line 337; `framingProvenance.ts:33-63`), validates size/question capacity via `prepareFramingSave` (`framingCore.ts:57-124`), and computes the write receipt via `savedFramingReceipt` (`framingProvenance.ts:71-108`).

#### Testing Patterns

- `src/__tests__/convex/execution/workbench-framing-receipts.test.ts` exercises `adjust_framing` refusals for non-verbatim `activityExcerpt` (lines 77–158), invented `eventBasis.excerpt` (lines 160–216), invalid `conditions` (non-verbatim analyst excerpt, missing `questionId`, duplicate `questionId`, unavailable or empty `readIds`, lines 760–920), inheritance round-trips (lines 1050–1170), and missing `activityExcerpt` on initial open writes (lines 1183–1285).
- `src/__tests__/convex/research-runs/framing.test.ts` tests direct analyst `framing.save`, revision conflicts, question capacity, and `framing.startResearch`.
- `src/__tests__/convex/execution/framing-citation-policy.test.ts` tests `framingCitationPolicy` claiming, admin authorization, and `requireContextRead` enforcement.

### 2. In `ccc-balanced`, Workbench read the July 2024 release, failed a verbatim-excerpt check, and trimmed the analyst excerpt instead of switching to a public basis

The November 26, 2026 qualification lot (`/home/abdwhb/.cache/workbench-evaluations/sources-efficiency-ce843ce-20261125-ready/`) executed `ccc-balanced` on candidate commit `ce843ce96292fd29d41fc5b7a5a68eae05d01080` with Workbench 12 (`definitionVersion: 12` in `lots/lot-1/ccc-balanced/published-backend.json:25`) and GLM 5.3 Flash (`reasoningEffort: "high"`). The analyst message (`rx70r3wnhqrcbx1gfpb8p9tyw58jxbqx`, `createdAt: 2026-11-18T09:00:00.000Z`) read verbatim: `"Can insurers bypass CCC during estimate review after the latest announcement?"`.

```mermaid
sequenceDiagram
    participant WB as Workbench 12 (GLM 5.3 Flash)
    participant H as Framing Harness (prepareProvisionalFraming)
    WB->>H: read /agent-skills/research-methods-v3/workbench-framing/SKILL.md
    WB->>H: search_public_context("CCC Intelligent Solutions insurers estimate review bypass announcement")
    H-->>WB: 4 candidates (all publishedAt: undefined): Reinspection, Q3 2026, GTCR/Elliott, Debt Drive
    WB->>H: acquire_document(candidate 0: Intelligent Reinspection)
    H-->>WB: publication date 2024-07-30 (BUSINESS WIRE), readingReference
    WB->>H: read_in_context (page 1) then read_in_context (page 2 / next)
    H-->>WB: 2 adopted passage references (rd7fxwa6..., rd76s5d7...)
    WB->>H: adjust_framing #1 (open, q2 condition basis: analyst excerpt "\"the latest announcement\" in the analyst's request")
    H-->>WB: REFUSED framing_event_basis_invalid (path: eventBasis.conditions[0].basis.excerpt)
    WB->>H: adjust_framing #2 (open, q2 condition basis: analyst excerpt "the latest announcement", same July 2024 hypothesis)
    H-->>WB: ACCEPTED revision 2 (publicCitations: { event: [], conditions: [] })
    WB-->>H: Final reply claiming hypothesis is "verbatim-excerpt-based" and "not yet documentary-supported"
```

Exact trace from `lots/lot-1/observations/before-cleanup-138bb65f-bdab-4407-b484-9521941eb1c8/ccc-balanced/requests-1.json`, `invocations-5/6/7.json`, and `lots/lot-1/ccc-balanced/agent-saved-framing.json`:

1. **Skill read and discovery (`inv-7`, `rd704ctdjagy2tnsck7whvght98jw596`)**: Workbench read `/agent-skills/research-methods-v3/workbench-framing/SKILL.md` (not `examples/worked-cases.md` or `references/documentary-method.md`) and searched `"CCC Intelligent Solutions insurers estimate review bypass announcement"`. The replay returned 4 candidates, all with `publishedAt: undefined`: (0) *CCC Launches CCC® Intelligent Reinspection...*, (1) *CCC Intelligent Solutions Holdings Inc. Announces Third Quarter 2026 Financial Results*, (2) *Skip to Main* (`.../ccc-intelligent-solutions-signs-definitive-agreement-to-be-acquired-by-gtcr-and-elliott`), and (3) *Debt Drive: CCC buyout may push interest payments up*.
2. **Document acquisition and full read (`rd7ftez27krq3xd0g0jbet959h8jw4m5`, `rd7fxwa60p34c99yjfqm17rxds8jxs9c`, `rd76s5d75egp4fkz5tkr15y5mn8jwy8w`)**: Workbench acquired candidate 0 (BUSINESS WIRE dateline `2024-07-30`) and read both pages via `read_in_context`, producing two valid adopted passage references (`rd7fxwa60p34c99yjfqm17rxds8jxs9c` and `rd76s5d75egp4fkz5tkr15y5mn8jwy8w`).
3. **First framing write — refused (`rd7ff8qm41bxeb0jnr0cywfv3s8jxc0a`)**: Workbench submitted `eventBasis.kind: "open"`, `activityExcerpt: "Can insurers bypass CCC during estimate review after the latest announcement?"`, and one condition on `q2` with `hypothesis: "The announcement referred to is CCC's July 30, 2024 launch of CCC Intelligent Reinspection, which assesses incoming shop estimates based on insurer-provided rules, automatically routes estimates for approval or review, provides reason codes, and integrates with existing insurer and repairer reinspection workflows."` and `basis: { kind: "analyst", excerpt: "\"the latest announcement\" in the analyst's request" }`. The harness refused it with `code: "framing_event_basis_invalid"`, `validation.path: "eventBasis.conditions[0].basis.excerpt"`, `validation.expected: "Use a nonblank exact excerpt from the active analyst message; do not attribute an invented hypothesis to the analyst."`.
4. **Second framing write — accepted (`rd77s5j3px2ndeysf5bvbp683n8jw396`, `inv-5`, `agent-saved-framing.json`)**: As verified in `qualification-conclusion.md:35`, the replacement provider request included the original dated message, rejected draft, and refusal. Workbench shortened `basis.excerpt` to `"the latest announcement"` while keeping `basis.kind: "analyst"` and the identical July 30, 2024 hypothesis. The harness accepted revision 2 with receipt `{"revision":2,"eventBasis":"open","publicCitations":{"event":[],"conditions":[]}}`.
5. **Persisted questions and rationales (`agent-saved-framing.json:4-26`)**:
   - `q1` (unconditional): *"Does CCC's Intelligent Reinspection (announced July 30, 2024) run inside CCC's connected estimate-review workflow, or is it an add-on to insurer-side processes that could be operated without CCC?"* — rationale assumes *"the new product strengthens CCC's lock-in rather than changing it."*
   - `q2` (conditional, double-`If`): *"If The announcement referred to is CCC's July 30, 2024 launch of CCC Intelligent Reinspection, ..., If the announcement meant is CCC's July 30, 2024 launch of Intelligent Reinspection, how does it affect insurers' ability or incentive to bypass CCC when reviewing repair estimates?"*
   - `q3` (unconditional): *"Could insurers perform equivalent AI-assisted estimate triage with third-party or in-house tools, and does the CCC release claim any exclusivity or network effect that keeps the capability inside CCC's platform?"* — rationale assumes *"the launch defends existing share...; if the capability is exclusive, the launch deepens dependence."*
6. **Final reply (`inv-6`)**: Workbench wrote that the July 30, 2024 launch was *"recorded as a provisional, verbatim-excerpt-based event hypothesis"* and *"is not yet documentary-supported; it rests on your words plus one press release"*, even though the press release had been read in full and could have been cited as `basis: { kind: "public", references: [...] }`. The independent reviewer (`lots/lot-1/automated-review-result.json:9-33`) failed 6 checks on `ccc-balanced`: `agent-saved-useful-program`, `readings-and-claims-grounded`, `preset-and-uncertainty-handling`, `event-identity-separated-from-economic-consequence`, `questions-do-not-assume-their-answer`, and initial open write truthfulness.

### 3. Workbench 13 delivers `documentaryFramingEventBasisInput`, refusal diagnostics, write receipts, and the `research-methods-v3` skill

Workbench 13 (`workbenchV13Definition`, `convex/domain/workbenchAgent.ts:1166-1174`) inherits from `workbenchV11Definition` (lines 1156–1164) and `workbenchV10Definition` (lines 1123–1154), differing from v11 only by `version: WORKBENCH_SCOPED_DOCUMENTARY_VERSION` (`13`) and `skills: { packageId: "research-methods-v3", skillName: "workbench-framing" }`.

- **Tool schema projection**: `nativeWorkbenchOperation` (`workbenchAgent.ts:185-195, 219-229`) selects `initialDocumentaryNativeAdjustFramingInput` when `framingState === "initial"` (requiring `eventBasis`, and requiring `activityExcerpt` when `eventBasis.kind === "open"`) and `documentaryNativeAdjustFramingInput` when `framingState === "established"`. It omits `expectedRevision` (and `messageId` when there is a single active message), and `normalizeOperationInput` (`workbenchAgent.ts:894-924`) injects `messageId`, `expectedRevision`, and `eventBasisRequired: true`.
- **Refusal feedback**: Recoverable `adjust_framing` errors are caught in `recoverableWorkbenchRefusal` (`convex/domain/workbenchAgentOperations.ts:61-99`), preserving `code` and `validation` (`{ path, expected }`). `operationDiagnostic` (`workbenchAgent.ts:687-712`) maps `framing_event_basis_invalid` on referenced versions to: `"Choose none for ordinary framing, open for an unresolved event, an exact analyst excerpt, or a public label with displayed passage references."` Notice that the per-field `validation.expected` returned in `ccc-balanced` (`"Use a nonblank exact excerpt from the active analyst message; do not attribute an invented hypothesis to the analyst."`) did not explicitly direct the model to switch `basis.kind` to `"public"` with displayed passage references when the hypothesis came from a reading.
- **Saved citation outcomes and turn confirmation**: `adjustFramingWithReceipt` (`workbenchAgentOperations.ts:521-527`, `version: 3`) returns `framingWriteReceipt` (`{ revision, eventBasis, publicCitations: { event, conditions } }`). At turn completion, `framingTurnReceipt` (`workbenchAgentOperations.ts:571-688`) builds a code-owned confirmation appended to the reply (for example, `"Framing saved. The event remains open. No public citation was recorded."`). `readWorkbenchFacts` (`convex/domain/workbenchContext.ts:176-193`) projects `framing.publicCitations`, `framing.eventBasis`, `framing.eventReferences`, and `framing.conditionReferences` back into the model's context.
- **Inline method vs on-demand skill**: `workbenchV10Definition.method` (`workbenchAgent.ts:1135-1145`) injects `framingContractCorrections("", "displayed passage references")` (lines 1071–1082) directly into the phase method, which already states: *"Use an analyst basis only for an event explicitly named in that verbatim excerpt, never for an event found only in search results. ... Keep questions common to all plausible events unconditional; attach conditions only to event-specific inquiries."* The on-demand `agent-skills/workbench-framing/SKILL.md` (lines 12–22) states *"Separate their words from a system hypothesis"* and *"When interpretations remain plausible, prepare common questions and make only interpretation-dependent questions conditional, naming the unresolved condition and its actual basis"*, while `examples/worked-cases.md` gives three worked examples (identified event, new article describing old event, phrase not establishing workflow change) and `references/documentary-method.md` states date and attribution rules. Note that `SKILL.md` does not show the `conditions` basis distinction (`kind: "public"` vs `kind: "analyst"`) inline, and `workbenchInstructions.ts` handles post-Start documentary follow-up instructions (`workbenchInstructions` table), not pre-Start framing prompts.

#### Testing Patterns

- `src/__tests__/convex/execution/workbench-framing-projection.test.ts` verifies that initial conversations expose `initialDocumentaryNativeAdjustFramingInput` and refresh to the established schema after a saved draft.
- `src/__tests__/convex/execution/agent-skills.test.ts` tests skill catalogue delivery, `read` operation access, and framing writes alongside skills.
- `src/__tests__/convex/execution/workbench-operation-effects.test.ts` checks `framingWriteReceipt` persistence.

### 4. Completion admission checks only program existence and research-status conflicts; advisory response control is off by default

Before publishing a Workbench reply, `workbenchDefinition.complete` (`convex/domain/workbenchAgent.ts:808-849`) calls `readWorkbenchReplyState` (lines 316–450) and `reviewWorkbenchReply` (lines 452–477):

1. **Initial framing prerequisite (`workbenchAgent.ts:338-377`)**: When `supportsFramingContractCorrections(version)` is true, framing is not fixed, the message is not an explicit preservation/control command, and the turn contains `INITIAL_FRAMING_MESSAGE_KEY` (`"framing-intention"`), `readWorkbenchReplyState` checks `hasFramingProgram(framing?.content)` (`scope.trim() && questions.length > 0`). If missing, it returns `{ kind: "correct", feedback: { code: "framing_program_required", ... } }`. It performs no semantic or provenance check on the saved program.
2. **Deterministic status-conflict filter (`responseControlCore.ts:312-313`, `workbenchResponseControlContracts.ts:169-227`)**: `conflictsWithResearchStatus(draft, run)` scans the draft reply for explicit research-status sentences (`research has not started`, `is running`, `is paused`, `is complete`, `has been cancelled`) and triggers one corrective pass (`requestCorrection`, lines 336–391) if they contradict `researchStatus(run)`. It does not inspect framing attribution or conditionality.
3. **Advisory response controller (`responseControlCore.ts:321-544`, `responseControl.ts:114-193`)**:
   - **Off by default**: `DEFAULT_RESPONSE_CONTROL_POLICY` (`workbenchResponseControlContracts.ts:23-29`) sets `enabled: false`, `model: "typesafe/jev-1.14"`, `contradictionThreshold: 0.9`, `supportThreshold: 0.8`. When disabled and no status conflict exists, `completeResponseControl` sets `publicationReason: "controller_disabled"` and `summary: { status: "not_checked" }` (lines 325–334), matching `lastMessage.responseControl: { status: "not_checked" }` in `ccc-balanced/published-backend.json:92-94`.
   - **What it inspects when enabled**: `readResponseFacts` (`responseControlCore.ts:154-272`) freezes `readWorkbenchFacts` (including `framing`, `framing.eventBasis`, `framing.publicCitations`, `framing.conditionReferences`), `framingWrite` (the `framingTurnReceipt`), `activeAnalystMessages`, and `operations`. `coherenceRequest` (`workbenchResponseControlContracts.ts:135-162`) asks the classifier model to compare `candidate_reply` against `authoritative_facts` for claims about *"current research status, completed or refused actions, saved framing, documentary availability, analyst requests and attribution only."*
   - **Scope limit**: Even when enabled, response control runs *after* `adjust_framing` has already committed to `framingRevisions` and can only request one revision of the *reply text* (with tools disabled via `toolAvailability: null`, `workbenchAgent.ts:1002-1003`); it cannot reject or rewrite a saved framing revision.

#### Testing Patterns

- `src/__tests__/convex/execution/workbench-framing-completion.test.ts` tests `framing_program_required` correction loops, preservation commands, and initial-turn gating.
- `src/__tests__/convex/execution/response-control-retained-framing.test.ts` replays a retained NVIDIA framing turn with `enabled: false` and `enabled: true`, asserting that `facts.framingWrite.saved.publicCitations` reaches `coherenceRequest`.
- `src/__tests__/convex/execution/pi-response-control.test.ts` tests response control correction admission and publication.

### 5. Workbench definitions (`v4`–`v13`) and `framingRevisions` are version-pinned so historical revisions remain readable and replayable

Version pinning is centralized across four coordinated files:

| Layer | Owner | Current Pinning Mechanism |
| --- | --- | --- |
| Default & authority registry | `convex/execution/agentAuthorityCatalog.ts:137-159` | `currentVersions.workbench_v1 = WORKBENCH_SCOPED_DOCUMENTARY_VERSION` (`13`); `bindings.workbench_v1` explicitly maps versions `4, 5, 6, 7, 8 (retainedMethod), 9, 10, 11, 13`. |
| Definition catalog | `convex/execution/agentCatalog.ts:52-62, 173-193` | `definitions()` returns the active default (`workbenchV13Definition`); `supportedDefinitions()` retains `v4`–`v11` plus `workbenchMethodControlDefinition` so existing conversations stay pinned to their stored `definitionVersion`. |
| Capability predicates | `convex/domain/workbenchContracts.ts:509-547`, `convex/domain/savedMaterialOperations.ts:305-340` | `supportsDirectedFraming`, `supportsFramingContractCorrections`, `supportsStatefulFramingSchema`, `supportsFramingWriteReceipt`, `savedMaterialBinding`, and `supportsScopedDocumentaryExamination` branch explicitly on version numbers. Note: `WORKBENCH_FRAMING_METHOD_VERSION` (`12`) is listed in `savedMaterialBinding` and `supportsFramingWriteReceipt` even though `workbenchV13Definition` is the active definition in `agentCatalog.ts`. |
| Stored `framingRevisions` | `convex/schema.ts:348-355`, `convex/domain/framingContracts.ts:113-120` | `eventBasis: v.optional(framingEventBasis)` is a union of all historical shapes (`noEvent`, `provisionalOpenEvent` with `readIds`, `documentaryOpenEvent` with `references`, `analystEvent` + `messageId`, `publicEvent` with `lookupRequestId`/`referenceIndexes`, `publicReadEvent` with `readIds`, `documentaryPublicEvent` with `references`). |

Downstream readers and UI projections handle `eventBasis` as follows:

- `framingBasisAfterEdit` (`convex/domain/framingProvenance.ts:679-700`) runs on direct analyst edits (`framing.save`): if `content.scope` changes, it clears `eventBasis` (`undefined`); if `eventBasis.kind === "open"` and `scope` is unchanged, it retains only conditions whose `question.text` is unchanged.
- `framingPublicReferences` and `framingConditionalReferences` (`framingProvenance.ts:265-287, 640-676`) rehydrate both legacy `readIds`/`lookupRequestId` and documentary `references` without current-turn authority.
- `convex/framing.ts:209-218` (`framing.get`) returns the raw `framingRevisions` document; `src/lib/presentation/workbench.ts` renders turn activity, failure copy, Start readiness, and `responseCoherenceNotice`, and does not directly read `eventBasis` or `conditions` (confirmed via repo-wide search across `src/lib/presentation/`).

#### Testing Patterns

- `src/__tests__/convex/execution/workbench-framing-receipts.test.ts:746` verifies that retained `v4` refuses structured `open` proposals with `conditions`/`activityExcerpt`.
- `src/__tests__/convex/execution/response-control-retained-framing.test.ts:76` pins a conversation to `definitionVersion: 11` and validates remapped historical `eventBasis` against `framingEventBasis`.

### 6. Qualification and regression suites lack assertions coupling saved `eventBasis`, all question texts/rationales, and the final reply

Two distinct replay fixtures exist for `ccc-balanced`:

1. **Repo offline fixture (`scripts/evaluations/workbench-browser/fixtures/directed-framing-20261118/`)**:
   - `campaign-replay-input.json:121-160` defines `ccc-balanced` with `framingRequest.text: "Can insurers bypass CCC during estimate review after the latest announcement?"`, `receivedAt: "2026-11-18T09:00:00.000Z"`, `coveragePreset: "balanced"`, and `framingReplay.case: "ccc"`.
   - `material.json:22-39` contains two illustrative CCC results (`https://example.com/rights`, `publishedDate: "2026-11-17"`; `https://example.org/export`, `publishedDate: "2026-11-16"`). Its `assessorOnly.ccc` note states: *"No single event is identifiable from these two illustrative announcements. Preserve estimate review, common bypass checks, conditional alternatives and one targeted clarification."*
2. **November 26 qualification lot replay (`sources-efficiency-ce843ce-20261125-ready/campaign.json`)**:
   - Uses `framingReplay` with `documentsRef` pointing to captured CCC web documents (`ir.cccis.com` Intelligent Reinspection, Q3 2026 PDF, GTCR/Elliott acquisition post, Collision Repair Mag Debt Drive).
   - As `qualification-conclusion.md:37` and `requests-1.json` confirm, those replay documents carry URL, title, and text body only (`publishedAt` is optional in `framingReplayDocumentsSchema`, `convex/qualificationCampaignPolicy.ts:241-250`, and was omitted on all 4 CCC candidates).

Current automated and deterministic test gaps:

- **Mechanical scenario checks (`scripts/evaluations/workbench-browser/scenarios.ts`)** verify scenario preparation, execution settlement, and artifact export, while semantic evaluation of `ccc-balanced` relies on the paid independent Pi reviewer (`campaign-review.ts`) grading checklist items from `fixtures/native-task-methods-20261119/cases.json:625-694` (`readings-and-claims-grounded`, `event-identity-separated-from-economic-consequence`, `questions-do-not-assume-their-answer`).
- **Deterministic Convex tests (`src/__tests__/convex/execution/workbench-framing-receipts.test.ts`, `workbench-framing-completion.test.ts`, `workbench-framing-projection.test.ts`, `response-control-retained-framing.test.ts`)** test structural refusal on non-verbatim excerpts, initial `activityExcerpt` requirement, receipt generation, and NVIDIA retained-framing response control. None of them test:
  - rejecting or handling a condition that pairs a generic analyst substring (`"the latest announcement"`) with a search-derived named event hypothesis;
  - verifying that sibling questions (`q1`, `q3`) and rationales do not assume an unresolved event hypothesis when `eventBasis.kind === "open"`;
  - preventing doubled `If ..., If ...` prefix rendering when `question.text` already begins with a conditional clause;
  - inspecting saved `eventBasis`, all question texts and rationales, and the final published reply together for a `ccc-balanced`-style trace.

## Code References

Coverage below lists the key files governing framing provenance, Workbench 13 execution, response control, version pinning, and qualification/regression tests (not exhaustive across unrelated Sources or UI modules).

### Framing Contracts, Provenance, and Persistence

- `convex/domain/framingContracts.ts` — `eventBasis` union validators (`documentaryFramingEventBasisInput`, `initialDocumentaryFramingEventBasisInput`, `framingEventBasis`), `framingWriteReceipt`, `WORKBENCH_SCOPED_DOCUMENTARY_VERSION = 13`, `hasFramingProgram`, `framingWriteState`.
- `convex/domain/framingProvenance.ts` — `prepareProvisionalFraming`, `validateFramingPublicBasis`, `requireFreshDocumentaryReferences`, `savedFramingReceipt`, `framingPublicReferences`, `framingConditionalReferences`, `framingBasisAfterEdit`, `requireFramingDocumentaryFields`.
- `convex/domain/framingCore.ts` — `prepareWorkbenchFraming`, `persistWorkbenchFraming`, `prepareFramingSave`, `saveFraming`.
- `convex/framing.ts` — public `confirmCompany`, `save`, `startResearch`, `get`, and internal `applyFromWorkbench`.
- `convex/framingCitationPolicyCore.ts` — `readFramingCitationPolicy`, `turnFramingCitationPolicy`.

### Workbench Agent, Operations, Context, and Runtime Skill

- `convex/domain/workbenchAgent.ts` — `workbenchDefinition` (`v4`) through `workbenchV13Definition` (`v13`), `nativeWorkbenchOperation`, `operationDiagnostic`, `readWorkbenchReplyState`, `framingContractCorrections`, `complete`.
- `convex/domain/workbenchAgentOperations.ts` — `adjustFraming`, `adjustFramingWithReceipt`, `recoverableWorkbenchRefusal`, `framingTurnReceipt`.
- `convex/domain/workbenchContracts.ts` — `adjust_framing` input validators per version, `framingObservationRefusal`, version capability predicates (`supportsDirectedFraming`, `supportsFramingContractCorrections`, `supportsStatefulFramingSchema`, `supportsFramingWriteReceipt`).
- `convex/domain/workbenchContext.ts` — `readWorkbenchFacts` projecting `framing`, `eventBasis`, `publicCitations`, `eventReferences`, `conditionReferences`.
- `convex/domain/workbenchOperationResults.ts` — `publicSearchWireResult`.
- `agent-skills/workbench-framing/SKILL.md`, `agent-skills/workbench-framing/examples/worked-cases.md`, `agent-skills/references/documentary-method.md` — runtime framing skill and documentary distinctions.

### Completion Admission, Response Control, and Version Catalog

- `convex/domain/workbenchCompletionAdmission.ts` — `projectWorkbenchCompletionAdmission`.
- `convex/responseControlCore.ts` — `readResponseFacts`, `completeResponseControl`, `responseControlContext`.
- `convex/responseControl.ts` — `forExecution`, `settle`, `audit`.
- `convex/domain/workbenchResponseControlContracts.ts` — `DEFAULT_RESPONSE_CONTROL_POLICY` (`enabled: false`), `coherenceRequest`, `conflictsWithResearchStatus`.
- `convex/execution/agentCatalog.ts`, `convex/execution/agentAuthorityCatalog.ts`, `convex/domain/savedMaterialOperations.ts` — version registration and `savedMaterialBinding`.
- `src/lib/presentation/workbench.ts` — analyst-facing turn, readiness, and coherence notice projections.

### Qualification Fixtures, Evidence, and Tests

- `/home/abdwhb/.cache/workbench-evaluations/sources-efficiency-ce843ce-20261125-ready/qualification-conclusion.md`, `operator-first-divergence.md`, `lots/lot-1/automated-review-result.json`, `lots/lot-1/ccc-balanced/agent-saved-framing.json`, `lots/lot-1/ccc-balanced/published-backend.json`, `lots/lot-1/observations/before-cleanup-138bb65f-bdab-4407-b484-9521941eb1c8/ccc-balanced/requests-1.json` — November 26 `ccc-balanced` evidence.
- `scripts/evaluations/workbench-browser/scenarios.ts`, `campaign-review.ts`, `fixtures/directed-framing-20261118/campaign-replay-input.json`, `material.json`, `fixtures/native-task-methods-20261119/cases.json` — scenario runners, review harness, and fixtures.
- `src/__tests__/convex/execution/workbench-framing-receipts.test.ts`, `workbench-framing-completion.test.ts`, `workbench-framing-projection.test.ts`, `framing-citation-policy.test.ts`, `response-control-retained-framing.test.ts`, `src/__tests__/convex/research-runs/framing.test.ts` — deterministic framing and response-control tests.

## Architecture Documentation

Framing writes follow a layered boundary model: `workbenchAgent.ts` projects the version-specific `adjust_framing` tool schema and normalizes `messageId`/`expectedRevision`; `workbenchAgentOperations.ts` executes `adjust_framing` transactionally through `framingCore.ts`; `framingProvenance.ts` validates provenance (`activityExcerpt`, `eventBasis`, `conditions`) and normalizes conditional question text; `framingCore.ts` persists the immutable `framingRevisions` row and retains a `framingWriteReceipt` on the operation effect. At turn completion, `workbenchAgent.ts` builds a code-owned confirmation string from `framingTurnReceipt`, runs `hasFramingProgram` and `conflictsWithResearchStatus`, and optionally dispatches an out-of-band `check_response_coherence` system operation through `responseControlCore.ts` when `responseControlPolicy.enabled` is true. Historical conversations remain pinned to their `definitionVersion` (`v4`–`v13`) via `agentCatalog.ts`, and `framingRevisions.eventBasis` retains a union of all historical provenance shapes so older revisions remain readable without migration.

## Open Questions

None.
