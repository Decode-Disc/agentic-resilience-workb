---
type: design-discussion
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b5752a39c5d7f975c9c956146954e070115b1bbd"
flow: design-discussion
---

# Design Discussion: Framing Attribution and Conditional Containment

## Summary of the Request

Design a fix for the verified `ccc-balanced` framing attribution and conditional-containment defect from the November 26, 2026 qualification lot. The fix must prevent search-derived event hypotheses from being attributed to the analyst via generic substring excerpts (such as `"the latest announcement"`), enforce explicit per-question common-versus-conditional accounting when the event remains open, eliminate server-side `If`-prefix mutation of `question.text`, avoid brittle lexical heuristics or another prompt-only paid tuning loop, isolate legacy framing validators instead of adding dead legacy layers, and cover saved `eventBasis`, all question texts and rationales, direct analyst edits, Start handoff, and the published reply in deterministic regressions.

## Current State

When an analyst submits a dated framing question with an unnamed event (for example, `"Can insurers bypass CCC during estimate review after the latest announcement?"` on November 18, 2026), Workbench searches public leads, acquires and reads candidate documents via `acquire_document` and `read_in_context`, and calls `adjust_framing` with `eventBasis.kind: "open"`.

Today, three behaviors combine to let misattributed, poorly rendered, and partially conditioned programs save cleanly:

- **Binary `analyst | public` condition basis**: `prepareProvisionalFraming` (`convex/domain/framingProvenance.ts:601-612`) validates `condition.basis.kind === "analyst"` solely by checking `original.includes(condition.basis.excerpt)`. Because `basis` is a mutually exclusive union (`analystEvent` or `adoptedDocumentaryBasis`), selecting `analyst` drops all `references` to the document Workbench read. In `ccc-balanced`, after a first refusal on a non-verbatim excerpt, the model trimmed the excerpt to `"the latest announcement"`, kept the July 30, 2024 product hypothesis, and saved revision 2 with `publicCitations: { event: [], conditions: [] }`.
- **Unclassified sibling questions and destructive `If`-prefix mutation**: `prepareProvisionalFraming` (`framingProvenance.ts:549-635`) prepends `If ${condition.hypothesis}, ` directly onto `question.text` only for the `questionId` listed in `basis.conditions` and strips it via fragile `slice(oldPrefix.length)` on later edits. In `ccc-balanced`, `q2` received a doubled `"If The announcement referred to is ... ., If the announcement meant is ..."` string, while `q1` and `q3` (and all three rationales) assumed the July 2024 *Intelligent Reinspection* product identity and economic effects without conditions.
- **Mixed active and legacy validators**: `convex/domain/framingContracts.ts` mixes active documentary validators with older `lookupRequestId`/`readIds` validators, and `readWorkbenchReplyState` (`convex/domain/workbenchAgent.ts:338-377`) checks only `hasFramingProgram` while advisory response control (`convex/responseControlCore.ts`) is off by default (`enabled: false`).

## Desired End State

When an analyst asks a question referencing an unnamed or ambiguous event and Workbench investigates public leads before saving an `open` provisional program:

- Every conditional hypothesis in `eventBasis.conditions` cites adopted public passage `references` (`kind: "public"`), while `eventBasis.activityExcerpt` remains the single verbatim anchor to the analyst's request in `content.scope`.
- On every full `open` write, Workbench explicitly partitions all questions in `content.questions` into `commonQuestionIds` (event-independent inquiries) and `conditions[].questionIds` (event-conditional inquiries, where one condition can cover multiple questions without repeating the hypothesis or passage references).
- `question.text` stays clean, unmutated prose; the condition hypothesis and public references remain structured metadata in `eventBasis.conditions` and are passed cleanly to `Sources` (`initialDocumentaryNeeds`) at Start and available to UI projections.
- Refusals on both projected schema validation (`invalid_operation_input`) and business validation (`framing_event_basis_invalid`) direct Workbench to use adopted public passage references and valid question partitions.
- Deterministic guarantees (partition integrity and `public` citation provenance) are explicitly separated from semantic qualification criteria (whether `scope`, every `question.text` and `rationale`, and the published reply actually refrain from unconditioned event assumptions).

## Scope

Included:

- Active `v14` framing contracts in `convex/domain/framingContracts.ts` and extraction of historical validators into `convex/domain/framingLegacyContracts.ts`.
- Framing provenance validation, input unfolding, and direct-edit preservation in `convex/domain/framingProvenance.ts` and `convex/domain/framingCore.ts`.
- Passing structured question conditions to `Sources` initial needs in `convex/domain/sources.ts` (`initialDocumentaryNeeds`) and its Start caller(s).
- Direct replacement of `workbenchV13Definition` with `workbenchV14Definition` (`WORKBENCH_FRAMING_ATTRIBUTION_VERSION = 14`) across `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchContracts.ts`, `convex/domain/savedMaterialOperations.ts`, `convex/execution/agentCatalog.ts`, and `convex/execution/agentAuthorityCatalog.ts`.
- Updated runtime framing skill and worked cases (`agent-skills/workbench-framing/SKILL.md`, `examples/worked-cases.md`) packaged as `research-methods-v4` via `scripts/sync-agent-skills.ts`.
- Deterministic Convex regression tests (`src/__tests__/convex/execution/`) and qualification checklist/fixture alignment (`scripts/evaluations/workbench-browser/`).

Excluded:

- Running a paid live qualification lot (requires separate explicit user authorization).
- Restoring retired Workbench `v12` or retaining `v13` as an additional legacy definition in `supportedDefinitions()`.
- Moving historical `v4`–`v11` definitions out of `convex/domain/workbenchAgent.ts` (tracked as a separate follow-up cleanup).
- Brittle lexical/NLP heuristics inside `prepareProvisionalFraming` or enabling paid advisory response control by default.
- Unrelated Sources documentary-control timeout work from the November 26 lot.

## Proposed End State Architecture

The agreed design tightens the `adjust_framing` write boundary and runtime framing method under Workbench `v14` without introducing a new orchestration layer, new stored schema branches, lexical heuristics, or an extra LLM call.

```text
Current adjust_framing ("open" event — v13):
  eventBasis.conditions[].basis : analyst(excerpt) | public(references)
    -> analyst checked only by original.includes(excerpt)
    -> mutates question.text with "If <hypothesis>, " (can double "If ..., If ...")
    -> sibling questions carry no structural classification

Agreed adjust_framing ("open" event — Workbench v14 + research-methods-v4):
  Input contract (v14):
    eventBasis.activityExcerpt   : verbatim anchor to the analyst's request (in scope)
    eventBasis.commonQuestionIds : explicit list of event-independent question IDs
    eventBasis.conditions[]      : { questionIds: string[], hypothesis, basis: { kind: "public", references } }
  Write boundary (prepareProvisionalFraming):
    1. Validate disjoint, exhaustive partition of content.questions across commonQuestionIds and conditions[].questionIds
       (conditions: [] allowed when all questions are common; each condition requires >= 1 questionId)
    2. Validate each condition's references via requireFreshDocumentaryReferences (unless inherited unchanged)
    3. Unfold grouped conditions[].questionIds into existing per-question stored conditions[{ questionId, hypothesis, basis }]
       (do NOT persist commonQuestionIds; do NOT mutate question.text)
  Stored framingRevisions (unchanged schema):
    content.questions[].text     : clean, unmutated prose
    eventBasis.conditions[]      : per-question { questionId, hypothesis, basis: { kind: "public", references } }
  Downstream consumers:
    framingBasisAfterEdit        : unchanged questions keep their per-question condition; edited/deleted drop only theirs
    savedFramingReceipt / Turn   : existing per-question receipt format + deduplicated passage rehydration
    Sources (Start handoff)      : initialDocumentaryNeeds receives structured condition hypothesis beside question.text
```

### Key Contract Boundaries

- **Deterministic guarantee vs semantic qualification**: The `v14` write boundary deterministically enforces `public`-only condition provenance, partition completeness/disjointness, fresh passage authority, and clean unmutated `question.text`. It does not deterministically prove semantic entailment (a model could still misclassify an event-dependent question as `common` or assert an unsupported economic effect in a `rationale`). Semantic containment across `scope`, every `question.text` and `rationale`, and the published reply remains an explicit qualification criterion verified against the dated analyst message and displayed passages.
- **Full write, minimal round-trip, and activity inheritance**:
  - A full `v14` `open` write requires both `commonQuestionIds` and `conditions` (with `conditions: []` valid when every question is common). Missing, duplicate, overlapping, or unknown question IDs, or an empty `questionIds` array inside a condition, are refused with field-level `validation`.
  - Minimal `{ kind: "open" }` (and the equivalent omitted-`eventBasis` path on an established unchanged scope) is reserved strictly for established, identical-content inheritance; the minimal check in `framingCore.ts:241-255` must also verify `commonQuestionIds === undefined` so a partial `v14` payload cannot masquerade as a round-trip.
  - On an established full `v14` `open` write with unchanged `content.scope` and omitted `activityExcerpt`, `prepareProvisionalFraming` carries `previous.activityExcerpt` forward rather than dropping the anchor.
- **Direct analyst edits (`framing.save` / `framingBasisAfterEdit`) and Workbench edits**:
  - Because `commonQuestionIds` is input-only and grouped conditions unfold into per-question stored entries before hashing (`prepareFramingSave`), direct analyst edits need no group-splitting logic: changing `scope` clears `eventBasis`; on an unchanged `scope`, each question whose `text` is unchanged retains its condition (including on rationale-only edits), each edited or deleted question drops only its own condition (never promoting an edited question to an asserted "common" status), and newly added analyst questions carry no condition.
  - When Workbench moves a question from common to conditional, adds a new conditional question, or changes a question's `hypothesis` or `basis`, `requireFreshDocumentaryReferences` enforces current-turn passage authority; unchanged per-question conditions inherit cleanly.
- **Analyst-named rumors vs unnamed competing events**:
  - Top-level `eventBasis: { kind: "analyst", excerpt }` remains available when the analyst explicitly names a single event without dated public support, while the `v14` inline method and `worked-cases.md` explicitly forbid falling back to top-level `analyst` with a generic phrase like `"the latest announcement"` when no event was named.
  - For unnamed or competing events without an adopted passage, Workbench keeps `eventBasis.kind: "open"`, declares common event-agnostic questions in `commonQuestionIds` (`conditions: []`), and asks one focused clarification. Adopted undated passages remain valid for conditional `open` inquiries, while top-level `eventBasis.kind: "public"` continues to require dated support.
- **Version replacement and legacy isolation**:
  - Replace `workbenchV13Definition` directly with `workbenchV14Definition` (`WORKBENCH_FRAMING_ATTRIBUTION_VERSION = 14`, skill package `research-methods-v4`), matching commit `45cb67d8` (`v12 → v13`). Update `savedMaterialBinding`, `supportsDirectedFraming`, `supportsFramingContractCorrections`, `supportsStatefulFramingSchema`, `supportsFramingWriteReceipt`, `supportsScopedDocumentaryExamination`, `agentCatalog.ts`, `agentAuthorityCatalog.ts`, and `scripts/sync-agent-skills.ts`.
  - Distinguish pinned conversation resumption (active `v14` plus existing supported `v4`–`v11`; retired `v12` and replaced `v13` conversations return `definition_version_conflict` while staying readable) from historical `framingRevisions` readability (all stored revisions remain readable).
  - Move historical framing validators (`publicEvent`, `publicReadEvent`, `provisionalOpenEvent`, `legacyFramingEventBasisInput`, `directedFramingEventBasisInput`) into `convex/domain/framingLegacyContracts.ts`, keeping `convex/domain/framingContracts.ts` focused on the active `v14` contract and `convex/schema.ts` free of new legacy branches.
- **Dual refusal diagnostics**: Because an analyst-shaped condition on `v14` fails projected input validation (`invalid_operation_input` in `invocationResponseAdoption.ts:812`) before reaching `prepareProvisionalFraming`, align actionable repair diagnostics in `workbenchAgent.ts:operationDiagnostic` for both `invalid_operation_input` and `framing_event_basis_invalid`.

## Design Questions

None. All design questions are resolved below.

## Resolved Design Questions

### 1. Condition attribution boundary for `eventBasis.kind === "open"` — Public-only `conditions[].basis`

- **Chosen approach**: On Workbench `v14`, `eventBasis.conditions[].basis` accepts only `adoptedDocumentaryBasis` (`{ kind: "public", references: string[] }`). Top-level `eventBasis.kind === "analyst"` remains available when the analyst explicitly identifies a single event without dated public support, and historical `framingRevisions` remain readable via `framingLegacyContracts.ts`.
- **Rationale**: Each field keeps one unambiguous responsibility: `eventBasis.activityExcerpt` anchors the analyst's request verbatim in `content.scope`, while `conditions[].basis` traces the adopted public passages that ground a candidate hypothesis. Removing the binary `analyst | public` switch eliminates the `ccc-balanced` failure mode deterministically without lexical heuristics, prevents dropping public citations when a reading was performed, and preserves full research exploration of analyst-supplied angles via `content.questions` and top-level `eventBasis.kind: "analyst"`.
- **Alternatives set aside**:
  - *Public references plus optional per-condition `analystExcerpt`*: Set aside because `activityExcerpt` already anchors the analyst's request in `open` mode and no downstream consumer needs a duplicated per-condition `analystExcerpt`.
  - *Refusal and skill updates only*: Set aside because `prepareProvisionalFraming` would still accept `basis: { kind: "analyst", excerpt: "the latest announcement" }` on any valid substring despite inline instructions already forbidding it.
  - *LLM semantic gate*: Set aside to avoid paid latency, cost, and timeout failure modes when a deterministic schema boundary solves the attribution defect directly.

### 2. Multi-question conditional containment and `If`-prefix handling — Input-only `commonQuestionIds` + multi-question `conditions[].questionIds` unfolded to existing storage, with no `question.text` mutation

- **Chosen approach**: On `v14` `open` framing input, require an exhaustive, disjoint partition of `content.questions` across `commonQuestionIds` and `conditions[]` (each condition carrying `questionIds: string[]`, `hypothesis`, and `basis: { kind: "public", references }`). Unfold grouped `questionIds[]` into the existing per-question stored `conditions[{ questionId, hypothesis, basis }]` format at the write boundary without persisting `commonQuestionIds`. Stop mutating `question.text` with `"If <hypothesis>, "` prefixes on `v14`; keep `question.text` as clean prose, keep the condition as structured metadata in `eventBasis.conditions`, and pass that condition into `Sources` (`initialDocumentaryNeeds`) at Start.
- **Rationale**: Forces an explicit per-question classification at tool-call time without lexical heuristics, extra LLM calls, or new stored schema branches; eliminates doubled `"If ..., If ..."` strings and fragile `slice(oldPrefix.length)` edits completely; keeps `framingBasisAfterEdit`, `savedFramingReceipt`, `framingTurnReceipt`, and `framingConditionalReferences` simple and free of grouped-condition edge cases; and avoids storing a `commonQuestionIds` field that would go stale after direct analyst edits.
- **Alternatives set aside**:
  - *Persisting `commonQuestionIds` and grouped `questionIds[]` in `framingRevisions`*: Set aside because direct analyst edits (`framing.save`) do not classify questions and would leave persisted `commonQuestionIds` inconsistent and require group-splitting logic in `framingBasisAfterEdit`.
  - *Server-side `If`-prefix concatenation with strict refusal on leading `If` clauses*: Set aside because mutating `question.text` remains grammatically brittle compared to keeping `question.text` clean and passing structured condition metadata to `Sources` and UI readers.
  - *Enabling advisory response control on framing turns*: Set aside because `responseControlCore.ts` runs after `framingRevisions` commits and can only revise reply prose (`toolAvailability: null`) while adding paid inference and timeout risk.

### 3. Workbench version lifecycle and legacy isolation — Replace `v13` directly with `v14` + `research-methods-v4` and isolate legacy framing contracts

- **Chosen approach**: Replace `workbenchV13Definition` directly with `workbenchV14Definition` (`WORKBENCH_FRAMING_ATTRIBUTION_VERSION = 14`) and `research-methods-v4` (following commit `45cb67d8`'s `v12 → v13` pattern), without restoring retired `v12` or retaining `v13` as dead code in `supportedDefinitions()`. Extract legacy framing validators (`publicEvent`, `publicReadEvent`, `provisionalOpenEvent`, legacy input unions) into `convex/domain/framingLegacyContracts.ts` so `convex/domain/framingContracts.ts` stays focused on the active `v14` contract.
- **Rationale**: Avoids accumulating unused legacy definitions in the active codebase while preserving full readability of historical `framingRevisions` and keeping `convex/schema.ts` free of new legacy branches.
- **Alternatives set aside**:
  - *Retaining `v13` in `supportedDefinitions()` or restoring `v12`*: Set aside to prevent dead legacy code accumulation on an unshipped development branch.
  - *Keeping legacy framing validators inline in `framingContracts.ts`*: Set aside because isolating legacy validators in a dedicated module keeps the active contract readable and localized.

### 4. Regression and qualification coverage scope — Deterministic Convex regressions plus qualification checklist alignment (no paid lot)

- **Chosen approach**: Ship deterministic Vitest regressions under `src/__tests__/convex/execution/` driving the native `v14` tool through a rejected `ccc-balanced`-shaped call (`invalid_operation_input` and `framing_event_basis_invalid`), corrected `public`-basis save, receipt, published reply, direct analyst edit (`framing.save` preserving unchanged siblings and dropping edited ones), and Start handoff (`initialDocumentaryNeeds` receiving structured conditions), plus distinct guards for partition errors, `conditions: []`, empty/duplicate/stale passage references, `requireContextRead: true`, and a later refusal after a successful write. Align `scripts/evaluations/workbench-browser/` review expectations with explicit per-question and per-rationale semantic criteria while preserving frozen CCC evidence and running no paid lot.
- **Rationale**: Locks every deterministic contract boundary at zero inference cost in line with `qualification-conclusion.md:39` and prepares explicit semantic criteria for the next authorized live lot.
- **Alternatives set aside**:
  - *Deterministic Convex tests only*: Set aside because leaving `scripts/evaluations/workbench-browser/` unaligned would leave the qualification checklist too broad to catch per-question and per-rationale containment leaks.

## Patterns to Follow

- **Active vs legacy contract separation**: Keep the active `v14` validators in `convex/domain/framingContracts.ts` and move historical `lookupRequestId` / `readIds` / legacy input unions into `convex/domain/framingLegacyContracts.ts`, composing `framingEventBasis` once so `convex/schema.ts:348-355` stays unchanged.
- **Version replacement following `45cb67d8`**: Replace `workbenchV13Definition` with `workbenchV14Definition` in `convex/domain/workbenchAgent.ts`, `convex/execution/agentCatalog.ts`, and `convex/execution/agentAuthorityCatalog.ts`, updating capability predicates in `convex/domain/workbenchContracts.ts:509-547` and `convex/domain/savedMaterialOperations.ts:305-340` and generating `research-methods-v4` via `scripts/sync-agent-skills.ts`.
- **Single per-question condition representation in storage and receipts**: Unfold grouped `v14` input conditions into per-question `{ questionId, hypothesis, basis }` entries inside `prepareProvisionalFraming` before `prepareFramingSave` hashes the draft, preserving `savedFramingReceipt`, `framingTurnReceipt`, `framingConditionalReferences` (deduplicated hydration), and `framingBasisAfterEdit`.
- **Existing testing approach**: Use `convex-test` with `seedWorkbench` and `nativePiFixtureRoute` under `src/__tests__/convex/execution/` (`workbench-framing-receipts.test.ts`, `workbench-framing-projection.test.ts`, `workbench-framing-completion.test.ts`) to exercise real mutations, projected schemas, direct edits, and Start handoff without mocking internal collaborators.
